//! All-era Windows Task Manager state machine, layout engine, interaction handler,
//! and software RGBA32 renderer spanning Windows 3.1 through Windows 11.
//!
//! Eras covered:
//! 1. [`TaskMgrEra::Win31`]: `TASKMAN.EXE` Task List (single listbox + 6 classic flat buttons)
//! 2. [`TaskMgrEra::Win9xMe`]: `Close Program` Ctrl+Alt+Del dialog (beveled 3D gray)
//! 3. [`TaskMgrEra::WinNt4_2k`]: NT 4.0 / 2000 Task Manager (3 tabs: Applications, Processes, Performance)
//! 4. [`TaskMgrEra::WinXpLuna`]: XP Luna Task Manager (5 tabs, orange active tab accent, rounded Luna buttons)
//! 5. [`TaskMgrEra::WinVista7Aero`]: Vista / 7 Aero Task Manager (6 tabs, UAC shield button, Resource Monitor)
//! 6. [`TaskMgrEra::Win81_10Fluent`]: Win 8.1 / 10 Task Manager (7 tabs, yellow/orange heatmaps, sparkline sidebar, Fewer/More details)
//! 7. [`TaskMgrEra::Win11WinUi3`]: Win 11 WinUI 3 Task Manager (Mica left nav rail, pill search bar, command bar, Efficiency mode leaf badge)

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// All 7 distinct Windows Task Manager UI eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskMgrEra {
    /// Windows 3.1 `TASKMAN.EXE` Task List.
    Win31,
    /// Windows 95 / 98 / Me `Close Program` (`Ctrl+Alt+Del`) dialog.
    Win9xMe,
    /// Windows NT 4.0 / 2000 Task Manager (3 tabs only).
    WinNt4_2k,
    /// Windows XP Luna Task Manager (5 tabs, orange active tab bar).
    WinXpLuna,
    /// Windows Vista / 7 Aero Task Manager (6 tabs, Services, UAC shield, Resource Monitor).
    WinVista7Aero,
    /// Windows 8.1 / 10 Task Manager (7 tabs, utilization heatmap, sparkline sidebar, Fewer/More details).
    Win81_10Fluent,
    /// Windows 11 WinUI 3 Task Manager (Mica left nav rail, search pill, command bar, Efficiency mode).
    Win11WinUi3,
}

impl TaskMgrEra {
    pub const ALL: [TaskMgrEra; 7] = [
        Self::Win31,
        Self::Win9xMe,
        Self::WinNt4_2k,
        Self::WinXpLuna,
        Self::WinVista7Aero,
        Self::Win81_10Fluent,
        Self::Win11WinUi3,
    ];

    pub const fn window_title(self) -> &'static str {
        match self {
            Self::Win31 => "Task List",
            Self::Win9xMe => "Close Program",
            Self::WinNt4_2k | Self::WinXpLuna | Self::WinVista7Aero => "Windows Task Manager",
            Self::Win81_10Fluent | Self::Win11WinUi3 => "Task Manager",
        }
    }

    pub const fn tabs(self) -> &'static [EraTab] {
        match self {
            Self::Win31 | Self::Win9xMe => &[],
            Self::WinNt4_2k => &[EraTab::Applications, EraTab::Processes, EraTab::Performance],
            Self::WinXpLuna => &[
                EraTab::Applications,
                EraTab::Processes,
                EraTab::Performance,
                EraTab::Networking,
                EraTab::Users,
            ],
            Self::WinVista7Aero => &[
                EraTab::Applications,
                EraTab::Processes,
                EraTab::Services,
                EraTab::Performance,
                EraTab::Networking,
                EraTab::Users,
            ],
            Self::Win81_10Fluent | Self::Win11WinUi3 => &[
                EraTab::Processes,
                EraTab::Performance,
                EraTab::AppHistory,
                EraTab::Startup,
                EraTab::Users,
                EraTab::Details,
                EraTab::Services,
            ],
        }
    }

    pub const fn has_tabs(self) -> bool {
        !matches!(self, Self::Win31 | Self::Win9xMe | Self::Win11WinUi3)
    }

    pub const fn has_left_nav_rail(self) -> bool {
        matches!(self, Self::Win11WinUi3)
    }

    pub const fn has_menubar(self) -> bool {
        matches!(
            self,
            Self::WinNt4_2k | Self::WinXpLuna | Self::WinVista7Aero | Self::Win81_10Fluent
        )
    }

    pub const fn has_status_bar(self) -> bool {
        matches!(
            self,
            Self::WinNt4_2k | Self::WinXpLuna | Self::WinVista7Aero
        )
    }

    pub const fn default_tab(self) -> EraTab {
        match self {
            Self::Win31 | Self::Win9xMe => EraTab::Applications,
            Self::WinNt4_2k | Self::WinXpLuna | Self::WinVista7Aero => EraTab::Applications,
            Self::Win81_10Fluent | Self::Win11WinUi3 => EraTab::Processes,
        }
    }
}

/// Tab or navigation page across all Task Manager eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EraTab {
    Applications,
    Processes,
    Performance,
    Networking,
    Users,
    Services,
    AppHistory,
    Startup,
    Details,
}

impl EraTab {
    pub const fn label(self, era: TaskMgrEra) -> &'static str {
        match self {
            Self::Applications => "Applications",
            Self::Processes => "Processes",
            Self::Performance => "Performance",
            Self::Networking => "Networking",
            Self::Users => "Users",
            Self::Services => "Services",
            Self::AppHistory => "App history",
            Self::Startup => match era {
                TaskMgrEra::Win11WinUi3 => "Startup apps",
                _ => "Startup",
            },
            Self::Details => "Details",
        }
    }

    pub const fn nav_glyph(self) -> &'static str {
        match self {
            Self::Processes => "[P]",
            Self::Performance => "[~]",
            Self::AppHistory => "[H]",
            Self::Startup => "[S]",
            Self::Users => "[U]",
            Self::Details => "[D]",
            Self::Services => "[*]",
            Self::Applications => "[A]",
            Self::Networking => "[N]",
        }
    }
}

/// Performance sidebar resource selector for Win 8.1/10 and Win 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PerfResource {
    Cpu,
    Memory,
    Disk,
    Ethernet,
    Gpu,
}

impl PerfResource {
    pub const ALL: [PerfResource; 5] = [
        Self::Cpu,
        Self::Memory,
        Self::Disk,
        Self::Ethernet,
        Self::Gpu,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Cpu => "CPU",
            Self::Memory => "Memory",
            Self::Disk => "Disk 0 (C:)",
            Self::Ethernet => "Ethernet",
            Self::Gpu => "GPU 0",
        }
    }
}

/// Logical button identifiers across all 7 Task Manager eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EraButtonId {
    SwitchTo,
    EndTask,
    EndProcess,
    NewTask,
    Cancel,
    Cascade,
    Tile,
    ArrangeIcons,
    ShutDown,
    ShowAllUsers,
    ResourceMonitor,
    ServicesMsc,
    FewerMoreDetails,
    EfficiencyMode,
    Hamburger,
}

/// Sortable column identifier for all Task Manager table views.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EraSortColumn {
    Name,
    Pid,
    User,
    Cpu,
    Memory,
    Disk,
    Network,
    Status,
    Description,
    Publisher,
    Impact,
}

impl EraSortColumn {
    /// Returns `true` when the first click on this column sorts descending (highest values first).
    pub const fn default_descending(self) -> bool {
        matches!(
            self,
            Self::Cpu | Self::Memory | Self::Disk | Self::Network | Self::Pid
        )
    }
}

/// Hit-testable column header cell with exact alignment metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EraColumnHit {
    pub column: EraSortColumn,
    pub label: &'static str,
    pub rect: EraRect,
    pub right_align: bool,
}

/// Action emitted by [`EraTaskMgrState::handle_click`] or [`EraTaskMgrState::handle_key`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EraTaskMgrAction {
    None,
    SwitchTo(u32),
    EndTask(u32),
    EndProcess(u32),
    NewTask,
    ShutDown,
    Cancel,
    Cascade,
    Tile,
    ArrangeIcons,
    ResourceMonitor,
    OpenServices,
    ToggleShowAllUsers(bool),
    ToggleEfficiencyMode(u32, bool),
    SwitchTab(EraTab),
    SelectPerfResource(PerfResource),
    ToggleFewerDetails(bool),
    ToggleNavRail(bool),
    SearchChanged(String),
    SortColumn(EraSortColumn, bool),
}

/// Axis-aligned rectangle in logical client pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct EraRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl EraRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

/// Process / application row shown across all eras.
#[derive(Debug, Clone, PartialEq)]
pub struct EraProcessEntry {
    pub pid: u32,
    pub name: String,
    pub publisher: String,
    pub user: String,
    pub cpu_pct: u8,
    pub mem_mb: u32,
    pub disk_mb_s: f32,
    pub net_mbps: f32,
    pub status: String,
    pub is_app: bool,
    pub window_title: String,
    pub efficiency_mode: bool,
}

/// Service entry for Vista/7/8.1/10/11 Services tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EraServiceEntry {
    pub name: String,
    pub pid: Option<u32>,
    pub description: String,
    pub status: String,
}

/// Startup app entry for Win 8.1/10/11 Startup tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EraStartupEntry {
    pub name: String,
    pub publisher: String,
    pub enabled: bool,
    pub impact: String,
}

/// Hit-testable tab or nav-rail entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EraTabHit {
    pub tab: EraTab,
    pub rect: EraRect,
}

/// Hit-testable button entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EraButtonHit {
    pub id: EraButtonId,
    pub label: &'static str,
    pub rect: EraRect,
    pub uac_shield: bool,
    pub leaf_icon: bool,
}

/// Complete computed geometry for a single frame of [`EraTaskMgrState`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EraTaskMgrLayout {
    pub width: i32,
    pub height: i32,
    pub menubar_rect: Option<EraRect>,
    pub nav_rail_rect: Option<EraRect>,
    pub hamburger_rect: Option<EraRect>,
    pub search_bar_rect: Option<EraRect>,
    pub command_bar_rect: Option<EraRect>,
    pub tabs: Vec<EraTabHit>,
    pub perf_sidebar_items: Vec<(PerfResource, EraRect)>,
    pub content_rect: EraRect,
    pub list_header_rect: Option<EraRect>,
    pub header_columns: Vec<EraColumnHit>,
    pub row_rects: Vec<(usize, EraRect)>,
    pub buttons: Vec<EraButtonHit>,
    pub status_bar_rect: Option<EraRect>,
}

/// Complete interactive state for the all-era Task Manager.
#[derive(Debug, Clone)]
pub struct EraTaskMgrState {
    pub era: TaskMgrEra,
    pub active_tab: EraTab,
    pub selected_row: Option<usize>,
    pub fewer_details: bool,
    pub show_all_users: bool,
    pub nav_expanded: bool,
    pub search_query: String,
    pub search_focused: bool,
    pub selected_perf: PerfResource,
    pub sort_column: Option<EraSortColumn>,
    pub sort_descending: bool,
    pub column_widths: Vec<(EraSortColumn, i32)>,
    pub resizing_column: Option<(EraSortColumn, i32, i32)>,
    pub hovered_tab: Option<EraTab>,
    pub hovered_button: Option<EraButtonId>,
    pub hovered_column: Option<EraSortColumn>,
    pub hovered_row: Option<usize>,
    pub hovered_perf: Option<PerfResource>,
    pub processes: Vec<EraProcessEntry>,
    pub services: Vec<EraServiceEntry>,
    pub startup_apps: Vec<EraStartupEntry>,
    pub cpu_history: Vec<u8>,
    pub mem_history: Vec<u8>,
    pub disk_history: Vec<u8>,
    pub net_history: Vec<u8>,
    pub gpu_history: Vec<u8>,
    pub last_action: EraTaskMgrAction,
}

impl EraTaskMgrState {
    /// Creates an empty state configured for `era`.
    pub fn new(era: TaskMgrEra) -> Self {
        Self {
            era,
            active_tab: era.default_tab(),
            selected_row: None,
            fewer_details: false,
            show_all_users: false,
            nav_expanded: true,
            search_query: String::new(),
            search_focused: false,
            selected_perf: PerfResource::Cpu,
            sort_column: None,
            sort_descending: false,
            column_widths: Vec::new(),
            resizing_column: None,
            hovered_tab: None,
            hovered_button: None,
            hovered_column: None,
            hovered_row: None,
            hovered_perf: None,
            processes: Vec::new(),
            services: Vec::new(),
            startup_apps: Vec::new(),
            cpu_history: vec![14, 18, 22, 19, 25, 31, 28, 24, 20, 26, 29, 23],
            mem_history: vec![42, 42, 43, 44, 44, 45, 45, 46, 45, 45, 46, 46],
            disk_history: vec![2, 5, 12, 8, 3, 1, 4, 9, 6, 2, 3, 4],
            net_history: vec![1, 3, 6, 4, 2, 8, 11, 5, 3, 2, 4, 3],
            gpu_history: vec![8, 10, 12, 15, 11, 9, 14, 18, 13, 10, 11, 12],
            last_action: EraTaskMgrAction::None,
        }
    }

    /// Creates a state pre-populated with realistic Windows apps, processes, services, and startup items.
    pub fn with_sample_data(era: TaskMgrEra) -> Self {
        let mut s = Self::new(era);
        s.processes = vec![
            EraProcessEntry {
                pid: 1204,
                name: "explorer.exe".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                cpu_pct: 3,
                mem_mb: 78,
                disk_mb_s: 0.2,
                net_mbps: 0.0,
                status: "Running".to_string(),
                is_app: true,
                window_title: "Windows Explorer".to_string(),
                efficiency_mode: false,
            },
            EraProcessEntry {
                pid: 2180,
                name: "notepad.exe".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                cpu_pct: 1,
                mem_mb: 14,
                disk_mb_s: 0.0,
                net_mbps: 0.0,
                status: "Running".to_string(),
                is_app: true,
                window_title: "Untitled - Notepad".to_string(),
                efficiency_mode: false,
            },
            EraProcessEntry {
                pid: 2440,
                name: "msedge.exe".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                cpu_pct: 28,
                mem_mb: 482,
                disk_mb_s: 4.5,
                net_mbps: 12.4,
                status: "Running".to_string(),
                is_app: true,
                window_title: "Microsoft Edge".to_string(),
                efficiency_mode: true,
            },
            EraProcessEntry {
                pid: 3112,
                name: "cmd.exe".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "vida".to_string(),
                cpu_pct: 0,
                mem_mb: 6,
                disk_mb_s: 0.0,
                net_mbps: 0.0,
                status: "Running".to_string(),
                is_app: true,
                window_title: "Command Prompt".to_string(),
                efficiency_mode: false,
            },
            EraProcessEntry {
                pid: 620,
                name: "svchost.exe".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "SYSTEM".to_string(),
                cpu_pct: 12,
                mem_mb: 64,
                disk_mb_s: 1.8,
                net_mbps: 0.6,
                status: "Running".to_string(),
                is_app: false,
                window_title: String::new(),
                efficiency_mode: false,
            },
            EraProcessEntry {
                pid: 4,
                name: "System".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                user: "SYSTEM".to_string(),
                cpu_pct: 4,
                mem_mb: 32,
                disk_mb_s: 2.1,
                net_mbps: 0.1,
                status: "Running".to_string(),
                is_app: false,
                window_title: String::new(),
                efficiency_mode: false,
            },
        ];
        s.services = vec![
            EraServiceEntry {
                name: "AudioSrv".to_string(),
                pid: Some(620),
                description: "Windows Audio".to_string(),
                status: "Running".to_string(),
            },
            EraServiceEntry {
                name: "Dhcp".to_string(),
                pid: Some(620),
                description: "DHCP Client".to_string(),
                status: "Running".to_string(),
            },
            EraServiceEntry {
                name: "Spooler".to_string(),
                pid: None,
                description: "Print Spooler".to_string(),
                status: "Stopped".to_string(),
            },
        ];
        s.startup_apps = vec![
            EraStartupEntry {
                name: "Windows Security notification icon".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: true,
                impact: "Low".to_string(),
            },
            EraStartupEntry {
                name: "Microsoft Edge".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                enabled: true,
                impact: "High".to_string(),
            },
        ];
        s.selected_row = Some(0);
        s
    }

    /// Switches era and coerces `active_tab` to a tab supported by that era.
    pub fn set_era(&mut self, era: TaskMgrEra) {
        self.era = era;
        let tabs = era.tabs();
        if tabs.is_empty() {
            self.active_tab = EraTab::Applications;
        } else if !tabs.contains(&self.active_tab) {
            self.active_tab = era.default_tab();
        }
        if era != TaskMgrEra::Win81_10Fluent {
            self.fewer_details = false;
        }
        self.selected_row = if self.visible_row_count() > 0 {
            Some(0)
        } else {
            None
        };
    }

