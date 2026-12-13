#![forbid(unsafe_code)]

//! Wave 274: 1:1 NT 5.1, Windows 7, Windows 10, and Windows 11 Task Manager
//! (`taskmgr.exe`) draw-call and interactive engine.
//!
//! Verified directly against:
//! - `/home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/`:
//!   - `taskmgr.rc` (dialogs, menus, accelerators, column/status strings)
//!   - `resource.h` (exact `IDM_*`, `IDC_*`, `IDD_*` identifiers)
//!   - `taskmgr.h` (`COLUMNID`, `NETCOLUMNID`, `VIEWMODE`, `CPUHISTMODE`, `UPDATESPEED`)
//!   - `perfpage.cpp` (`GRAPHPAPERSIZE = 12`, `g_Scrollamount += 2`, `GRAPH_LINE_COLOR = RGB(0, 128, 64)`,
//!     `aColors[]`, `STRIP_WIDTH = 33`, `STRIP_HEIGHT = 75`, 3px LED pitch, 4 stat frames)
//!   - `procpage.cpp` (`ColumnDefaults[]`, sorting, priority, affinity, kill/kill-tree)
//!   - `netpage.cpp` (`NetColumnDefaults[]`, `aNetColors[]` Red/Yellow/Green)
//!   - `main.cpp` (`g_aDefaultCols`, `g_aNetDefaultCols`, `SB_SETPARTS` 96 DPI pane widths)
//! - Windows 7 `taskmgr.exe` (Services tab, Physical Memory % status bar, Resource Monitor button)
//! - Windows 10 / 11 `Taskmgr.exe` (Fewer/More details toggle, modern Performance card with
//!   `#117DBB` stroke and translucent fill, sidebar sparklines, Processes heat-map shading)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

/// NT 5.1 `taskmgr.exe` command identifiers (`resource.h`), plus Win10/11 extensions.
pub mod cmd_id {
    pub const IDM_BYTESSENT: u16 = 2401;
    pub const IDM_BYTESRECEIVED: u16 = 2402;
    pub const IDM_BYTESTOTAL: u16 = 2403;
    pub const IDM_NETCOL: u16 = 2404;
    pub const IDM_SHOWALLDATA: u16 = 2405;
    pub const IDM_NETRESET: u16 = 2406;
    pub const IDM_AUTOSIZE: u16 = 2407;
    pub const IDM_SHOWSCALE: u16 = 2408;
    pub const IDM_TABALWAYSACTIVE: u16 = 2410;

    pub const IDM_TASK_TILEVERT: u16 = 30043;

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
    pub const IDM_PROC_REALTIME: u16 = 40029;
    pub const IDM_PROC_ABOVENORMAL: u16 = 40030;
    pub const IDM_PROC_HIGH: u16 = 40031;
    pub const IDM_PROC_NORMAL: u16 = 40032;
    pub const IDM_PROC_BELOWNORMAL: u16 = 40033;
    pub const IDM_PROC_LOW: u16 = 40034;

    pub const IDM_TASK_MINIMIZE: u16 = 40039;
    pub const IDM_TASK_MAXIMIZE: u16 = 40040;
    pub const IDM_TASK_CASCADE: u16 = 40041;
    pub const IDM_TASK_TILEHORZ: u16 = 40042;
    pub const IDM_TASK_SWITCHTO: u16 = 40044;
    pub const IDM_TASK_BRINGTOFRONT: u16 = 40045;
    pub const IDM_TASK_ENDTASK: u16 = 40046;
    pub const IDM_TASK_FINDPROCESS: u16 = 40047;
    pub const IDM_HELP: u16 = 40049;
    pub const IDM_PROCCOLS: u16 = 40052;
    pub const IDM_REFRESH: u16 = 40053;
    pub const IDM_AFFINITY: u16 = 40055;
    pub const IDM_KERNELTIMES: u16 = 40056;
    pub const IDM_HIDE: u16 = 40063;
    pub const IDM_RESTORETASKMAN: u16 = 40064;
    pub const IDM_HIDEWHENMIN: u16 = 40065;
    pub const IDM_SHOW16BIT: u16 = 40098;
    pub const IDM_NOTITLE: u16 = 40099;
    pub const IDC_NEXTTAB: u16 = 40100;
    pub const IDC_PREVTAB: u16 = 40101;
    pub const IDM_ENDTREE: u16 = 40105;
    pub const IDM_USERCOLS: u16 = 40109;

    // Win 10 / Win 11 Task Manager extension command.
    pub const IDM_TOGGLE_DETAILS: u16 = 50001;
    // Win 7 Resource Monitor button command.
    pub const IDM_RESOURCE_MONITOR: u16 = 50002;
}

/// Exact RGB color constants verified from NT 5.1 `perfpage.cpp`, `netpage.cpp`,
/// and Windows 7 / 10 / 11 Task Manager surfaces.
pub mod colors {
    // Classic / XP / Win 7 graph palette (`perfpage.cpp` lines 14-16, 295-311).
    pub const CLASSIC_GRAPH_BG: u32 = 0x000000;
    pub const CLASSIC_GRAPH_GRID: u32 = 0x008040;
    pub const CLASSIC_CPU_LINE: u32 = 0x00FF00;
    pub const CLASSIC_KERNEL_LINE: u32 = 0xFF0000;
    pub const CLASSIC_MEM_LINE: u32 = 0xFFFF00;
    pub const CLASSIC_TEXT_GREEN: u32 = 0x00FF00;

    // LED vertical bar meter colors (`ledlit.bmp`, `ledunlit.bmp`, `bitmap1.bmp`).
    pub const CLASSIC_LED_LIT: u32 = 0x00FF00;
    pub const CLASSIC_LED_UNLIT: u32 = 0x004000;
    pub const CLASSIC_LED_KERNEL: u32 = 0xFF0000;

    // Networking graph palette (`netpage.cpp` lines 60-62).
    pub const CLASSIC_NET_SENT: u32 = 0xFF0000;
    pub const CLASSIC_NET_RECV: u32 = 0xFFFF00;
    pub const CLASSIC_NET_TOTAL: u32 = 0x00FF00;

    // Chrome face colors per Windows era.
    pub const FACE_NT4_2000: u32 = 0xD4D0C8;
    pub const FACE_XP_LUNA: u32 = 0xECE9D8;
    pub const FACE_WIN7_AERO: u32 = 0xF0F0F0;
    pub const FACE_WIN10: u32 = 0xFFFFFF;
    pub const FACE_WIN11: u32 = 0xF3F3F3;

    pub const BORDER_CLASSIC_DARK: u32 = 0x808080;
    pub const BORDER_CLASSIC_LIGHT: u32 = 0xFFFFFF;
    pub const SELECTION_CLASSIC_BG: u32 = 0x0A246A;
    pub const SELECTION_XP_BG: u32 = 0x316AC5;
    pub const SELECTION_MODERN_BG: u32 = 0xCCE8FF;
    pub const TEXT_BLACK: u32 = 0x000000;
    pub const TEXT_MUTED: u32 = 0x5C5C5C;
    pub const TEXT_WHITE: u32 = 0xFFFFFF;

    // Windows 10 / 11 Performance card & sidebar sparkline palette.
    pub const MODERN_CARD_BG: u32 = 0xFFFFFF;
    pub const MODERN_SIDEBAR_BG: u32 = 0xF7F7F7;
    pub const MODERN_SIDEBAR_SELECTED: u32 = 0xE5F1FB;
    pub const MODERN_BORDER: u32 = 0xD9D9D9;
    pub const MODERN_CPU_STROKE: u32 = 0x117DBB;
    pub const MODERN_CPU_FILL: u32 = 0xD8EEF9;
    pub const MODERN_CPU_FILL_ALPHA: u8 = 0x4C;
    pub const MODERN_CPU_GRID: u32 = 0xD9EAF4;
    pub const MODERN_MEM_STROKE: u32 = 0x8B12AE;
    pub const MODERN_MEM_FILL: u32 = 0xEDE0F2;
    pub const MODERN_DISK_STROKE: u32 = 0x4DA60C;
    pub const MODERN_DISK_FILL: u32 = 0xE2F2D5;
    pub const MODERN_NET_STROKE: u32 = 0xA74F01;
    pub const MODERN_NET_FILL: u32 = 0xF5E4D5;

    // Windows 10 / 11 Processes tab heat-map cell shading.
    pub const HEATMAP_NONE: u32 = 0xFFFFFF;
    pub const HEATMAP_LOW: u32 = 0xFFF4C4;
    pub const HEATMAP_MEDIUM: u32 = 0xFFE082;
    pub const HEATMAP_HIGH: u32 = 0xFFB74D;
}

/// Constants from NT 5.1 `perfpage.cpp` and `precomp.h`.
pub const HIST_SIZE: usize = 2000;
pub const GRAPH_PAPER_SIZE: i32 = 12;
pub const GRAPH_SCROLL_STEP: i32 = 2;
pub const LED_STRIP_WIDTH: i32 = 33;
pub const LED_STRIP_HEIGHT: i32 = 75;
pub const LED_SEGMENT_PITCH: i32 = 3;

/// Windows edition selector for Task Manager layout, tabs, chrome, and telemetry formatting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskMgrEdition {
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win10,
    Win11,
}

impl TaskMgrEdition {
    pub const fn is_classic_graph(self) -> bool {
        matches!(
            self,
            Self::WinNt4 | Self::Win2000 | Self::WinXp | Self::Win7
        )
    }

    pub const fn is_modern(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn window_title(self) -> &'static str {
        match self {
            Self::WinNt4 | Self::Win2000 | Self::WinXp | Self::Win7 => "Windows Task Manager",
            Self::Win10 | Self::Win11 => "Task Manager",
        }
    }

    pub const fn face_color(self) -> u32 {
        match self {
            Self::WinNt4 | Self::Win2000 => colors::FACE_NT4_2000,
            Self::WinXp => colors::FACE_XP_LUNA,
            Self::Win7 => colors::FACE_WIN7_AERO,
            Self::Win10 => colors::FACE_WIN10,
            Self::Win11 => colors::FACE_WIN11,
        }
    }

    pub const fn default_font(self) -> (&'static str, i32) {
        match self {
            Self::WinNt4 | Self::Win2000 | Self::WinXp => ("MS Shell Dlg", 11),
            Self::Win7 => ("Segoe UI", 12),
            Self::Win10 => ("Segoe UI", 12),
            Self::Win11 => ("Segoe UI Variable", 12),
        }
    }

    pub const fn tabs(self) -> &'static [TaskMgrTab] {
        match self {
            Self::WinNt4 | Self::Win2000 => &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Performance,
            ],
            Self::WinXp => &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Performance,
                TaskMgrTab::Networking,
                TaskMgrTab::Users,
            ],
            Self::Win7 => &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Services,
                TaskMgrTab::Performance,
                TaskMgrTab::Networking,
                TaskMgrTab::Users,
            ],
            Self::Win10 | Self::Win11 => &[
                TaskMgrTab::Processes,
                TaskMgrTab::Performance,
                TaskMgrTab::AppHistory,
                TaskMgrTab::Startup,
                TaskMgrTab::Users,
                TaskMgrTab::Details,
                TaskMgrTab::Services,
            ],
        }
    }
}

/// Task Manager top-level tabs across NT4 through Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskMgrTab {
    Applications,
    Processes,
    Services,
    Performance,
    Networking,
    Users,
    AppHistory,
    Startup,
    Details,
}

impl TaskMgrTab {
    pub const fn title(self) -> &'static str {
        match self {
            Self::Applications => "Applications",
            Self::Processes => "Processes",
            Self::Services => "Services",
            Self::Performance => "Performance",
            Self::Networking => "Networking",
            Self::Users => "Users",
            Self::AppHistory => "App history",
            Self::Startup => "Startup",
            Self::Details => "Details",
        }
    }
}

/// Update speed setting (`UPDATESPEED` in `taskmgr.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
            Self::Normal => 2000,
            Self::Low => 4000,
            Self::Paused => 0,
        }
    }
}

/// CPU history display mode (`CPUHISTMODE` in `taskmgr.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CpuHistMode {
    OneGraphAllCpus,
    OneGraphPerCpu,
}

/// Applications tab view mode (`VIEWMODE` in `taskmgr.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskViewMode {
    LargeIcons,
    SmallIcons,
    Details,
}

/// Win32 process priority class (`Set Priority` menu in `taskmgr.rc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ProcessPriority {
    Low,
    BelowNormal,
    Normal,
    AboveNormal,
    High,
    Realtime,
}

impl ProcessPriority {
    pub const fn win32_class(self) -> u32 {
        match self {
            Self::Low => 0x0000_0040,         // IDLE_PRIORITY_CLASS
            Self::BelowNormal => 0x0000_4000, // BELOW_NORMAL_PRIORITY_CLASS
            Self::Normal => 0x0000_0020,      // NORMAL_PRIORITY_CLASS
            Self::AboveNormal => 0x0000_8000, // ABOVE_NORMAL_PRIORITY_CLASS
            Self::High => 0x0000_0080,        // HIGH_PRIORITY_CLASS
            Self::Realtime => 0x0000_0100,    // REALTIME_PRIORITY_CLASS
        }
    }

    pub const fn base_priority(self) -> u8 {
        match self {
            Self::Low => 4,
            Self::BelowNormal => 6,
            Self::Normal => 8,
            Self::AboveNormal => 10,
            Self::High => 13,
            Self::Realtime => 24,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Low => "Low",
            Self::BelowNormal => "BelowNormal",
            Self::Normal => "Normal",
            Self::AboveNormal => "AboveNormal",
            Self::High => "High",
            Self::Realtime => "Realtime",
        }
    }
}

