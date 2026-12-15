//! `resmon.exe`: Windows Resource Monitor.
//!
//! Provides live Overview, CPU, Memory, Disk, and Network tabs, along with
//! per-PID associated handles, loaded modules, active TCP connections,
//! interactive mouse/keyboard input, and RGBA32 rendering through
//! `crate::ported::text_render`.

use std::collections::{BTreeMap, BTreeSet};

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Resource Monitor.
pub const RESMON_OWNER_NAME: &str = "Darcy Reed";
pub const RESMON_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const RESMON_USER_PROFILE: &str = r"C:\Users\user";

/// Active tab in `resmon.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResMonTab {
    Overview,
    Cpu,
    Memory,
    Disk,
    Network,
}

impl ResMonTab {
    pub const ALL: [ResMonTab; 5] = [
        ResMonTab::Overview,
        ResMonTab::Cpu,
        ResMonTab::Memory,
        ResMonTab::Disk,
        ResMonTab::Network,
    ];

    pub fn display_name(self) -> &'static str {
        match self {
            ResMonTab::Overview => "Overview",
            ResMonTab::Cpu => "CPU",
            ResMonTab::Memory => "Memory",
            ResMonTab::Disk => "Disk",
            ResMonTab::Network => "Network",
        }
    }

    pub fn next(self) -> Self {
        match self {
            ResMonTab::Overview => ResMonTab::Cpu,
            ResMonTab::Cpu => ResMonTab::Memory,
            ResMonTab::Memory => ResMonTab::Disk,
            ResMonTab::Disk => ResMonTab::Network,
            ResMonTab::Network => ResMonTab::Overview,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            ResMonTab::Overview => ResMonTab::Network,
            ResMonTab::Cpu => ResMonTab::Overview,
            ResMonTab::Memory => ResMonTab::Cpu,
            ResMonTab::Disk => ResMonTab::Memory,
            ResMonTab::Network => ResMonTab::Disk,
        }
    }
}

/// Process execution state shown in Resource Monitor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessRunState {
    Running,
    Suspended,
    Terminated,
}

/// Per-PID resource telemetry record.
#[derive(Debug, Clone, PartialEq)]
pub struct ResMonProcess {
    pub pid: u32,
    pub image_name: String,
    pub state: ProcessRunState,
    pub threads: u32,
    pub cpu_pct: f32,
    pub commit_kb: u64,
    pub working_set_kb: u64,
    pub shareable_kb: u64,
    pub private_kb: u64,
    pub disk_read_bps: u64,
    pub disk_write_bps: u64,
    pub net_send_bps: u64,
    pub net_recv_bps: u64,
}

/// An OS kernel handle owned by a PID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssociatedHandle {
    pub pid: u32,
    pub handle_type: String,
    pub handle_name: String,
}

/// A DLL/EXE module loaded in a PID's address space.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedModule {
    pub pid: u32,
    pub module_name: String,
    pub full_path: String,
    pub base_address: u64,
    pub version: String,
}

/// An active TCP connection tracked on the Network tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TcpConnectionEntry {
    pub pid: u32,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_addr: String,
    pub remote_port: u16,
    pub state: String,
    pub send_bps: u64,
    pub recv_bps: u64,
    pub latency_ms: u32,
}

/// `resmon.exe` application state.
#[derive(Debug, Clone)]
pub struct ResMonApp {
    pub active_tab: ResMonTab,
    pub processes: BTreeMap<u32, ResMonProcess>,
    pub handles: Vec<AssociatedHandle>,
    pub modules: Vec<LoadedModule>,
    pub tcp_connections: Vec<TcpConnectionEntry>,
    pub filtered_pids: BTreeSet<u32>,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub selected_pid: Option<u32>,
    pub handle_search: String,
    pub paused: bool,
    pub status_message: String,
}

impl Default for ResMonApp {
    fn default() -> Self {
        Self::new()
    }
}