    /// Advances live CPU, Memory, Disk, Network, and GPU telemetry histories by one tick
    /// (capped at 60 samples) and nudges per-process CPU usage for live graph animation.
    pub fn tick_telemetry(&mut self) {
        let phase = self.cpu_history.len()
            + self.cpu_history.last().copied().unwrap_or(0) as usize;
        for (i, p) in self.processes.iter_mut().enumerate() {
            if p.pid == 0 {
                continue;
            }
            let wave = (((phase + i * 3) % 5) as i16) - 2;
            p.cpu_pct = (p.cpu_pct as i16 + wave).clamp(0, 65) as u8;
        }
        let sum_cpu_pct = self
            .processes
            .iter()
            .map(|p| p.cpu_pct as u32)
            .sum::<u32>()
            .clamp(2, 99) as u8;
        let last_cpu = self.cpu_history.last().copied().unwrap_or(18);
        let next_cpu = if sum_cpu_pct == last_cpu {
            ((last_cpu as i16) + if phase % 2 == 0 { 3 } else { -2 }).clamp(3, 98) as u8
        } else {
            sum_cpu_pct
        };
        let last_mem = self.mem_history.last().copied().unwrap_or(44);
        let mem_delta: i16 = if phase % 3 == 0 { 2 } else { -1 };
        let next_mem = (last_mem as i16 + mem_delta).clamp(15, 95) as u8;
        let last_disk = self.disk_history.last().copied().unwrap_or(4);
        let next_disk = ((last_disk as i16) + ((phase % 5) as i16 - 2)).clamp(0, 95) as u8;
        let last_net = self.net_history.last().copied().unwrap_or(3);
        let next_net = ((last_net as i16) + ((phase % 3) as i16 - 1)).clamp(0, 95) as u8;
        let last_gpu = self.gpu_history.last().copied().unwrap_or(10);
        let next_gpu = ((last_gpu as i16) + ((phase % 5) as i16 - 2)).clamp(1, 95) as u8;

        for (hist, val) in [
            (&mut self.cpu_history, next_cpu),
            (&mut self.mem_history, next_mem),
            (&mut self.disk_history, next_disk),
            (&mut self.net_history, next_net),
            (&mut self.gpu_history, next_gpu),
        ] {
            if hist.len() >= 60 {
                hist.remove(0);
            }
            hist.push(val);
        }
    }

    /// Returns the display label for a process in the current era/tab.
    fn process_display_name<'a>(&self, p: &'a EraProcessEntry) -> &'a str {
        if matches!(self.era, TaskMgrEra::Win31 | TaskMgrEra::Win9xMe)
            || self.active_tab == EraTab::Applications
            || self.fewer_details
        {
            if p.window_title.is_empty() {
                p.name.as_str()
            } else {
                p.window_title.as_str()
            }
        } else {
            p.name.as_str()
        }
    }

    /// Returns indices into `self.processes` matching the current era, tab, user filter,
    /// search query, and active sort column.
    pub fn filtered_process_indices(&self) -> Vec<usize> {
        let q = self.search_query.trim().to_ascii_lowercase();
        let apps_only = matches!(self.era, TaskMgrEra::Win31 | TaskMgrEra::Win9xMe)
            || (self.era == TaskMgrEra::Win81_10Fluent && self.fewer_details)
            || self.active_tab == EraTab::Applications;

        let mut indices: Vec<usize> = self
            .processes
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                if apps_only && !p.is_app {
                    return false;
                }
                if self.era == TaskMgrEra::WinVista7Aero
                    && self.active_tab == EraTab::Processes
                    && !self.show_all_users
                    && p.user.eq_ignore_ascii_case("SYSTEM")
                {
                    return false;
                }
                if !q.is_empty() {
                    let pid_str = p.pid.to_string();
                    let matches_q = p.name.to_ascii_lowercase().contains(&q)
                        || p.publisher.to_ascii_lowercase().contains(&q)
                        || p.window_title.to_ascii_lowercase().contains(&q)
                        || pid_str.contains(&q);
                    if !matches_q {
                        return false;
                    }
                }
                true
            })
            .map(|(i, _)| i)
            .collect();

        if let Some(col) = self.sort_column {
            let desc = self.sort_descending;
            indices.sort_by(|&ai, &bi| {
                let a = &self.processes[ai];
                let b = &self.processes[bi];
                let ord = match col {
                    EraSortColumn::Name => self
                        .process_display_name(a)
                        .to_ascii_lowercase()
                        .cmp(&self.process_display_name(b).to_ascii_lowercase())
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Pid => a.pid.cmp(&b.pid),
                    EraSortColumn::User => a
                        .user
                        .to_ascii_lowercase()
                        .cmp(&b.user.to_ascii_lowercase())
                        .then_with(|| {
                            a.name
                                .to_ascii_lowercase()
                                .cmp(&b.name.to_ascii_lowercase())
                        }),
                    EraSortColumn::Cpu => a
                        .cpu_pct
                        .cmp(&b.cpu_pct)
                        .then_with(|| a.mem_mb.cmp(&b.mem_mb))
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Memory => a
                        .mem_mb
                        .cmp(&b.mem_mb)
                        .then_with(|| a.cpu_pct.cmp(&b.cpu_pct))
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Disk => a
                        .disk_mb_s
                        .total_cmp(&b.disk_mb_s)
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Network => a
                        .net_mbps
                        .total_cmp(&b.net_mbps)
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Status => a
                        .status
                        .to_ascii_lowercase()
                        .cmp(&b.status.to_ascii_lowercase())
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Publisher => a
                        .publisher
                        .to_ascii_lowercase()
                        .cmp(&b.publisher.to_ascii_lowercase())
                        .then_with(|| a.pid.cmp(&b.pid)),
                    EraSortColumn::Description | EraSortColumn::Impact => {
                        std::cmp::Ordering::Equal
                    }
                };
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            });
        }

        indices
    }

    fn filtered_service_indices(&self) -> Vec<usize> {
        let q = self.search_query.trim().to_ascii_lowercase();
        let mut indices: Vec<usize> = self
            .services
            .iter()
            .enumerate()
            .filter(|(_, s)| {
                if q.is_empty() {
                    return true;
                }
                s.name.to_ascii_lowercase().contains(&q)
                    || s.description.to_ascii_lowercase().contains(&q)
                    || s.status.to_ascii_lowercase().contains(&q)
                    || s.pid.map(|p| p.to_string().contains(&q)).unwrap_or(false)
            })
            .map(|(i, _)| i)
            .collect();

        if let Some(col) = self.sort_column {
            let desc = self.sort_descending;
            indices.sort_by(|&ai, &bi| {
                let a = &self.services[ai];
                let b = &self.services[bi];
                let ord = match col {
                    EraSortColumn::Name => a
                        .name
                        .to_ascii_lowercase()
                        .cmp(&b.name.to_ascii_lowercase()),
                    EraSortColumn::Pid => a.pid.unwrap_or(0).cmp(&b.pid.unwrap_or(0)),
                    EraSortColumn::Description => a
                        .description
                        .to_ascii_lowercase()
                        .cmp(&b.description.to_ascii_lowercase()),
                    EraSortColumn::Status => a
                        .status
                        .to_ascii_lowercase()
                        .cmp(&b.status.to_ascii_lowercase()),
                    _ => std::cmp::Ordering::Equal,
                };
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            });
        }

        indices
    }

    fn filtered_startup_indices(&self) -> Vec<usize> {
        let q = self.search_query.trim().to_ascii_lowercase();
        let mut indices: Vec<usize> = self
            .startup_apps
            .iter()
            .enumerate()
            .filter(|(_, app)| {
                if q.is_empty() {
                    return true;
                }
                app.name.to_ascii_lowercase().contains(&q)
                    || app.publisher.to_ascii_lowercase().contains(&q)
                    || app.impact.to_ascii_lowercase().contains(&q)
            })
            .map(|(i, _)| i)
            .collect();

        if let Some(col) = self.sort_column {
            let desc = self.sort_descending;
            indices.sort_by(|&ai, &bi| {
                let a = &self.startup_apps[ai];
                let b = &self.startup_apps[bi];
                let ord = match col {
                    EraSortColumn::Name => a
                        .name
                        .to_ascii_lowercase()
                        .cmp(&b.name.to_ascii_lowercase()),
                    EraSortColumn::Publisher => a
                        .publisher
                        .to_ascii_lowercase()
                        .cmp(&b.publisher.to_ascii_lowercase()),
                    EraSortColumn::Status => a.enabled.cmp(&b.enabled),
                    EraSortColumn::Impact => a
                        .impact
                        .to_ascii_lowercase()
                        .cmp(&b.impact.to_ascii_lowercase()),
                    _ => std::cmp::Ordering::Equal,
                };
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            });
        }

        indices
    }

    fn aggregated_users(&self) -> Vec<(String, usize, u8, u32, &'static str)> {
        let q = self.search_query.trim().to_ascii_lowercase();
        let mut users: Vec<(String, usize, u32, u32)> = Vec::new();
        for p in &self.processes {
            let uname = if p.user.is_empty() {
                "SYSTEM".to_string()
            } else {
                p.user.clone()
            };
            if let Some(entry) = users
                .iter_mut()
                .find(|(u, _, _, _)| u.eq_ignore_ascii_case(&uname))
            {
                entry.1 += 1;
                entry.2 += p.cpu_pct as u32;
                entry.3 += p.mem_mb;
            } else {
                users.push((uname, 1, p.cpu_pct as u32, p.mem_mb));
            }
        }
        let mut rows: Vec<(String, usize, u8, u32, &'static str)> = users
            .into_iter()
            .filter(|(u, _, _, _)| q.is_empty() || u.to_ascii_lowercase().contains(&q))
            .map(|(u, count, cpu, mem)| {
                let status = if u.eq_ignore_ascii_case("SYSTEM") {
                    "Service"
                } else {
                    "Active"
                };
                (u, count, cpu.min(100) as u8, mem, status)
            })
            .collect();

        if let Some(col) = self.sort_column {
            let desc = self.sort_descending;
            rows.sort_by(|a, b| {
                let ord = match col {
                    EraSortColumn::User | EraSortColumn::Name => {
                        a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase())
                    }
                    EraSortColumn::Status => a.4.cmp(b.4),
                    EraSortColumn::Cpu => a.2.cmp(&b.2),
                    EraSortColumn::Memory => a.3.cmp(&b.3),
                    _ => std::cmp::Ordering::Equal,
                };
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            });
        }

        rows
    }

    fn network_adapters(&self) -> Vec<(&'static str, u8, &'static str, &'static str)> {
        let util = self.net_history.last().copied().unwrap_or(0);
        let mut adapters = vec![
            ("Local Area Connection", util, "1 Gbps", "Operational"),
            ("Loopback Pseudo-Interface", 0, "10 Gbps", "Operational"),
        ];
        if let Some(col) = self.sort_column {
            let desc = self.sort_descending;
            adapters.sort_by(|a, b| {
                let ord = match col {
                    EraSortColumn::Name => a.0.cmp(b.0),
                    EraSortColumn::Network => a.1.cmp(&b.1),
                    EraSortColumn::Disk => a.2.cmp(b.2),
                    EraSortColumn::Status => a.3.cmp(b.3),
                    _ => std::cmp::Ordering::Equal,
                };
                if desc {
                    ord.reverse()
                } else {
                    ord
                }
            });
        }
        adapters
    }

    /// Sets an explicit width override for `column` (clamped to `[36, 480]`).
    pub fn resize_column(&mut self, column: EraSortColumn, width: i32) -> i32 {
        let clamped = width.clamp(36, 480);
        if let Some(entry) = self.column_widths.iter_mut().find(|(c, _)| *c == column) {
            entry.1 = clamped;
        } else {
            self.column_widths.push((column, clamped));
        }
        clamped
    }

    /// Returns the explicit width override for `column`, if any.
    pub fn column_width_override(&self, column: EraSortColumn) -> Option<i32> {
        self.column_widths
            .iter()
            .find(|(c, _)| *c == column)
            .map(|(_, w)| *w)
    }

    /// Updates hover states and active column-divider drag resizing on mouse move.
    pub fn handle_mouse_move(&mut self, x: i32, y: i32, width: i32, height: i32) -> bool {
        if let Some((col, start_x, orig_w)) = self.resizing_column {
            let next_w = (orig_w + (x - start_x)).clamp(36, 480);
            self.resize_column(col, next_w);
            return true;
        }
        let layout = compute_era_taskmgr_layout(self, width, height);
        let next_tab = layout
            .tabs
            .iter()
            .find(|t| t.rect.contains(x, y))
            .map(|t| t.tab);
        let next_btn = layout
            .buttons
            .iter()
            .find(|b| b.rect.contains(x, y))
            .map(|b| b.id);
        let next_col = layout
            .header_columns
            .iter()
            .find(|c| c.rect.contains(x, y))
            .map(|c| c.column);
        let next_row = layout
            .row_rects
            .iter()
            .find(|(_, r)| r.contains(x, y))
            .map(|&(idx, _)| idx);
        let next_perf = layout
            .perf_sidebar_items
            .iter()
            .find(|(_, r)| r.contains(x, y))
            .map(|&(res, _)| res);
        let changed = self.hovered_tab != next_tab
            || self.hovered_button != next_btn
            || self.hovered_column != next_col
            || self.hovered_row != next_row
            || self.hovered_perf != next_perf;
        self.hovered_tab = next_tab;
        self.hovered_button = next_btn;
        self.hovered_column = next_col;
        self.hovered_row = next_row;
        self.hovered_perf = next_perf;
        changed
    }

    /// Finishes any active column-divider drag operation.
    pub fn handle_mouse_up(&mut self) {
        self.resizing_column = None;
    }

    /// Toggles or activates sorting on `column`, preserving the selected process row when possible.
    pub fn sort_by_column(&mut self, column: EraSortColumn) -> EraTaskMgrAction {
        let prev_pid = self.selected_pid();
        if self.sort_column == Some(column) {
            self.sort_descending = !self.sort_descending;
        } else {
            self.sort_column = Some(column);
            self.sort_descending = column.default_descending();
        }
        if let Some(pid) = prev_pid {
            let indices = self.filtered_process_indices();
            if let Some(new_row) = indices.iter().position(|&idx| self.processes[idx].pid == pid) {
                self.selected_row = Some(new_row);
            }
        }
        let act = EraTaskMgrAction::SortColumn(column, self.sort_descending);
        self.last_action = act.clone();
        act
    }

    fn visible_row_count(&self) -> usize {
        match self.active_tab {
            EraTab::Services => self.filtered_service_indices().len(),
            EraTab::Startup => self.filtered_startup_indices().len(),
            EraTab::Users => self.aggregated_users().len(),
            EraTab::Networking => self.network_adapters().len(),
            EraTab::Performance => 0,
            _ => self.filtered_process_indices().len(),
        }
    }

    fn is_process_backed_tab(&self) -> bool {
        matches!(
            self.active_tab,
            EraTab::Applications | EraTab::Processes | EraTab::Details | EraTab::AppHistory
        )
    }

    fn selected_pid(&self) -> Option<u32> {
        if !self.is_process_backed_tab() {
            return None;
        }
        let row = self.selected_row?;
        let indices = self.filtered_process_indices();
        let proc_idx = *indices.get(row)?;
        Some(self.processes[proc_idx].pid)
    }

    /// Handles a mouse click at client coordinates `(x, y)` and returns the resulting action.
    pub fn handle_click(&mut self, x: i32, y: i32, width: i32, height: i32) -> EraTaskMgrAction {
        let layout = compute_era_taskmgr_layout(self, width, height);

        if let Some(sb) = layout.search_bar_rect {
            if sb.contains(x, y) {
                self.search_focused = true;
                self.last_action = EraTaskMgrAction::None;
                return EraTaskMgrAction::None;
            }
        }
        self.search_focused = false;

        if let Some(hb) = layout.hamburger_rect {
            if hb.contains(x, y) {
                self.nav_expanded = !self.nav_expanded;
                let act = EraTaskMgrAction::ToggleNavRail(self.nav_expanded);
                self.last_action = act.clone();
                return act;
            }
        }

        for tab_hit in &layout.tabs {
            if tab_hit.rect.contains(x, y) {
                self.active_tab = tab_hit.tab;
                if let Some(cur_sort) = self.sort_column {
                    let valid = column_defs_for(self.era, self.active_tab)
                        .iter()
                        .any(|c| c.column == cur_sort);
                    if !valid {
                        self.sort_column = None;
                        self.sort_descending = false;
                    }
                }
                self.selected_row = if self.visible_row_count() > 0 {
                    Some(0)
                } else {
                    None
                };
                let act = EraTaskMgrAction::SwitchTab(tab_hit.tab);
                self.last_action = act.clone();
                return act;
            }
        }

        for &(res, rect) in &layout.perf_sidebar_items {
            if rect.contains(x, y) {
                self.selected_perf = res;
                let act = EraTaskMgrAction::SelectPerfResource(res);
                self.last_action = act.clone();
                return act;
            }
        }

        for (idx, col_hit) in layout.header_columns.iter().enumerate() {
            if col_hit.rect.contains(x, y) {
                // Dragging within 3px of a column divider starts live column resizing.
                if idx + 1 < layout.header_columns.len()
                    && (col_hit.rect.right() - x).abs() <= 3
                {
                    self.resizing_column = Some((col_hit.column, x, col_hit.rect.w));
                    self.last_action = EraTaskMgrAction::None;
                    return EraTaskMgrAction::None;
                }
                return self.sort_by_column(col_hit.column);
            }
        }

        for &(row_idx, rect) in &layout.row_rects {
            if rect.contains(x, y) {
                self.selected_row = Some(row_idx);
                self.last_action = EraTaskMgrAction::None;
                return EraTaskMgrAction::None;
            }
        }

        for btn in &layout.buttons {
            if btn.rect.contains(x, y) {
                return self.invoke_button(btn.id);
            }
        }

        self.last_action = EraTaskMgrAction::None;
        EraTaskMgrAction::None
    }

    fn invoke_button(&mut self, id: EraButtonId) -> EraTaskMgrAction {
        let act = match id {
            EraButtonId::SwitchTo => match self.selected_pid() {
                Some(pid) => EraTaskMgrAction::SwitchTo(pid),
                None => EraTaskMgrAction::None,
            },
            EraButtonId::EndTask => {
                if let Some(pid) = self.selected_pid() {
                    self.processes.retain(|p| p.pid != pid);
                    self.clamp_selection();
                    EraTaskMgrAction::EndTask(pid)
                } else {
                    EraTaskMgrAction::None
                }
            }
            EraButtonId::EndProcess => {
                if let Some(pid) = self.selected_pid() {
                    self.processes.retain(|p| p.pid != pid);
                    self.clamp_selection();
                    EraTaskMgrAction::EndProcess(pid)
                } else {
                    EraTaskMgrAction::None
                }
            }
            EraButtonId::NewTask => EraTaskMgrAction::NewTask,
            EraButtonId::Cancel => EraTaskMgrAction::Cancel,
            EraButtonId::Cascade => EraTaskMgrAction::Cascade,
            EraButtonId::Tile => EraTaskMgrAction::Tile,
            EraButtonId::ArrangeIcons => EraTaskMgrAction::ArrangeIcons,
            EraButtonId::ShutDown => EraTaskMgrAction::ShutDown,
            EraButtonId::ResourceMonitor => EraTaskMgrAction::ResourceMonitor,
            EraButtonId::ServicesMsc => EraTaskMgrAction::OpenServices,
            EraButtonId::ShowAllUsers => {
                self.show_all_users = !self.show_all_users;
                self.clamp_selection();
                EraTaskMgrAction::ToggleShowAllUsers(self.show_all_users)
            }
            EraButtonId::FewerMoreDetails => {
                self.fewer_details = !self.fewer_details;
                self.clamp_selection();
                EraTaskMgrAction::ToggleFewerDetails(self.fewer_details)
            }
            EraButtonId::EfficiencyMode => {
                if !self.is_process_backed_tab() {
                    EraTaskMgrAction::None
                } else if let Some(row) = self.selected_row {
                    let indices = self.filtered_process_indices();
                    if let Some(&proc_idx) = indices.get(row) {
                        let p = &mut self.processes[proc_idx];
                        p.efficiency_mode = !p.efficiency_mode;
                        EraTaskMgrAction::ToggleEfficiencyMode(p.pid, p.efficiency_mode)
                    } else {
                        EraTaskMgrAction::None
                    }
                } else {
                    EraTaskMgrAction::None
                }
            }
            EraButtonId::Hamburger => {
                self.nav_expanded = !self.nav_expanded;
                EraTaskMgrAction::ToggleNavRail(self.nav_expanded)
            }
        };
        self.last_action = act.clone();
        act
    }

    fn clamp_selection(&mut self) {
        let count = self.visible_row_count();
        if count == 0 {
            self.selected_row = None;
        } else if let Some(sel) = self.selected_row {
            if sel >= count {
                self.selected_row = Some(count - 1);
            }
        }
    }

    /// Handles keyboard navigation, search bar typing (Win 11), Delete to End Task, and Escape to Cancel.
    pub fn handle_key(&mut self, vk: u32, ch: Option<char>) -> EraTaskMgrAction {
        const VK_BACK: u32 = 0x08;
        const VK_RETURN: u32 = 0x0D;
        const VK_ESCAPE: u32 = 0x1B;
        const VK_UP: u32 = 0x26;
        const VK_DOWN: u32 = 0x28;
        const VK_DELETE: u32 = 0x2E;

        if self.era == TaskMgrEra::Win11WinUi3 && self.search_focused {
            if vk == VK_BACK {
                self.search_query.pop();
                self.clamp_selection();
                let act = EraTaskMgrAction::SearchChanged(self.search_query.clone());
                self.last_action = act.clone();
                return act;
            }
            if vk == VK_ESCAPE {
                self.search_query.clear();
                self.search_focused = false;
                self.clamp_selection();
                let act = EraTaskMgrAction::SearchChanged(String::new());
                self.last_action = act.clone();
                return act;
            }
            if let Some(c) = ch {
                if !c.is_control() {
                    self.search_query.push(c);
                    self.clamp_selection();
                    let act = EraTaskMgrAction::SearchChanged(self.search_query.clone());
                    self.last_action = act.clone();
                    return act;
                }
            }
        }

        match vk {
            VK_UP => {
                let count = self.visible_row_count();
                if count > 0 {
                    let cur = self.selected_row.unwrap_or(0);
                    self.selected_row = Some(cur.saturating_sub(1));
                }
                EraTaskMgrAction::None
            }
            VK_DOWN => {
                let count = self.visible_row_count();
                if count > 0 {
                    let cur = self.selected_row.unwrap_or(0);
                    self.selected_row = Some((cur + 1).min(count - 1));
                }
                EraTaskMgrAction::None
            }
            VK_DELETE => self.invoke_button(EraButtonId::EndTask),
            VK_RETURN => {
                if self.era == TaskMgrEra::Win31 {
                    self.invoke_button(EraButtonId::SwitchTo)
                } else {
                    EraTaskMgrAction::None
                }
            }
            VK_ESCAPE => self.invoke_button(EraButtonId::Cancel),
            _ => EraTaskMgrAction::None,
        }
    }
}