/// Sortable columns on the Processes / Details tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessColumn {
    ImageName,
    Pid,
    UserName,
    Cpu,
    Memory,
    Disk,
    Network,
    Handles,
    Threads,
    BasePriority,
    Description,
}

impl ProcessColumn {
    pub const fn header_label(self, edition: TaskMgrEdition) -> &'static str {
        match (self, edition.is_modern()) {
            (Self::ImageName, false) => "Image Name",
            (Self::ImageName, true) => "Name",
            (Self::Pid, _) => "PID",
            (Self::UserName, _) => "User Name",
            (Self::Cpu, _) => "CPU",
            (Self::Memory, false) => "Mem Usage",
            (Self::Memory, true) => "Memory",
            (Self::Disk, _) => "Disk",
            (Self::Network, _) => "Network",
            (Self::Handles, _) => "Handles",
            (Self::Threads, _) => "Threads",
            (Self::BasePriority, _) => "Base Pri",
            (Self::Description, _) => "Description",
        }
    }

    pub const fn default_width(self) -> i32 {
        match self {
            Self::ImageName => 140,
            Self::Pid => 50,
            Self::UserName => 107,
            Self::Cpu => 52,
            Self::Memory => 82,
            Self::Disk => 74,
            Self::Network => 78,
            Self::Handles => 60,
            Self::Threads => 60,
            Self::BasePriority => 76,
            Self::Description => 150,
        }
    }

    pub const fn align_right(self) -> bool {
        !matches!(self, Self::ImageName | Self::UserName | Self::Description)
    }
}

/// Live process entry tracked by the Processes and Details tabs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry {
    pub pid: u32,
    pub parent_pid: u32,
    pub image_name: String,
    pub user_name: String,
    pub session_id: u32,
    pub cpu_percent: u8,
    pub cpu_time_secs: u64,
    pub mem_usage_kb: u64,
    pub mem_peak_kb: u64,
    pub commit_charge_kb: u64,
    pub page_faults: u64,
    pub handles: u32,
    pub threads: u32,
    pub disk_mbps_tenths: u32,
    pub net_mbps_tenths: u32,
    pub priority: ProcessPriority,
    pub affinity_mask: u32,
    pub is_system_critical: bool,
    pub description: String,
}

/// Application window status on the Applications tab (`IDS_RUNNING` / `IDS_HUNG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppStatus {
    Running,
    NotResponding,
}

impl AppStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Running => "Running",
            Self::NotResponding => "Not Responding",
        }
    }
}

/// Top-level window entry shown on the Applications tab and Win 10/11 Fewer Details view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplicationEntry {
    pub hwnd: u32,
    pub title: String,
    pub pid: u32,
    pub status: AppStatus,
}

/// Service status on the Services tab (Win 7 / 10 / 11).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceStatus {
    Running,
    Stopped,
    Paused,
}

impl ServiceStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Running => "Running",
            Self::Stopped => "Stopped",
            Self::Paused => "Paused",
        }
    }
}

/// Service entry shown on the Services tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceEntry {
    pub name: String,
    pub pid: Option<u32>,
    pub description: String,
    pub status: ServiceStatus,
    pub group: String,
}

/// Terminal Services / local user session status (`taskmgr.rc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionStatus {
    Active,
    Disconnected,
}

impl SessionStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Active => "Active",
            Self::Disconnected => "Disconnected",
        }
    }
}

/// User session row on the Users tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserSessionEntry {
    pub user_name: String,
    pub session_id: u32,
    pub status: SessionStatus,
    pub client_name: String,
    pub session_name: String,
    pub cpu_percent: u8,
    pub mem_usage_kb: u64,
}

/// Startup impact classification on Win 10 / 11 Startup tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupImpact {
    High,
    Medium,
    Low,
    NotMeasured,
}

impl StartupImpact {
    pub const fn label(self) -> &'static str {
        match self {
            Self::High => "High",
            Self::Medium => "Medium",
            Self::Low => "Low",
            Self::NotMeasured => "Not measured",
        }
    }
}

/// Startup entry on Win 10 / 11 Startup tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupEntry {
    pub name: String,
    pub publisher: String,
    pub enabled: bool,
    pub impact: StartupImpact,
}

/// App history entry on Win 10 / 11 App history tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppHistoryEntry {
    pub name: String,
    pub cpu_time_secs: u64,
    pub network_mb: u32,
    pub metered_network_mb: u32,
}

/// The single real network adapter exposed by vibeDOS (`netpage.cpp` parity).
/// No fake Wi-Fi or spoofed adapters are ever synthesized.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualEthernetAdapter {
    pub adapter_name_classic: String,
    pub adapter_name_modern: String,
    pub adapter_description: String,
    pub state: String,
    pub link_speed_label: String,
    pub utilization_percent: u8,
    pub bytes_sent_per_sec: u64,
    pub bytes_recv_per_sec: u64,
    pub total_bytes_sent: u64,
    pub total_bytes_recv: u64,
    pub show_bytes_sent: bool,
    pub show_bytes_recv: bool,
    pub show_bytes_total: bool,
    pub history_sent: Vec<u8>,
    pub history_recv: Vec<u8>,
    pub history_total: Vec<u8>,
}

impl Default for VirtualEthernetAdapter {
    fn default() -> Self {
        Self {
            adapter_name_classic: "Local Area Connection".to_string(),
            adapter_name_modern: "Ethernet".to_string(),
            adapter_description: "vibeDOS Virtual Ethernet Adapter".to_string(),
            state: "Operational".to_string(),
            link_speed_label: "Host Link (Unlimited)".to_string(),
            utilization_percent: 0,
            bytes_sent_per_sec: 0,
            bytes_recv_per_sec: 0,
            total_bytes_sent: 0,
            total_bytes_recv: 0,
            show_bytes_sent: true,
            show_bytes_recv: true,
            show_bytes_total: true,
            history_sent: vec![0; 60],
            history_recv: vec![0; 60],
            history_total: vec![0; 60],
        }
    }
}

impl VirtualEthernetAdapter {
    pub fn display_name(&self, edition: TaskMgrEdition) -> &str {
        if edition.is_modern() {
            &self.adapter_name_modern
        } else {
            &self.adapter_name_classic
        }
    }

    pub fn push_sample(&mut self, sent_pct: u8, recv_pct: u8, sent_bps: u64, recv_bps: u64) {
        let s = sent_pct.min(100);
        let r = recv_pct.min(100);
        let total = s.saturating_add(r).min(100);
        self.utilization_percent = total;
        self.bytes_sent_per_sec = sent_bps;
        self.bytes_recv_per_sec = recv_bps;
        self.total_bytes_sent = self.total_bytes_sent.saturating_add(sent_bps);
        self.total_bytes_recv = self.total_bytes_recv.saturating_add(recv_bps);
        push_ring_u8(&mut self.history_sent, s);
        push_ring_u8(&mut self.history_recv, r);
        push_ring_u8(&mut self.history_total, total);
    }

    pub fn reset_history(&mut self) {
        self.history_sent.clear();
        self.history_recv.clear();
        self.history_total.clear();
        self.utilization_percent = 0;
        self.bytes_sent_per_sec = 0;
        self.bytes_recv_per_sec = 0;
    }
}

/// Left sidebar resource selector on Windows 10 / 11 Performance tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModernPerfResource {
    Cpu,
    Memory,
    Disk0,
    Ethernet,
}

impl ModernPerfResource {
    pub const ALL: [Self; 4] = [Self::Cpu, Self::Memory, Self::Disk0, Self::Ethernet];

    pub const fn title(self) -> &'static str {
        match self {
            Self::Cpu => "CPU",
            Self::Memory => "Memory",
            Self::Disk0 => "Disk 0 (C:)",
            Self::Ethernet => "Ethernet",
        }
    }

    pub const fn stroke_color(self) -> u32 {
        match self {
            Self::Cpu => colors::MODERN_CPU_STROKE,
            Self::Memory => colors::MODERN_MEM_STROKE,
            Self::Disk0 => colors::MODERN_DISK_STROKE,
            Self::Ethernet => colors::MODERN_NET_STROKE,
        }
    }

    pub const fn fill_color(self) -> u32 {
        match self {
            Self::Cpu => colors::MODERN_CPU_FILL,
            Self::Memory => colors::MODERN_MEM_FILL,
            Self::Disk0 => colors::MODERN_DISK_FILL,
            Self::Ethernet => colors::MODERN_NET_FILL,
        }
    }
}

/// Performance counters and history buffers (`perfpage.cpp` + Win 7/10/11 telemetry).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerfTelemetry {
    pub cpu_usage_pct: u8,
    pub kernel_usage_pct: u8,
    pub mem_usage_pct: u8,
    pub disk_usage_pct: u8,
    pub cpu_speed_mhz: u32,
    pub cpu_base_speed_mhz: u32,
    pub sockets: u32,
    pub cores: u32,
    pub logical_processors: u32,
    pub uptime_secs: u64,

    // NT 5.1 4-groupbox counters (all memory values in KiB).
    pub total_handles: u32,
    pub total_threads: u32,
    pub total_processes: u32,
    pub commit_total_kb: u64,
    pub commit_limit_kb: u64,
    pub commit_peak_kb: u64,
    pub phys_total_kb: u64,
    pub phys_avail_kb: u64,
    pub sys_cache_kb: u64,
    pub kernel_total_kb: u64,
    pub kernel_paged_kb: u64,
    pub kernel_nonpaged_kb: u64,

    // Scrolling 12px grid offset (`g_Scrollamount`, increments by 2 mod 12 per sample).
    pub scroll_offset: i32,

    // Sample histories (index 0 = newest sample, matching NT 5.1 `g_pCPUHistory[0]`).
    pub cpu_history: Vec<u8>,
    pub kernel_history: Vec<u8>,
    pub mem_history: Vec<u8>,
    pub disk_history: Vec<u8>,
}

impl Default for PerfTelemetry {
    fn default() -> Self {
        let mut cpu_history = vec![0u8; 60];
        let mut kernel_history = vec![0u8; 60];
        let mut mem_history = vec![34u8; 60];
        let disk_history = vec![1u8; 60];
        cpu_history[0] = 6;
        kernel_history[0] = 2;
        mem_history[0] = 34;

        Self {
            cpu_usage_pct: 6,
            kernel_usage_pct: 2,
            mem_usage_pct: 34,
            disk_usage_pct: 1,
            cpu_speed_mhz: 3200,
            cpu_base_speed_mhz: 3200,
            sockets: 1,
            cores: 4,
            logical_processors: 4,
            uptime_secs: 3725,
            total_handles: 4820,
            total_threads: 214,
            total_processes: 18,
            commit_total_kb: 356_352,
            commit_limit_kb: 1_048_576,
            commit_peak_kb: 412_672,
            phys_total_kb: 1_048_576,
            phys_avail_kb: 692_224,
            sys_cache_kb: 196_608,
            kernel_total_kb: 65_536,
            kernel_paged_kb: 49_152,
            kernel_nonpaged_kb: 16_384,
            scroll_offset: 0,
            cpu_history,
            kernel_history,
            mem_history,
            disk_history,
        }
    }
}

impl PerfTelemetry {
    pub fn physical_memory_used_pct(&self) -> u8 {
        if self.phys_total_kb == 0 {
            return 0;
        }
        let used = self.phys_total_kb.saturating_sub(self.phys_avail_kb);
        ((used.saturating_mul(100)) / self.phys_total_kb).min(100) as u8
    }

    pub fn format_uptime(&self) -> String {
        let days = self.uptime_secs / 86_400;
        let hours = (self.uptime_secs % 86_400) / 3600;
        let mins = (self.uptime_secs % 3600) / 60;
        let secs = self.uptime_secs % 60;
        format!("{}:{:02}:{:02}:{:02}", days, hours, mins, secs)
    }
}

/// Errors returned by interactive process operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskMgrError {
    ProcessNotFound,
    CriticalSystemProcess,
    InvalidAffinityMask,
    TabNotAvailableForEdition,
}

/// Result of dispatching a menu or accelerator command (`IDM_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandResult {
    Handled,
    ExitRequested,
    OpenRunDialog,
    OpenAboutDialog,
    OpenHelpTopics,
    OpenResourceMonitor,
    OpenSelectColumns,
    OpenAffinityDialog,
    Ignored,
}

/// Rectangle in client pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }
}

/// Horizontal text alignment for draw calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// Single cell inside a `DrawListViewRow` call, with optional Win 10/11 heat-map background.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListViewCell {
    pub text: String,
    pub align: TextAlign,
    pub bg_override_rgb: Option<u32>,
}

/// Top-level menu bar entry for the current edition and tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBarEntry {
    pub label: String,
    pub items: Vec<(String, u16)>,
}