impl ResMonApp {
    pub fn new() -> Self {
        let mut processes = BTreeMap::new();
        processes.insert(
            4,
            ResMonProcess {
                pid: 4,
                image_name: "System".to_string(),
                state: ProcessRunState::Running,
                threads: 96,
                cpu_pct: 1.4,
                commit_kb: 1_024,
                working_set_kb: 4_096,
                shareable_kb: 512,
                private_kb: 3_584,
                disk_read_bps: 32_768,
                disk_write_bps: 65_536,
                net_send_bps: 0,
                net_recv_bps: 0,
            },
        );
        processes.insert(
            1024,
            ResMonProcess {
                pid: 1024,
                image_name: "explorer.exe".to_string(),
                state: ProcessRunState::Running,
                threads: 42,
                cpu_pct: 3.2,
                commit_kb: 84_000,
                working_set_kb: 96_000,
                shareable_kb: 38_000,
                private_kb: 58_000,
                disk_read_bps: 16_384,
                disk_write_bps: 4_096,
                net_send_bps: 1_200,
                net_recv_bps: 2_400,
            },
        );
        processes.insert(
            2048,
            ResMonProcess {
                pid: 2048,
                image_name: "svchost.exe".to_string(),
                state: ProcessRunState::Running,
                threads: 18,
                cpu_pct: 0.8,
                commit_kb: 28_000,
                working_set_kb: 32_000,
                shareable_kb: 14_000,
                private_kb: 18_000,
                disk_read_bps: 4_096,
                disk_write_bps: 2_048,
                net_send_bps: 8_192,
                net_recv_bps: 24_576,
            },
        );

        let handles = vec![
            AssociatedHandle {
                pid: 1024,
                handle_type: "File".to_string(),
                handle_name: "C:\\Windows\\explorer.exe".to_string(),
            },
            AssociatedHandle {
                pid: 1024,
                handle_type: "Key".to_string(),
                handle_name: "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer"
                    .to_string(),
            },
            AssociatedHandle {
                pid: 2048,
                handle_type: "Event".to_string(),
                handle_name: "\\BaseNamedObjects\\SvcHostReady".to_string(),
            },
            AssociatedHandle {
                pid: 1024,
                handle_type: "File".to_string(),
                handle_name: format!("{}\\NTUSER.DAT", RESMON_USER_PROFILE),
            },
        ];

        let modules = vec![
            LoadedModule {
                pid: 1024,
                module_name: "ntdll.dll".to_string(),
                full_path: "C:\\Windows\\System32\\ntdll.dll".to_string(),
                base_address: 0x0000_7FF9_1000_0000,
                version: "10.0.19041.3636".to_string(),
            },
            LoadedModule {
                pid: 1024,
                module_name: "shell32.dll".to_string(),
                full_path: "C:\\Windows\\System32\\shell32.dll".to_string(),
                base_address: 0x0000_7FF9_0500_0000,
                version: "10.0.19041.3636".to_string(),
            },
            LoadedModule {
                pid: 2048,
                module_name: "ws2_32.dll".to_string(),
                full_path: "C:\\Windows\\System32\\ws2_32.dll".to_string(),
                base_address: 0x0000_7FF9_0200_0000,
                version: "10.0.19041.3636".to_string(),
            },
        ];

        let tcp_connections = vec![
            TcpConnectionEntry {
                pid: 2048,
                local_addr: "10.0.2.15".to_string(),
                local_port: 49812,
                remote_addr: "20.190.159.4".to_string(),
                remote_port: 443,
                state: "ESTABLISHED".to_string(),
                send_bps: 8_192,
                recv_bps: 24_576,
                latency_ms: 28,
            },
            TcpConnectionEntry {
                pid: 1024,
                local_addr: "10.0.2.15".to_string(),
                local_port: 50104,
                remote_addr: "13.107.4.52".to_string(),
                remote_port: 443,
                state: "ESTABLISHED".to_string(),
                send_bps: 1_200,
                recv_bps: 2_400,
                latency_ms: 19,
            },
        ];

        Self {
            active_tab: ResMonTab::Overview,
            processes,
            handles,
            modules,
            tcp_connections,
            filtered_pids: BTreeSet::new(),
            owner_name: RESMON_OWNER_NAME.to_string(),
            owner_email: RESMON_OWNER_EMAIL.to_string(),
            user_profile: RESMON_USER_PROFILE.to_string(),
            selected_pid: Some(1024),
            handle_search: String::new(),
            paused: false,
            status_message: "Monitoring live system resources".to_string(),
        }
    }