#[derive(Clone, Copy)]
struct ColDef {
    column: EraSortColumn,
    label: &'static str,
    width: i32, // 0 = flex (absorbs remaining width)
    right_align: bool,
}

fn column_defs_for(era: TaskMgrEra, tab: EraTab) -> &'static [ColDef] {
    match tab {
        EraTab::Applications => &[
            ColDef { column: EraSortColumn::Name, label: "Task", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Status, label: "Status", width: 92, right_align: false },
        ],
        EraTab::Services => &[
            ColDef { column: EraSortColumn::Name, label: "Name", width: 108, right_align: false },
            ColDef { column: EraSortColumn::Pid, label: "PID", width: 56, right_align: true },
            ColDef { column: EraSortColumn::Description, label: "Description", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Status, label: "Status", width: 80, right_align: false },
        ],
        EraTab::Startup => &[
            ColDef { column: EraSortColumn::Name, label: "Name", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Publisher, label: "Publisher", width: 146, right_align: false },
            ColDef { column: EraSortColumn::Status, label: "Status", width: 72, right_align: false },
            ColDef { column: EraSortColumn::Impact, label: "Impact", width: 66, right_align: false },
        ],
        EraTab::Users => &[
            ColDef { column: EraSortColumn::User, label: "User", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Status, label: "Status", width: 82, right_align: false },
            ColDef { column: EraSortColumn::Cpu, label: "CPU", width: 60, right_align: true },
            ColDef { column: EraSortColumn::Memory, label: "Memory", width: 84, right_align: true },
        ],
        EraTab::Networking => &[
            ColDef { column: EraSortColumn::Name, label: "Adapter Name", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Network, label: "Network Utilization", width: 116, right_align: true },
            ColDef { column: EraSortColumn::Disk, label: "Link Speed", width: 78, right_align: true },
            ColDef { column: EraSortColumn::Status, label: "State", width: 86, right_align: false },
        ],
        EraTab::Details => &[
            ColDef { column: EraSortColumn::Name, label: "Name", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Pid, label: "PID", width: 54, right_align: true },
            ColDef { column: EraSortColumn::Status, label: "Status", width: 74, right_align: false },
            ColDef { column: EraSortColumn::User, label: "User name", width: 84, right_align: false },
            ColDef { column: EraSortColumn::Cpu, label: "CPU", width: 48, right_align: true },
            ColDef { column: EraSortColumn::Memory, label: "Memory", width: 78, right_align: true },
        ],
        EraTab::AppHistory => &[
            ColDef { column: EraSortColumn::Name, label: "Name", width: 0, right_align: false },
            ColDef { column: EraSortColumn::Cpu, label: "CPU time", width: 86, right_align: true },
            ColDef { column: EraSortColumn::Network, label: "Network", width: 86, right_align: true },
        ],
        EraTab::Performance => &[],
        EraTab::Processes => {
            if matches!(era, TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3) {
                &[
                    ColDef { column: EraSortColumn::Name, label: "Name", width: 0, right_align: false },
                    ColDef { column: EraSortColumn::Status, label: "Status", width: 62, right_align: false },
                    ColDef { column: EraSortColumn::Cpu, label: "CPU", width: 54, right_align: true },
                    ColDef { column: EraSortColumn::Memory, label: "Memory", width: 70, right_align: true },
                    ColDef { column: EraSortColumn::Disk, label: "Disk", width: 64, right_align: true },
                    ColDef { column: EraSortColumn::Network, label: "Network", width: 68, right_align: true },
                ]
            } else {
                &[
                    ColDef { column: EraSortColumn::Name, label: "Image Name", width: 0, right_align: false },
                    ColDef { column: EraSortColumn::User, label: "User Name", width: 100, right_align: false },
                    ColDef { column: EraSortColumn::Cpu, label: "CPU", width: 52, right_align: true },
                    ColDef { column: EraSortColumn::Memory, label: "Mem Usage", width: 92, right_align: true },
                ]
            }
        }
    }
}

fn compute_table_columns(
    state: &EraTaskMgrState,
    era: TaskMgrEra,
    tab: EraTab,
    hdr: EraRect,
) -> Vec<EraColumnHit> {
    let defs = column_defs_for(era, tab);
    if defs.is_empty() || hdr.w <= 0 {
        return Vec::new();
    }
    let total_w = hdr.w;
    let effective_defs: Vec<i32> = defs
        .iter()
        .map(|d| state.column_width_override(d.column).unwrap_or(d.width))
        .collect();
    let fixed_sum: i32 = effective_defs.iter().copied().sum();
    let flex_count = effective_defs.iter().filter(|&&w| w == 0).count() as i32;
    let min_flex = (total_w / 3).clamp(64, 120);

    let scale = if fixed_sum > 0 && fixed_sum + flex_count * min_flex > total_w {
        let avail_fixed = (total_w - flex_count * min_flex).max(defs.len() as i32 * 24);
        (avail_fixed as f32) / (fixed_sum as f32)
    } else {
        1.0
    };

    let mut widths: Vec<i32> = effective_defs
        .iter()
        .map(|&dw| {
            if dw == 0 {
                0
            } else {
                ((dw as f32 * scale).round() as i32).max(28)
            }
        })
        .collect();

    let used_fixed: i32 = widths.iter().sum();
    if flex_count > 0 {
        let rem = (total_w - used_fixed).max(flex_count * 24);
        let each = rem / flex_count;
        for w_slot in &mut widths {
            if *w_slot == 0 {
                *w_slot = each;
            }
        }
    }

    // Guarantee exact total width with zero overflow even on very narrow viewports.
    let mut sum: i32 = widths.iter().sum();
    while sum > total_w {
        if let Some((max_idx, &max_w)) = widths
            .iter()
            .enumerate()
            .max_by_key(|&(_, &v)| v)
        {
            if max_w <= 1 {
                break;
            }
            widths[max_idx] -= 1;
            sum -= 1;
        } else {
            break;
        }
    }

    let mut out = Vec::with_capacity(defs.len());
    let mut cx = hdr.x;
    for (idx, d) in defs.iter().enumerate() {
        let remaining_cols = (defs.len() - 1 - idx) as i32;
        let cw = if remaining_cols == 0 {
            (hdr.right() - cx).max(1)
        } else {
            let max_allowed = (hdr.right() - cx - remaining_cols).max(1);
            widths[idx].clamp(1, max_allowed)
        };
        out.push(EraColumnHit {
            column: d.column,
            label: d.label,
            rect: EraRect::new(cx, hdr.y, cw, hdr.h),
            right_align: d.right_align,
        });
        cx += cw;
    }
    out
}

/// Computes exact interactive geometry for any of the 7 Task Manager eras.
pub fn compute_era_taskmgr_layout(
    state: &EraTaskMgrState,
    width: i32,
    height: i32,
) -> EraTaskMgrLayout {
    let w = width.max(240);
    let h = height.max(180);

    match state.era {
        TaskMgrEra::Win31 => compute_win31_layout(state, w, h),
        TaskMgrEra::Win9xMe => compute_win9x_layout(state, w, h),
        TaskMgrEra::Win11WinUi3 => compute_win11_layout(state, w, h),
        TaskMgrEra::Win81_10Fluent if state.fewer_details => {
            compute_win10_fewer_details_layout(state, w, h)
        }
        _ => compute_tabbed_layout(state, w, h),
    }
}