/// Structured GDI32 / User32 / UxTheme / ComCtl32 draw call emitted by `TaskMgrParityEngine`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskMgrDrawCall {
    FillRect {
        rect: Rect,
        color_rgb: u32,
        alpha: u8,
        tag: &'static str,
    },
    DrawRectBorder {
        rect: Rect,
        color_rgb: u32,
        width_px: i32,
        sunken_3d: bool,
    },
    DrawLine {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color_rgb: u32,
        width_px: i32,
        tag: &'static str,
    },
    DrawPolyline {
        points: Vec<(i32, i32)>,
        color_rgb: u32,
        width_px: i32,
        fill_color_rgb: Option<(u32, u8)>,
        baseline_y: i32,
        tag: &'static str,
    },
    DrawText {
        rect: Rect,
        text: String,
        color_rgb: u32,
        font_name: &'static str,
        font_px: i32,
        bold: bool,
        align: TextAlign,
    },
    DrawMenuBar {
        rect: Rect,
        menus: Vec<String>,
    },
    DrawTabStrip {
        rect: Rect,
        tabs: Vec<String>,
        active_index: usize,
        modern_flat: bool,
    },
    DrawGroupBox {
        rect: Rect,
        title: String,
        classic_daves_frame: bool,
    },
    DrawLedMeter {
        rect: Rect,
        label_text: String,
        lit_segments: u32,
        kernel_segments: u32,
        total_segments: u32,
        lit_color: u32,
        unlit_color: u32,
        kernel_color: u32,
    },
    DrawListViewHeader {
        rect: Rect,
        columns: Vec<(String, i32, TextAlign)>,
        sort_col: Option<usize>,
        sort_asc: bool,
    },
    DrawListViewRow {
        rect: Rect,
        cells: Vec<ListViewCell>,
        selected: bool,
        row_index: usize,
    },
    DrawButton {
        rect: Rect,
        label: String,
        enabled: bool,
        default_btn: bool,
    },
    DrawCheckBox {
        rect: Rect,
        label: String,
        checked: bool,
    },
    DrawStatusBar {
        rect: Rect,
        panes: Vec<(i32, String)>,
    },
    DrawSidebarSparkline {
        rect: Rect,
        title: String,
        subtitle: String,
        stroke_rgb: u32,
        fill_rgb: u32,
        selected: bool,
        points: Vec<(i32, i32)>,
    },
}

/// Complete, interactive, all-edition Windows Task Manager engine (`taskmgr.exe`).
#[derive(Debug, Clone)]
pub struct TaskMgrParityEngine {
    pub edition: TaskMgrEdition,
    pub active_tab: TaskMgrTab,
    pub more_details: bool,
    pub always_on_top: bool,
    pub minimize_on_use: bool,
    pub hide_when_minimized: bool,
    pub show_16bit_tasks: bool,
    pub show_kernel_times: bool,
    pub show_all_users: bool,
    pub current_user: String,
    pub update_speed: UpdateSpeed,
    pub cpu_hist_mode: CpuHistMode,
    pub task_view_mode: TaskViewMode,
    pub no_title_mode: bool,

    pub sort_column: ProcessColumn,
    pub sort_ascending: bool,
    pub selected_pid: Option<u32>,
    pub selected_hwnd: Option<u32>,
    pub selected_modern_resource: ModernPerfResource,

    pub perf: PerfTelemetry,
    pub processes: Vec<ProcessEntry>,
    pub applications: Vec<ApplicationEntry>,
    pub services: Vec<ServiceEntry>,
    pub users: Vec<UserSessionEntry>,
    pub startup_items: Vec<StartupEntry>,
    pub app_history: Vec<AppHistoryEntry>,
    pub network_adapter: VirtualEthernetAdapter,
}

impl TaskMgrParityEngine {
    /// Creates a Task Manager instance initialized for `edition` with realistic default
    /// system state and exactly 1 real `vibeDOS Virtual Ethernet Adapter`.
    pub fn new(edition: TaskMgrEdition) -> Self {
        let tabs = edition.tabs();
        let active_tab = tabs[0];
        let current_user = "vida".to_string();

        let processes = vec![
            ProcessEntry {
                pid: 0,
                parent_pid: 0,
                image_name: "System Idle Process".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 94,
                cpu_time_secs: 3600,
                mem_usage_kb: 24,
                mem_peak_kb: 24,
                commit_charge_kb: 0,
                page_faults: 2,
                handles: 0,
                threads: 4,
                disk_mbps_tenths: 0,
                net_mbps_tenths: 0,
                priority: ProcessPriority::Low,
                affinity_mask: 0x0F,
                is_system_critical: true,
                description: "Percentage of time the processor is idle".to_string(),
            },
            ProcessEntry {
                pid: 4,
                parent_pid: 0,
                image_name: "System".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 1,
                cpu_time_secs: 42,
                mem_usage_kb: 240,
                mem_peak_kb: 512,
                commit_charge_kb: 128,
                page_faults: 310,
                handles: 412,
                threads: 52,
                disk_mbps_tenths: 2,
                net_mbps_tenths: 0,
                priority: ProcessPriority::Normal,
                affinity_mask: 0x0F,
                is_system_critical: true,
                description: "NT Kernel & System".to_string(),
            },
            ProcessEntry {
                pid: 412,
                parent_pid: 4,
                image_name: "csrss.exe".to_string(),
                user_name: "SYSTEM".to_string(),
                session_id: 0,
                cpu_percent: 0,
                cpu_time_secs: 12,
                mem_usage_kb: 4_120,
                mem_peak_kb: 4_800,
                commit_charge_kb: 2_048,
                page_faults: 1_200,
                handles: 320,
                threads: 11,
                disk_mbps_tenths: 0,
                net_mbps_tenths: 0,
                priority: ProcessPriority::High,
                affinity_mask: 0x0F,
                is_system_critical: true,
                description: "Client Server Runtime Process".to_string(),
            },
            ProcessEntry {
                pid: 1024,
                parent_pid: 412,
                image_name: "explorer.exe".to_string(),
                user_name: current_user.clone(),
                session_id: 1,
                cpu_percent: 2,
                cpu_time_secs: 28,
                mem_usage_kb: 38_400,
                mem_peak_kb: 44_200,
                commit_charge_kb: 29_100,
                page_faults: 9_840,
                handles: 580,
                threads: 24,
                disk_mbps_tenths: 4,
                net_mbps_tenths: 0,
                priority: ProcessPriority::Normal,
                affinity_mask: 0x0F,
                is_system_critical: false,
                description: "Windows Explorer".to_string(),
            },
            ProcessEntry {
                pid: 1480,
                parent_pid: 1024,
                image_name: "notepad.exe".to_string(),
                user_name: current_user.clone(),
                session_id: 1,
                cpu_percent: 0,
                cpu_time_secs: 1,
                mem_usage_kb: 5_120,
                mem_peak_kb: 5_400,
                commit_charge_kb: 2_304,
                page_faults: 940,
                handles: 48,
                threads: 2,
                disk_mbps_tenths: 0,
                net_mbps_tenths: 0,
                priority: ProcessPriority::Normal,
                affinity_mask: 0x0F,
                is_system_critical: false,
                description: "Notepad".to_string(),
            },
            ProcessEntry {
                pid: 1620,
                parent_pid: 1024,
                image_name: "taskmgr.exe".to_string(),
                user_name: current_user.clone(),
                session_id: 1,
                cpu_percent: 3,
                cpu_time_secs: 4,
                mem_usage_kb: 12_800,
                mem_peak_kb: 14_100,
                commit_charge_kb: 8_192,
                page_faults: 2_110,
                handles: 142,
                threads: 6,
                disk_mbps_tenths: 0,
                net_mbps_tenths: 0,
                priority: ProcessPriority::High,
                affinity_mask: 0x0F,
                is_system_critical: false,
                description: "Windows Task Manager".to_string(),
            },
        ];

        let applications = vec![
            ApplicationEntry {
                hwnd: 0x0001_0040,
                title: "Untitled - Notepad".to_string(),
                pid: 1480,
                status: AppStatus::Running,
            },
            ApplicationEntry {
                hwnd: 0x0001_0088,
                title: edition.window_title().to_string(),
                pid: 1620,
                status: AppStatus::Running,
            },
        ];

        let services = vec![
            ServiceEntry {
                name: "Dhcp".to_string(),
                pid: Some(412),
                description: "DHCP Client".to_string(),
                status: ServiceStatus::Running,
                group: "LocalServiceNetworkRestricted".to_string(),
            },
            ServiceEntry {
                name: "Dnscache".to_string(),
                pid: Some(412),
                description: "DNS Client".to_string(),
                status: ServiceStatus::Running,
                group: "NetworkService".to_string(),
            },
            ServiceEntry {
                name: "Spooler".to_string(),
                pid: None,
                description: "Print Spooler".to_string(),
                status: ServiceStatus::Stopped,
                group: String::new(),
            },
        ];

        let users = vec![UserSessionEntry {
            user_name: current_user.clone(),
            session_id: 1,
            status: SessionStatus::Active,
            client_name: String::new(),
            session_name: "Console".to_string(),
            cpu_percent: 5,
            mem_usage_kb: 56_320,
        }];

        let startup_items = vec![StartupEntry {
            name: "Windows Security notification icon".to_string(),
            publisher: "Microsoft Corporation".to_string(),
            enabled: true,
            impact: StartupImpact::Low,
        }];

        let app_history = vec![AppHistoryEntry {
            name: "Settings".to_string(),
            cpu_time_secs: 14,
            network_mb: 1,
            metered_network_mb: 0,
        }];

        let mut perf = PerfTelemetry::default();
        perf.total_processes = processes.len() as u32;

        let mut engine = Self {
            edition,
            active_tab,
            more_details: true,
            always_on_top: false,
            minimize_on_use: true,
            hide_when_minimized: true,
            show_16bit_tasks: true,
            show_kernel_times: false,
            show_all_users: true,
            current_user,
            update_speed: UpdateSpeed::Normal,
            cpu_hist_mode: CpuHistMode::OneGraphAllCpus,
            task_view_mode: TaskViewMode::Details,
            no_title_mode: false,
            sort_column: ProcessColumn::ImageName,
            sort_ascending: true,
            selected_pid: Some(1480),
            selected_hwnd: Some(0x0001_0040),
            selected_modern_resource: ModernPerfResource::Cpu,
            perf,
            processes,
            applications,
            services,
            users,
            startup_items,
            app_history,
            network_adapter: VirtualEthernetAdapter::default(),
        };
        engine.sort_processes();
        engine
    }

    /// Switches edition and clamps `active_tab` to a valid tab for that edition.
    pub fn set_edition(&mut self, edition: TaskMgrEdition) {
        self.edition = edition;
        let tabs = edition.tabs();
        if !tabs.contains(&self.active_tab) {
            self.active_tab = tabs[0];
        }
    }

    /// Selects a tab if available on the current edition.
    pub fn select_tab(&mut self, tab: TaskMgrTab) -> Result<(), TaskMgrError> {
        if !self.edition.tabs().contains(&tab) {
            return Err(TaskMgrError::TabNotAvailableForEdition);
        }
        self.active_tab = tab;
        Ok(())
    }

    /// Cycles to the next tab (`Ctrl+Tab` / `Ctrl+PgDn`).
    pub fn next_tab(&mut self) {
        let tabs = self.edition.tabs();
        let idx = tabs
            .iter()
            .position(|&t| t == self.active_tab)
            .unwrap_or(0);
        self.active_tab = tabs[(idx + 1) % tabs.len()];
    }

    /// Cycles to the previous tab (`Ctrl+Shift+Tab` / `Ctrl+PgUp`).
    pub fn prev_tab(&mut self) {
        let tabs = self.edition.tabs();
        let idx = tabs
            .iter()
            .position(|&t| t == self.active_tab)
            .unwrap_or(0);
        self.active_tab = tabs[(idx + tabs.len() - 1) % tabs.len()];
    }

    /// Toggles Win 10 / 11 `Fewer details` / `More details` mode.
    pub fn toggle_more_details(&mut self) {
        if self.edition.is_modern() {
            self.more_details = !self.more_details;
        }
    }

    /// Records a new performance sample and advances the NT 5.1 scrolling grid offset
    /// (`g_Scrollamount = (g_Scrollamount + 2) % 12`).
    pub fn push_perf_sample(
        &mut self,
        cpu_pct: u8,
        kernel_pct: u8,
        mem_pct: u8,
        disk_pct: u8,
        net_sent_pct: u8,
        net_recv_pct: u8,
    ) {
        let cpu = cpu_pct.min(100);
        let kernel = kernel_pct.min(cpu);
        let mem = mem_pct.min(100);
        let disk = disk_pct.min(100);

        self.perf.cpu_usage_pct = cpu;
        self.perf.kernel_usage_pct = kernel;
        self.perf.mem_usage_pct = mem;
        self.perf.disk_usage_pct = disk;
        self.perf.uptime_secs = self.perf.uptime_secs.saturating_add(1);
        self.perf.total_processes = self.processes.len() as u32;

        // Exact NT 5.1 `perfpage.cpp` lines 980-981:
        // `g_Scrollamount += 2; g_Scrollamount %= GRAPHPAPERSIZE;`
        self.perf.scroll_offset = (self.perf.scroll_offset + GRAPH_SCROLL_STEP) % GRAPH_PAPER_SIZE;

        push_ring_u8(&mut self.perf.cpu_history, cpu);
        push_ring_u8(&mut self.perf.kernel_history, kernel);
        push_ring_u8(&mut self.perf.mem_history, mem);
        push_ring_u8(&mut self.perf.disk_history, disk);

        let sent_bps = (net_sent_pct as u64).saturating_mul(125_000);
        let recv_bps = (net_recv_pct as u64).saturating_mul(125_000);
        self.network_adapter
            .push_sample(net_sent_pct, net_recv_pct, sent_bps, recv_bps);
    }