    /// Toggles PID checkbox filtering (empty set means show all PIDs).
    pub fn set_pid_filter(&mut self, pid: u32, checked: bool) {
        if checked {
            self.filtered_pids.insert(pid);
        } else {
            self.filtered_pids.remove(&pid);
        }
    }

    fn pid_visible(&self, pid: u32) -> bool {
        self.filtered_pids.is_empty() || self.filtered_pids.contains(&pid)
    }

    /// Returns associated handles filtered by active PID selection and optional name search.
    pub fn visible_handles(&self, search: &str) -> Vec<&AssociatedHandle> {
        let needle = search.to_ascii_lowercase();
        self.handles
            .iter()
            .filter(|h| {
                self.pid_visible(h.pid)
                    && (needle.is_empty() || h.handle_name.to_ascii_lowercase().contains(&needle))
            })
            .collect()
    }

    /// Returns loaded modules for currently filtered PIDs.
    pub fn visible_modules(&self) -> Vec<&LoadedModule> {
        self.modules
            .iter()
            .filter(|m| self.pid_visible(m.pid))
            .collect()
    }

    /// Returns active TCP connections for currently filtered PIDs.
    pub fn visible_tcp_connections(&self) -> Vec<&TcpConnectionEntry> {
        self.tcp_connections
            .iter()
            .filter(|c| self.pid_visible(c.pid))
            .collect()
    }

    /// Suspends or resumes a process by PID.
    pub fn set_process_state(&mut self, pid: u32, state: ProcessRunState) -> bool {
        if let Some(proc_info) = self.processes.get_mut(&pid) {
            proc_info.state = state;
            if state != ProcessRunState::Running {
                proc_info.cpu_pct = 0.0;
            }
            true
        } else {
            false
        }
    }

    /// Computes aggregate `(total_cpu_pct, total_working_set_kb, total_disk_bps, total_net_bps)`.
    pub fn totals(&self) -> (f32, u64, u64, u64) {
        let mut cpu = 0.0f32;
        let mut ws = 0u64;
        let mut disk = 0u64;
        let mut net = 0u64;
        for p in self.processes.values() {
            if !self.pid_visible(p.pid) {
                continue;
            }
            cpu += p.cpu_pct;
            ws += p.working_set_kb;
            disk += p.disk_read_bps + p.disk_write_bps;
            net += p.net_send_bps + p.net_recv_bps;
        }
        (cpu, ws, disk, net)
    }

    /// Toggles Suspended/Running state for the currently selected process.
    pub fn toggle_selected_suspend(&mut self) -> bool {
        let Some(pid) = self.selected_pid else {
            return false;
        };
        let Some(cur_state) = self.processes.get(&pid).map(|p| p.state) else {
            return false;
        };
        let next = match cur_state {
            ProcessRunState::Running => ProcessRunState::Suspended,
            ProcessRunState::Suspended => ProcessRunState::Running,
            ProcessRunState::Terminated => return false,
        };
        if self.set_process_state(pid, next) {
            if next == ProcessRunState::Running {
                if let Some(p) = self.processes.get_mut(&pid) {
                    p.cpu_pct = 1.2;
                }
            }
            self.status_message = format!("PID {} set to {:?}", pid, next);
            true
        } else {
            false
        }
    }

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(580) as i32;
        let _h = height.max(380) as i32;

        // Tab strip: y in [8, 32)
        if (8..32).contains(&y) {
            let tab_w = 88;
            for (i, &tab) in ResMonTab::ALL.iter().enumerate() {
                let tx = 10 + (i as i32) * (tab_w + 4);
                if (tx..tx + tab_w).contains(&x) {
                    if self.active_tab != tab {
                        self.active_tab = tab;
                        self.status_message = format!("Viewing {} tab", tab.display_name());
                        return true;
                    }
                    return false;
                }
            }
        }