fn compute_win31_layout(state: &EraTaskMgrState, w: i32, h: i32) -> EraTaskMgrLayout {
    let pad = 10;
    let btn_h = 24;
    let btn_gap = 8;
    let bottom_zone = btn_h * 2 + btn_gap + pad * 2;
    let content_rect = EraRect::new(pad, pad, w - pad * 2, (h - bottom_zone - pad).max(48));

    let row_h = 18;
    let mut row_rects = Vec::new();
    let count = state.filtered_process_indices().len();
    for i in 0..count {
        let ry = content_rect.y + 4 + (i as i32) * row_h;
        if ry + row_h <= content_rect.bottom() - 2 {
            row_rects.push((i, EraRect::new(content_rect.x + 2, ry, content_rect.w - 4, row_h)));
        }
    }

    let bw = ((w - pad * 2 - btn_gap * 2) / 3).max(68);
    let r1_y = content_rect.bottom() + pad;
    let r2_y = r1_y + btn_h + btn_gap;
    let specs: [(EraButtonId, &'static str, i32, i32); 6] = [
        (EraButtonId::SwitchTo, "Switch To", pad, r1_y),
        (EraButtonId::EndTask, "End Task", pad + bw + btn_gap, r1_y),
        (EraButtonId::Cancel, "Cancel", pad + (bw + btn_gap) * 2, r1_y),
        (EraButtonId::Cascade, "Cascade", pad, r2_y),
        (EraButtonId::Tile, "Tile", pad + bw + btn_gap, r2_y),
        (EraButtonId::ArrangeIcons, "Arrange Icons", pad + (bw + btn_gap) * 2, r2_y),
    ];
    let buttons = specs
        .into_iter()
        .map(|(id, label, x, y)| EraButtonHit {
            id,
            label,
            rect: EraRect::new(x, y, bw, btn_h),
            uac_shield: false,
            leaf_icon: false,
        })
        .collect();

    EraTaskMgrLayout {
        width: w,
        height: h,
        menubar_rect: None,
        nav_rail_rect: None,
        hamburger_rect: None,
        search_bar_rect: None,
        command_bar_rect: None,
        tabs: Vec::new(),
        perf_sidebar_items: Vec::new(),
        content_rect,
        list_header_rect: None,
        header_columns: Vec::new(),
        row_rects,
        buttons,
        status_bar_rect: None,
    }
}

fn compute_win9x_layout(state: &EraTaskMgrState, w: i32, h: i32) -> EraTaskMgrLayout {
    let pad = 12;
    let header_h = 34;
    let btn_h = 24;
    let bottom_zone = btn_h + pad * 2;
    let content_rect = EraRect::new(
        pad,
        pad + header_h,
        w - pad * 2,
        (h - pad - header_h - bottom_zone).max(48),
    );

    let row_h = 18;
    let mut row_rects = Vec::new();
    let count = state.filtered_process_indices().len();
    for i in 0..count {
        let ry = content_rect.y + 4 + (i as i32) * row_h;
        if ry + row_h <= content_rect.bottom() - 2 {
            row_rects.push((i, EraRect::new(content_rect.x + 2, ry, content_rect.w - 4, row_h)));
        }
    }

    let btn_gap = 8;
    let bw = ((w - pad * 2 - btn_gap * 2) / 3).max(52);
    let by = content_rect.bottom() + pad;
    let buttons = vec![
        EraButtonHit {
            id: EraButtonId::EndTask,
            label: "End Task",
            rect: EraRect::new(pad, by, bw, btn_h),
            uac_shield: false,
            leaf_icon: false,
        },
        EraButtonHit {
            id: EraButtonId::ShutDown,
            label: "Shut Down",
            rect: EraRect::new(pad + bw + btn_gap, by, bw, btn_h),
            uac_shield: false,
            leaf_icon: false,
        },
        EraButtonHit {
            id: EraButtonId::Cancel,
            label: "Cancel",
            rect: EraRect::new(pad + (bw + btn_gap) * 2, by, (w - pad - (pad + (bw + btn_gap) * 2)).max(44), btn_h),
            uac_shield: false,
            leaf_icon: false,
        },
    ];

    EraTaskMgrLayout {
        width: w,
        height: h,
        menubar_rect: None,
        nav_rail_rect: None,
        hamburger_rect: None,
        search_bar_rect: None,
        command_bar_rect: None,
        tabs: Vec::new(),
        perf_sidebar_items: Vec::new(),
        content_rect,
        list_header_rect: None,
        header_columns: Vec::new(),
        row_rects,
        buttons,
        status_bar_rect: None,
    }
}

fn compute_win10_fewer_details_layout(
    state: &EraTaskMgrState,
    w: i32,
    h: i32,
) -> EraTaskMgrLayout {
    let pad = 10;
    let footer_h = 38;
    let content_rect = EraRect::new(pad, pad, w - pad * 2, (h - pad * 2 - footer_h).max(60));
    let row_h = 26;
    let mut row_rects = Vec::new();
    let count = state.filtered_process_indices().len();
    for i in 0..count {
        let ry = content_rect.y + 4 + (i as i32) * row_h;
        if ry + row_h <= content_rect.bottom() - 2 {
            row_rects.push((i, EraRect::new(content_rect.x + 2, ry, content_rect.w - 4, row_h)));
        }
    }

    let by = h - footer_h + 7;
    let avail_w = (w - pad * 2 - 8).max(80);
    let more_w = 114.min(avail_w * 58 / 100);
    let end_w = 86.min(avail_w - more_w);
    let buttons = vec![
        EraButtonHit {
            id: EraButtonId::FewerMoreDetails,
            label: "v More details",
            rect: EraRect::new(pad, by, more_w, 24),
            uac_shield: false,
            leaf_icon: false,
        },
        EraButtonHit {
            id: EraButtonId::EndTask,
            label: "End task",
            rect: EraRect::new(w - pad - end_w, by, end_w, 24),
            uac_shield: false,
            leaf_icon: false,
        },
    ];

    EraTaskMgrLayout {
        width: w,
        height: h,
        menubar_rect: None,
        nav_rail_rect: None,
        hamburger_rect: None,
        search_bar_rect: None,
        command_bar_rect: None,
        tabs: Vec::new(),
        perf_sidebar_items: Vec::new(),
        content_rect,
        list_header_rect: None,
        header_columns: Vec::new(),
        row_rects,
        buttons,
        status_bar_rect: None,
    }
}

fn compute_tabbed_layout(state: &EraTaskMgrState, w: i32, h: i32) -> EraTaskMgrLayout {
    let menubar_h = if state.era.has_menubar() { 20 } else { 0 };
    let menubar_rect = if menubar_h > 0 {
        Some(EraRect::new(0, 0, w, menubar_h))
    } else {
        None
    };

    let status_h = if state.era.has_status_bar() { 20 } else { 0 };
    let status_bar_rect = if status_h > 0 {
        Some(EraRect::new(0, h - status_h, w, status_h))
    } else {
        None
    };

    let pad = 8;
    let tab_y = menubar_h + 6;
    let tab_h = 22;
    let tab_list = state.era.tabs();
    let style = TextStyle::regular(11.0);
    let raw_widths: Vec<i32> = tab_list
        .iter()
        .map(|&tab| (measure_text_px(tab.label(state.era), style) + 16).max(56))
        .collect();
    let gap = 2;
    let avail_tab_w = (w - pad * 2).max(60);
    let raw_total: i32 = raw_widths.iter().sum::<i32>()
        + gap * (tab_list.len().saturating_sub(1) as i32);
    let tab_scale = if raw_total > avail_tab_w && raw_total > 0 {
        (avail_tab_w - gap * (tab_list.len().saturating_sub(1) as i32)).max(tab_list.len() as i32 * 28)
            as f32
            / raw_widths.iter().sum::<i32>().max(1) as f32
    } else {
        1.0
    };
    let mut tabs = Vec::with_capacity(tab_list.len());
    let mut tx = pad;
    for (idx, &tab) in tab_list.iter().enumerate() {
        let tw = ((raw_widths[idx] as f32 * tab_scale).floor() as i32).max(28);
        let clamped_w = if idx + 1 == tab_list.len() {
            tw.min((w - pad - tx).max(24))
        } else {
            tw
        };
        tabs.push(EraTabHit {
            tab,
            rect: EraRect::new(tx, tab_y, clamped_w, tab_h),
        });
        tx += clamped_w + gap;
    }

    let footer_h = 34;
    let body_top = tab_y + tab_h;
    let body_bottom = h - status_h - pad;
    let content_rect = EraRect::new(
        pad,
        body_top,
        w - pad * 2,
        (body_bottom - body_top - footer_h).max(64),
    );

    let mut perf_sidebar_items = Vec::new();
    let mut list_header_rect = None;
    let mut header_columns = Vec::new();
    let mut row_rects = Vec::new();

    if state.active_tab == EraTab::Performance && state.era == TaskMgrEra::Win81_10Fluent {
        let side_w = 148.min((content_rect.w / 3).max(64));
        let res_count = (PerfResource::ALL.len() as i32).max(1);
        let item_gap = 4;
        let item_h = ((content_rect.h - 8 - (res_count - 1) * item_gap) / res_count).clamp(20, 44);
        for (idx, &res) in PerfResource::ALL.iter().enumerate() {
            let iy = content_rect.y + 4 + (idx as i32) * (item_h + item_gap);
            if iy + item_h <= content_rect.bottom() {
                perf_sidebar_items.push((
                    res,
                    EraRect::new(content_rect.x + 4, iy, (side_w - 8).max(40), item_h),
                ));
            }
        }
    } else if state.active_tab == EraTab::Networking {
        let graph_zone = ((content_rect.h - 12) * 52 / 100).max(52);
        let hdr_h = 22;
        let hdr_y = content_rect.y + 2 + graph_zone + 6;
        if hdr_y + hdr_h < content_rect.bottom() {
            let hdr = EraRect::new(content_rect.x + 2, hdr_y, content_rect.w - 4, hdr_h);
            header_columns = compute_table_columns(state, state.era, state.active_tab, hdr);
            list_header_rect = Some(hdr);
            let row_h = 19;
            let count = state.visible_row_count();
            for i in 0..count {
                let ry = hdr.bottom() + (i as i32) * row_h;
                if ry + row_h <= content_rect.bottom() - 2 {
                    row_rects.push((i, EraRect::new(content_rect.x + 2, ry, content_rect.w - 4, row_h)));
                }
            }
        }
    } else if state.active_tab != EraTab::Performance {
        let hdr_h = 22;
        let hdr = EraRect::new(
            content_rect.x + 2,
            content_rect.y + 2,
            content_rect.w - 4,
            hdr_h,
        );
        header_columns = compute_table_columns(state, state.era, state.active_tab, hdr);
        list_header_rect = Some(hdr);
        let row_h = if state.era == TaskMgrEra::Win81_10Fluent {
            22
        } else {
            19
        };
        let count = state.visible_row_count();
        for i in 0..count {
            let ry = hdr.bottom() + (i as i32) * row_h;
            if ry + row_h <= content_rect.bottom() - 2 {
                row_rects.push((i, EraRect::new(content_rect.x + 2, ry, content_rect.w - 4, row_h)));
            }
        }
    }

    let by = content_rect.bottom() + 6;
    let mut buttons = Vec::new();
    let avail_footer_w = (w - pad * 2).max(60);

    match state.era {
        TaskMgrEra::Win81_10Fluent => {
            let has_right = matches!(
                state.active_tab,
                EraTab::Processes | EraTab::Details | EraTab::Performance
            );
            let right_desired = if state.active_tab == EraTab::Performance { 156 } else { 86 };
            let left_w = if has_right {
                118.min(((avail_footer_w - 6) * 44 / 100).max(40))
            } else {
                118.min(avail_footer_w)
            };
            buttons.push(EraButtonHit {
                id: EraButtonId::FewerMoreDetails,
                label: "^ Fewer details",
                rect: EraRect::new(pad, by, left_w, 24),
                uac_shield: false,
                leaf_icon: false,
            });
            if matches!(state.active_tab, EraTab::Processes | EraTab::Details) {
                let rw = right_desired.min((avail_footer_w - left_w - 6).max(40));
                buttons.push(EraButtonHit {
                    id: EraButtonId::EndTask,
                    label: "End task",
                    rect: EraRect::new(w - pad - rw, by, rw, 24),
                    uac_shield: false,
                    leaf_icon: false,
                });
            } else if state.active_tab == EraTab::Performance {
                let rw = right_desired.min((avail_footer_w - left_w - 6).max(48));
                buttons.push(EraButtonHit {
                    id: EraButtonId::ResourceMonitor,
                    label: "Open Resource Monitor",
                    rect: EraRect::new(w - pad - rw, by, rw, 24),
                    uac_shield: false,
                    leaf_icon: false,
                });
            }
        }
        _ => match state.active_tab {
            EraTab::Applications => {
                let gap = 6;
                let bw = 82.min(((avail_footer_w - gap * 2) / 3).max(40));
                let x3 = w - pad - bw;
                let x2 = x3 - gap - bw;
                let x1 = (x2 - gap - bw).max(pad);
                buttons.push(EraButtonHit {
                    id: EraButtonId::EndTask,
                    label: "End Task",
                    rect: EraRect::new(x1, by, bw, 23),
                    uac_shield: false,
                    leaf_icon: false,
                });
                buttons.push(EraButtonHit {
                    id: EraButtonId::SwitchTo,
                    label: "Switch To",
                    rect: EraRect::new(x2, by, bw, 23),
                    uac_shield: false,
                    leaf_icon: false,
                });
                buttons.push(EraButtonHit {
                    id: EraButtonId::NewTask,
                    label: "New Task...",
                    rect: EraRect::new(x3, by, bw, 23),
                    uac_shield: false,
                    leaf_icon: false,
                });
            }
            EraTab::Processes => {
                let mut right_w = 96.min(avail_footer_w);
                if state.era == TaskMgrEra::WinVista7Aero {
                    let left_w = 210.min(((avail_footer_w - 6) * 66 / 100).max(60));
                    right_w = 96.min((avail_footer_w - left_w - 6).max(44));
                    buttons.push(EraButtonHit {
                        id: EraButtonId::ShowAllUsers,
                        label: "Show processes from all users",
                        rect: EraRect::new(pad, by, left_w, 23),
                        uac_shield: true,
                        leaf_icon: false,
                    });
                }
                buttons.push(EraButtonHit {
                    id: EraButtonId::EndProcess,
                    label: "End Process",
                    rect: EraRect::new(w - pad - right_w, by, right_w, 23),
                    uac_shield: false,
                    leaf_icon: false,
                });
            }
            EraTab::Performance => {
                if state.era == TaskMgrEra::WinVista7Aero {
                    let rw = 134.min(avail_footer_w);
                    buttons.push(EraButtonHit {
                        id: EraButtonId::ResourceMonitor,
                        label: "Resource Monitor...",
                        rect: EraRect::new(w - pad - rw, by, rw, 23),
                        uac_shield: false,
                        leaf_icon: false,
                    });
                }
            }
            EraTab::Services => {
                let rw = 92.min(avail_footer_w);
                buttons.push(EraButtonHit {
                    id: EraButtonId::ServicesMsc,
                    label: "Services...",
                    rect: EraRect::new(w - pad - rw, by, rw, 23),
                    uac_shield: false,
                    leaf_icon: false,
                });
            }
            _ => {}
        },
    }

    EraTaskMgrLayout {
        width: w,
        height: h,
        menubar_rect,
        nav_rail_rect: None,
        hamburger_rect: None,
        search_bar_rect: None,
        command_bar_rect: None,
        tabs,
        perf_sidebar_items,
        content_rect,
        list_header_rect,
        header_columns,
        row_rects,
        buttons,
        status_bar_rect,
    }
}

fn compute_win11_layout(state: &EraTaskMgrState, w: i32, h: i32) -> EraTaskMgrLayout {
    let top_h = 44;
    let effective_expanded = state.nav_expanded && w >= 460;
    let rail_w = if effective_expanded {
        164.min((w / 3).max(48))
    } else {
        48
    };
    let nav_rail_rect = Some(EraRect::new(0, top_h, rail_w, (h - top_h).max(40)));
    let hamburger_rect = Some(EraRect::new(8, 8, 32, 28));

    let max_search_w = (w - rail_w - 20).max(60);
    let search_w = (w - rail_w - 40).clamp(60, 380).min(max_search_w);
    let search_x = rail_w + ((w - rail_w - search_w) / 2).max(8);
    let search_bar_rect = Some(EraRect::new(search_x, 8, search_w, 28));

    let mut tabs = Vec::new();
    let tab_list = state.era.tabs();
    let tab_count = (tab_list.len() as i32).max(1);
    let avail_rail_h = (h - top_h - 16).max(tab_count * 16);
    let item_h = ((avail_rail_h / tab_count) - 2).clamp(16, 34);
    for (idx, &tab) in tab_list.iter().enumerate() {
        let iy = top_h + 8 + (idx as i32) * (item_h + 2);
        if iy + item_h <= h {
            tabs.push(EraTabHit {
                tab,
                rect: EraRect::new(6, iy, (rail_w - 12).max(24), item_h),
            });
        }
    }

    let cmd_h = 38;
    let cmd_w = (w - rail_w - 20).max(80);
    let command_bar_rect = Some(EraRect::new(rail_w + 10, top_h + 6, cmd_w, cmd_h));

    let mut buttons = Vec::new();
    let bx = rail_w + 16;
    let by = top_h + 12;
    let avail_btn_w = (cmd_w - 12).max(60);
    let btn_gap = 6;
    let desired = [102i32, 78, 128];
    let desired_total: i32 = desired.iter().sum::<i32>() + btn_gap * 2;
    let scale = if desired_total > avail_btn_w {
        (avail_btn_w - btn_gap * 2).max(48) as f32 / desired.iter().sum::<i32>() as f32
    } else {
        1.0
    };
    let w0 = ((desired[0] as f32 * scale).floor() as i32).max(24);
    let w1 = ((desired[1] as f32 * scale).floor() as i32).max(22);
    let w2 = ((desired[2] as f32 * scale).floor() as i32)
        .max(24)
        .min((bx + avail_btn_w - (bx + w0 + btn_gap + w1 + btn_gap)).max(20));
    buttons.push(EraButtonHit {
        id: EraButtonId::NewTask,
        label: "Run new task",
        rect: EraRect::new(bx, by, w0, 26),
        uac_shield: false,
        leaf_icon: false,
    });
    buttons.push(EraButtonHit {
        id: EraButtonId::EndTask,
        label: "End task",
        rect: EraRect::new(bx + w0 + btn_gap, by, w1, 26),
        uac_shield: false,
        leaf_icon: false,
    });
    buttons.push(EraButtonHit {
        id: EraButtonId::EfficiencyMode,
        label: "Efficiency mode",
        rect: EraRect::new(bx + w0 + btn_gap + w1 + btn_gap, by, w2, 26),
        uac_shield: false,
        leaf_icon: true,
    });

    let content_rect = EraRect::new(
        rail_w + 10,
        top_h + cmd_h + 14,
        cmd_w,
        (h - top_h - cmd_h - 24).max(64),
    );

    let mut perf_sidebar_items = Vec::new();
    let mut list_header_rect = None;
    let mut header_columns = Vec::new();
    let mut row_rects = Vec::new();

    if state.active_tab == EraTab::Performance {
        let side_w = 148.min((content_rect.w / 3).max(56));
        let res_count = (PerfResource::ALL.len() as i32).max(1);
        let p_gap = 4;
        let ph = ((content_rect.h - 12 - (res_count - 1) * p_gap) / res_count).clamp(18, 44);
        for (idx, &res) in PerfResource::ALL.iter().enumerate() {
            let iy = content_rect.y + 6 + (idx as i32) * (ph + p_gap);
            if iy + ph <= content_rect.bottom() - 2 {
                perf_sidebar_items.push((
                    res,
                    EraRect::new(content_rect.x + 6, iy, (side_w - 10).max(36), ph),
                ));
            }
        }
    } else {
        let hdr_h = 26;
        let hdr = EraRect::new(
            content_rect.x + 1,
            content_rect.y + 1,
            content_rect.w - 2,
            hdr_h,
        );
        header_columns = compute_table_columns(state, state.era, state.active_tab, hdr);
        list_header_rect = Some(hdr);
        let row_h = 26;
        let count = state.visible_row_count();
        for i in 0..count {
            let ry = hdr.bottom() + (i as i32) * row_h;
            if ry + row_h <= content_rect.bottom() - 2 {
                row_rects.push((i, EraRect::new(content_rect.x + 1, ry, content_rect.w - 2, row_h)));
            }
        }
    }

    EraTaskMgrLayout {
        width: w,
        height: h,
        menubar_rect: None,
        nav_rail_rect,
        hamburger_rect,
        search_bar_rect,
        command_bar_rect,
        tabs,
        perf_sidebar_items,
        content_rect,
        list_header_rect,
        header_columns,
        row_rects,
        buttons,
        status_bar_rect: None,
    }
}

#[inline]
fn text_line_height(style: TextStyle) -> i32 {
    style.size_px.round().max(7.0) as i32
}

#[inline]
fn center_text_y(rect: EraRect, style: TextStyle) -> i32 {
    let lh = text_line_height(style);
    rect.y + ((rect.h - lh) / 2).max(1)
}

#[allow(clippy::too_many_arguments)]
fn draw_cell_text(
    buf: &mut [u8],
    stride_px: usize,
    cell: EraRect,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
    right_align: bool,
    pad_x: i32,
) {
    if cell.w <= 2 || text.is_empty() {
        return;
    }
    let ty = center_text_y(cell, style);
    let max_x = (cell.right() - pad_x).max(cell.x + 1);
    let tx = if right_align {
        let tw = measure_text_px(text, style);
        (cell.right() - pad_x - tw).max(cell.x + pad_x)
    } else {
        cell.x + pad_x
    };
    draw_text_rgba32(buf, stride_px, tx, ty, text, rgba, style, max_x);
}

fn draw_sort_chevron(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    descending: bool,
    rgba: [u8; 4],
) {
    // 7x4 crisp pixel triangle pointing up (ascending) or down (descending).
    for row in 0..4 {
        let span = if descending { 3 - row } else { row };
        let py = cy - 2 + row;
        let x0 = cx - span;
        let width = span * 2 + 1;
        fill_rect(buf, w, h, EraRect::new(x0, py, width, 1), rgba);
    }
}

/// Renders the current all-era Task Manager frame into a straight-alpha RGBA32 buffer
/// using [`crate::ported::text_render`] for all text labels.
pub fn render_era_taskmgr_rgba32(state: &EraTaskMgrState, width: u32, height: u32) -> Vec<u8> {
    let w = width.max(1) as usize;
    let h = height.max(1) as usize;
    let mut buf = vec![0u8; w * h * 4];
    let layout = compute_era_taskmgr_layout(state, w as i32, h as i32);

    let bg = match state.era {
        TaskMgrEra::Win31 => [0xFF, 0xFF, 0xFF, 0xFF],
        TaskMgrEra::Win9xMe | TaskMgrEra::WinNt4_2k => [0xD4, 0xD0, 0xC8, 0xFF],
        TaskMgrEra::WinXpLuna => [0xEC, 0xE9, 0xD8, 0xFF],
        TaskMgrEra::WinVista7Aero => [0xF0, 0xF4, 0xFA, 0xFF],
        TaskMgrEra::Win81_10Fluent => [0xFF, 0xFF, 0xFF, 0xFF],
        TaskMgrEra::Win11WinUi3 => [0xF3, 0xF3, 0xF3, 0xFF],
    };
    fill_rect(&mut buf, w, h, EraRect::new(0, 0, w as i32, h as i32), bg);

    if let Some(mb) = layout.menubar_rect {
        let mb_bg = match state.era {
            TaskMgrEra::Win81_10Fluent => [0xFF, 0xFF, 0xFF, 0xFF],
            TaskMgrEra::WinVista7Aero => [0xE6, 0xEE, 0xF8, 0xFF],
            _ => bg,
        };
        fill_rect(&mut buf, w, h, mb, mb_bg);
        let items = ["File", "Options", "View", "Help"];
        let mb_style = TextStyle::regular(11.0);
        let mb_ty = center_text_y(mb, mb_style);
        let mut mx = 8;
        for item in items {
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                mb_ty,
                item,
                [0x00, 0x00, 0x00, 0xFF],
                mb_style,
                w as i32 - 4,
            );
            mx += measure_text_px(item, mb_style) + 14;
        }
        fill_rect(
            &mut buf,
            w,
            h,
            EraRect::new(0, mb.bottom() - 1, w as i32, 1),
            [0xC8, 0xC8, 0xC8, 0xFF],
        );
    }

    if state.era == TaskMgrEra::Win9xMe {
        let prompt_rect = EraRect::new(12, 10, (w as i32 - 24).max(40), 34);
        let style = TextStyle::regular(11.0);
        draw_text_rgba32(
            &mut buf,
            w,
            prompt_rect.x,
            center_text_y(prompt_rect, style),
            "If an application stops responding, select it and click End Task.",
            [0x00, 0x00, 0x00, 0xFF],
            style,
            prompt_rect.right(),
        );
    }

    if state.era == TaskMgrEra::Win11WinUi3 {
        render_win11_chrome(&mut buf, w, h, state, &layout);
    } else if state.era.has_tabs() && !layout.tabs.is_empty() {
        render_tabs(&mut buf, w, h, state, &layout);
    }

    render_content_body(&mut buf, w, h, state, &layout);

    for btn in &layout.buttons {
        render_button(
            &mut buf,
            w,
            h,
            state.era,
            btn,
            state.hovered_button == Some(btn.id),
        );
    }

    if let Some(sb) = layout.status_bar_rect {
        render_status_bar(&mut buf, w, h, state, sb);
    }

    buf
}