    /// Clicks a column header on the Processes tab: toggles ascending/descending if already
    /// sorted by `col`, otherwise switches sort column and resorts.
    pub fn click_process_column(&mut self, col: ProcessColumn) {
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            // Text columns default ascending; numeric metrics default descending.
            self.sort_ascending = !col.align_right();
        }
        self.sort_processes();
    }

    /// Sorts `self.processes` in place according to `(self.sort_column, self.sort_ascending)`.
    pub fn sort_processes(&mut self) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.processes.sort_by(|a, b| {
            let ord = match col {
                ProcessColumn::ImageName => cmp_ascii_nocase(&a.image_name, &b.image_name),
                ProcessColumn::Pid => a.pid.cmp(&b.pid),
                ProcessColumn::UserName => cmp_ascii_nocase(&a.user_name, &b.user_name),
                ProcessColumn::Cpu => a.cpu_percent.cmp(&b.cpu_percent),
                ProcessColumn::Memory => a.mem_usage_kb.cmp(&b.mem_usage_kb),
                ProcessColumn::Disk => a.disk_mbps_tenths.cmp(&b.disk_mbps_tenths),
                ProcessColumn::Network => a.net_mbps_tenths.cmp(&b.net_mbps_tenths),
                ProcessColumn::Handles => a.handles.cmp(&b.handles),
                ProcessColumn::Threads => a.threads.cmp(&b.threads),
                ProcessColumn::BasePriority => a.priority.cmp(&b.priority),
                ProcessColumn::Description => cmp_ascii_nocase(&a.description, &b.description),
            };
            let tie = a.pid.cmp(&b.pid);
            let final_ord = if ord == Ordering::Equal { tie } else { ord };
            if asc {
                final_ord
            } else {
                final_ord.reverse()
            }
        });
    }

    /// Returns visible processes after applying the `Show processes from all users` filter.
    pub fn visible_processes(&self) -> Vec<&ProcessEntry> {
        self.processes
            .iter()
            .filter(|p| self.show_all_users || p.user_name == self.current_user)
            .collect()
    }

    /// Terminates a single process (`End Process`). Refuses critical system processes
    /// (`IDS_KILLSYS` in `taskmgr.rc`).
    pub fn end_process(&mut self, pid: u32) -> Result<(), TaskMgrError> {
        let idx = self
            .processes
            .iter()
            .position(|p| p.pid == pid)
            .ok_or(TaskMgrError::ProcessNotFound)?;
        if self.processes[idx].is_system_critical {
            return Err(TaskMgrError::CriticalSystemProcess);
        }
        self.processes.remove(idx);
        self.applications.retain(|app| app.pid != pid);
        if self.selected_pid == Some(pid) {
            self.selected_pid = self.processes.first().map(|p| p.pid);
        }
        self.perf.total_processes = self.processes.len() as u32;
        Ok(())
    }

    /// Terminates a process and all its descendants (`End Process Tree`, `IDM_ENDTREE`).
    pub fn end_process_tree(&mut self, root_pid: u32) -> Result<Vec<u32>, TaskMgrError> {
        let root = self
            .processes
            .iter()
            .find(|p| p.pid == root_pid)
            .ok_or(TaskMgrError::ProcessNotFound)?;
        if root.is_system_critical {
            return Err(TaskMgrError::CriticalSystemProcess);
        }

        let mut to_kill = vec![root_pid];
        let mut i = 0;
        while i < to_kill.len() {
            let parent = to_kill[i];
            for p in &self.processes {
                if p.parent_pid == parent && !p.is_system_critical && !to_kill.contains(&p.pid) {
                    to_kill.push(p.pid);
                }
            }
            i += 1;
        }

        self.processes.retain(|p| !to_kill.contains(&p.pid));
        self.applications.retain(|app| !to_kill.contains(&app.pid));
        if let Some(sel) = self.selected_pid {
            if to_kill.contains(&sel) {
                self.selected_pid = self.processes.first().map(|p| p.pid);
            }
        }
        self.perf.total_processes = self.processes.len() as u32;
        Ok(to_kill)
    }

    /// Updates a process's priority class (`Set Priority` submenu).
    pub fn set_process_priority(
        &mut self,
        pid: u32,
        priority: ProcessPriority,
    ) -> Result<(), TaskMgrError> {
        let proc = self
            .processes
            .iter_mut()
            .find(|p| p.pid == pid)
            .ok_or(TaskMgrError::ProcessNotFound)?;
        if proc.pid == 0 {
            return Err(TaskMgrError::CriticalSystemProcess);
        }
        proc.priority = priority;
        Ok(())
    }

    /// Updates a process's CPU affinity bitmask (`Set Affinity...`, `IDD_AFFINITY`).
    /// Rejects zero masks or masks containing CPUs beyond `logical_processors`
    /// (`IDS_NOAFFINITYMASK`).
    pub fn set_process_affinity(&mut self, pid: u32, mask: u32) -> Result<(), TaskMgrError> {
        let valid_mask = if self.perf.logical_processors >= 32 {
            u32::MAX
        } else {
            (1u32 << self.perf.logical_processors.max(1)) - 1
        };
        if mask == 0 || (mask & !valid_mask) != 0 {
            return Err(TaskMgrError::InvalidAffinityMask);
        }
        let proc = self
            .processes
            .iter_mut()
            .find(|p| p.pid == pid)
            .ok_or(TaskMgrError::ProcessNotFound)?;
        if proc.pid == 0 {
            return Err(TaskMgrError::CriticalSystemProcess);
        }
        proc.affinity_mask = mask;
        Ok(())
    }

    /// Returns the exact Win 10 / 11 Processes tab heat-map fill color for a utilization
    /// percentage (0-100).
    pub const fn modern_heatmap_color(percent: u8) -> u32 {
        if percent >= 60 {
            colors::HEATMAP_HIGH
        } else if percent >= 25 {
            colors::HEATMAP_MEDIUM
        } else if percent >= 5 {
            colors::HEATMAP_LOW
        } else {
            colors::HEATMAP_NONE
        }
    }

    /// Returns the exact menu bar definition for the active edition and tab (`taskmgr.rc`).
    pub fn menu_bar_for_current_tab(&self) -> Vec<MenuBarEntry> {
        if self.edition.is_modern() {
            if !self.more_details {
                return Vec::new();
            }
            return vec![
                MenuBarEntry {
                    label: "File".to_string(),
                    items: vec![
                        ("Run new task".to_string(), cmd_id::IDM_RUN),
                        ("Exit".to_string(), cmd_id::IDM_EXIT),
                    ],
                },
                MenuBarEntry {
                    label: "Options".to_string(),
                    items: vec![
                        ("Always on top".to_string(), cmd_id::IDM_ALWAYSONTOP),
                        ("Minimize on use".to_string(), cmd_id::IDM_MINIMIZEONUSE),
                        ("Hide when minimized".to_string(), cmd_id::IDM_HIDEWHENMIN),
                    ],
                },
                MenuBarEntry {
                    label: "View".to_string(),
                    items: vec![
                        ("Refresh now".to_string(), cmd_id::IDM_REFRESH),
                        ("Update speed: High".to_string(), cmd_id::IDM_HIGH),
                        ("Update speed: Normal".to_string(), cmd_id::IDM_NORMAL),
                        ("Update speed: Low".to_string(), cmd_id::IDM_LOW),
                        ("Update speed: Paused".to_string(), cmd_id::IDM_PAUSED),
                    ],
                },
            ];
        }

        let file_menu = MenuBarEntry {
            label: "File".to_string(),
            items: if self.active_tab == TaskMgrTab::Networking {
                vec![("Exit Task Manager".to_string(), cmd_id::IDM_EXIT)]
            } else {
                vec![
                    ("New Task (Run...)".to_string(), cmd_id::IDM_RUN),
                    ("Exit Task Manager".to_string(), cmd_id::IDM_EXIT),
                ]
            },
        };

        let mut options_items = vec![
            ("Always On Top".to_string(), cmd_id::IDM_ALWAYSONTOP),
            ("Minimize On Use".to_string(), cmd_id::IDM_MINIMIZEONUSE),
            ("Hide When Minimized".to_string(), cmd_id::IDM_HIDEWHENMIN),
        ];
        if self.active_tab == TaskMgrTab::Processes {
            options_items.push(("Show 16-bit tasks".to_string(), cmd_id::IDM_SHOW16BIT));
        } else if self.active_tab == TaskMgrTab::Networking {
            options_items.push(("Tab Always Active".to_string(), cmd_id::IDM_TABALWAYSACTIVE));
            options_items.push(("Show Cumulative Data".to_string(), cmd_id::IDM_SHOWALLDATA));
            options_items.push(("Auto Scale".to_string(), cmd_id::IDM_AUTOSIZE));
            options_items.push(("Reset".to_string(), cmd_id::IDM_NETRESET));
            options_items.push(("Show Scale".to_string(), cmd_id::IDM_SHOWSCALE));
        }
        let options_menu = MenuBarEntry {
            label: "Options".to_string(),
            items: options_items,
        };

        let mut view_items = vec![
            ("Refresh Now".to_string(), cmd_id::IDM_REFRESH),
            ("High".to_string(), cmd_id::IDM_HIGH),
            ("Normal".to_string(), cmd_id::IDM_NORMAL),
            ("Low".to_string(), cmd_id::IDM_LOW),
            ("Paused".to_string(), cmd_id::IDM_PAUSED),
        ];
        match self.active_tab {
            TaskMgrTab::Applications => {
                view_items.push(("Large Icons".to_string(), cmd_id::IDM_LARGEICONS));
                view_items.push(("Small Icons".to_string(), cmd_id::IDM_SMALLICONS));
                view_items.push(("Details".to_string(), cmd_id::IDM_DETAILS));
            }
            TaskMgrTab::Processes => {
                view_items.push(("Select Columns...".to_string(), cmd_id::IDM_PROCCOLS));
            }
            TaskMgrTab::Performance => {
                view_items.push(("One Graph, All CPUs".to_string(), cmd_id::IDM_ALLCPUS));
                view_items.push(("One Graph Per CPU".to_string(), cmd_id::IDM_MULTIGRAPH));
                view_items.push(("Show Kernel Times".to_string(), cmd_id::IDM_KERNELTIMES));
            }
            TaskMgrTab::Networking => {
                view_items.push(("Bytes Sent (Red)".to_string(), cmd_id::IDM_BYTESSENT));
                view_items.push(("Bytes Received (Yellow)".to_string(), cmd_id::IDM_BYTESRECEIVED));
                view_items.push(("Bytes Total (Green)".to_string(), cmd_id::IDM_BYTESTOTAL));
                view_items.push(("Select Columns...".to_string(), cmd_id::IDM_NETCOL));
            }
            TaskMgrTab::Users => {
                view_items.push(("Select Columns...".to_string(), cmd_id::IDM_USERCOLS));
            }
            _ => {}
        }
        let view_menu = MenuBarEntry {
            label: "View".to_string(),
            items: view_items,
        };

        let mut menus = vec![file_menu, options_menu, view_menu];

        if self.active_tab == TaskMgrTab::Applications {
            menus.push(MenuBarEntry {
                label: "Windows".to_string(),
                items: vec![
                    ("Tile Horizontally".to_string(), cmd_id::IDM_TASK_TILEHORZ),
                    ("Tile Vertically".to_string(), cmd_id::IDM_TASK_TILEVERT),
                    ("Minimize".to_string(), cmd_id::IDM_TASK_MINIMIZE),
                    ("Maximize".to_string(), cmd_id::IDM_TASK_MAXIMIZE),
                    ("Cascade".to_string(), cmd_id::IDM_TASK_CASCADE),
                    ("Bring To Front".to_string(), cmd_id::IDM_TASK_BRINGTOFRONT),
                ],
            });
        }

        if matches!(self.edition, TaskMgrEdition::WinXp | TaskMgrEdition::Win7) {
            menus.push(MenuBarEntry {
                label: "Shut Down".to_string(),
                items: Vec::new(),
            });
        }

        menus.push(MenuBarEntry {
            label: "Help".to_string(),
            items: vec![
                ("Task Manager Help Topics".to_string(), cmd_id::IDM_HELP),
                ("About Task Manager".to_string(), cmd_id::IDM_ABOUT),
            ],
        });

        menus
    }

    /// Returns the status bar panes for the current edition (`main.cpp` `SB_SETPARTS`).
    /// - NT4 / Win2000 / WinXP: `Processes: N | CPU Usage: N% | Commit Charge: XK / YK`
    /// - Win7: `Processes: N | CPU Usage: N% | Physical Memory: N%`
    /// - Win10 / Win11: empty (no classic bottom status bar)
    pub fn status_bar_panes(&self) -> Vec<(i32, String)> {
        if self.edition.is_modern() {
            return Vec::new();
        }
        let proc_pane = format!("Processes: {}", self.processes.len());
        let cpu_pane = format!("CPU Usage: {}%", self.perf.cpu_usage_pct);
        let mem_pane = if self.edition == TaskMgrEdition::Win7 {
            format!("Physical Memory: {}%", self.perf.physical_memory_used_pct())
        } else {
            format!(
                "Commit Charge: {}K / {}K",
                self.perf.commit_total_kb, self.perf.commit_limit_kb
            )
        };
        // Exact 96 DPI pane right edges from NT 5.1 `main.cpp` lines 840-843: 96, 216, 456.
        vec![(96, proc_pane), (120, cpu_pane), (240, mem_pane)]
    }

    /// Dispatches a Win32 `WM_COMMAND` identifier (`cmd_id::*`).
    pub fn dispatch_command(&mut self, command_id: u16) -> CommandResult {
        match command_id {
            cmd_id::IDM_RUN => CommandResult::OpenRunDialog,
            cmd_id::IDM_EXIT => CommandResult::ExitRequested,
            cmd_id::IDM_ABOUT => CommandResult::OpenAboutDialog,
            cmd_id::IDM_HELP => CommandResult::OpenHelpTopics,
            cmd_id::IDM_RESOURCE_MONITOR => CommandResult::OpenResourceMonitor,
            cmd_id::IDM_PROCCOLS | cmd_id::IDM_NETCOL | cmd_id::IDM_USERCOLS => {
                CommandResult::OpenSelectColumns
            }
            cmd_id::IDM_AFFINITY => CommandResult::OpenAffinityDialog,
            cmd_id::IDM_ALWAYSONTOP => {
                self.always_on_top = !self.always_on_top;
                CommandResult::Handled
            }
            cmd_id::IDM_MINIMIZEONUSE => {
                self.minimize_on_use = !self.minimize_on_use;
                CommandResult::Handled
            }
            cmd_id::IDM_HIDEWHENMIN => {
                self.hide_when_minimized = !self.hide_when_minimized;
                CommandResult::Handled
            }
            cmd_id::IDM_SHOW16BIT => {
                self.show_16bit_tasks = !self.show_16bit_tasks;
                CommandResult::Handled
            }
            cmd_id::IDM_NOTITLE => {
                self.no_title_mode = !self.no_title_mode;
                CommandResult::Handled
            }
            cmd_id::IDM_HIGH => {
                self.update_speed = UpdateSpeed::High;
                CommandResult::Handled
            }
            cmd_id::IDM_NORMAL => {
                self.update_speed = UpdateSpeed::Normal;
                CommandResult::Handled
            }
            cmd_id::IDM_LOW => {
                self.update_speed = UpdateSpeed::Low;
                CommandResult::Handled
            }
            cmd_id::IDM_PAUSED => {
                self.update_speed = UpdateSpeed::Paused;
                CommandResult::Handled
            }
            cmd_id::IDM_REFRESH => {
                let cpu = self.perf.cpu_usage_pct;
                let kern = self.perf.kernel_usage_pct;
                let mem = self.perf.mem_usage_pct;
                let disk = self.perf.disk_usage_pct;
                let net = self.network_adapter.utilization_percent;
                self.push_perf_sample(cpu, kern, mem, disk, net / 2, net - net / 2);
                CommandResult::Handled
            }
            cmd_id::IDM_LARGEICONS => {
                self.task_view_mode = TaskViewMode::LargeIcons;
                CommandResult::Handled
            }
            cmd_id::IDM_SMALLICONS => {
                self.task_view_mode = TaskViewMode::SmallIcons;
                CommandResult::Handled
            }
            cmd_id::IDM_DETAILS => {
                self.task_view_mode = TaskViewMode::Details;
                CommandResult::Handled
            }
            cmd_id::IDM_ALLCPUS => {
                self.cpu_hist_mode = CpuHistMode::OneGraphAllCpus;
                CommandResult::Handled
            }
            cmd_id::IDM_MULTIGRAPH => {
                self.cpu_hist_mode = CpuHistMode::OneGraphPerCpu;
                CommandResult::Handled
            }
            cmd_id::IDM_KERNELTIMES => {
                self.show_kernel_times = !self.show_kernel_times;
                CommandResult::Handled
            }
            cmd_id::IDM_BYTESSENT => {
                self.network_adapter.show_bytes_sent = !self.network_adapter.show_bytes_sent;
                CommandResult::Handled
            }
            cmd_id::IDM_BYTESRECEIVED => {
                self.network_adapter.show_bytes_recv = !self.network_adapter.show_bytes_recv;
                CommandResult::Handled
            }
            cmd_id::IDM_BYTESTOTAL => {
                self.network_adapter.show_bytes_total = !self.network_adapter.show_bytes_total;
                CommandResult::Handled
            }
            cmd_id::IDM_NETRESET => {
                self.network_adapter.reset_history();
                CommandResult::Handled
            }
            cmd_id::IDC_NEXTTAB => {
                self.next_tab();
                CommandResult::Handled
            }
            cmd_id::IDC_PREVTAB => {
                self.prev_tab();
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_TERMINATE => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.end_process(pid);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_ENDTREE => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.end_process_tree(pid);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_REALTIME => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.set_process_priority(pid, ProcessPriority::Realtime);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_HIGH => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.set_process_priority(pid, ProcessPriority::High);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_ABOVENORMAL => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.set_process_priority(pid, ProcessPriority::AboveNormal);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_NORMAL => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.set_process_priority(pid, ProcessPriority::Normal);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_BELOWNORMAL => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.set_process_priority(pid, ProcessPriority::BelowNormal);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_PROC_LOW => {
                if let Some(pid) = self.selected_pid {
                    let _ = self.set_process_priority(pid, ProcessPriority::Low);
                }
                CommandResult::Handled
            }
            cmd_id::IDM_TOGGLE_DETAILS => {
                self.toggle_more_details();
                CommandResult::Handled
            }
            _ => CommandResult::Ignored,
        }
    }

    /// Emits the complete list of GDI32 / User32 / UxTheme / ComCtl32 draw calls for the
    /// Task Manager client area of size `width x height`.
    pub fn emit_draw_calls(&self, width: i32, height: i32) -> Vec<TaskMgrDrawCall> {
        let w = width.max(320);
        let h = height.max(240);
        let mut calls = Vec::new();

        // 1. Client window background.
        calls.push(TaskMgrDrawCall::FillRect {
            rect: Rect::new(0, 0, w, h),
            color_rgb: self.edition.face_color(),
            alpha: 0xFF,
            tag: "window_bg",
        });

        // Win 10 / 11 "Fewer details" compact view.
        if self.edition.is_modern() && !self.more_details {
            self.emit_modern_fewer_details(&mut calls, w, h);
            return calls;
        }

        let mut top_y = 0;

        // 2. Menu bar (hidden in NT 5.1 no-title double-click graph mode).
        if !self.no_title_mode {
            let menu_labels: Vec<String> = self
                .menu_bar_for_current_tab()
                .into_iter()
                .map(|m| m.label)
                .collect();
            if !menu_labels.is_empty() {
                calls.push(TaskMgrDrawCall::DrawMenuBar {
                    rect: Rect::new(0, top_y, w, 20),
                    menus: menu_labels,
                });
                top_y += 20;
            }
        }

        // 3. Status bar at the bottom (classic / XP / Win 7).
        let status_panes = self.status_bar_panes();
        let bottom_y = if !status_panes.is_empty() && !self.no_title_mode {
            let sb_h = 22;
            calls.push(TaskMgrDrawCall::DrawStatusBar {
                rect: Rect::new(0, h - sb_h, w, sb_h),
                panes: status_panes,
            });
            h - sb_h
        } else if self.edition.is_modern() {
            // Modern bottom action bar with "Fewer details" toggle.
            let bar_h = 34;
            calls.push(TaskMgrDrawCall::DrawButton {
                rect: Rect::new(10, h - bar_h + 5, 110, 24),
                label: "Fewer details".to_string(),
                enabled: true,
                default_btn: false,
            });
            h - bar_h
        } else {
            h
        };

        // 4. Tab control strip.
        let tabs = self.edition.tabs();
        let active_index = tabs
            .iter()
            .position(|&t| t == self.active_tab)
            .unwrap_or(0);
        if !self.no_title_mode {
            let tab_h = if self.edition.is_modern() { 28 } else { 22 };
            calls.push(TaskMgrDrawCall::DrawTabStrip {
                rect: Rect::new(6, top_y + 4, w - 12, tab_h),
                tabs: tabs.iter().map(|t| t.title().to_string()).collect(),
                active_index,
                modern_flat: self.edition.is_modern(),
            });
            top_y += tab_h + 6;
        }

        let page_rect = Rect::new(8, top_y + 2, w - 16, (bottom_y - top_y - 8).max(80));
        if self.edition.is_classic_graph() && !self.no_title_mode {
            calls.push(TaskMgrDrawCall::DrawRectBorder {
                rect: page_rect,
                color_rgb: colors::BORDER_CLASSIC_DARK,
                width_px: 1,
                sunken_3d: false,
            });
        }

        // 5. Active tab page body.
        match self.active_tab {
            TaskMgrTab::Applications => self.emit_applications_page(&mut calls, page_rect),
            TaskMgrTab::Processes | TaskMgrTab::Details => {
                self.emit_processes_page(&mut calls, page_rect)
            }
            TaskMgrTab::Performance => {
                if self.edition.is_classic_graph() {
                    self.emit_classic_performance_page(&mut calls, page_rect);
                } else {
                    self.emit_modern_performance_page(&mut calls, page_rect);
                }
            }
            TaskMgrTab::Networking => self.emit_networking_page(&mut calls, page_rect),
            TaskMgrTab::Users => self.emit_users_page(&mut calls, page_rect),
            TaskMgrTab::Services => self.emit_services_page(&mut calls, page_rect),
            TaskMgrTab::Startup => self.emit_startup_page(&mut calls, page_rect),
            TaskMgrTab::AppHistory => self.emit_app_history_page(&mut calls, page_rect),
        }

        calls
    }

    fn emit_modern_fewer_details(&self, calls: &mut Vec<TaskMgrDrawCall>, w: i32, h: i32) {
        let list_rect = Rect::new(8, 8, w - 16, (h - 52).max(60));
        calls.push(TaskMgrDrawCall::FillRect {
            rect: list_rect,
            color_rgb: colors::MODERN_CARD_BG,
            alpha: 0xFF,
            tag: "fewer_details_list_bg",
        });
        let row_h = 28;
        for (idx, app) in self.applications.iter().enumerate() {
            let ry = list_rect.y + (idx as i32) * row_h;
            if ry + row_h > list_rect.bottom() {
                break;
            }
            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, row_h),
                cells: vec![ListViewCell {
                    text: app.title.clone(),
                    align: TextAlign::Left,
                    bg_override_rgb: None,
                }],
                selected: self.selected_hwnd == Some(app.hwnd),
                row_index: idx,
            });
        }
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(10, h - 34, 110, 24),
            label: "More details".to_string(),
            enabled: true,
            default_btn: false,
        });
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(w - 98, h - 34, 88, 24),
            label: "End task".to_string(),
            enabled: self.selected_hwnd.is_some(),
            default_btn: true,
        });
    }

    fn emit_applications_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let btn_bar_h = 30;
        let list_rect = Rect::new(
            area.x + 8,
            area.y + 8,
            area.w - 16,
            (area.h - btn_bar_h - 14).max(40),
        );
        let task_col_w = (list_rect.w - 110).max(120);
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 20),
            columns: vec![
                ("Task".to_string(), task_col_w, TextAlign::Left),
                ("Status".to_string(), 100, TextAlign::Left),
            ],
            sort_col: None,
            sort_asc: true,
        });
        let row_h = 20;
        for (idx, app) in self.applications.iter().enumerate() {
            let ry = list_rect.y + 20 + (idx as i32) * row_h;
            if ry + row_h > list_rect.bottom() {
                break;
            }
            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, row_h),
                cells: vec![
                    ListViewCell {
                        text: app.title.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: app.status.label().to_string(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                ],
                selected: self.selected_hwnd == Some(app.hwnd),
                row_index: idx,
            });
        }
        let by = area.bottom() - 26;
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 280, by, 84, 22),
            label: "End Task".to_string(),
            enabled: self.selected_hwnd.is_some(),
            default_btn: false,
        });
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 190, by, 84, 22),
            label: "Switch To".to_string(),
            enabled: self.selected_hwnd.is_some(),
            default_btn: true,
        });
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 100, by, 90, 22),
            label: "New Task...".to_string(),
            enabled: true,
            default_btn: false,
        });
    }

    fn emit_processes_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let modern = self.edition.is_modern() && self.active_tab == TaskMgrTab::Processes;
        let columns: Vec<ProcessColumn> = if modern {
            vec![
                ProcessColumn::ImageName,
                ProcessColumn::Cpu,
                ProcessColumn::Memory,
                ProcessColumn::Disk,
                ProcessColumn::Network,
            ]
        } else if self.edition == TaskMgrEdition::Win7 {
            vec![
                ProcessColumn::ImageName,
                ProcessColumn::UserName,
                ProcessColumn::Cpu,
                ProcessColumn::Memory,
                ProcessColumn::Description,
            ]
        } else {
            vec![
                ProcessColumn::ImageName,
                ProcessColumn::UserName,
                ProcessColumn::Cpu,
                ProcessColumn::Memory,
            ]
        };

        let btn_bar_h = 30;
        let list_rect = Rect::new(
            area.x + 8,
            area.y + 8,
            area.w - 16,
            (area.h - btn_bar_h - 14).max(40),
        );
        let sort_col_idx = columns.iter().position(|&c| c == self.sort_column);
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 22),
            columns: columns
                .iter()
                .map(|&c| {
                    (
                        c.header_label(self.edition).to_string(),
                        c.default_width(),
                        if c.align_right() {
                            TextAlign::Right
                        } else {
                            TextAlign::Left
                        },
                    )
                })
                .collect(),
            sort_col: sort_col_idx,
            sort_asc: self.sort_ascending,
        });

        let visible = self.visible_processes();
        let row_h = if modern { 24 } else { 19 };
        let total_mem_kb = self.perf.phys_total_kb.max(1);

        for (idx, proc) in visible.iter().enumerate() {
            let ry = list_rect.y + 22 + (idx as i32) * row_h;
            if ry + row_h > list_rect.bottom() {
                break;
            }
            let cells = columns
                .iter()
                .map(|&c| {
                    let (text, bg_override_rgb) = match c {
                        ProcessColumn::ImageName => (proc.image_name.clone(), None),
                        ProcessColumn::Pid => (format!("{}", proc.pid), None),
                        ProcessColumn::UserName => (proc.user_name.clone(), None),
                        ProcessColumn::Cpu => {
                            let bg = if modern {
                                Some(Self::modern_heatmap_color(proc.cpu_percent))
                            } else {
                                None
                            };
                            (
                                if modern {
                                    format!("{}%", proc.cpu_percent)
                                } else {
                                    format!("{:02}", proc.cpu_percent)
                                },
                                bg,
                            )
                        }
                        ProcessColumn::Memory => {
                            let mem_pct = ((proc.mem_usage_kb.saturating_mul(100)) / total_mem_kb)
                                .min(100) as u8;
                            let bg = if modern {
                                Some(Self::modern_heatmap_color(mem_pct))
                            } else {
                                None
                            };
                            (
                                if modern {
                                    format!("{:.1} MB", (proc.mem_usage_kb as f64) / 1024.0)
                                } else {
                                    format!("{} K", proc.mem_usage_kb)
                                },
                                bg,
                            )
                        }
                        ProcessColumn::Disk => {
                            let disk_pct = (proc.disk_mbps_tenths * 2).min(100) as u8;
                            let bg = if modern {
                                Some(Self::modern_heatmap_color(disk_pct))
                            } else {
                                None
                            };
                            (
                                format!(
                                    "{}.{} MB/s",
                                    proc.disk_mbps_tenths / 10,
                                    proc.disk_mbps_tenths % 10
                                ),
                                bg,
                            )
                        }
                        ProcessColumn::Network => {
                            let net_pct = (proc.net_mbps_tenths * 2).min(100) as u8;
                            let bg = if modern {
                                Some(Self::modern_heatmap_color(net_pct))
                            } else {
                                None
                            };
                            (
                                format!(
                                    "{}.{} Mbps",
                                    proc.net_mbps_tenths / 10,
                                    proc.net_mbps_tenths % 10
                                ),
                                bg,
                            )
                        }
                        ProcessColumn::Handles => (format!("{}", proc.handles), None),
                        ProcessColumn::Threads => (format!("{}", proc.threads), None),
                        ProcessColumn::BasePriority => (proc.priority.label().to_string(), None),
                        ProcessColumn::Description => (proc.description.clone(), None),
                    };
                    ListViewCell {
                        text,
                        align: if c.align_right() {
                            TextAlign::Right
                        } else {
                            TextAlign::Left
                        },
                        bg_override_rgb,
                    }
                })
                .collect();

            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, row_h),
                cells,
                selected: self.selected_pid == Some(proc.pid),
                row_index: idx,
            });
        }

        let by = area.bottom() - 26;
        if !self.edition.is_modern() {
            calls.push(TaskMgrDrawCall::DrawCheckBox {
                rect: Rect::new(area.x + 10, by + 3, 210, 16),
                label: "Show processes from all users".to_string(),
                checked: self.show_all_users,
            });
        }
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 108, by, 100, 22),
            label: if modern {
                "End task".to_string()
            } else {
                "End Process".to_string()
            },
            enabled: self.selected_pid.is_some(),
            default_btn: false,
        });
    }

    fn emit_classic_performance_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let (font_name, font_px) = self.edition.default_font();
        let stats_h = if self.edition == TaskMgrEdition::Win7 {
            136
        } else {
            116
        };
        let graphs_h = (area.h - stats_h - 16).max(120);
        let row_h = (graphs_h - 8) / 2;
        let meter_frame_w = 88;
        let hist_frame_w = (area.w - meter_frame_w - 24).max(120);

        // Top row: CPU Usage LED meter + CPU Usage History graph.
        let cpu_meter_frame = Rect::new(area.x + 8, area.y + 8, meter_frame_w, row_h);
        let cpu_hist_frame = Rect::new(
            cpu_meter_frame.right() + 8,
            area.y + 8,
            hist_frame_w,
            row_h,
        );
        calls.push(TaskMgrDrawCall::DrawGroupBox {
            rect: cpu_meter_frame,
            title: "CPU Usage".to_string(),
            classic_daves_frame: true,
        });
        calls.push(TaskMgrDrawCall::DrawGroupBox {
            rect: cpu_hist_frame,
            title: "CPU Usage History".to_string(),
            classic_daves_frame: true,
        });

        let cpu_meter_inner = Rect::new(
            cpu_meter_frame.x + 8,
            cpu_meter_frame.y + 18,
            cpu_meter_frame.w - 16,
            (cpu_meter_frame.h - 26).max(32),
        );
        self.emit_classic_led_meter(
            calls,
            cpu_meter_inner,
            self.perf.cpu_usage_pct,
            if self.show_kernel_times {
                self.perf.kernel_usage_pct
            } else {
                0
            },
            format!("{} %", self.perf.cpu_usage_pct),
        );

        let cpu_graph_inner = Rect::new(
            cpu_hist_frame.x + 8,
            cpu_hist_frame.y + 18,
            cpu_hist_frame.w - 16,
            (cpu_hist_frame.h - 26).max(32),
        );
        self.emit_classic_graph(
            calls,
            cpu_graph_inner,
            &self.perf.cpu_history,
            colors::CLASSIC_CPU_LINE,
            if self.show_kernel_times {
                Some((&self.perf.kernel_history, colors::CLASSIC_KERNEL_LINE))
            } else {
                None
            },
            "cpu_history_graph",
        );

        // Bottom row: PF Usage / Memory LED meter + History graph.
        let mem_row_y = cpu_meter_frame.bottom() + 8;
        let mem_meter_frame = Rect::new(area.x + 8, mem_row_y, meter_frame_w, row_h);
        let mem_hist_frame = Rect::new(
            mem_meter_frame.right() + 8,
            mem_row_y,
            hist_frame_w,
            row_h,
        );
        let (mem_meter_title, mem_hist_title) = if self.edition == TaskMgrEdition::Win7 {
            ("Memory", "Physical Memory Usage History")
        } else {
            ("PF Usage", "Page File Usage History")
        };
        calls.push(TaskMgrDrawCall::DrawGroupBox {
            rect: mem_meter_frame,
            title: mem_meter_title.to_string(),
            classic_daves_frame: true,
        });
        calls.push(TaskMgrDrawCall::DrawGroupBox {
            rect: mem_hist_frame,
            title: mem_hist_title.to_string(),
            classic_daves_frame: true,
        });

        let mem_meter_inner = Rect::new(
            mem_meter_frame.x + 8,
            mem_meter_frame.y + 18,
            mem_meter_frame.w - 16,
            (mem_meter_frame.h - 26).max(32),
        );
        let mem_mb = self.perf.commit_total_kb / 1024;
        self.emit_classic_led_meter(
            calls,
            mem_meter_inner,
            self.perf.mem_usage_pct,
            0,
            format!("{} MB", mem_mb),
        );

        let mem_graph_inner = Rect::new(
            mem_hist_frame.x + 8,
            mem_hist_frame.y + 18,
            mem_hist_frame.w - 16,
            (mem_hist_frame.h - 26).max(32),
        );
        self.emit_classic_graph(
            calls,
            mem_graph_inner,
            &self.perf.mem_history,
            colors::CLASSIC_MEM_LINE,
            None,
            "mem_history_graph",
        );

        // Exact 4 NT 5.1 stat groupboxes (`Totals`, `Commit Charge (K)`, `Physical Memory (K)`, `Kernel Memory (K)`).
        let stats_y = mem_meter_frame.bottom() + 8;
        let col_w = (area.w - 24) / 2;
        let box_h = 52;

        let boxes: [(&str, Rect, [(&str, String); 3]); 4] = [
            (
                "Totals",
                Rect::new(area.x + 8, stats_y, col_w, box_h),
                [
                    ("Handles", format!("{}", self.perf.total_handles)),
                    ("Threads", format!("{}", self.perf.total_threads)),
                    ("Processes", format!("{}", self.perf.total_processes)),
                ],
            ),
            (
                "Physical Memory (K)",
                Rect::new(area.x + 16 + col_w, stats_y, col_w, box_h),
                [
                    ("Total", format!("{}", self.perf.phys_total_kb)),
                    ("Available", format!("{}", self.perf.phys_avail_kb)),
                    ("System Cache", format!("{}", self.perf.sys_cache_kb)),
                ],
            ),
            (
                "Commit Charge (K)",
                Rect::new(area.x + 8, stats_y + box_h + 6, col_w, box_h),
                [
                    ("Total", format!("{}", self.perf.commit_total_kb)),
                    ("Limit", format!("{}", self.perf.commit_limit_kb)),
                    ("Peak", format!("{}", self.perf.commit_peak_kb)),
                ],
            ),
            (
                "Kernel Memory (K)",
                Rect::new(area.x + 16 + col_w, stats_y + box_h + 6, col_w, box_h),
                [
                    ("Total", format!("{}", self.perf.kernel_total_kb)),
                    ("Paged", format!("{}", self.perf.kernel_paged_kb)),
                    ("Nonpaged", format!("{}", self.perf.kernel_nonpaged_kb)),
                ],
            ),
        ];

        for (title, rect, rows) in &boxes {
            calls.push(TaskMgrDrawCall::DrawGroupBox {
                rect: *rect,
                title: (*title).to_string(),
                classic_daves_frame: true,
            });
            for (i, (label, val)) in rows.iter().enumerate() {
                let ry = rect.y + 14 + (i as i32) * 12;
                calls.push(TaskMgrDrawCall::DrawText {
                    rect: Rect::new(rect.x + 8, ry, rect.w / 2, 12),
                    text: (*label).to_string(),
                    color_rgb: colors::TEXT_BLACK,
                    font_name,
                    font_px,
                    bold: false,
                    align: TextAlign::Left,
                });
                calls.push(TaskMgrDrawCall::DrawText {
                    rect: Rect::new(rect.x + rect.w / 2, ry, rect.w / 2 - 8, 12),
                    text: val.clone(),
                    color_rgb: colors::TEXT_BLACK,
                    font_name,
                    font_px,
                    bold: false,
                    align: TextAlign::Right,
                });
            }
        }

        if self.edition == TaskMgrEdition::Win7 {
            calls.push(TaskMgrDrawCall::DrawButton {
                rect: Rect::new(area.right() - 134, area.bottom() - 24, 126, 22),
                label: "Resource Monitor...".to_string(),
                enabled: true,
                default_btn: false,
            });
        }
    }

    fn emit_classic_led_meter(
        &self,
        calls: &mut Vec<TaskMgrDrawCall>,
        rect: Rect,
        value_pct: u8,
        kernel_pct: u8,
        label_text: String,
    ) {
        calls.push(TaskMgrDrawCall::FillRect {
            rect,
            color_rgb: colors::CLASSIC_GRAPH_BG,
            alpha: 0xFF,
            tag: "led_meter_bg",
        });
        calls.push(TaskMgrDrawCall::DrawRectBorder {
            rect,
            color_rgb: colors::BORDER_CLASSIC_DARK,
            width_px: 1,
            sunken_3d: true,
        });
        let bar_h = (rect.h - 20).max(LED_SEGMENT_PITCH);
        let total_segments = (bar_h / LED_SEGMENT_PITCH).max(1) as u32;
        let lit_segments = (((value_pct.min(100) as u32) * total_segments) / 100).min(total_segments);
        let kernel_segments =
            (((kernel_pct.min(value_pct) as u32) * total_segments) / 100).min(lit_segments);
        calls.push(TaskMgrDrawCall::DrawLedMeter {
            rect,
            label_text,
            lit_segments,
            kernel_segments,
            total_segments,
            lit_color: colors::CLASSIC_LED_LIT,
            unlit_color: colors::CLASSIC_LED_UNLIT,
            kernel_color: colors::CLASSIC_LED_KERNEL,
        });
    }

    fn emit_classic_graph(
        &self,
        calls: &mut Vec<TaskMgrDrawCall>,
        rect: Rect,
        primary_history: &[u8],
        primary_color: u32,
        overlay: Option<(&[u8], u32)>,
        tag: &'static str,
    ) {
        calls.push(TaskMgrDrawCall::FillRect {
            rect,
            color_rgb: colors::CLASSIC_GRAPH_BG,
            alpha: 0xFF,
            tag: "classic_graph_bg",
        });
        calls.push(TaskMgrDrawCall::DrawRectBorder {
            rect,
            color_rgb: colors::BORDER_CLASSIC_DARK,
            width_px: 1,
            sunken_3d: true,
        });

        // Horizontal 12px gridlines (`DrawGraphPaper` in `perfpage.cpp` line 372).
        let mut gy = GRAPH_PAPER_SIZE - 1;
        while gy < rect.h {
            calls.push(TaskMgrDrawCall::DrawLine {
                x1: rect.x,
                y1: rect.y + gy,
                x2: rect.right(),
                y2: rect.y + gy,
                color_rgb: colors::CLASSIC_GRAPH_GRID,
                width_px: 1,
                tag: "graph_grid_h",
            });
            gy += GRAPH_PAPER_SIZE;
        }

        // Vertical 12px scrolling gridlines (`perfpage.cpp` line 384).
        let mut gx = rect.right() - self.perf.scroll_offset;
        while gx > rect.x {
            calls.push(TaskMgrDrawCall::DrawLine {
                x1: gx,
                y1: rect.y,
                x2: gx,
                y2: rect.bottom(),
                color_rgb: colors::CLASSIC_GRAPH_GRID,
                width_px: 1,
                tag: "graph_grid_v",
            });
            gx -= GRAPH_PAPER_SIZE;
        }

        // Optional kernel-times red line overlay (drawn first, matching `perfpage.cpp` lines 482-500).
        if let Some((kernel_hist, kernel_color)) = overlay {
            let pts = sample_polyline_points(rect, kernel_hist, GRAPH_SCROLL_STEP);
            calls.push(TaskMgrDrawCall::DrawPolyline {
                points: pts,
                color_rgb: kernel_color,
                width_px: 1,
                fill_color_rgb: None,
                baseline_y: rect.bottom(),
                tag: "kernel_times_line",
            });
        }

        // Primary graph line (1px `#00FF00` for CPU or `#FFFF00` for Memory).
        let pts = sample_polyline_points(rect, primary_history, GRAPH_SCROLL_STEP);
        calls.push(TaskMgrDrawCall::DrawPolyline {
            points: pts,
            color_rgb: primary_color,
            width_px: 1,
            fill_color_rgb: None,
            baseline_y: rect.bottom(),
            tag,
        });
    }

    fn emit_modern_performance_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let (font_name, _font_px) = self.edition.default_font();
        let sidebar_w = 164;
        let sidebar_rect = Rect::new(area.x, area.y, sidebar_w, area.h);
        calls.push(TaskMgrDrawCall::FillRect {
            rect: sidebar_rect,
            color_rgb: colors::MODERN_SIDEBAR_BG,
            alpha: 0xFF,
            tag: "modern_perf_sidebar_bg",
        });

        // Left sidebar mini-sparklines: CPU, Memory, Disk 0 (C:), Ethernet.
        let item_h = 56;
        for (idx, &res) in ModernPerfResource::ALL.iter().enumerate() {
            let item_rect = Rect::new(
                sidebar_rect.x + 6,
                sidebar_rect.y + 6 + (idx as i32) * (item_h + 4),
                sidebar_rect.w - 12,
                item_h,
            );
            let (subtitle, hist): (String, &[u8]) = match res {
                ModernPerfResource::Cpu => (
                    format!(
                        "{}% {:.2} GHz",
                        self.perf.cpu_usage_pct,
                        (self.perf.cpu_speed_mhz as f64) / 1000.0
                    ),
                    &self.perf.cpu_history,
                ),
                ModernPerfResource::Memory => (
                    format!(
                        "{:.1}/{:.1} GB ({}%)",
                        (self.perf.commit_total_kb as f64) / 1_048_576.0,
                        (self.perf.phys_total_kb as f64) / 1_048_576.0,
                        self.perf.mem_usage_pct
                    ),
                    &self.perf.mem_history,
                ),
                ModernPerfResource::Disk0 => (
                    format!("SSD {}%", self.perf.disk_usage_pct),
                    &self.perf.disk_history,
                ),
                ModernPerfResource::Ethernet => (
                    format!(
                        "S: {} R: {} Kbps",
                        self.network_adapter.bytes_sent_per_sec / 125,
                        self.network_adapter.bytes_recv_per_sec / 125
                    ),
                    &self.network_adapter.history_total,
                ),
            };
            let spark_rect = Rect::new(item_rect.x + 6, item_rect.y + 10, 48, 36);
            calls.push(TaskMgrDrawCall::DrawSidebarSparkline {
                rect: item_rect,
                title: res.title().to_string(),
                subtitle,
                stroke_rgb: res.stroke_color(),
                fill_rgb: res.fill_color(),
                selected: self.selected_modern_resource == res,
                points: sample_polyline_points(spark_rect, hist, 2),
            });
        }

        // Right detail pane with white `#FFFFFF` graph card.
        let main_rect = Rect::new(
            sidebar_rect.right() + 10,
            area.y + 6,
            (area.w - sidebar_w - 16).max(160),
            area.h - 12,
        );
        calls.push(TaskMgrDrawCall::FillRect {
            rect: main_rect,
            color_rgb: colors::MODERN_CARD_BG,
            alpha: 0xFF,
            tag: "modern_perf_card_bg",
        });

        calls.push(TaskMgrDrawCall::DrawText {
            rect: Rect::new(main_rect.x + 12, main_rect.y + 8, main_rect.w - 24, 24),
            text: self.selected_modern_resource.title().to_string(),
            color_rgb: colors::TEXT_BLACK,
            font_name,
            font_px: 20,
            bold: false,
            align: TextAlign::Left,
        });

        let graph_h = ((main_rect.h - 150).max(90)).min(220);
        let graph_rect = Rect::new(main_rect.x + 12, main_rect.y + 40, main_rect.w - 24, graph_h);
        calls.push(TaskMgrDrawCall::FillRect {
            rect: graph_rect,
            color_rgb: colors::MODERN_CARD_BG,
            alpha: 0xFF,
            tag: "modern_graph_canvas",
        });
        calls.push(TaskMgrDrawCall::DrawRectBorder {
            rect: graph_rect,
            color_rgb: self.selected_modern_resource.stroke_color(),
            width_px: 1,
            sunken_3d: false,
        });

        // 10 vertical x 4 horizontal subtle gridlines.
        for i in 1..10 {
            let x = graph_rect.x + (graph_rect.w * i) / 10;
            calls.push(TaskMgrDrawCall::DrawLine {
                x1: x,
                y1: graph_rect.y,
                x2: x,
                y2: graph_rect.bottom(),
                color_rgb: colors::MODERN_CPU_GRID,
                width_px: 1,
                tag: "modern_graph_grid_v",
            });
        }
        for i in 1..4 {
            let y = graph_rect.y + (graph_rect.h * i) / 4;
            calls.push(TaskMgrDrawCall::DrawLine {
                x1: graph_rect.x,
                y1: y,
                x2: graph_rect.right(),
                y2: y,
                color_rgb: colors::MODERN_CPU_GRID,
                width_px: 1,
                tag: "modern_graph_grid_h",
            });
        }

        let active_hist: &[u8] = match self.selected_modern_resource {
            ModernPerfResource::Cpu => &self.perf.cpu_history,
            ModernPerfResource::Memory => &self.perf.mem_history,
            ModernPerfResource::Disk0 => &self.perf.disk_history,
            ModernPerfResource::Ethernet => &self.network_adapter.history_total,
        };
        calls.push(TaskMgrDrawCall::DrawPolyline {
            points: sample_polyline_points(graph_rect, active_hist, 4),
            color_rgb: self.selected_modern_resource.stroke_color(),
            width_px: 2,
            fill_color_rgb: Some((
                self.selected_modern_resource.fill_color(),
                colors::MODERN_CPU_FILL_ALPHA,
            )),
            baseline_y: graph_rect.bottom(),
            tag: "modern_perf_series",
        });

        // Live readouts beneath the graph: Utilization, Speed, Processes, Threads, Handles, Up time.
        let readouts_y = graph_rect.bottom() + 14;
        let metrics = [
            ("Utilization", format!("{}%", self.perf.cpu_usage_pct)),
            (
                "Speed",
                format!("{:.2} GHz", (self.perf.cpu_speed_mhz as f64) / 1000.0),
            ),
            ("Processes", format!("{}", self.processes.len())),
            ("Threads", format!("{}", self.perf.total_threads)),
            ("Handles", format!("{}", self.perf.total_handles)),
            ("Up time", self.perf.format_uptime()),
        ];
        for (idx, (label, value)) in metrics.iter().enumerate() {
            let col = (idx % 3) as i32;
            let row = (idx / 3) as i32;
            let mx = main_rect.x + 12 + col * 116;
            let my = readouts_y + row * 42;
            calls.push(TaskMgrDrawCall::DrawText {
                rect: Rect::new(mx, my, 110, 14),
                text: (*label).to_string(),
                color_rgb: colors::TEXT_MUTED,
                font_name,
                font_px: 11,
                bold: false,
                align: TextAlign::Left,
            });
            calls.push(TaskMgrDrawCall::DrawText {
                rect: Rect::new(mx, my + 14, 110, 22),
                text: value.clone(),
                color_rgb: colors::TEXT_BLACK,
                font_name,
                font_px: 16,
                bold: false,
                align: TextAlign::Left,
            });
        }
    }

    fn emit_networking_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let graph_h = ((area.h - 110).max(80)).min(180);
        let frame_rect = Rect::new(area.x + 8, area.y + 8, area.w - 16, graph_h);
        calls.push(TaskMgrDrawCall::DrawGroupBox {
            rect: frame_rect,
            title: self.network_adapter.display_name(self.edition).to_string(),
            classic_daves_frame: true,
        });

        let inner = Rect::new(
            frame_rect.x + 8,
            frame_rect.y + 18,
            frame_rect.w - 16,
            (frame_rect.h - 26).max(32),
        );
        self.emit_classic_graph(
            calls,
            inner,
            &self.network_adapter.history_total,
            colors::CLASSIC_NET_TOTAL,
            if self.network_adapter.show_bytes_sent {
                Some((&self.network_adapter.history_sent, colors::CLASSIC_NET_SENT))
            } else {
                None
            },
            "net_total_line",
        );
        if self.network_adapter.show_bytes_recv {
            calls.push(TaskMgrDrawCall::DrawPolyline {
                points: sample_polyline_points(
                    inner,
                    &self.network_adapter.history_recv,
                    GRAPH_SCROLL_STEP,
                ),
                color_rgb: colors::CLASSIC_NET_RECV,
                width_px: 1,
                fill_color_rgb: None,
                baseline_y: inner.bottom(),
                tag: "net_recv_line",
            });
        }

        // Single real adapter listview (`g_aNetDefaultCols` in `main.cpp` line 363).
        let list_y = frame_rect.bottom() + 10;
        let list_rect = Rect::new(area.x + 8, list_y, area.w - 16, (area.bottom() - list_y - 8).max(48));
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 20),
            columns: vec![
                ("Adapter Name".to_string(), 140, TextAlign::Left),
                ("Network Utilization".to_string(), 110, TextAlign::Right),
                ("Link Speed".to_string(), 120, TextAlign::Right),
                ("State".to_string(), 96, TextAlign::Right),
            ],
            sort_col: None,
            sort_asc: true,
        });
        calls.push(TaskMgrDrawCall::DrawListViewRow {
            rect: Rect::new(list_rect.x, list_rect.y + 20, list_rect.w, 20),
            cells: vec![
                ListViewCell {
                    text: self.network_adapter.display_name(self.edition).to_string(),
                    align: TextAlign::Left,
                    bg_override_rgb: None,
                },
                ListViewCell {
                    text: format!("{} %", self.network_adapter.utilization_percent),
                    align: TextAlign::Right,
                    bg_override_rgb: None,
                },
                ListViewCell {
                    text: self.network_adapter.link_speed_label.clone(),
                    align: TextAlign::Right,
                    bg_override_rgb: None,
                },
                ListViewCell {
                    text: self.network_adapter.state.clone(),
                    align: TextAlign::Right,
                    bg_override_rgb: None,
                },
            ],
            selected: true,
            row_index: 0,
        });
    }

    fn emit_users_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let list_rect = Rect::new(area.x + 8, area.y + 8, area.w - 16, (area.h - 44).max(40));
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 20),
            columns: vec![
                ("User".to_string(), 120, TextAlign::Left),
                ("ID".to_string(), 44, TextAlign::Right),
                ("Status".to_string(), 90, TextAlign::Left),
                ("Client Name".to_string(), 100, TextAlign::Left),
                ("Session".to_string(), 90, TextAlign::Left),
            ],
            sort_col: None,
            sort_asc: true,
        });
        for (idx, u) in self.users.iter().enumerate() {
            let ry = list_rect.y + 20 + (idx as i32) * 20;
            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, 20),
                cells: vec![
                    ListViewCell {
                        text: u.user_name.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: format!("{}", u.session_id),
                        align: TextAlign::Right,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: u.status.label().to_string(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: u.client_name.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: u.session_name.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                ],
                selected: idx == 0,
                row_index: idx,
            });
        }
        let by = area.bottom() - 26;
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 280, by, 80, 22),
            label: "Disconnect".to_string(),
            enabled: !self.users.is_empty(),
            default_btn: false,
        });
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 194, by, 76, 22),
            label: "Logoff".to_string(),
            enabled: !self.users.is_empty(),
            default_btn: false,
        });
        calls.push(TaskMgrDrawCall::DrawButton {
            rect: Rect::new(area.right() - 112, by, 104, 22),
            label: "Send Message...".to_string(),
            enabled: !self.users.is_empty(),
            default_btn: true,
        });
    }

    fn emit_services_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let list_rect = Rect::new(area.x + 8, area.y + 8, area.w - 16, (area.h - 20).max(40));
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 20),
            columns: vec![
                ("Name".to_string(), 96, TextAlign::Left),
                ("PID".to_string(), 52, TextAlign::Right),
                ("Description".to_string(), 160, TextAlign::Left),
                ("Status".to_string(), 76, TextAlign::Left),
                ("Group".to_string(), 120, TextAlign::Left),
            ],
            sort_col: None,
            sort_asc: true,
        });
        for (idx, svc) in self.services.iter().enumerate() {
            let ry = list_rect.y + 20 + (idx as i32) * 20;
            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, 20),
                cells: vec![
                    ListViewCell {
                        text: svc.name.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: svc.pid.map(|p| format!("{}", p)).unwrap_or_default(),
                        align: TextAlign::Right,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: svc.description.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: svc.status.label().to_string(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: svc.group.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                ],
                selected: idx == 0,
                row_index: idx,
            });
        }
    }

    fn emit_startup_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let list_rect = Rect::new(area.x + 8, area.y + 8, area.w - 16, (area.h - 20).max(40));
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 22),
            columns: vec![
                ("Name".to_string(), 180, TextAlign::Left),
                ("Publisher".to_string(), 140, TextAlign::Left),
                ("Status".to_string(), 80, TextAlign::Left),
                ("Startup impact".to_string(), 100, TextAlign::Left),
            ],
            sort_col: None,
            sort_asc: true,
        });
        for (idx, item) in self.startup_items.iter().enumerate() {
            let ry = list_rect.y + 22 + (idx as i32) * 22;
            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, 22),
                cells: vec![
                    ListViewCell {
                        text: item.name.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: item.publisher.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: if item.enabled { "Enabled" } else { "Disabled" }.to_string(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: item.impact.label().to_string(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                ],
                selected: idx == 0,
                row_index: idx,
            });
        }
    }

    fn emit_app_history_page(&self, calls: &mut Vec<TaskMgrDrawCall>, area: Rect) {
        let list_rect = Rect::new(area.x + 8, area.y + 8, area.w - 16, (area.h - 20).max(40));
        calls.push(TaskMgrDrawCall::DrawListViewHeader {
            rect: Rect::new(list_rect.x, list_rect.y, list_rect.w, 22),
            columns: vec![
                ("Name".to_string(), 180, TextAlign::Left),
                ("CPU time".to_string(), 90, TextAlign::Right),
                ("Network".to_string(), 90, TextAlign::Right),
                ("Metered network".to_string(), 110, TextAlign::Right),
            ],
            sort_col: None,
            sort_asc: true,
        });
        for (idx, item) in self.app_history.iter().enumerate() {
            let ry = list_rect.y + 22 + (idx as i32) * 22;
            calls.push(TaskMgrDrawCall::DrawListViewRow {
                rect: Rect::new(list_rect.x, ry, list_rect.w, 22),
                cells: vec![
                    ListViewCell {
                        text: item.name.clone(),
                        align: TextAlign::Left,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: format!("0:00:{:02}", item.cpu_time_secs % 60),
                        align: TextAlign::Right,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: format!("{} MB", item.network_mb),
                        align: TextAlign::Right,
                        bg_override_rgb: None,
                    },
                    ListViewCell {
                        text: format!("{} MB", item.metered_network_mb),
                        align: TextAlign::Right,
                        bg_override_rgb: None,
                    },
                ],
                selected: idx == 0,
                row_index: idx,
            });
        }
    }
}

