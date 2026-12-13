//! `resmon.exe`: Windows Resource Monitor.
//!
//! Provides live Overview, CPU, Memory, Disk, and Network tabs, along with
//! per-PID associated handles, loaded modules, and active TCP connections.

use std::collections::{BTreeMap, BTreeSet};

/// Active tab in `resmon.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResMonTab {
    Overview,
    Cpu,
    Memory,
    Disk,
    Network,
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
}
