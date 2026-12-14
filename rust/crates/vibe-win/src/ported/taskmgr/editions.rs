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

    /// Returns indices into `self.processes` matching the current era, tab, user filter, and search query.
    pub fn filtered_process_indices(&self) -> Vec<usize> {
        let q = self.search_query.trim().to_ascii_lowercase();
        let apps_only = matches!(self.era, TaskMgrEra::Win31 | TaskMgrEra::Win9xMe)
            || (self.era == TaskMgrEra::Win81_10Fluent && self.fewer_details)
            || self.active_tab == EraTab::Applications;

        self.processes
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
            .collect()
    }

    fn visible_row_count(&self) -> usize {
        match self.active_tab {
            EraTab::Services => self.services.len(),
            EraTab::Startup => self.startup_apps.len(),
            EraTab::Performance => 0,
            _ => self.filtered_process_indices().len(),
        }
    }

    fn selected_pid(&self) -> Option<u32> {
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
                if let Some(row) = self.selected_row {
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

    let btn_gap = 10;
    let bw = ((w - pad * 2 - btn_gap * 2) / 3).max(76);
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
            rect: EraRect::new(pad + (bw + btn_gap) * 2, by, bw, btn_h),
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
    let buttons = vec![
        EraButtonHit {
            id: EraButtonId::FewerMoreDetails,
            label: "v More details",
            rect: EraRect::new(pad, by, 114, 24),
            uac_shield: false,
            leaf_icon: false,
        },
        EraButtonHit {
            id: EraButtonId::EndTask,
            label: "End task",
            rect: EraRect::new(w - pad - 86, by, 86, 24),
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
    let mut tabs = Vec::new();
    let mut tx = pad;
    let style = TextStyle::regular(11.0);
    for &tab in state.era.tabs() {
        let tw = (measure_text_px(tab.label(state.era), style) + 16).max(58);
        tabs.push(EraTabHit {
            tab,
            rect: EraRect::new(tx, tab_y, tw, tab_h),
        });
        tx += tw + 2;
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
    let mut row_rects = Vec::new();

    if state.active_tab == EraTab::Performance && state.era == TaskMgrEra::Win81_10Fluent {
        let side_w = 148.min(content_rect.w / 3);
        let item_h = 44;
        for (idx, &res) in PerfResource::ALL.iter().enumerate() {
            let iy = content_rect.y + 4 + (idx as i32) * (item_h + 4);
            if iy + item_h <= content_rect.bottom() {
                perf_sidebar_items.push((
                    res,
                    EraRect::new(content_rect.x + 4, iy, side_w - 8, item_h),
                ));
            }
        }
    } else if state.active_tab != EraTab::Performance {
        let hdr_h = 22;
        list_header_rect = Some(EraRect::new(
            content_rect.x + 2,
            content_rect.y + 2,
            content_rect.w - 4,
            hdr_h,
        ));
        let row_h = if state.era == TaskMgrEra::Win81_10Fluent {
            22
        } else {
            19
        };
        let count = state.visible_row_count();
        for i in 0..count {
            let ry = content_rect.y + 2 + hdr_h + (i as i32) * row_h;
            if ry + row_h <= content_rect.bottom() - 2 {
                row_rects.push((i, EraRect::new(content_rect.x + 2, ry, content_rect.w - 4, row_h)));
            }
        }
    }

    let by = content_rect.bottom() + 6;
    let mut buttons = Vec::new();

    match state.era {
        TaskMgrEra::Win81_10Fluent => {
            buttons.push(EraButtonHit {
                id: EraButtonId::FewerMoreDetails,
                label: "^ Fewer details",
                rect: EraRect::new(pad, by, 118, 24),
                uac_shield: false,
                leaf_icon: false,
            });
            if matches!(state.active_tab, EraTab::Processes | EraTab::Details) {
                buttons.push(EraButtonHit {
                    id: EraButtonId::EndTask,
                    label: "End task",
                    rect: EraRect::new(w - pad - 86, by, 86, 24),
                    uac_shield: false,
                    leaf_icon: false,
                });
            } else if state.active_tab == EraTab::Performance {
                buttons.push(EraButtonHit {
                    id: EraButtonId::ResourceMonitor,
                    label: "Open Resource Monitor",
                    rect: EraRect::new(w - pad - 156, by, 156, 24),
                    uac_shield: false,
                    leaf_icon: false,
                });
            }
        }
        _ => match state.active_tab {
            EraTab::Applications => {
                let bw = 82;
                let gap = 6;
                let x3 = w - pad - bw;
                let x2 = x3 - gap - bw;
                let x1 = x2 - gap - bw;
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
                if state.era == TaskMgrEra::WinVista7Aero {
                    buttons.push(EraButtonHit {
                        id: EraButtonId::ShowAllUsers,
                        label: "Show processes from all users",
                        rect: EraRect::new(pad, by, 210, 23),
                        uac_shield: true,
                        leaf_icon: false,
                    });
                }
                buttons.push(EraButtonHit {
                    id: EraButtonId::EndProcess,
                    label: "End Process",
                    rect: EraRect::new(w - pad - 96, by, 96, 23),
                    uac_shield: false,
                    leaf_icon: false,
                });
            }
            EraTab::Performance => {
                if state.era == TaskMgrEra::WinVista7Aero {
                    buttons.push(EraButtonHit {
                        id: EraButtonId::ResourceMonitor,
                        label: "Resource Monitor...",
                        rect: EraRect::new(w - pad - 134, by, 134, 23),
                        uac_shield: false,
                        leaf_icon: false,
                    });
                }
            }
            EraTab::Services => {
                buttons.push(EraButtonHit {
                    id: EraButtonId::ServicesMsc,
                    label: "Services...",
                    rect: EraRect::new(w - pad - 92, by, 92, 23),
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
        row_rects,
        buttons,
        status_bar_rect,
    }
}

fn compute_win11_layout(state: &EraTaskMgrState, w: i32, h: i32) -> EraTaskMgrLayout {
    let top_h = 44;
    let rail_w = if state.nav_expanded { 164 } else { 48 };
    let nav_rail_rect = Some(EraRect::new(0, top_h, rail_w, h - top_h));
    let hamburger_rect = Some(EraRect::new(8, 8, 32, 28));

    let search_w = (w - rail_w - 40).clamp(180, 380);
    let search_x = rail_w + ((w - rail_w - search_w) / 2).max(12);
    let search_bar_rect = Some(EraRect::new(search_x, 8, search_w, 28));

    let mut tabs = Vec::new();
    let item_h = 34;
    for (idx, &tab) in state.era.tabs().iter().enumerate() {
        let iy = top_h + 8 + (idx as i32) * (item_h + 2);
        tabs.push(EraTabHit {
            tab,
            rect: EraRect::new(6, iy, rail_w - 12, item_h),
        });
    }

    let cmd_h = 38;
    let command_bar_rect = Some(EraRect::new(rail_w + 10, top_h + 6, w - rail_w - 20, cmd_h));

    let mut buttons = Vec::new();
    let bx = rail_w + 18;
    let by = top_h + 12;
    buttons.push(EraButtonHit {
        id: EraButtonId::NewTask,
        label: "Run new task",
        rect: EraRect::new(bx, by, 102, 26),
        uac_shield: false,
        leaf_icon: false,
    });
    buttons.push(EraButtonHit {
        id: EraButtonId::EndTask,
        label: "End task",
        rect: EraRect::new(bx + 110, by, 78, 26),
        uac_shield: false,
        leaf_icon: false,
    });
    buttons.push(EraButtonHit {
        id: EraButtonId::EfficiencyMode,
        label: "Efficiency mode",
        rect: EraRect::new(bx + 196, by, 128, 26),
        uac_shield: false,
        leaf_icon: true,
    });

    let content_rect = EraRect::new(
        rail_w + 10,
        top_h + cmd_h + 14,
        (w - rail_w - 20).max(120),
        (h - top_h - cmd_h - 24).max(64),
    );

    let mut perf_sidebar_items = Vec::new();
    let mut list_header_rect = None;
    let mut row_rects = Vec::new();

    if state.active_tab == EraTab::Performance {
        let side_w = 148.min(content_rect.w / 3);
        let ph = 44;
        for (idx, &res) in PerfResource::ALL.iter().enumerate() {
            let iy = content_rect.y + 8 + (idx as i32) * (ph + 6);
            if iy + ph <= content_rect.bottom() - 4 {
                perf_sidebar_items.push((
                    res,
                    EraRect::new(content_rect.x + 8, iy, side_w - 12, ph),
                ));
            }
        }
    } else {
        let hdr_h = 26;
        list_header_rect = Some(EraRect::new(
            content_rect.x + 1,
            content_rect.y + 1,
            content_rect.w - 2,
            hdr_h,
        ));
        let row_h = 26;
        let count = state.visible_row_count();
        for i in 0..count {
            let ry = content_rect.y + 1 + hdr_h + (i as i32) * row_h;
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
        row_rects,
        buttons,
        status_bar_rect: None,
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
        let mut mx = 8;
        for item in items {
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                mb.y + 6,
                item,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                w as i32,
            );
            mx += measure_text_px(item, TextStyle::regular(11.0)) + 14;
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
        draw_text_rgba32(
            &mut buf,
            w,
            12,
            14,
            "If an application stops responding, select it and click End Task.",
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(11.0),
            w as i32 - 12,
        );
    }

    if state.era == TaskMgrEra::Win11WinUi3 {
        render_win11_chrome(&mut buf, w, h, state, &layout);
    } else if state.era.has_tabs() && !layout.tabs.is_empty() {
        render_tabs(&mut buf, w, h, state, &layout);
    }

    render_content_body(&mut buf, w, h, state, &layout);

    for btn in &layout.buttons {
        render_button(&mut buf, w, h, state.era, btn);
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
        let r = tab_hit.rect;
        let fill = match (state.era, active) {
            (TaskMgrEra::WinNt4_2k, true) => [0xD4, 0xD0, 0xC8, 0xFF],
            (TaskMgrEra::WinNt4_2k, false) => [0xC4, 0xC0, 0xB8, 0xFF],
            (TaskMgrEra::WinXpLuna, true) => [0xFF, 0xFF, 0xFF, 0xFF],
            (TaskMgrEra::WinXpLuna, false) => [0xEE, 0xEC, 0xE2, 0xFF],
            (TaskMgrEra::WinVista7Aero, true) => [0xFF, 0xFF, 0xFF, 0xFF],
            (TaskMgrEra::WinVista7Aero, false) => [0xDC, 0xE7, 0xF5, 0xFF],
            (TaskMgrEra::Win81_10Fluent, true) => [0xFF, 0xFF, 0xFF, 0xFF],
            (TaskMgrEra::Win81_10Fluent, false) => [0xF0, 0xF0, 0xF0, 0xFF],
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
        draw_text_rgba32(
            buf,
            w,
            r.x + 8,
            r.y + 7,
            tab_hit.tab.label(state.era),
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::new(11.0, active, false, false),
            r.right() - 2,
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
        for line in 0..3 {
            fill_rect(
                buf,
                w,
                h,
                EraRect::new(hb.x + 8, hb.y + 8 + line * 5, 16, 2),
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
        draw_text_rgba32(
            buf,
            w,
            sb.x + 12,
            sb.y + 10,
            text,
            color,
            TextStyle::regular(11.0),
            sb.right() - 8,
        );
    }

    if let Some(rail) = layout.nav_rail_rect {
        fill_rect(buf, w, h, rail, [0xF3, 0xF3, 0xF3, 0xFF]);
        for tab_hit in &layout.tabs {
            let active = tab_hit.tab == state.active_tab;
            if active {
                fill_rect(buf, w, h, tab_hit.rect, [0xE8, 0xE8, 0xE8, 0xFF]);
                // WinUI 3 vertical accent pill.
                fill_rect(
                    buf,
                    w,
                    h,
                    EraRect::new(tab_hit.rect.x, tab_hit.rect.y + 7, 3, tab_hit.rect.h - 14),
                    [0x00, 0x67, 0xC0, 0xFF],
                );
            }
            draw_text_rgba32(
                buf,
                w,
                tab_hit.rect.x + 10,
                tab_hit.rect.y + 12,
                tab_hit.tab.nav_glyph(),
                [0x1A, 0x1A, 0x1A, 0xFF],
                TextStyle::bold(11.0),
                tab_hit.rect.right() - 4,
            );
            if state.nav_expanded {
                draw_text_rgba32(
                    buf,
                    w,
                    tab_hit.rect.x + 34,
                    tab_hit.rect.y + 12,
                    tab_hit.tab.label(state.era),
                    [0x1A, 0x1A, 0x1A, 0xFF],
                    TextStyle::new(11.0, active, false, false),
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

    if let Some(hdr) = layout.list_header_rect {
        let hdr_bg = match state.era {
            TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3 => [0xF8, 0xF8, 0xF8, 0xFF],
            _ => [0xEC, 0xE9, 0xD8, 0xFF],
        };
        fill_rect(buf, w, h, hdr, hdr_bg);
        fill_rect(
            buf,
            w,
            h,
            EraRect::new(hdr.x, hdr.bottom() - 1, hdr.w, 1),
            [0xD0, 0xD0, 0xD0, 0xFF],
        );
        let cols: &[(&str, i32)] = match state.active_tab {
            EraTab::Applications => &[("Task", 8), ("Status", hdr.w - 90)],
            EraTab::Services => &[("Name", 8), ("PID", 110), ("Description", 160), ("Status", hdr.w - 76)],
            EraTab::Startup => &[("Name", 8), ("Publisher", 180), ("Status", hdr.w - 130), ("Impact", hdr.w - 64)],
            _ if matches!(state.era, TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3) => &[
                ("Name", 8),
                ("CPU", hdr.w - 220),
                ("Memory", hdr.w - 165),
                ("Disk", hdr.w - 105),
                ("Network", hdr.w - 56),
            ],
            _ => &[("Image Name", 8), ("User Name", 150), ("CPU", hdr.w - 120), ("Mem Usage", hdr.w - 76)],
        };
        for &(label, offset_x) in cols {
            draw_text_rgba32(
                buf,
                w,
                hdr.x + offset_x,
                hdr.y + 7,
                label,
                [0x22, 0x22, 0x22, 0xFF],
                TextStyle::bold(11.0),
                hdr.right() - 4,
            );
        }
    }

    match state.active_tab {
        EraTab::Services => {
            for &(row_idx, r) in &layout.row_rects {
                if let Some(svc) = state.services.get(row_idx) {
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    draw_text_rgba32(buf, w, r.x + 8, r.y + 6, &svc.name, fg, TextStyle::regular(11.0), r.x + 106);
                    if let Some(pid) = svc.pid {
                        draw_text_rgba32(buf, w, r.x + 110, r.y + 6, &pid.to_string(), fg, TextStyle::regular(11.0), r.x + 156);
                    }
                    draw_text_rgba32(buf, w, r.x + 160, r.y + 6, &svc.description, fg, TextStyle::regular(11.0), r.right() - 80);
                    draw_text_rgba32(buf, w, r.right() - 76, r.y + 6, &svc.status, fg, TextStyle::regular(11.0), r.right() - 4);
                }
            }
        }
        EraTab::Startup => {
            for &(row_idx, r) in &layout.row_rects {
                if let Some(app) = state.startup_apps.get(row_idx) {
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);
                    draw_text_rgba32(buf, w, r.x + 8, r.y + 6, &app.name, fg, TextStyle::regular(11.0), r.x + 174);
                    draw_text_rgba32(buf, w, r.x + 180, r.y + 6, &app.publisher, fg, TextStyle::regular(11.0), r.right() - 134);
                    let st = if app.enabled { "Enabled" } else { "Disabled" };
                    draw_text_rgba32(buf, w, r.right() - 130, r.y + 6, st, fg, TextStyle::regular(11.0), r.right() - 68);
                    draw_text_rgba32(buf, w, r.right() - 64, r.y + 6, &app.impact, fg, TextStyle::regular(11.0), r.right() - 4);
                }
            }
        }
        _ => {
            let indices = state.filtered_process_indices();
            let is_heatmap = matches!(state.era, TaskMgrEra::Win81_10Fluent | TaskMgrEra::Win11WinUi3)
                && !state.fewer_details;
            for &(row_idx, r) in &layout.row_rects {
                if let Some(&proc_idx) = indices.get(row_idx) {
                    let p = &state.processes[proc_idx];
                    let sel = state.selected_row == Some(row_idx);
                    let (row_bg, fg) = row_colors(state.era, sel);
                    fill_rect(buf, w, h, r, row_bg);

                    let display_name = if matches!(state.era, TaskMgrEra::Win31 | TaskMgrEra::Win9xMe)
                        || state.active_tab == EraTab::Applications
                        || state.fewer_details
                    {
                        if p.window_title.is_empty() {
                            p.name.as_str()
                        } else {
                            p.window_title.as_str()
                        }
                    } else {
                        p.name.as_str()
                    };

                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 8,
                        r.y + 6,
                        display_name,
                        fg,
                        TextStyle::regular(11.0),
                        r.right() - 8,
                    );

                    if state.era == TaskMgrEra::Win11WinUi3 && p.efficiency_mode {
                        // Green leaf Efficiency Mode badge.
                        let leaf_x = r.right() - 240;
                        fill_rect(
                            buf,
                            w,
                            h,
                            EraRect::new(leaf_x, r.y + 7, 10, 10),
                            [0x10, 0x7C, 0x10, 0xFF],
                        );
                    }

                    if is_heatmap {
                        let cpu_rect = EraRect::new(r.right() - 224, r.y + 1, 52, r.h - 2);
                        let mem_rect = EraRect::new(r.right() - 169, r.y + 1, 58, r.h - 2);
                        let dsk_rect = EraRect::new(r.right() - 109, r.y + 1, 50, r.h - 2);
                        let net_rect = EraRect::new(r.right() - 57, r.y + 1, 54, r.h - 2);
                        if !sel {
                            fill_rect(buf, w, h, cpu_rect, heatmap_color(p.cpu_pct));
                            fill_rect(buf, w, h, mem_rect, heatmap_color((p.mem_mb / 8).min(100) as u8));
                            fill_rect(buf, w, h, dsk_rect, heatmap_color((p.disk_mb_s * 10.0) as u8));
                            fill_rect(buf, w, h, net_rect, heatmap_color((p.net_mbps * 4.0) as u8));
                        }
                        let cell_fg = if sel { fg } else { [0x18, 0x18, 0x18, 0xFF] };
                        draw_text_rgba32(buf, w, cpu_rect.x + 4, r.y + 6, &format!("{}%", p.cpu_pct), cell_fg, TextStyle::regular(11.0), cpu_rect.right());
                        draw_text_rgba32(buf, w, mem_rect.x + 4, r.y + 6, &format!("{} MB", p.mem_mb), cell_fg, TextStyle::regular(11.0), mem_rect.right());
                        draw_text_rgba32(buf, w, dsk_rect.x + 4, r.y + 6, &format!("{:.1}", p.disk_mb_s), cell_fg, TextStyle::regular(11.0), dsk_rect.right());
                        draw_text_rgba32(buf, w, net_rect.x + 4, r.y + 6, &format!("{:.1}", p.net_mbps), cell_fg, TextStyle::regular(11.0), net_rect.right());
                    } else if state.active_tab == EraTab::Applications && layout.list_header_rect.is_some() {
                        draw_text_rgba32(buf, w, r.right() - 90, r.y + 6, &p.status, fg, TextStyle::regular(11.0), r.right() - 4);
                    } else if matches!(state.era, TaskMgrEra::WinNt4_2k | TaskMgrEra::WinXpLuna | TaskMgrEra::WinVista7Aero) {
                        draw_text_rgba32(buf, w, r.x + 150, r.y + 6, &p.user, fg, TextStyle::regular(11.0), r.right() - 124);
                        draw_text_rgba32(buf, w, r.right() - 120, r.y + 6, &format!("{:02}", p.cpu_pct), fg, TextStyle::regular(11.0), r.right() - 80);
                        draw_text_rgba32(buf, w, r.right() - 76, r.y + 6, &format!("{} K", p.mem_mb * 1024), fg, TextStyle::regular(11.0), r.right() - 4);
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
        // Classic green-on-black CPU & Memory history grids.
        let half_h = (c.h - 24) / 2;
        let cpu_box = EraRect::new(c.x + 10, c.y + 10, c.w - 20, half_h.max(40));
        let mem_box = EraRect::new(c.x + 10, cpu_box.bottom() + 10, c.w - 20, half_h.max(40));
        draw_classic_perf_graph(buf, w, h, cpu_box, &state.cpu_history, [0x00, 0xFF, 0x00, 0xFF]);
        draw_classic_perf_graph(buf, w, h, mem_box, &state.mem_history, [0xFF, 0xFF, 0x00, 0xFF]);
    } else {
        // Modern Win 8.1/10/11 sparkline sidebar + large right-hand graph.
        let mut graph_x = c.x + 10;
        for &(res, rect) in &layout.perf_sidebar_items {
            graph_x = graph_x.max(rect.right() + 10);
            let active = res == state.selected_perf;
            fill_rect(
                buf,
                w,
                h,
                rect,
                if active {
                    [0xE5, 0xF3, 0xFF, 0xFF]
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
            draw_text_rgba32(
                buf,
                w,
                rect.x + 8,
                rect.y + 8,
                res.label(),
                [0x1A, 0x1A, 0x1A, 0xFF],
                TextStyle::bold(11.0),
                rect.right() - 4,
            );
            let samples = match res {
                PerfResource::Cpu => &state.cpu_history,
                PerfResource::Memory => &state.mem_history,
                PerfResource::Disk => &state.disk_history,
                PerfResource::Ethernet => &state.net_history,
                PerfResource::Gpu => &state.gpu_history,
            };
            let last = samples.last().copied().unwrap_or(0);
            draw_text_rgba32(
                buf,
                w,
                rect.x + 8,
                rect.y + 24,
                &format!("{}%", last),
                [0x55, 0x55, 0x55, 0xFF],
                TextStyle::regular(11.0),
                rect.right() - 4,
            );
        }

        let main_graph = EraRect::new(
            graph_x,
            c.y + 28,
            (c.right() - graph_x - 10).max(60),
            (c.h - 40).max(60),
        );
        draw_text_rgba32(
            buf,
            w,
            main_graph.x,
            c.y + 10,
            state.selected_perf.label(),
            [0x11, 0x11, 0x11, 0xFF],
            TextStyle::bold(13.0),
            c.right() - 8,
        );
        fill_rect(buf, w, h, main_graph, [0xFA, 0xFC, 0xFF, 0xFF]);
        stroke_rect(buf, w, h, main_graph, [0x11, 0x7D, 0xBB, 0xFF]);
        let samples = match state.selected_perf {
            PerfResource::Cpu => &state.cpu_history,
            PerfResource::Memory => &state.mem_history,
            PerfResource::Disk => &state.disk_history,
            PerfResource::Ethernet => &state.net_history,
            PerfResource::Gpu => &state.gpu_history,
        };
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
    let step = ((r.w - 4) / (samples.len() as i32).max(1)).max(2);
    for (i, &val) in samples.iter().enumerate() {
        let pct = (val as i32).min(100);
        let bar_h = ((r.h - 4) * pct / 100).max(2);
        let bx = r.x + 2 + (i as i32) * step;
        if bx + 2 < r.right() {
            fill_rect(
                buf,
                w,
                h,
                EraRect::new(bx, r.bottom() - 2 - bar_h, (step - 1).max(1), 2),
                color,
            );
        }
    }
}

fn render_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    era: TaskMgrEra,
    btn: &EraButtonHit,
) {
    let r = btn.rect;
    let (bg, border) = match era {
        TaskMgrEra::Win31 => ([0xE0, 0xE0, 0xE0, 0xFF], [0x00, 0x00, 0x00, 0xFF]),
        TaskMgrEra::Win9xMe | TaskMgrEra::WinNt4_2k => {
            ([0xD4, 0xD0, 0xC8, 0xFF], [0x40, 0x40, 0x40, 0xFF])
        }
        TaskMgrEra::WinXpLuna => ([0xF3, 0xF2, 0xEE, 0xFF], [0x00, 0x3C, 0x74, 0xFF]),
        TaskMgrEra::WinVista7Aero => ([0xEB, 0xF1, 0xF8, 0xFF], [0x70, 0x70, 0x70, 0xFF]),
        TaskMgrEra::Win81_10Fluent => ([0xE1, 0xE1, 0xE1, 0xFF], [0xAD, 0xAD, 0xAD, 0xFF]),
        TaskMgrEra::Win11WinUi3 => ([0xFF, 0xFF, 0xFF, 0xFF], [0xD1, 0xD1, 0xD1, 0xFF]),
    };
    fill_rect(buf, w, h, r, bg);
    stroke_rect(buf, w, h, r, border);

    let text_x = if btn.uac_shield {
        // 4-quadrant Windows Vista/7 UAC elevation shield.
        let sx = r.x + 6;
        let sy = r.y + 6;
        fill_rect(buf, w, h, EraRect::new(sx, sy, 5, 5), [0x1D, 0x70, 0xB8, 0xFF]);
        fill_rect(buf, w, h, EraRect::new(sx + 5, sy, 5, 5), [0xF2, 0xC8, 0x11, 0xFF]);
        fill_rect(buf, w, h, EraRect::new(sx, sy + 5, 5, 5), [0xF2, 0xC8, 0x11, 0xFF]);
        fill_rect(buf, w, h, EraRect::new(sx + 5, sy + 5, 5, 5), [0x10, 0x7C, 0x10, 0xFF]);
        sx + 14
    } else if btn.leaf_icon {
        let lx = r.x + 6;
        let ly = r.y + 8;
        fill_rect(buf, w, h, EraRect::new(lx, ly, 9, 9), [0x10, 0x7C, 0x10, 0xFF]);
        lx + 13
    } else {
        let tw = measure_text_px(btn.label, TextStyle::regular(11.0));
        r.x + ((r.w - tw) / 2).max(4)
    };

    draw_text_rgba32(
        buf,
        w,
        text_x,
        r.y + ((r.h - 7) / 2).max(4),
        btn.label,
        [0x00, 0x00, 0x00, 0xFF],
        TextStyle::regular(11.0),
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
    let p3 = format!("Mem Usage: {}K / 2097152K", total_mem_k);
    let third = sb.w / 3;
    draw_text_rgba32(buf, w, sb.x + 6, sb.y + 6, &p1, [0, 0, 0, 255], TextStyle::regular(11.0), sb.x + third - 4);
    draw_text_rgba32(buf, w, sb.x + third + 6, sb.y + 6, &p2, [0, 0, 0, 255], TextStyle::regular(11.0), sb.x + third * 2 - 4);
    draw_text_rgba32(buf, w, sb.x + third * 2 + 6, sb.y + 6, &p3, [0, 0, 0, 255], TextStyle::regular(11.0), sb.right() - 4);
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
}