fn push_ring_u8(buf: &mut Vec<u8>, sample: u8) {
    buf.insert(0, sample);
    if buf.len() > HIST_SIZE {
        buf.truncate(HIST_SIZE);
    }
}

fn sample_polyline_points(rect: Rect, history: &[u8], step_px: i32) -> Vec<(i32, i32)> {
    let step = step_px.max(1);
    let graph_h = (rect.h - 1).max(1);
    let mut pts = Vec::new();
    for (i, &val) in history.iter().enumerate() {
        let dx = (i as i32) * step;
        if dx >= rect.w {
            break;
        }
        let x = rect.right() - dx;
        let y = rect.bottom() - ((val.min(100) as i32) * graph_h) / 100;
        pts.push((x, y));
    }
    pts
}

fn cmp_ascii_nocase(a: &str, b: &str) -> Ordering {
    let mut ia = a.bytes().map(|c| c.to_ascii_lowercase());
    let mut ib = b.bytes().map(|c| c.to_ascii_lowercase());
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) => {
                let o = ca.cmp(&cb);
                if o != Ordering::Equal {
                    return o;
                }
            }
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return Ordering::Equal,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_tabs_per_edition() {
        assert_eq!(
            TaskMgrEdition::WinNt4.tabs(),
            &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Performance
            ]
        );
        assert_eq!(
            TaskMgrEdition::Win2000.tabs(),
            &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Performance
            ]
        );
        assert_eq!(
            TaskMgrEdition::WinXp.tabs(),
            &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Performance,
                TaskMgrTab::Networking,
                TaskMgrTab::Users
            ]
        );
        assert_eq!(
            TaskMgrEdition::Win7.tabs(),
            &[
                TaskMgrTab::Applications,
                TaskMgrTab::Processes,
                TaskMgrTab::Services,
                TaskMgrTab::Performance,
                TaskMgrTab::Networking,
                TaskMgrTab::Users
            ]
        );
        let modern_expected = &[
            TaskMgrTab::Processes,
            TaskMgrTab::Performance,
            TaskMgrTab::AppHistory,
            TaskMgrTab::Startup,
            TaskMgrTab::Users,
            TaskMgrTab::Details,
            TaskMgrTab::Services,
        ];
        assert_eq!(TaskMgrEdition::Win10.tabs(), modern_expected);
        assert_eq!(TaskMgrEdition::Win11.tabs(), modern_expected);
    }

    #[test]
    fn classic_performance_graph_scroll_led_and_stat_boxes() {
        let mut tm = TaskMgrParityEngine::new(TaskMgrEdition::WinXp);
        tm.select_tab(TaskMgrTab::Performance).unwrap();
        tm.show_kernel_times = true;

        assert_eq!(tm.perf.scroll_offset, 0);
        tm.push_perf_sample(45, 15, 52, 3, 10, 20);
        assert_eq!(tm.perf.scroll_offset, 2);
        for _ in 0..5 {
            tm.push_perf_sample(50, 12, 55, 2, 5, 5);
        }
        // 6 samples * 2px = 12px -> wraps mod 12 back to 0.
        assert_eq!(tm.perf.scroll_offset, 0);

        let calls = tm.emit_draw_calls(640, 480);

        // Verify #000000 graph background, #008040 12px grid, #00FF00 CPU line, #FF0000 kernel overlay.
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::FillRect {
                color_rgb: colors::CLASSIC_GRAPH_BG,
                tag: "classic_graph_bg",
                ..
            }
        )));
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::DrawLine {
                color_rgb: colors::CLASSIC_GRAPH_GRID,
                tag: "graph_grid_v",
                ..
            }
        )));
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::DrawPolyline {
                color_rgb: colors::CLASSIC_CPU_LINE,
                tag: "cpu_history_graph",
                ..
            }
        )));
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::DrawPolyline {
                color_rgb: colors::CLASSIC_KERNEL_LINE,
                tag: "kernel_times_line",
                ..
            }
        )));

        // Verify LED vertical bar meters with bright #00FF00 active / #004000 inactive LED pairs.
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::DrawLedMeter {
                lit_color: colors::CLASSIC_LED_LIT,
                unlit_color: colors::CLASSIC_LED_UNLIT,
                kernel_color: colors::CLASSIC_LED_KERNEL,
                lit_segments,
                kernel_segments,
                ..
            } if *lit_segments > 0 && *kernel_segments > 0
        )));

        // Verify exact 4 NT 5.1 stat groupboxes.
        for expected_box in [
            "Totals",
            "Physical Memory (K)",
            "Commit Charge (K)",
            "Kernel Memory (K)",
        ] {
            assert!(calls.iter().any(|c| matches!(
                c,
                TaskMgrDrawCall::DrawGroupBox { title, .. } if title == expected_box
            )));
        }
    }

    #[test]
    fn modern_win10_win11_performance_and_fewer_details() {
        let mut tm = TaskMgrParityEngine::new(TaskMgrEdition::Win11);
        tm.select_tab(TaskMgrTab::Performance).unwrap();
        let calls = tm.emit_draw_calls(800, 600);

        // White #FFFFFF graph card with #117DBB line + translucent fill.
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::FillRect {
                color_rgb: colors::MODERN_CARD_BG,
                tag: "modern_graph_canvas",
                ..
            }
        )));
        assert!(calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::DrawPolyline {
                color_rgb: colors::MODERN_CPU_STROKE,
                fill_color_rgb: Some((colors::MODERN_CPU_FILL, _)),
                tag: "modern_perf_series",
                ..
            }
        )));

        // All 4 sidebar mini-sparklines present.
        for res in ["CPU", "Memory", "Disk 0 (C:)", "Ethernet"] {
            assert!(calls.iter().any(|c| matches!(
                c,
                TaskMgrDrawCall::DrawSidebarSparkline { title, .. } if title == res
            )));
        }

        // Fewer details toggle hides tabs and shows "More details" button.
        tm.toggle_more_details();
        assert!(!tm.more_details);
        let compact_calls = tm.emit_draw_calls(480, 360);
        assert!(!compact_calls
            .iter()
            .any(|c| matches!(c, TaskMgrDrawCall::DrawTabStrip { .. })));
        assert!(compact_calls.iter().any(|c| matches!(
            c,
            TaskMgrDrawCall::DrawButton { label, .. } if label == "More details"
        )));
    }

    #[test]
    fn processes_sort_kill_tree_priority_affinity_and_heatmap() {
        let mut tm = TaskMgrParityEngine::new(TaskMgrEdition::Win10);
        // Click CPU header: numeric column sorts descending first, then ascending on second click.
        tm.click_process_column(ProcessColumn::Cpu);
        assert!(!tm.sort_ascending);
        assert_eq!(tm.processes[0].pid, 0); // System Idle Process at 94%
        tm.click_process_column(ProcessColumn::Cpu);
        assert!(tm.sort_ascending);
        assert_eq!(tm.processes.last().unwrap().pid, 0);

        // Heat-map thresholds.
        assert_eq!(TaskMgrParityEngine::modern_heatmap_color(2), colors::HEATMAP_NONE);
        assert_eq!(TaskMgrParityEngine::modern_heatmap_color(12), colors::HEATMAP_LOW);
        assert_eq!(TaskMgrParityEngine::modern_heatmap_color(40), colors::HEATMAP_MEDIUM);
        assert_eq!(TaskMgrParityEngine::modern_heatmap_color(75), colors::HEATMAP_HIGH);

        // Priority & affinity updates.
        tm.set_process_priority(1480, ProcessPriority::AboveNormal)
            .unwrap();
        assert_eq!(
            tm.processes.iter().find(|p| p.pid == 1480).unwrap().priority,
            ProcessPriority::AboveNormal
        );
        tm.set_process_affinity(1480, 0b0101).unwrap();
        assert_eq!(
            tm.processes
                .iter()
                .find(|p| p.pid == 1480)
                .unwrap()
                .affinity_mask,
            0b0101
        );
        assert_eq!(
            tm.set_process_affinity(1480, 0),
            Err(TaskMgrError::InvalidAffinityMask)
        );

        // Critical system process cannot be terminated.
        assert_eq!(tm.end_process(4), Err(TaskMgrError::CriticalSystemProcess));

        // Filter by current user.
        tm.show_all_users = false;
        assert!(tm.visible_processes().iter().all(|p| p.user_name == "vida"));

        // End Process Tree on explorer.exe (1024) terminates explorer (1024) + notepad (1480) + taskmgr (1620).
        let killed = tm.end_process_tree(1024).unwrap();
        assert!(killed.contains(&1024));
        assert!(killed.contains(&1480));
        assert!(killed.contains(&1620));
        assert!(!tm.processes.iter().any(|p| p.pid == 1480));
    }

    #[test]
    fn networking_tab_has_only_one_real_vibedos_adapter() {
        let mut tm = TaskMgrParityEngine::new(TaskMgrEdition::WinXp);
        tm.select_tab(TaskMgrTab::Networking).unwrap();
        let calls = tm.emit_draw_calls(640, 480);

        let rows: Vec<_> = calls
            .iter()
            .filter(|c| matches!(c, TaskMgrDrawCall::DrawListViewRow { .. }))
            .collect();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            tm.network_adapter.adapter_description,
            "vibeDOS Virtual Ethernet Adapter"
        );
        assert_eq!(tm.network_adapter.state, "Operational");
    }

    #[test]
    fn status_bar_differs_between_xp_and_win7() {
        let xp = TaskMgrParityEngine::new(TaskMgrEdition::WinXp);
        let xp_panes = xp.status_bar_panes();
        assert_eq!(xp_panes.len(), 3);
        assert!(xp_panes[2].1.starts_with("Commit Charge:"));

        let win7 = TaskMgrParityEngine::new(TaskMgrEdition::Win7);
        let w7_panes = win7.status_bar_panes();
        assert_eq!(w7_panes.len(), 3);
        assert!(w7_panes[2].1.starts_with("Physical Memory:"));

        let win10 = TaskMgrParityEngine::new(TaskMgrEdition::Win10);
        assert!(win10.status_bar_panes().is_empty());
    }

    #[test]
    fn command_dispatch_updates_state() {
        let mut tm = TaskMgrParityEngine::new(TaskMgrEdition::WinXp);
        assert_eq!(
            tm.dispatch_command(cmd_id::IDM_KERNELTIMES),
            CommandResult::Handled
        );
        assert!(tm.show_kernel_times);
        assert_eq!(tm.dispatch_command(cmd_id::IDM_HIGH), CommandResult::Handled);
        assert_eq!(tm.update_speed, UpdateSpeed::High);
        assert_eq!(tm.update_speed.interval_ms(), 500);
        assert_eq!(
            tm.dispatch_command(cmd_id::IDC_NEXTTAB),
            CommandResult::Handled
        );
        assert_eq!(tm.active_tab, TaskMgrTab::Processes);
    }
}