        // Toolbar row: y in [38, 62)
        if (38..62).contains(&y) {
            if (10..112).contains(&x) {
                return self.toggle_selected_suspend();
            }
            if (120..216).contains(&x) {
                self.paused = !self.paused;
                self.status_message = if self.paused {
                    "Monitoring paused".to_string()
                } else {
                    "Monitoring live system resources".to_string()
                };
                return true;
            }
            if (224..314).contains(&x) {
                self.filtered_pids.clear();
                self.status_message = "Cleared PID filter".to_string();
                return true;
            }
        }

        // Process table rows: y starts at 92, row_h = 24
        let sidebar_w = 176;
        let main_w = w - sidebar_w - 22;
        if (10..10 + main_w).contains(&x) && (92..92 + (self.processes.len() as i32) * 24).contains(&y)
        {
            let idx = ((y - 92) / 24) as usize;
            let pids: Vec<u32> = self.processes.keys().copied().collect();
            if let Some(&pid) = pids.get(idx) {
                self.selected_pid = Some(pid);
                if x < 38 {
                    let checked = !self.filtered_pids.contains(&pid);
                    self.set_pid_filter(pid, checked);
                    self.status_message = if checked {
                        format!("Filtering by PID {}", pid)
                    } else {
                        format!("Removed PID {} from filter", pid)
                    };
                } else {
                    self.status_message = format!("Selected PID {}", pid);
                }
                return true;
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            // VK_TAB / VK_RIGHT: next tab
            0x09 | 0x27 => {
                self.active_tab = self.active_tab.next();
                self.status_message = format!("Viewing {} tab", self.active_tab.display_name());
                true
            }
            // VK_LEFT: previous tab
            0x25 => {
                self.active_tab = self.active_tab.prev();
                self.status_message = format!("Viewing {} tab", self.active_tab.display_name());
                true
            }
            // VK_UP: previous process
            0x26 => {
                let pids: Vec<u32> = self.processes.keys().copied().collect();
                if pids.is_empty() {
                    return false;
                }
                let idx = self
                    .selected_pid
                    .and_then(|p| pids.iter().position(|&k| k == p))
                    .unwrap_or(0);
                if idx > 0 {
                    self.selected_pid = Some(pids[idx - 1]);
                    true
                } else {
                    false
                }
            }
            // VK_DOWN: next process
            0x28 => {
                let pids: Vec<u32> = self.processes.keys().copied().collect();
                if pids.is_empty() {
                    return false;
                }
                let idx = self
                    .selected_pid
                    .and_then(|p| pids.iter().position(|&k| k == p))
                    .unwrap_or(0);
                if idx + 1 < pids.len() {
                    self.selected_pid = Some(pids[idx + 1]);
                    true
                } else {
                    false
                }
            }
            // VK_SPACE: toggle PID filter checkbox for selected process
            0x20 => {
                if let Some(pid) = self.selected_pid {
                    let checked = !self.filtered_pids.contains(&pid);
                    self.set_pid_filter(pid, checked);
                    true
                } else {
                    false
                }
            }
            // 'S': toggle suspend/resume for selected process
            0x53 => self.toggle_selected_suspend(),
            // 'P': pause/resume monitoring
            0x50 => {
                self.paused = !self.paused;
                self.status_message = if self.paused {
                    "Monitoring paused".to_string()
                } else {
                    "Monitoring live system resources".to_string()
                };
                true
            }
            _ => false,
        }
    }