fn render_tabs(
    buf: &mut [u8],
    w: usize,
    h: usize,
    state: &EraTaskMgrState,
    layout: &EraTaskMgrLayout,
) {
    for tab_hit in &layout.tabs {
        let active = tab_hit.tab == state.active_tab;
        let hovered = !active && state.hovered_tab == Some(tab_hit.tab);
        let r = tab_hit.rect;
        let fill = match (state.era, active, hovered) {
            (TaskMgrEra::WinNt4_2k, true, _) => [0xD4, 0xD0, 0xC8, 0xFF],
            (TaskMgrEra::WinNt4_2k, false, true) => [0xDC, 0xD8, 0xD0, 0xFF],
            (TaskMgrEra::WinNt4_2k, false, false) => [0xC4, 0xC0, 0xB8, 0xFF],
            (TaskMgrEra::WinXpLuna, true, _) => [0xFF, 0xFF, 0xFF, 0xFF],
            (TaskMgrEra::WinXpLuna, false, true) => [0xF8, 0xF6, 0xEE, 0xFF],
            (TaskMgrEra::WinXpLuna, false, false) => [0xEE, 0xEC, 0xE2, 0xFF],
            (TaskMgrEra::WinVista7Aero, true, _) => [0xFF, 0xFF, 0xFF, 0xFF],
            (TaskMgrEra::WinVista7Aero, false, true) => [0xE9, 0xF2, 0xFC, 0xFF],
            (TaskMgrEra::WinVista7Aero, false, false) => [0xDC, 0xE7, 0xF5, 0xFF],
            (TaskMgrEra::Win81_10Fluent, true, _) => [0xFF, 0xFF, 0xFF, 0xFF],
            (TaskMgrEra::Win81_10Fluent, false, true) => [0xE5, 0xF1, 0xFB, 0xFF],
            (TaskMgrEra::Win81_10Fluent, false, false) => [0xF0, 0xF0, 0xF0, 0xFF],
            _ => [0xE0, 0xE0, 0xE0, 0xFF],
        };
        fill_rect(buf, w, h, r, fill);
        stroke_rect(buf, w, h, r, [0x91, 0x9B, 0x9C, 0xFF]);
        if state.era == TaskMgrEra::WinXpLuna && active {
            // Signature XP Luna orange active-tab highlight bar.
            fill_rect(
                buf,
                w,
                h,
                EraRect::new(r.x + 1, r.y, r.w - 2, 2),
                [0xE6, 0x8B, 0x2C, 0xFF],
            );
        } else if state.era == TaskMgrEra::WinVista7Aero && active {
            fill_rect(
                buf,
                w,
                h,
                EraRect::new(r.x + 1, r.y, r.w - 2, 2),
                [0x3C, 0x7F, 0xB1, 0xFF],
            );
        }
        if active {
            // Merge active tab bottom edge into the content pane.
            fill_rect(
                buf,
                w,
                h,
                EraRect::new(r.x + 1, r.bottom() - 1, (r.w - 2).max(0), 1),
                fill,
            );
        }
        let label = tab_hit.tab.label(state.era);
        let style = TextStyle::new(11.0, active, false, false);
        let tw = measure_text_px(label, style);
        let tx = r.x + ((r.w - tw) / 2).max(4);
        let ty = center_text_y(r, style);
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            label,
            [0x00, 0x00, 0x00, 0xFF],
            style,
            r.right() - 4,
        );
    }
}