    /// Renders Resource Monitor (`resmon.exe`) into an RGBA32 framebuffer
    /// using `crate::ported::text_render`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(580) as usize;
        let h = height.max(380) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB4, 0xB4, 0xB4, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x55, 0x55, 0x55, 0xFF];
        let accent = [0x00, 0x67, 0xC0, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // 5-tab strip
        let tab_w = 88;
        for (i, &tab) in ResMonTab::ALL.iter().enumerate() {
            let tx = 10 + (i as i32) * (tab_w + 4);
            let active = tab == self.active_tab;
            fill_rect(
                &mut buf,
                w,
                tx,
                8,
                tab_w,
                24,
                if active { surface } else { [0xE1, 0xE1, 0xE1, 0xFF] },
            );
            stroke_rect(&mut buf, w, tx, 8, tab_w, 24, border);
            let lbl = tab.display_name();
            let style = if active {
                TextStyle::bold(10.5)
            } else {
                TextStyle::regular(10.5)
            };
            let tw = measure_text_px(lbl, style);
            draw_text_rgba32(
                &mut buf,
                w,
                tx + ((tab_w - tw) / 2).max(4),
                14,
                lbl,
                fg,
                style,
                tx + tab_w - 4,
            );
        }

        // Toolbar row
        let suspend_lbl = self
            .selected_pid
            .and_then(|p| self.processes.get(&p))
            .map(|p| {
                if p.state == ProcessRunState::Suspended {
                    "Resume Proc"
                } else {
                    "Suspend Proc"
                }
            })
            .unwrap_or("Suspend Proc");
        draw_button(&mut buf, w, 10, 38, 102, 24, suspend_lbl, fg);
        draw_button(
            &mut buf,
            w,
            120,
            38,
            96,
            24,
            if self.paused { "Resume Mon" } else { "Pause Mon" },
            fg,
        );
        draw_button(&mut buf, w, 224, 38, 90, 24, "Clear Filter", fg);

        let owner_text = format!("{} ({})", self.owner_name, self.owner_email);
        draw_text_rgba32(
            &mut buf,
            w,
            324,
            44,
            &owner_text,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        let sidebar_w = 176;
        let main_w = wi - sidebar_w - 22;

        // Processes table (upper left)
        let proc_h = 116;
        fill_rect(&mut buf, w, 10, 68, main_w, proc_h, surface);
        stroke_rect(&mut buf, w, 10, 68, main_w, proc_h, border);
        fill_rect(&mut buf, w, 11, 69, main_w - 2, 22, [0xEC, 0xEC, 0xEC, 0xFF]);

        let col_img = 36;
        let col_pid = 148;
        let col_state = 198;
        let col_cpu = 276;
        let col_ws = 326;
        draw_text_rgba32(&mut buf, w, col_img, 73, "Image", fg, TextStyle::bold(10.0), col_pid - 4);
        draw_text_rgba32(&mut buf, w, col_pid, 73, "PID", fg, TextStyle::bold(10.0), col_state - 4);
        draw_text_rgba32(&mut buf, w, col_state, 73, "Status", fg, TextStyle::bold(10.0), col_cpu - 4);
        draw_text_rgba32(&mut buf, w, col_cpu, 73, "CPU", fg, TextStyle::bold(10.0), col_ws - 4);
        draw_text_rgba32(&mut buf, w, col_ws, 73, "Mem KB", fg, TextStyle::bold(10.0), 10 + main_w - 4);

        for (i, proc_info) in self.processes.values().enumerate() {
            let ry = 92 + (i as i32) * 24;
            if ry + 22 > 68 + proc_h {
                break;
            }
            if self.selected_pid == Some(proc_info.pid) {
                fill_rect(&mut buf, w, 11, ry, main_w - 2, 22, [0xD6, 0xEA, 0xFA, 0xFF]);
            }
            // PID filter checkbox
            fill_rect(&mut buf, w, 16, ry + 5, 12, 12, surface);
            stroke_rect(&mut buf, w, 16, ry + 5, 12, 12, [0x44, 0x44, 0x44, 0xFF]);
            if self.filtered_pids.contains(&proc_info.pid) {
                fill_rect(&mut buf, w, 19, ry + 8, 6, 6, accent);
            }
            let pid_s = proc_info.pid.to_string();
            let state_s = match proc_info.state {
                ProcessRunState::Running => "Running",
                ProcessRunState::Suspended => "Suspended",
                ProcessRunState::Terminated => "Terminated",
            };
            let cpu_s = format!("{:.1}%", proc_info.cpu_pct);
            let ws_s = proc_info.working_set_kb.to_string();
            draw_text_rgba32(&mut buf, w, col_img, ry + 5, &proc_info.image_name, fg, TextStyle::regular(10.5), col_pid - 4);
            draw_text_rgba32(&mut buf, w, col_pid, ry + 5, &pid_s, muted, TextStyle::regular(10.5), col_state - 4);
            draw_text_rgba32(&mut buf, w, col_state, ry + 5, state_s, muted, TextStyle::regular(10.0), col_cpu - 4);
            draw_text_rgba32(&mut buf, w, col_cpu, ry + 5, &cpu_s, fg, TextStyle::regular(10.0), col_ws - 4);
            draw_text_rgba32(&mut buf, w, col_ws, ry + 5, &ws_s, muted, TextStyle::regular(10.0), 10 + main_w - 4);
        }

        // Tab-specific detail panel (lower left)
        let det_y = 192;
        let det_h = (hi - det_y - 24).max(80);
        fill_rect(&mut buf, w, 10, det_y, main_w, det_h, surface);
        stroke_rect(&mut buf, w, 10, det_y, main_w, det_h, border);
        fill_rect(&mut buf, w, 11, det_y + 1, main_w - 2, 22, [0xEC, 0xEC, 0xEC, 0xFF]);

        let det_title = match self.active_tab {
            ResMonTab::Overview | ResMonTab::Cpu => "Associated Handles",
            ResMonTab::Memory => "Loaded Modules",
            ResMonTab::Disk => "Disk Activity (B/s)",
            ResMonTab::Network => "TCP Connections",
        };
        draw_text_rgba32(
            &mut buf,
            w,
            18,
            det_y + 5,
            det_title,
            fg,
            TextStyle::bold(10.5),
            10 + main_w - 8,
        );

        let mut row_y = det_y + 26;
        match self.active_tab {
            ResMonTab::Overview | ResMonTab::Cpu => {
                for h_item in self.visible_handles(&self.handle_search) {
                    if row_y + 18 > det_y + det_h {
                        break;
                    }
                    let line = format!("[{}] {}: {}", h_item.pid, h_item.handle_type, h_item.handle_name);
                    draw_text_rgba32(&mut buf, w, 16, row_y, &line, fg, TextStyle::regular(10.0), 10 + main_w - 8);
                    row_y += 20;
                }
            }
            ResMonTab::Memory => {
                for m in self.visible_modules() {
                    if row_y + 18 > det_y + det_h {
                        break;
                    }
                    let line = format!("[{}] {} ({})", m.pid, m.module_name, m.full_path);
                    draw_text_rgba32(&mut buf, w, 16, row_y, &line, fg, TextStyle::regular(10.0), 10 + main_w - 8);
                    row_y += 20;
                }
            }
            ResMonTab::Disk => {
                for p in self.processes.values() {
                    if !self.pid_visible(p.pid) || row_y + 18 > det_y + det_h {
                        break;
                    }
                    let line = format!(
                        "{} (PID {}): Read {} B/s | Write {} B/s",
                        p.image_name, p.pid, p.disk_read_bps, p.disk_write_bps
                    );
                    draw_text_rgba32(&mut buf, w, 16, row_y, &line, fg, TextStyle::regular(10.0), 10 + main_w - 8);
                    row_y += 20;
                }
            }
            ResMonTab::Network => {
                for c in self.visible_tcp_connections() {
                    if row_y + 18 > det_y + det_h {
                        break;
                    }
                    let line = format!(
                        "[{}] {}:{} -> {}:{} ({}, {}ms)",
                        c.pid, c.local_addr, c.local_port, c.remote_addr, c.remote_port, c.state, c.latency_ms
                    );
                    draw_text_rgba32(&mut buf, w, 16, row_y, &line, fg, TextStyle::regular(10.0), 10 + main_w - 8);
                    row_y += 20;
                }
            }
        }

        // Right telemetry sidebar
        let side_x = 16 + main_w;
        let side_h = (hi - 68 - 24).max(120);
        fill_rect(&mut buf, w, side_x, 68, sidebar_w, side_h, surface);
        stroke_rect(&mut buf, w, side_x, 68, sidebar_w, side_h, border);
        let (tot_cpu, tot_ws, tot_disk, tot_net) = self.totals();

        let meters = [
            ("CPU", format!("{:.1}%", tot_cpu), (tot_cpu.clamp(0.0, 100.0) / 100.0), [0x2B, 0x8A, 0x3E, 0xFF]),
            ("Memory", format!("{} KB", tot_ws), ((tot_ws as f32) / 512_000.0).clamp(0.05, 1.0), [0x1C, 0x7E, 0xD6, 0xFF]),
            ("Disk", format!("{} B/s", tot_disk), ((tot_disk as f32) / 200_000.0).clamp(0.05, 1.0), [0xE8, 0x59, 0x0C, 0xFF]),
            ("Network", format!("{} B/s", tot_net), ((tot_net as f32) / 100_000.0).clamp(0.05, 1.0), [0x70, 0x48, 0xE8, 0xFF]),
        ];
        for (i, (name, val, frac, color)) in meters.iter().enumerate() {
            let my = 78 + (i as i32) * 56;
            if my + 44 > 68 + side_h {
                break;
            }
            let lbl = format!("{}: {}", name, val);
            draw_text_rgba32(&mut buf, w, side_x + 8, my, &lbl, fg, TextStyle::bold(10.0), side_x + sidebar_w - 8);
            fill_rect(&mut buf, w, side_x + 8, my + 18, sidebar_w - 16, 18, [0xEE, 0xEE, 0xEE, 0xFF]);
            let fill_w = (((sidebar_w - 18) as f32) * (*frac)).round() as i32;
            fill_rect(&mut buf, w, side_x + 9, my + 19, fill_w.max(2), 16, *color);
            stroke_rect(&mut buf, w, side_x + 8, my + 18, sidebar_w - 16, 18, border);
        }

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 18, wi, 18, [0xE4, 0xE4, 0xE4, 0xFF]);
        let status = format!("{} | Profile: {}", self.status_message, self.user_profile);
        draw_text_rgba32(&mut buf, w, 10, hi - 15, &status, muted, TextStyle::regular(10.0), wi - 10);

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.0));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(buf, stride_px, tx, y + 6, label, fg, TextStyle::regular(10.0), x + w - 4);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resmon_interactive_tabs_filter_suspend_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = ResMonApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");
        assert!(app
            .visible_handles("NTUSER.DAT")
            .iter()
            .any(|h| h.handle_name.contains(r"C:\Users\user")));

        let w = 640u32;
        let h = 420u32;
        let fb_initial = app.render_rgba32(w, h);

        // Mouse click on Network tab switches tab and mutates RGBA32 pixels
        assert!(app.handle_mouse_click(10 + 4 * 92 + 12, 18, w, h));
        assert_eq!(app.active_tab, ResMonTab::Network);
        let fb_network = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_network);

        // Click checkbox for PID 1024 (row index 1) filters TCP connections
        assert!(app.handle_mouse_click(22, 92 + 24 + 8, w, h));
        assert!(app.filtered_pids.contains(&1024));
        assert_eq!(app.visible_tcp_connections().len(), 1);
        let fb_filtered = app.render_rgba32(w, h);
        assert_ne!(fb_network, fb_filtered);

        // Keyboard 'S' suspends PID 1024 and drops CPU total to 0.0
        assert!(app.handle_keydown(0x53));
        assert_eq!(app.processes[&1024].state, ProcessRunState::Suspended);
        let (cpu_after, _, _, _) = app.totals();
        assert_eq!(cpu_after, 0.0);
        let fb_suspended = app.render_rgba32(w, h);
        assert_ne!(fb_filtered, fb_suspended);

        // Keyboard VK_TAB cycles to Overview
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_tab, ResMonTab::Overview);

        // Host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