fn render_win11_chrome(
    buf: &mut [u8],
    w: usize,
    h: usize,
    state: &EraTaskMgrState,
    layout: &EraTaskMgrLayout,
) {
    if let Some(hb) = layout.hamburger_rect {
        fill_rect(buf, w, h, hb, [0xE9, 0xE9, 0xE9, 0xFF]);
        let left = hb.x + (hb.w - 16) / 2;
        let top = hb.y + (hb.h - 12) / 2;
        for line in 0..3 {
            fill_rect(
                buf,
                w,
                h,
                EraRect::new(left, top + line * 5, 16, 2),
                [0x20, 0x20, 0x20, 0xFF],
            );
        }
    }

    if let Some(sb) = layout.search_bar_rect {
        fill_rect(buf, w, h, sb, [0xFF, 0xFF, 0xFF, 0xFF]);
        let border = if state.search_focused {
            [0x00, 0x67, 0xC0, 0xFF]
        } else {
            [0xD1, 0xD1, 0xD1, 0xFF]
        };
        stroke_rect(buf, w, h, sb, border);
        let placeholder = "Type a name, publisher, or PID to search";
        let (text, color) = if state.search_query.is_empty() {
            (placeholder, [0x6B, 0x6B, 0x6B, 0xFF])
        } else {
            (state.search_query.as_str(), [0x1A, 0x1A, 0x1A, 0xFF])
        };
        let style = TextStyle::regular(11.0);
        draw_text_rgba32(
            buf,
            w,
            sb.x + 12,
            center_text_y(sb, style),
            text,
            color,
            style,
            sb.right() - 8,
        );
    }

    if let Some(rail) = layout.nav_rail_rect {
        fill_rect(buf, w, h, rail, [0xF3, 0xF3, 0xF3, 0xFF]);
        let show_labels = state.nav_expanded && rail.w >= 100;
        for tab_hit in &layout.tabs {
            let active = tab_hit.tab == state.active_tab;
            let hovered = !active && state.hovered_tab == Some(tab_hit.tab);
            if active {
                fill_rect(buf, w, h, tab_hit.rect, [0xE8, 0xE8, 0xE8, 0xFF]);
                // WinUI 3 vertical accent pill.
                let pill_h = (tab_hit.rect.h - 14).max(10);
                let pill_y = tab_hit.rect.y + (tab_hit.rect.h - pill_h) / 2;
                fill_rect(
                    buf,
                    w,
                    h,
                    EraRect::new(tab_hit.rect.x, pill_y, 3, pill_h),
                    [0x00, 0x67, 0xC0, 0xFF],
                );
            } else if hovered {
                fill_rect(buf, w, h, tab_hit.rect, [0xED, 0xED, 0xED, 0xFF]);
            }
            let icon_rgba = if active {
                [0x00, 0x67, 0xC0, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            };
            let icon_x = if show_labels {
                tab_hit.rect.x + 11
            } else {
                tab_hit.rect.x + (tab_hit.rect.w - 14) / 2
            };
            let icon_y = tab_hit.rect.y + (tab_hit.rect.h - 14) / 2;
            draw_win11_nav_icon(buf, w, h, icon_x, icon_y, tab_hit.tab, icon_rgba);
            if show_labels {
                let lbl_style = TextStyle::new(11.0, active, false, false);
                draw_text_rgba32(
                    buf,
                    w,
                    tab_hit.rect.x + 34,
                    center_text_y(tab_hit.rect, lbl_style),
                    tab_hit.tab.label(state.era),
                    [0x1A, 0x1A, 0x1A, 0xFF],
                    lbl_style,
                    tab_hit.rect.right() - 4,
                );
            }
        }
    }

    if let Some(cb) = layout.command_bar_rect {
        fill_rect(buf, w, h, cb, [0xFA, 0xFA, 0xFA, 0xFF]);
        stroke_rect(buf, w, h, cb, [0xE5, 0xE5, 0xE5, 0xFF]);
    }
}

fn render_content_body(
    buf: &mut [u8],
    w: usize,
    h: usize,
    state: &EraTaskMgrState,
    layout: &EraTaskMgrLayout,
) {
    let body_bg = [0xFF, 0xFF, 0xFF, 0xFF];
    fill_rect(buf, w, h, layout.content_rect, body_bg);
    let border = match state.era {
        TaskMgrEra::Win31 => [0x00, 0x00, 0x00, 0xFF],
        TaskMgrEra::Win11WinUi3 => [0xE5, 0xE5, 0xE5, 0xFF],
        _ => [0x80, 0x80, 0x80, 0xFF],
    };
    stroke_rect(buf, w, h, layout.content_rect, border);

    if state.active_tab == EraTab::Performance {
        render_performance_tab(buf, w, h, state, layout);
        return;
    }

    if state.active_tab == EraTab::Networking {
        let c = layout.content_rect;
        let graph_bottom = layout
            .list_header_rect
            .map(|hdr| hdr.y - 6)
            .unwrap_or(c.bottom() - 8);
        let graph_h = (graph_bottom - c.y - 22).max(32);
        let label_rect = EraRect::new(c.x + 8, c.y + 4, (c.w - 16).max(40), 16);
        let cur_net = state.net_history.last().copied().unwrap_or(0);
        draw_cell_text(
            buf,
            w,
            label_rect,
            &format!("Local Area Connection ({}%)", cur_net),
            [0x18, 0x18, 0x18, 0xFF],
            TextStyle::bold(11.0),
            false,
            0,
        );
        let net_box = EraRect::new(c.x + 8, c.y + 22, (c.w - 16).max(40), graph_h);
        draw_classic_perf_graph(buf, w, h, net_box, &state.net_history, [0x00, 0xFF, 0x00, 0xFF]);
    }

    if let Some(hdr) = layout.list_header_rect {
        let hdr_bg = match state.era {
            TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3 => [0xF8, 0xF8, 0xF8, 0xFF],
            _ => [0xEC, 0xE9, 0xD8, 0xFF],
        };
        let hdr_active_bg = match state.era {
            TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3 => [0xEE, 0xF4, 0xFB, 0xFF],
            _ => [0xE2, 0xDF, 0xCE, 0xFF],
        };
        fill_rect(buf, w, h, hdr, hdr_bg);
        let hdr_style = TextStyle::bold(11.0);
        for (idx, col) in layout.header_columns.iter().enumerate() {
            let is_sorted = state.sort_column == Some(col.column);
            let is_hovered = state.hovered_column == Some(col.column);
            if is_sorted {
                fill_rect(buf, w, h, col.rect, hdr_active_bg);
            } else if is_hovered {
                fill_rect(buf, w, h, col.rect, [0xE6, 0xEF, 0xF8, 0xFF]);
            }
            if idx > 0 {
                fill_rect(
                    buf,
                    w,
                    h,
                    EraRect::new(col.rect.x, col.rect.y + 3, 1, (col.rect.h - 6).max(1)),
                    [0xD0, 0xD0, 0xD0, 0xFF],
                );
            }
            let text_rect = if is_sorted && col.rect.w >= 26 {
                EraRect::new(col.rect.x, col.rect.y, col.rect.w - 14, col.rect.h)
            } else {
                col.rect
            };
            draw_cell_text(
                buf,
                w,
                text_rect,
                col.label,
                [0x22, 0x22, 0x22, 0xFF],
                hdr_style,
                col.right_align,
                6,
            );
            if is_sorted && col.rect.w >= 20 {
                draw_sort_chevron(
                    buf,
                    w,
                    h,
                    col.rect.right() - 8,
                    col.rect.y + col.rect.h / 2,
                    state.sort_descending,
                    [0x22, 0x22, 0x22, 0xFF],
                );
            }
        }
        fill_rect(
            buf,
            w,
            h,
            EraRect::new(hdr.x, hdr.bottom() - 1, hdr.w, 1),
            [0xD0, 0xD0, 0xD0, 0xFF],
        );
    }

    let row_style = TextStyle::regular(11.0);
    let cols = &layout.header_columns;

    match state.active_tab {
        EraTab::Services => {
            let indices = state.filtered_service_indices();
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&svc_idx) = indices.get(row_idx) {
                    let svc = &state.services[svc_idx];
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    let pid_str = svc.pid.map(|p| p.to_string()).unwrap_or_default();
                    let values: [&str; 4] = [&svc.name, &pid_str, &svc.description, &svc.status];
                    for (ci, col) in cols.iter().enumerate() {
                        if let Some(&val) = values.get(ci) {
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
        EraTab::Startup => {
            let indices = state.filtered_startup_indices();
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&app_idx) = indices.get(row_idx) {
                    let app = &state.startup_apps[app_idx];
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    let st = if app.enabled { "Enabled" } else { "Disabled" };
                    let values: [&str; 4] = [&app.name, &app.publisher, st, &app.impact];
                    for (ci, col) in cols.iter().enumerate() {
                        if let Some(&val) = values.get(ci) {
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
        EraTab::Users => {
            let users = state.aggregated_users();
            for &(row_idx, r) in &layout.row_rects {
                if let Some((uname, count, cpu, mem, status)) = users.get(row_idx) {
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    let user_lbl = format!("{} ({})", uname, count);
                    let cpu_lbl = format!("{}%", cpu);
                    let mem_lbl = format!("{} MB", mem);
                    let values: [&str; 4] = [&user_lbl, status, &cpu_lbl, &mem_lbl];
                    for (ci, col) in cols.iter().enumerate() {
                        if let Some(&val) = values.get(ci) {
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
        EraTab::Networking => {
            let adapters = state.network_adapters();
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&(name, util, speed, state_lbl)) = adapters.get(row_idx) {
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    let util_lbl = format!("{}%", util);
                    let values: [&str; 4] = [name, &util_lbl, speed, state_lbl];
                    for (ci, col) in cols.iter().enumerate() {
                        if let Some(&val) = values.get(ci) {
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
        EraTab::Details => {
            let indices = state.filtered_process_indices();
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&proc_idx) = indices.get(row_idx) {
                    let p = &state.processes[proc_idx];
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    let pid_lbl = p.pid.to_string();
                    let cpu_lbl = format!("{:02}", p.cpu_pct);
                    let mem_lbl = format!("{} K", p.mem_mb * 1024);
                    let values: [&str; 6] = [
                        &p.name,
                        &pid_lbl,
                        &p.status,
                        &p.user,
                        &cpu_lbl,
                        &mem_lbl,
                    ];
                    for (ci, col) in cols.iter().enumerate() {
                        if let Some(&val) = values.get(ci) {
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
        EraTab::AppHistory => {
            let indices = state.filtered_process_indices();
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&proc_idx) = indices.get(row_idx) {
                    let p = &state.processes[proc_idx];
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    let cpu_time = format!("0:{:02}:00", p.cpu_pct);
                    let net_lbl = format!("{:.1} MB", p.net_mbps);
                    let values: [&str; 3] = [&p.name, &cpu_time, &net_lbl];
                    for (ci, col) in cols.iter().enumerate() {
                        if let Some(&val) = values.get(ci) {
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
        _ => {
            let indices = state.filtered_process_indices();
            let is_heatmap = matches!(state.era, TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3)
                && !state.fewer_details
                && state.active_tab == EraTab::Processes;
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&proc_idx) = indices.get(row_idx) {
                    let p = &state.processes[proc_idx];
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);

                    let display_name = state.process_display_name(p);

                    if cols.is_empty() {
                        draw_cell_text(buf, w, r, display_name, fg, row_style, false, 8);
                        continue;
                    }

                    let name_col = cols[0].rect;
                    let has_leaf = state.era == TaskMgrEra::Win11WinUi3 && p.efficiency_mode;
                    let name_cell = if has_leaf && name_col.w > 24 {
                        let leaf_x = name_col.right() - 16;
                        let leaf_y = r.y + (r.h - 10) / 2;
                        fill_rect(
                            buf,
                            w,
                            h,
                            EraRect::new(leaf_x, leaf_y, 10, 10),
                            [0x10, 0x7C, 0x10, 0xFF],
                        );
                        EraRect::new(name_col.x, r.y, (name_col.w - 20).max(8), r.h)
                    } else {
                        EraRect::new(name_col.x, r.y, name_col.w, r.h)
                    };
                    draw_cell_text(buf, w, name_cell, display_name, fg, row_style, false, 6);

                    if is_heatmap && cols.len() >= 6 {
                        let cell_fg = if sel { fg } else { [0x18, 0x18, 0x18, 0xFF] };
                        let status_col = cols[1].rect;
                        let status_cell = EraRect::new(status_col.x, r.y, status_col.w, r.h);
                        draw_cell_text(buf, w, status_cell, &p.status, cell_fg, row_style, false, 6);
                        let metrics: [(usize, u8, String); 4] = [
                            (2, p.cpu_pct, format!("{}%", p.cpu_pct)),
                            (3, (p.mem_mb / 8).min(100) as u8, format!("{} MB", p.mem_mb)),
                            (4, (p.disk_mb_s * 10.0) as u8, format!("{:.1} MB/s", p.disk_mb_s)),
                            (5, (p.net_mbps * 4.0) as u8, format!("{:.1} Mbps", p.net_mbps)),
                        ];
                        for (ci, heat, text) in metrics {
                            let c_rect = cols[ci].rect;
                            let cell = EraRect::new(c_rect.x, r.y, c_rect.w, r.h);
                            if !sel {
                                let fill_r = EraRect::new(
                                    c_rect.x + 1,
                                    r.y + 1,
                                    (c_rect.w - 2).max(1),
                                    (r.h - 2).max(1),
                                );
                                fill_rect(buf, w, h, fill_r, heatmap_color(heat));
                            }
                            draw_cell_text(buf, w, cell, &text, cell_fg, row_style, true, 6);
                        }
                    } else if state.active_tab == EraTab::Applications && cols.len() >= 2 {
                        let status_cell = EraRect::new(cols[1].rect.x, r.y, cols[1].rect.w, r.h);
                        draw_cell_text(buf, w, status_cell, &p.status, fg, row_style, cols[1].right_align, 6);
                    } else if cols.len() >= 4 {
                        let cpu_lbl = format!("{:02}", p.cpu_pct);
                        let mem_lbl = format!("{} K", p.mem_mb * 1024);
                        let values: [&str; 3] = [&p.user, &cpu_lbl, &mem_lbl];
                        for (offset, &val) in values.iter().enumerate() {
                            let col = &cols[offset + 1];
                            let cell = EraRect::new(col.rect.x, r.y, col.rect.w, r.h);
                            draw_cell_text(buf, w, cell, val, fg, row_style, col.right_align, 6);
                        }
                    }
                }
            }
        }
    }
}

fn render_performance_tab(
    buf: &mut [u8],
    w: usize,
    h: usize,
    state: &EraTaskMgrState,
    layout: &EraTaskMgrLayout,
) {
    let c = layout.content_rect;
    if matches!(
        state.era,
        TaskMgrEra::WinNt4_2k | TaskMgrEra::WinXpLuna | TaskMgrEra::WinVista7Aero
    ) {
        // Classic green-on-black CPU & Memory history grids with crisp labels.
        let lbl_h = 15;
        let half_h = ((c.h - 24 - lbl_h * 2) / 2).max(16);
        let cpu_last = state.cpu_history.last().copied().unwrap_or(0);
        let mem_last = state.mem_history.last().copied().unwrap_or(0);

        let box_w = (c.w - 20).max(24);
        let cpu_lbl_rect = EraRect::new(c.x + 10, c.y + 4, box_w, lbl_h);
        draw_cell_text(
            buf,
            w,
            cpu_lbl_rect,
            &format!("CPU Usage History ({}%)", cpu_last),
            [0x18, 0x18, 0x18, 0xFF],
            TextStyle::bold(11.0),
            false,
            0,
        );
        let cpu_box = EraRect::new(c.x + 10, cpu_lbl_rect.bottom() + 2, box_w, half_h);
        draw_classic_perf_graph(buf, w, h, cpu_box, &state.cpu_history, [0x00, 0xFF, 0x00, 0xFF]);

        let mem_lbl_rect = EraRect::new(c.x + 10, cpu_box.bottom() + 4, box_w, lbl_h);
        draw_cell_text(
            buf,
            w,
            mem_lbl_rect,
            &format!("PF Usage History ({}%)", mem_last),
            [0x18, 0x18, 0x18, 0xFF],
            TextStyle::bold(11.0),
            false,
            0,
        );
        let mem_top = mem_lbl_rect.bottom() + 2;
        let mem_h = (c.bottom() - 4 - mem_top).clamp(12, half_h);
        let mem_box = EraRect::new(c.x + 10, mem_top, box_w, mem_h);
        draw_classic_perf_graph(buf, w, h, mem_box, &state.mem_history, [0xFF, 0xFF, 0x00, 0xFF]);
    } else {
        // Modern Win 8.1/10/11 sparkline sidebar + large right-hand graph.
        let mut graph_x = c.x + 10;
        for &(res, rect) in &layout.perf_sidebar_items {
            graph_x = graph_x.max(rect.right() + 10);
            let active = res == state.selected_perf;
            let hovered = !active && state.hovered_perf == Some(res);
            fill_rect(
                buf,
                w,
                h,
                rect,
                if active {
                    [0xE5, 0xF3, 0xFF, 0xFF]
                } else if hovered {
                    [0xF0, 0xF6, 0xFC, 0xFF]
                } else {
                    [0xFA, 0xFA, 0xFA, 0xFF]
                },
            );
            stroke_rect(
                buf,
                w,
                h,
                rect,
                if active {
                    [0x00, 0x78, 0xD7, 0xFF]
                } else {
                    [0xE0, 0xE0, 0xE0, 0xFF]
                },
            );
            let top_half = EraRect::new(rect.x, rect.y + 2, rect.w, rect.h / 2 - 2);
            let bot_half = EraRect::new(rect.x, rect.y + rect.h / 2, rect.w, rect.h / 2 - 2);
            draw_cell_text(
                buf,
                w,
                top_half,
                res.label(),
                [0x1A, 0x1A, 0x1A, 0xFF],
                TextStyle::bold(11.0),
                false,
                8,
            );
            let samples = match res {
                PerfResource::Cpu => &state.cpu_history,
                PerfResource::Memory => &state.mem_history,
                PerfResource::Disk => &state.disk_history,
                PerfResource::Ethernet => &state.net_history,
                PerfResource::Gpu => &state.gpu_history,
            };
            let last = samples.last().copied().unwrap_or(0);
            draw_cell_text(
                buf,
                w,
                bot_half,
                &format!("{}%", last),
                [0x55, 0x55, 0x55, 0xFF],
                TextStyle::regular(11.0),
                false,
                8,
            );
        }

        let main_graph = EraRect::new(
            graph_x,
            c.y + 28,
            (c.right() - graph_x - 8).max(20),
            (c.h - 34).max(20),
        );
        let hdr_rect = EraRect::new(main_graph.x, c.y + 6, main_graph.w, 20);
        let samples = match state.selected_perf {
            PerfResource::Cpu => &state.cpu_history,
            PerfResource::Memory => &state.mem_history,
            PerfResource::Disk => &state.disk_history,
            PerfResource::Ethernet => &state.net_history,
            PerfResource::Gpu => &state.gpu_history,
        };
        let last = samples.last().copied().unwrap_or(0);
        draw_cell_text(
            buf,
            w,
            hdr_rect,
            state.selected_perf.label(),
            [0x11, 0x11, 0x11, 0xFF],
            TextStyle::bold(13.0),
            false,
            0,
        );
        draw_cell_text(
            buf,
            w,
            hdr_rect,
            &format!("{}%", last),
            [0x11, 0x7D, 0xBB, 0xFF],
            TextStyle::bold(12.0),
            true,
            0,
        );
        fill_rect(buf, w, h, main_graph, [0xFA, 0xFC, 0xFF, 0xFF]);
        stroke_rect(buf, w, h, main_graph, [0x11, 0x7D, 0xBB, 0xFF]);
        draw_modern_graph_bars(buf, w, h, main_graph, samples, [0x11, 0x7D, 0xBB, 0xFF]);
    }
}

fn draw_classic_perf_graph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: EraRect,
    samples: &[u8],
    line_color: [u8; 4],
) {
    fill_rect(buf, w, h, r, [0x00, 0x00, 0x00, 0xFF]);
    let grid = [0x00, 0x50, 0x00, 0xFF];
    let mut gx = r.x + 12;
    while gx < r.right() {
        fill_rect(buf, w, h, EraRect::new(gx, r.y, 1, r.h), grid);
        gx += 12;
    }
    let mut gy = r.y + 12;
    while gy < r.bottom() {
        fill_rect(buf, w, h, EraRect::new(r.x, gy, r.w, 1), grid);
        gy += 12;
    }
    draw_modern_graph_bars(buf, w, h, r, samples, line_color);
    // Crisp 100% / 0% scale labels strictly inside the black graph frame (zero border clipping).
    if r.w >= 48 && r.h >= 28 {
        let lbl_style = TextStyle::regular(9.0);
        let lbl_col = [0xFF, 0xFF, 0x00, 0xFF];
        let top_rect = EraRect::new(r.x + 3, r.y + 2, (r.w - 6).max(1), 11);
        let bot_rect = EraRect::new(r.x + 3, (r.bottom() - 13).max(r.y + 2), (r.w - 6).max(1), 11);
        draw_cell_text(buf, w, top_rect, "100%", lbl_col, lbl_style, true, 2);
        draw_cell_text(buf, w, bot_rect, "0%", lbl_col, lbl_style, true, 2);
    }
}

fn draw_modern_graph_bars(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: EraRect,
    samples: &[u8],
    color: [u8; 4],
) {
    if samples.is_empty() || r.w <= 4 || r.h <= 4 {
        return;
    }
    let inner_w = (r.w - 4) as usize;
    let inner_h = (r.h - 4).max(1);
    let n = samples.len();
    // Scale samples smoothly across 100% of inner_w at any resized width.
    let area_color = [color[0], color[1], color[2], 42];
    for px in 0..inner_w {
        let t = if inner_w <= 1 {
            0.0
        } else {
            (px as f32) / ((inner_w - 1) as f32) * ((n.saturating_sub(1)) as f32)
        };
        let idx0 = (t.floor() as usize).min(n - 1);
        let idx1 = (idx0 + 1).min(n - 1);
        let frac = t - (idx0 as f32);
        let val = (samples[idx0] as f32) * (1.0 - frac) + (samples[idx1] as f32) * frac;
        let pct = val.clamp(0.0, 100.0);
        let bar_h = ((inner_h as f32) * pct / 100.0).round() as i32;
        let bar_h = bar_h.clamp(1, inner_h);
        let bx = r.x + 2 + px as i32;
        let top_y = r.bottom() - 2 - bar_h;
        // Subtle fill under the curve (alpha-blended) + crisp 2px curve stroke.
        for y in (top_y + 2)..(r.bottom() - 2) {
            if bx >= 0 && y >= 0 && (bx as usize) < w && (y as usize) < h {
                let o = ((y as usize) * w + (bx as usize)) * 4;
                let a = area_color[3] as u32;
                let inv = 255 - a;
                buf[o] = ((area_color[0] as u32 * a + buf[o] as u32 * inv) / 255) as u8;
                buf[o + 1] = ((area_color[1] as u32 * a + buf[o + 1] as u32 * inv) / 255) as u8;
                buf[o + 2] = ((area_color[2] as u32 * a + buf[o + 2] as u32 * inv) / 255) as u8;
                buf[o + 3] = 0xFF;
            }
        }
        fill_rect(buf, w, h, EraRect::new(bx, top_y, 1, 2.min(bar_h)), color);
    }
}

fn render_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: TaskMgrEra,
    btn: &EraButtonHit,
    hovered: bool,
) {
    let r = btn.rect;
    let (bg, border) = match era {
        TaskMgrEra::Win31 => ([0xE0, 0xE0, 0xE0, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        TaskMgrEra::Win9xMe | TaskMgrEra::WinNt4_2k => {
            ([0xD4, 0xD0, 0xC8, 0xFF], [0x40, 0x40, 0x40, 0xFF])
        }
        TaskMgrEra::WinXpLuna => (
            if hovered { [0xFD, 0xFB, 0xF4, 0xFF] } else { [0xF3, 0xF2, 0xEE, 0xFF] },
            if hovered { [0xE6, 0x8B, 0x2C, 0xFF] } else { [0x00, 0x3C, 0x74, 0xFF] },
        ),
        TaskMgrEra::WinVista7Aero => (
            if hovered { [0xE3, 0xF1, 0xFC, 0xFF] } else { [0xEB, 0xF1, 0xF8, 0xFF] },
            if hovered { [0x3C, 0x7F, 0xB1, 0xFF] } else { [0x70, 0x70, 0x70, 0xFF] },
        ),
        TaskMgrEra::Win81_10Fluent => (
            if hovered { [0xE5, 0xF1, 0xFB, 0xFF] } else { [0xE1, 0xE1, 0xE1, 0xFF] },
            if hovered { [0x00, 0x78, 0xD7, 0xFF] } else { [0xAD, 0xAD, 0xAD, 0xFF] },
        ),
        TaskMgrEra::Win11WinUi3 => (
            if hovered { [0xF6, 0xF6, 0xF6, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] },
            if hovered { [0x00, 0x67, 0xC0, 0xFF] } else { [0xD1, 0xD1, 0xD1, 0xFF] },
        ),
    };
    fill_rect(buf, w, h, r, bg);
    stroke_rect(buf, w, h, r, border);

    let style = TextStyle::regular(11.0);
    let text_x = if btn.uac_shield {
        // 4-quadrant Windows Vista/7 UAC elevation shield.
        let sx = r.x + 6;
        let sy = r.y + (r.h - 10) / 2;
        fill_rect(buf, w, h, EraRect::new(sx, sy, 5, 5), [0x1D, 0x70, 0xB8, 0xFF]);
        fill_rect(buf, w, h, EraRect::new(sx + 5, sy, 5, 5), [0xF2, 0xC8, 0x11, 0xFF]);
        fill_rect(buf, w, h, EraRect::new(sx, sy + 5, 5, 5), [0xF2, 0xC8, 0x11, 0xFF]);
        fill_rect(buf, w, h, EraRect::new(sx + 5, sy + 5, 5, 5), [0x10, 0x7C, 0x10, 0xFF]);
        sx + 14
    } else if btn.leaf_icon {
        let lx = r.x + 6;
        let ly = r.y + (r.h - 9) / 2;
        fill_rect(buf, w, h, EraRect::new(lx, ly, 9, 9), [0x10, 0x7C, 0x10, 0xFF]);
        lx + 13
    } else {
        let tw = measure_text_px(btn.label, style);
        r.x + ((r.w - tw) / 2).max(4)
    };

    draw_text_rgba32(
        buf,
        w,
        text_x,
        center_text_y(r, style),
        btn.label,
        [0x00, 0x00, 0x00, 0xFF],
        style,
        r.right() - 4,
    );
}

fn render_status_bar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    state: &EraTaskMgrState,
    sb: EraRect,
) {
    fill_rect(buf, w, h, sb, [0xD4, 0xD0, 0xC8, 0xFF]);
    fill_rect(
        buf,
        w,
        h,
        EraRect::new(sb.x, sb.y, sb.w, 1),
        [0x80, 0x80, 0x80, 0xFF],
    );
    let total_cpu: u32 = state.processes.iter().map(|p| p.cpu_pct as u32).sum::<u32>().min(100);
    let total_mem_k: u32 = state.processes.iter().map(|p| p.mem_mb * 1024).sum();
    let p1 = format!("Processes: {}", state.processes.len());
    let p2 = format!("CPU Usage: {}%", total_cpu);
    let p3 = if state.era == TaskMgrEra::WinVista7Aero {
        let mem_pct = ((total_mem_k as u64 * 100) / 2_097_152).min(100);
        format!("Physical Memory: {}%", mem_pct)
    } else {
        format!("Commit Charge: {}K / 2097152K", total_mem_k)
    };
    // Weighted panes reserve 16px on the right for the bottom-right resize grip and give
    // Commit Charge / Physical Memory room so text never clips or collides with the grip.
    let grip_w = 16;
    let usable_w = (sb.w - grip_w).max(90);
    let w1 = (usable_w * 25 / 100).max(60);
    let w2 = (usable_w * 25 / 100).max(60);
    let w3 = (usable_w - w1 - w2).max(60);
    let sb_style = TextStyle::regular(11.0);
    let pane1 = EraRect::new(sb.x, sb.y, w1, sb.h);
    let pane2 = EraRect::new(sb.x + w1, sb.y, w2, sb.h);
    let pane3 = EraRect::new(sb.x + w1 + w2, sb.y, w3, sb.h);
    draw_cell_text(buf, w, pane1, &p1, [0, 0, 0, 255], sb_style, false, 6);
    fill_rect(buf, w, h, EraRect::new(pane2.x, sb.y + 3, 1, (sb.h - 6).max(1)), [0xA0, 0xA0, 0xA0, 0xFF]);
    draw_cell_text(buf, w, pane2, &p2, [0, 0, 0, 255], sb_style, false, 6);
    fill_rect(buf, w, h, EraRect::new(pane3.x, sb.y + 3, 1, (sb.h - 6).max(1)), [0xA0, 0xA0, 0xA0, 0xFF]);
    draw_cell_text(buf, w, pane3, &p3, [0, 0, 0, 255], sb_style, false, 6);
}

fn row_colors(era: TaskMgrEra, selected: bool) -> ([u8; 4], [u8; 4]) {
    if !selected {
        return ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF]);
    }
    match era {
        TaskMgrEra::Win81_10Fluent => ([0xCC, 0xE8, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        TaskMgrEra::Win11WinUi3 => ([0xE5, 0xF1, 0xFB, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        _ => ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]),
    }
}

fn heatmap_color(pct: u8) -> [u8; 4] {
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

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: EraRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = r.right().min(w as i32).max(0) as usize;
    let y1 = r.bottom().min(h as i32).max(0) as usize;
    for y in y0..y1 {
        for x in x0..x1 {
            let idx = (y * w + x) * 4;
            if idx + 3 < buf.len() {
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: EraRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, EraRect::new(r.x, r.y, r.w, 1), rgba);
    fill_rect(buf, w, h, EraRect::new(r.x, r.bottom() - 1, r.w, 1), rgba);
    fill_rect(buf, w, h, EraRect::new(r.x, r.y, 1, r.h), rgba);
    fill_rect(buf, w, h, EraRect::new(r.right() - 1, r.y, 1, r.h), rgba);
}

fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || (x as usize) >= w || (y as usize) >= h {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 3 < buf.len() {
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

fn draw_line_px(
    buf: &mut [u8],
    w: usize,
    h: usize,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    rgba: [u8; 4],
) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        put_px(buf, w, h, x0, y0, rgba);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

fn draw_circle_outline(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    r: i32,
    rgba: [u8; 4],
) {
    let mut x = r;
    let mut y = 0;
    let mut err = 1 - x;
    while x >= y {
        for (px, py) in [
            (cx + x, cy + y),
            (cx + y, cy + x),
            (cx - y, cy + x),
            (cx - x, cy + y),
            (cx - x, cy - y),
            (cx - y, cy - x),
            (cx + y, cy - x),
            (cx + x, cy - y),
        ] {
            put_px(buf, w, h, px, py, rgba);
        }
        y += 1;
        if err < 0 {
            err += 2 * y + 1;
        } else {
            x -= 1;
            err += 2 * (y - x) + 1;
        }
    }
}

/// Renders a crisp 14x14 Fluent vector line icon for a Win11 Task Manager navigation rail item.
fn draw_win11_nav_icon(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    tab: EraTab,
    rgba: [u8; 4],
) {
    match tab {
        EraTab::Processes => {
            // 2x2 grid of Fluent tiles.
            stroke_rect(buf, w, h, EraRect::new(x + 1, y + 1, 5, 5), rgba);
            stroke_rect(buf, w, h, EraRect::new(x + 8, y + 1, 5, 5), rgba);
            stroke_rect(buf, w, h, EraRect::new(x + 1, y + 8, 5, 5), rgba);
            stroke_rect(buf, w, h, EraRect::new(x + 8, y + 8, 5, 5), rgba);
        }
        EraTab::Performance => {
            // ECG pulse waveform.
            draw_line_px(buf, w, h, x, y + 8, x + 3, y + 8, rgba);
            draw_line_px(buf, w, h, x + 3, y + 8, x + 5, y + 2, rgba);
            draw_line_px(buf, w, h, x + 5, y + 2, x + 8, y + 12, rgba);
            draw_line_px(buf, w, h, x + 8, y + 12, x + 10, y + 6, rgba);
            draw_line_px(buf, w, h, x + 10, y + 6, x + 11, y + 8, rgba);
            draw_line_px(buf, w, h, x + 11, y + 8, x + 13, y + 8, rgba);
        }
        EraTab::AppHistory => {
            // Clock circle with hands.
            draw_circle_outline(buf, w, h, x + 7, y + 7, 6, rgba);
            draw_line_px(buf, w, h, x + 7, y + 7, x + 7, y + 3, rgba);
            draw_line_px(buf, w, h, x + 7, y + 7, x + 10, y + 9, rgba);
        }
        EraTab::Startup => {
            // Speedometer arc with needle.
            let cx = x + 7;
            let cy = y + 8;
            let mut px = 6;
            let mut py = 0;
            let mut err = 1 - px;
            while px >= py {
                for (dx, dy) in [
                    (px, py),
                    (py, px),
                    (-py, px),
                    (-px, py),
                    (-px, -py),
                    (-py, -px),
                    (py, -px),
                    (px, -py),
                ] {
                    if dy <= 2 {
                        put_px(buf, w, h, cx + dx, cy + dy, rgba);
                    }
                }
                py += 1;
                if err < 0 {
                    err += 2 * py + 1;
                } else {
                    px -= 1;
                    err += 2 * (py - px) + 1;
                }
            }
            draw_line_px(buf, w, h, cx, cy, x + 10, y + 4, rgba);
            fill_rect(buf, w, h, EraRect::new(x + 6, y + 8, 3, 2), rgba);
        }
        EraTab::Users => {
            // Person silhouette (head circle + shoulder arch).
            draw_circle_outline(buf, w, h, x + 7, y + 4, 3, rgba);
            draw_line_px(buf, w, h, x + 2, y + 13, x + 3, y + 10, rgba);
            draw_line_px(buf, w, h, x + 3, y + 10, x + 5, y + 9, rgba);
            draw_line_px(buf, w, h, x + 5, y + 9, x + 9, y + 9, rgba);
            draw_line_px(buf, w, h, x + 9, y + 9, x + 11, y + 10, rgba);
            draw_line_px(buf, w, h, x + 11, y + 10, x + 12, y + 13, rgba);
        }
        EraTab::Details => {
            // 3-row bulleted list lines.
            for row_y in [y + 3, y + 7, y + 11] {
                fill_rect(buf, w, h, EraRect::new(x + 1, row_y, 2, 1), rgba);
                fill_rect(buf, w, h, EraRect::new(x + 5, row_y, 8, 1), rgba);
            }
        }
        EraTab::Services => {
            // Gear/cog: outer ring, inner hub, and 8 perimeter teeth.
            draw_circle_outline(buf, w, h, x + 7, y + 7, 4, rgba);
            draw_circle_outline(buf, w, h, x + 7, y + 7, 2, rgba);
            fill_rect(buf, w, h, EraRect::new(x + 6, y + 1, 2, 2), rgba);
            fill_rect(buf, w, h, EraRect::new(x + 6, y + 11, 2, 2), rgba);
            fill_rect(buf, w, h, EraRect::new(x + 1, y + 6, 2, 2), rgba);
            fill_rect(buf, w, h, EraRect::new(x + 11, y + 6, 2, 2), rgba);
            for (tx, ty) in [
                (x + 3, y + 3),
                (x + 4, y + 3),
                (x + 11, y + 3),
                (x + 10, y + 3),
                (x + 3, y + 11),
                (x + 4, y + 11),
                (x + 11, y + 11),
                (x + 10, y + 11),
            ] {
                put_px(buf, w, h, tx, ty, rgba);
            }
        }
        EraTab::Applications => {
            stroke_rect(buf, w, h, EraRect::new(x + 1, y + 2, 12, 10), rgba);
            fill_rect(buf, w, h, EraRect::new(x + 1, y + 4, 12, 1), rgba);
        }
        EraTab::Networking => {
            fill_rect(buf, w, h, EraRect::new(x + 2, y + 9, 2, 4), rgba);
            fill_rect(buf, w, h, EraRect::new(x + 6, y + 6, 2, 7), rgba);
            fill_rect(buf, w, h, EraRect::new(x + 10, y + 3, 2, 10), rgba);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_7_taskmgr_eras_have_exact_tab_counts_and_chrome() {
        assert_eq!(TaskMgrEra::Win31.tabs().len(), 0);
        assert_eq!(TaskMgrEra::Win9xMe.tabs().len(), 0);
        assert_eq!(TaskMgrEra::WinNt4_2k.tabs().len(), 3);
        assert_eq!(TaskMgrEra::WinXpLuna.tabs().len(), 5);
        assert_eq!(TaskMgrEra::WinVista7Aero.tabs().len(), 6);
        assert_eq!(TaskMgrEra::Win81_10Fluent.tabs().len(), 7);
        assert_eq!(TaskMgrEra::Win11WinUi3.tabs().len(), 7);

        let w31 = compute_era_taskmgr_layout(&EraTaskMgrState::with_sample_data(TaskMgrEra::Win31), 360, 260);
        let w31_labels: Vec<&str> = w31.buttons.iter().map(|b| b.label).collect();
        assert_eq!(
            w31_labels,
            vec!["Switch To", "End Task", "Cancel", "Cascade", "Tile", "Arrange Icons"]
        );

        let w9x = compute_era_taskmgr_layout(&EraTaskMgrState::with_sample_data(TaskMgrEra::Win9xMe), 360, 260);
        let w9x_labels: Vec<&str> = w9x.buttons.iter().map(|b| b.label).collect();
        assert_eq!(w9x_labels, vec!["End Task", "Shut Down", "Cancel"]);

        let mut vista = EraTaskMgrState::with_sample_data(TaskMgrEra::WinVista7Aero);
        vista.active_tab = EraTab::Processes;
        let vista_layout = compute_era_taskmgr_layout(&vista, 520, 400);
        assert!(vista_layout.buttons.iter().any(|b| b.id == EraButtonId::ShowAllUsers && b.uac_shield));

        vista.active_tab = EraTab::Performance;
        let vista_perf = compute_era_taskmgr_layout(&vista, 520, 400);
        assert!(vista_perf.buttons.iter().any(|b| b.id == EraButtonId::ResourceMonitor));
    }

    #[test]
    fn win10_fewer_details_and_sparkline_sidebar_work() {
        let mut s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win81_10Fluent);
        let full = compute_era_taskmgr_layout(&s, 640, 420);
        assert_eq!(full.tabs.len(), 7);

        let toggle_btn = full
            .buttons
            .iter()
            .find(|b| b.id == EraButtonId::FewerMoreDetails)
            .unwrap();
        let act = s.handle_click(toggle_btn.rect.x + 5, toggle_btn.rect.y + 5, 640, 420);
        assert_eq!(act, EraTaskMgrAction::ToggleFewerDetails(true));
        let compact = compute_era_taskmgr_layout(&s, 640, 420);
        assert!(compact.tabs.is_empty());

        // Toggle back and switch to Performance tab.
        s.fewer_details = false;
        s.active_tab = EraTab::Performance;
        let perf = compute_era_taskmgr_layout(&s, 640, 420);
        assert_eq!(perf.perf_sidebar_items.len(), 5);
        let gpu_rect = perf
            .perf_sidebar_items
            .iter()
            .find(|(res, _)| *res == PerfResource::Gpu)
            .unwrap()
            .1;
        let act2 = s.handle_click(gpu_rect.x + 4, gpu_rect.y + 4, 640, 420);
        assert_eq!(act2, EraTaskMgrAction::SelectPerfResource(PerfResource::Gpu));
    }

    #[test]
    fn win11_search_efficiency_mode_and_rendering_across_all_eras() {
        let mut s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win11WinUi3);
        let layout = compute_era_taskmgr_layout(&s, 720, 480);
        assert!(layout.nav_rail_rect.is_some());
        assert!(layout.search_bar_rect.is_some());
        assert!(layout.buttons.iter().any(|b| b.id == EraButtonId::EfficiencyMode && b.leaf_icon));

        // Focus search bar and type "edge"
        let sb = layout.search_bar_rect.unwrap();
        s.handle_click(sb.x + 10, sb.y + 10, 720, 480);
        for c in "edge".chars() {
            s.handle_key(c as u32, Some(c));
        }
        assert_eq!(s.filtered_process_indices().len(), 1);

        // Toggle Efficiency Mode on the filtered msedge.exe row
        let eff_btn = layout
            .buttons
            .iter()
            .find(|b| b.id == EraButtonId::EfficiencyMode)
            .unwrap();
        let act = s.handle_click(eff_btn.rect.x + 5, eff_btn.rect.y + 5, 720, 480);
        assert_eq!(act, EraTaskMgrAction::ToggleEfficiencyMode(2440, false));

        // Render every single era and confirm non-blank output
        for era in TaskMgrEra::ALL {
            let st = EraTaskMgrState::with_sample_data(era);
            let px = render_era_taskmgr_rgba32(&st, 640, 420);
            assert_eq!(px.len(), 640 * 420 * 4);
            let non_uniform = px.chunks_exact(4).any(|p| p != &px[0..4]);
            assert!(non_uniform, "rendered frame for {:?} should contain drawn chrome", era);
        }
    }

    #[test]
    fn clickable_column_sorting_name_cpu_memory_disk_and_toggle() {
        let mut s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win11WinUi3);
        let layout = compute_era_taskmgr_layout(&s, 720, 480);

        let click_col = |st: &mut EraTaskMgrState, target: EraSortColumn| -> EraTaskMgrAction {
            let lay = compute_era_taskmgr_layout(st, 720, 480);
            let col = lay
                .header_columns
                .iter()
                .find(|c| c.column == target)
                .unwrap_or_else(|| panic!("missing column {:?}", target));
            st.handle_click(col.rect.x + col.rect.w / 2, col.rect.y + col.rect.h / 2, 720, 480)
        };

        assert!(layout.header_columns.len() >= 5);

        // First click on Name -> ascending A-Z (cmd.exe first).
        let act = click_col(&mut s, EraSortColumn::Name);
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Name, false));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].name, "cmd.exe");
        // Selection followed explorer.exe (pid 1204) after re-sort.
        assert_eq!(s.selected_pid(), Some(1204));

        // Second click on Name -> descending Z-A (System first).
        let act = click_col(&mut s, EraSortColumn::Name);
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Name, true));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].name, "System");

        // First click on CPU -> descending highest first (msedge.exe 28% first).
        let act = click_col(&mut s, EraSortColumn::Cpu);
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Cpu, true));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].name, "msedge.exe");
        assert_eq!(s.processes[idx[1]].name, "svchost.exe");

        // Second click on CPU -> ascending lowest first (cmd.exe 0% first).
        let act = click_col(&mut s, EraSortColumn::Cpu);
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Cpu, false));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].name, "cmd.exe");

        // Click Memory -> descending highest first (msedge.exe 482 MB, explorer.exe 78 MB).
        let act = click_col(&mut s, EraSortColumn::Memory);
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Memory, true));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].name, "msedge.exe");
        assert_eq!(s.processes[idx[1]].name, "explorer.exe");

        // Click Disk -> descending highest first (msedge.exe 4.5, System 2.1, svchost.exe 1.8).
        let act = click_col(&mut s, EraSortColumn::Disk);
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Disk, true));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].name, "msedge.exe");
        assert_eq!(s.processes[idx[1]].name, "System");
        assert_eq!(s.processes[idx[2]].name, "svchost.exe");

        // Render sorted frame to confirm sort chevron and cells render cleanly.
        let px = render_era_taskmgr_rgba32(&s, 720, 480);
        assert_eq!(px.len(), 720 * 480 * 4);
    }

    #[test]
    fn crisp_column_alignment_and_narrow_viewport_non_overlap() {
        for &(w, h) in &[(720, 480), (420, 320), (300, 240)] {
            for era in TaskMgrEra::ALL {
                let mut s = EraTaskMgrState::with_sample_data(era);
                let tabs_to_check: Vec<EraTab> = if era.tabs().is_empty() {
                    vec![era.default_tab()]
                } else {
                    era.tabs().to_vec()
                };
                for tab in tabs_to_check {
                    s.active_tab = tab;
                    let layout = compute_era_taskmgr_layout(&s, w, h);

                    // All tabs must stay strictly inside viewport width without overlapping.
                    if !era.has_left_nav_rail() {
                        for pair in layout.tabs.windows(2) {
                            assert!(
                                pair[0].rect.right() <= pair[1].rect.x,
                                "tabs overlap in {:?} at {}x{}",
                                era,
                                w,
                                h
                            );
                        }
                        if let Some(last_tab) = layout.tabs.last() {
                            assert!(
                                last_tab.rect.right() <= layout.width,
                                "tab overflows right edge in {:?} at {}x{}: {} > {}",
                                era,
                                w,
                                h,
                                last_tab.rect.right(),
                                layout.width
                            );
                        }
                    }

                    // Every table header must be partitioned into contiguous non-overlapping columns.
                    if let Some(hdr) = layout.list_header_rect {
                        assert!(
                            !layout.header_columns.is_empty(),
                            "expected header_columns for {:?} tab {:?}",
                            era,
                            tab
                        );
                        assert_eq!(layout.header_columns.first().unwrap().rect.x, hdr.x);
                        assert_eq!(layout.header_columns.last().unwrap().rect.right(), hdr.right());
                        for col in &layout.header_columns {
                            assert!(col.rect.w > 0);
                            assert_eq!(col.rect.y, hdr.y);
                            assert_eq!(col.rect.h, hdr.h);
                        }
                        for pair in layout.header_columns.windows(2) {
                            assert_eq!(pair[0].rect.right(), pair[1].rect.x);
                        }
                    }

                    // Verify vertical centering places 11px text cleanly inside every row rect.
                    let style = TextStyle::regular(11.0);
                    for &(_, r) in &layout.row_rects {
                        let ty = center_text_y(r, style);
                        assert!(ty >= r.y + 1, "text top clipped in row {:?}", r);
                        assert!(
                            ty + text_line_height(style) <= r.bottom(),
                            "text bottom clipped in row {:?} (ty={})",
                            r,
                            ty
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn live_end_task_respects_sorted_order_and_tab_guard() {
        let mut s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win11WinUi3);
        // Sort by CPU descending -> row 0 is msedge.exe (2440), row 1 is svchost.exe (620).
        s.sort_by_column(EraSortColumn::Cpu);
        let layout = compute_era_taskmgr_layout(&s, 720, 480);

        // Click row 0 explicitly, then click End task button.
        let r0 = layout.row_rects[0].1;
        s.handle_click(r0.x + 12, r0.y + r0.h / 2, 720, 480);
        let end_btn = layout
            .buttons
            .iter()
            .find(|b| b.id == EraButtonId::EndTask)
            .unwrap();
        let act = s.handle_click(
            end_btn.rect.x + end_btn.rect.w / 2,
            end_btn.rect.y + end_btn.rect.h / 2,
            720,
            480,
        );
        assert_eq!(act, EraTaskMgrAction::EndTask(2440));
        assert!(!s.processes.iter().any(|p| p.pid == 2440));

        // Now row 0 is svchost.exe (620); pressing Delete terminates it live.
        assert_eq!(s.selected_pid(), Some(620));
        let act_del = s.handle_key(0x2E, None);
        assert_eq!(act_del, EraTaskMgrAction::EndTask(620));
        assert!(!s.processes.iter().any(|p| p.pid == 620));

        // On non-process tabs (Services, Users, Performance), End Task must not kill processes.
        let remaining_before = s.processes.len();
        for non_proc_tab in [EraTab::Services, EraTab::Users, EraTab::Performance] {
            s.active_tab = non_proc_tab;
            s.selected_row = Some(0);
            let act_none = s.handle_key(0x2E, None);
            assert_eq!(act_none, EraTaskMgrAction::None);
            assert_eq!(s.processes.len(), remaining_before);
        }
    }

    #[test]
    fn tab_switching_all_tabs_and_rendering_every_tab() {
        for era in [
            TaskMgrEra::WinXpLuna,
            TaskMgrEra::WinVista7Aero,
            TaskMgrEra::Win81_10Fluent,
            TaskMgrEra::Win11WinUi3,
        ] {
            let mut s = EraTaskMgrState::with_sample_data(era);
            let expected_tabs = era.tabs();
            for &target_tab in expected_tabs {
                let layout = compute_era_taskmgr_layout(&s, 680, 440);
                let hit = layout
                    .tabs
                    .iter()
                    .find(|t| t.tab == target_tab)
                    .unwrap_or_else(|| panic!("tab {:?} missing in {:?}", target_tab, era));
                let act = s.handle_click(
                    hit.rect.x + hit.rect.w / 2,
                    hit.rect.y + hit.rect.h / 2,
                    680,
                    440,
                );
                assert_eq!(act, EraTaskMgrAction::SwitchTab(target_tab));
                assert_eq!(s.active_tab, target_tab);

                let px = render_era_taskmgr_rgba32(&s, 680, 440);
                assert_eq!(px.len(), 680 * 440 * 4);
                let non_uniform = px.chunks_exact(4).any(|p| p != &px[0..4]);
                assert!(non_uniform, "rendered tab {:?} in {:?} should not be blank", target_tab, era);
            }
        }
    }

    #[test]
    fn responsive_resize_across_all_eras_and_viewports() {
        let sizes = [(240, 180), (320, 240), (480, 360), (800, 600), (1440, 900)];
        for era in TaskMgrEra::ALL {
            for &(w, h) in &sizes {
                let mut s = EraTaskMgrState::with_sample_data(era);
                let tabs_to_check: Vec<EraTab> = if era.tabs().is_empty() {
                    vec![s.active_tab]
                } else {
                    vec![
                        era.tabs()[0],
                        if era.tabs().contains(&EraTab::Performance) {
                            EraTab::Performance
                        } else {
                            era.tabs()[0]
                        },
                    ]
                };
                for tab in tabs_to_check {
                    s.active_tab = tab;
                    let layout = compute_era_taskmgr_layout(&s, w, h);
                    assert_eq!(layout.width, w);
                    assert_eq!(layout.height, h);
                    assert!(
                        layout.content_rect.right() <= w && layout.content_rect.bottom() <= h,
                        "{era:?} {tab:?} at {w}x{h}: content_rect {:?} overflowed",
                        layout.content_rect
                    );
                    if let Some(sb) = layout.search_bar_rect {
                        assert!(sb.right() <= w, "{era:?} at {w}x{h}: search_bar overflowed");
                    }
                    for pair in layout.buttons.windows(2) {
                        if pair[0].rect.y == pair[1].rect.y {
                            assert!(
                                pair[0].rect.right() <= pair[1].rect.x + 1,
                                "{era:?} {tab:?} at {w}x{h}: buttons {:?} and {:?} overlapped",
                                pair[0].label,
                                pair[1].label
                            );
                        }
                    }
                    for btn in &layout.buttons {
                        assert!(
                            btn.rect.x >= 0 && btn.rect.right() <= w,
                            "{era:?} {tab:?} at {w}x{h}: button {:?} ({:?}) overflowed",
                            btn.label,
                            btn.rect
                        );
                    }
                    for col in &layout.header_columns {
                        assert!(
                            col.rect.right() <= w,
                            "{era:?} {tab:?} at {w}x{h}: column {:?} overflowed",
                            col.label
                        );
                    }
                    let px = render_era_taskmgr_rgba32(&s, w as u32, h as u32);
                    assert_eq!(px.len(), (w as usize) * (h as usize) * 4);
                    assert!(
                        px.chunks_exact(4).any(|p| p != &px[0..4]),
                        "{era:?} {tab:?} at {w}x{h} rendered blank"
                    );
                }
            }
        }
    }

    #[test]
    fn live_telemetry_ticks_update_cpu_memory_graphs_and_frames() {
        let mut s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win11WinUi3);
        // Verify switching across Processes, Performance, Users, Details, Services.
        for tab in [
            EraTab::Processes,
            EraTab::Performance,
            EraTab::Users,
            EraTab::Details,
            EraTab::Services,
        ] {
            let layout = compute_era_taskmgr_layout(&s, 860, 560);
            let hit = layout
                .tabs
                .iter()
                .find(|t| t.tab == tab)
                .expect("tab present in Win11 layout");
            let act = s.handle_click(
                hit.rect.x + hit.rect.w / 2,
                hit.rect.y + hit.rect.h / 2,
                860,
                560,
            );
            assert_eq!(act, EraTaskMgrAction::SwitchTab(tab));
            assert_eq!(s.active_tab, tab);
        }

        // Switch to Performance tab and verify live CPU & Memory ticks change graph frames.
        s.active_tab = EraTab::Performance;
        s.selected_perf = PerfResource::Cpu;
        let cpu_before = render_era_taskmgr_rgba32(&s, 860, 560);
        let len_before = s.cpu_history.len();
        for _ in 0..5 {
            s.tick_telemetry();
        }
        assert_eq!(s.cpu_history.len(), (len_before + 5).min(60));
        let cpu_after = render_era_taskmgr_rgba32(&s, 860, 560);
        assert_ne!(cpu_before, cpu_after, "CPU graph ticks must update rendered frame");

        // Switch to Memory graph and verify ring buffer cap at 60 samples.
        s.selected_perf = PerfResource::Memory;
        let mem_before = render_era_taskmgr_rgba32(&s, 860, 560);
        for _ in 0..70 {
            s.tick_telemetry();
        }
        assert_eq!(s.cpu_history.len(), 60);
        assert_eq!(s.mem_history.len(), 60);
        let mem_after = render_era_taskmgr_rgba32(&s, 860, 560);
        assert_ne!(mem_before, mem_after, "Memory graph ticks must update rendered frame");
    }

    #[test]
    fn win11_nav_rail_renders_14x14_vector_fluent_icons() {
        let s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win11WinUi3);
        let w = 860usize;
        let h = 560usize;
        let layout = compute_era_taskmgr_layout(&s, w as i32, h as i32);
        let buf = render_era_taskmgr_rgba32(&s, w as u32, h as u32);
        assert_eq!(layout.tabs.len(), 7);
        for hit in &layout.tabs {
            let active = hit.tab == s.active_tab;
            let expected_rgba = if active {
                [0x00, 0x67, 0xC0, 0xFF]
            } else {
                [0x1A, 0x1A, 0x1A, 0xFF]
            };
            let icon_x = hit.rect.x + 11;
            let icon_y = hit.rect.y + (hit.rect.h - 14) / 2;
            let mut matched = 0usize;
            for py in icon_y..(icon_y + 14) {
                for px in icon_x..(icon_x + 14) {
                    let idx = (py as usize * w + px as usize) * 4;
                    if buf[idx..idx + 4] == expected_rgba {
                        matched += 1;
                    }
                }
            }
            assert!(
                matched >= 16,
                "expected crisp 14x14 vector icon for {:?}, got only {} pixels",
                hit.tab,
                matched
            );
        }
    }

    #[test]
    fn status_column_sorting_column_resizing_and_hover_states() {
        let mut s = EraTaskMgrState::with_sample_data(TaskMgrEra::Win11WinUi3);
        s.processes[0].status = "Suspended".to_string();
        let layout = compute_era_taskmgr_layout(&s, 760, 480);
        let status_col = layout
            .header_columns
            .iter()
            .find(|c| c.column == EraSortColumn::Status)
            .expect("Status column present on Win11 Processes tab");
        let act = s.handle_click(
            status_col.rect.x + status_col.rect.w / 2,
            status_col.rect.y + status_col.rect.h / 2,
            760,
            480,
        );
        assert_eq!(act, EraTaskMgrAction::SortColumn(EraSortColumn::Status, false));
        let idx = s.filtered_process_indices();
        assert_eq!(s.processes[idx[0]].status, "Running");
        assert_eq!(s.processes[*idx.last().unwrap()].status, "Suspended");

        // Column divider drag resizing updates column width and keeps total width exact.
        let orig_w = status_col.rect.w;
        let div_x = status_col.rect.right();
        s.handle_click(div_x - 1, status_col.rect.y + 8, 760, 480);
        assert!(s.resizing_column.is_some());
        assert!(s.handle_mouse_move(div_x + 28, status_col.rect.y + 8, 760, 480));
        s.handle_mouse_up();
        assert!(s.resizing_column.is_none());
        let resized = compute_era_taskmgr_layout(&s, 760, 480);
        let resized_status = resized
            .header_columns
            .iter()
            .find(|c| c.column == EraSortColumn::Status)
            .unwrap();
        assert!(resized_status.rect.w > orig_w);
        assert_eq!(
            resized.header_columns.last().unwrap().rect.right(),
            resized.list_header_rect.unwrap().right()
        );

        // Hover tracking updates hovered tab/column/button cleanly.
        let perf_tab = resized
            .tabs
            .iter()
            .find(|t| t.tab == EraTab::Performance)
            .unwrap();
        assert!(s.handle_mouse_move(
            perf_tab.rect.x + 10,
            perf_tab.rect.y + 10,
            760,
            480
        ));
        assert_eq!(s.hovered_tab, Some(EraTab::Performance));
    }
}
