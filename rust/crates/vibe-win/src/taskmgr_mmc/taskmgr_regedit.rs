//! Clean-room 1:1 Rust implementation of Windows Task Manager (`taskmgr.exe`)
//! and Registry Editor (`regedit.exe`).
//!
//! Covers Classic (NT 4.0/2000/XP/7) and Modern (Windows 8.1/10/11) Task Manager
//! process control, 60-second rolling performance history, services and startup
//! management, plus full hierarchical Registry Editor operations with
//! `Windows Registry Editor Version 5.00` and `REGEDIT4` import/export, search,
//! rename, and undo stack.

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// Task Manager (`taskmgr.exe`)
// ============================================================================

/// Win32 process priority classes (`winbase.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u32)]
pub enum PriorityClass {
    Idle = 0x0000_0040,
    BelowNormal = 0x0000_4000,
    Normal = 0x0000_0020,
    AboveNormal = 0x0000_8000,
    High = 0x0000_0080,
    Realtime = 0x0000_0100,
}

impl PriorityClass {
    /// Returns the Win32 `DWORD` constant for `SetPriorityClass`.
    pub const fn as_win32(self) -> u32 {
        self as u32
    }

    /// Parses a Win32 `DWORD` priority class constant.
    pub const fn from_win32(raw: u32) -> Option<Self> {
        match raw {
            0x0000_0040 => Some(Self::Idle),
            0x0000_4000 => Some(Self::BelowNormal),
            0x0000_0020 => Some(Self::Normal),
            0x0000_8000 => Some(Self::AboveNormal),
            0x0000_0080 => Some(Self::High),
            0x0000_0100 => Some(Self::Realtime),
            _ => None,
        }
    }

    /// Relative ordering weight for sorting by priority.
    pub const fn sort_rank(self) -> u8 {
        match self {
            Self::Idle => 0,
            Self::BelowNormal => 1,
            Self::Normal => 2,
            Self::AboveNormal => 3,
            Self::High => 4,
            Self::Realtime => 5,
        }
    }

    /// Human-readable label shown in Task Manager.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Idle => "Low",
            Self::BelowNormal => "Below normal",
            Self::Normal => "Normal",
            Self::AboveNormal => "Above normal",
            Self::High => "High",
            Self::Realtime => "Realtime",
        }
    }
}

/// Task Manager UI generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskManagerStyle {
    /// Windows NT 4.0 / 2000 / XP / Vista / 7 classic tabbed dialog.
    Classic,
    /// Windows 8.1 / 10 / 11 modern Task Manager with Details & Startup tabs.
    Modern,
}

/// Active tab in Task Manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskManagerTab {
    Applications,
    Processes,
    Performance,
    AppHistory,
    Startup,
    Users,
    Details,
    Services,
    Networking,
}

/// Execution state of a process entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessStatus {
    Running,
    Suspended,
    NotResponding,
    Terminated(u32),
}

/// Live process entry tracked by `TaskManagerEngine`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcessEntry {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub user_name: String,
    pub session_id: u32,
    pub cpu_percent: f32,
    pub cpu_time_ms: u64,
    pub working_set_bytes: u64,
    pub commit_bytes: u64,
    pub handle_count: u32,
    pub thread_count: u32,
    pub priority_class: PriorityClass,
    pub affinity_mask: u64,
    pub command_line: String,
    pub status: ProcessStatus,
    pub critical: bool,
    pub io_read_bytes_per_sec: u64,
    pub io_write_bytes_per_sec: u64,
    pub net_bytes_per_sec: u64,
}

/// Process sorting column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessSortColumn {
    Name,
    Pid,
    Cpu,
    Memory,
    Handles,
    Threads,
    Priority,
}

/// Service run state shown on the Task Manager Services tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceRunState {
    Stopped,
    StartPending,
    StopPending,
    Running,
    Paused,
}

/// Service startup mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceStartMode {
    Automatic,
    Manual,
    Disabled,
}

/// Service entry displayed in the Task Manager Services tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskMgrServiceEntry {
    pub name: String,
    pub display_name: String,
    pub pid: Option<u32>,
    pub group: Option<String>,
    pub status: ServiceRunState,
    pub start_type: ServiceStartMode,
}

/// Registry or folder source of a startup item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupLocation {
    HkcuRun,
    HklmRun,
    StartupFolder,
}

/// Measured startup impact category (Windows 8.1/10/11 Startup tab).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupImpact {
    None,
    Low,
    Medium,
    High,
    NotMeasured,
}

/// Startup entry displayed on the Modern Task Manager Startup tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupItem {
    pub name: String,
    pub publisher: String,
    pub command: String,
    pub location: StartupLocation,
    pub enabled: bool,
    pub impact: StartupImpact,
}

/// Fixed 60-second rolling ring buffer for Task Manager performance graphs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryRingBuffer<T: Copy + Default> {
    buf: [T; 60],
    head: usize,
    len: usize,
}

impl<T: Copy + Default> Default for HistoryRingBuffer<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T: Copy + Default> HistoryRingBuffer<T> {
    pub const CAPACITY: usize = 60;

    pub fn new() -> Self {
        Self {
            buf: [T::default(); 60],
            head: 0,
            len: 0,
        }
    }

    /// Appends one 1-second sample, overwriting the oldest when full.
    pub fn push(&mut self, value: T) {
        self.buf[self.head] = value;
        self.head = (self.head + 1) % Self::CAPACITY;
        if self.len < Self::CAPACITY {
            self.len += 1;
        }
    }

    pub const fn len(&self) -> usize {
        self.len
    }

    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Returns the most recently pushed sample.
    pub fn latest(&self) -> Option<T> {
        if self.len == 0 {
            return None;
        }
        let idx = (self.head + Self::CAPACITY - 1) % Self::CAPACITY;
        Some(self.buf[idx])
    }

    /// Returns all samples in chronological order (oldest first).
    pub fn as_ordered_vec(&self) -> Vec<T> {
        let mut out = Vec::with_capacity(self.len);
        let start = if self.len == Self::CAPACITY {
            self.head
        } else {
            0
        };
        for i in 0..self.len {
            out.push(self.buf[(start + i) % Self::CAPACITY]);
        }
        out
    }

    pub fn clear(&mut self) {
        self.buf = [T::default(); 60];
        self.head = 0;
        self.len = 0;
    }
}

/// Snapshot of system performance counters shown on the Performance tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformanceSummary {
    pub cpu_utilization_percent: u8,
    pub kernel_time_percent: u8,
    pub cpu_speed_mhz: u32,
    pub logical_processors: u32,
    pub sockets: u32,
    pub process_count: usize,
    pub thread_count: u64,
    pub handle_count: u64,
    pub uptime_seconds: u64,
    pub memory_total_bytes: u64,
    pub memory_in_use_bytes: u64,
    pub memory_available_bytes: u64,
    pub memory_committed_bytes: u64,
    pub memory_commit_limit_bytes: u64,
    pub paged_pool_bytes: u64,
    pub non_paged_pool_bytes: u64,
    pub disk_active_percent: u8,
    pub network_kbps: u32,
}

/// Errors returned by Task Manager operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskMgrError {
    ProcessNotFound(u32),
    AccessDeniedCriticalProcess(u32),
    InvalidAffinityMask { requested: u64, system_mask: u64 },
    ServiceNotFound(String),
    ServiceDisabled(String),
    StartupItemNotFound(String),
}

impl fmt::Display for TaskMgrError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ProcessNotFound(pid) => write!(f, "process {pid} not found"),
            Self::AccessDeniedCriticalProcess(pid) => {
                write!(f, "access denied: process {pid} is a critical system process")
            }
            Self::InvalidAffinityMask {
                requested,
                system_mask,
            } => write!(
                f,
                "invalid affinity mask 0x{requested:x} (system mask 0x{system_mask:x})"
            ),
            Self::ServiceNotFound(name) => write!(f, "service '{name}' not found"),
            Self::ServiceDisabled(name) => write!(f, "service '{name}' is disabled"),
            Self::StartupItemNotFound(name) => write!(f, "startup item '{name}' not found"),
        }
    }
}

/// Windows Task Manager engine (`taskmgr.exe`).
#[derive(Debug, Clone)]
pub struct TaskManagerEngine {
    pub style: TaskManagerStyle,
    pub active_tab: TaskManagerTab,
    pub compact_view: bool,
    pub always_on_top: bool,
    pub show_kernel_times: bool,
    pub logical_processors: u32,
    pub cpu_speed_mhz: u32,
    pub memory_total_bytes: u64,
    pub memory_commit_limit_bytes: u64,
    pub uptime_seconds: u64,
    pub processes: BTreeMap<u32, ProcessEntry>,
    pub terminated_exit_codes: BTreeMap<u32, u32>,
    pub services: BTreeMap<String, TaskMgrServiceEntry>,
    pub startup_items: Vec<StartupItem>,
    pub cpu_history: HistoryRingBuffer<u8>,
    pub kernel_cpu_history: HistoryRingBuffer<u8>,
    pub memory_history: HistoryRingBuffer<u8>,
    pub disk_history: HistoryRingBuffer<u8>,
    pub network_history: HistoryRingBuffer<u32>,
}

impl TaskManagerEngine {
    /// Creates a Task Manager pre-populated with authentic Windows core processes,
    /// services, and startup items.
    pub fn new(style: TaskManagerStyle, logical_processors: u32, memory_total_bytes: u64) -> Self {
        let logical_processors = logical_processors.clamp(1, 64);
        let system_mask = if logical_processors == 64 {
            u64::MAX
        } else {
            (1u64 << logical_processors) - 1
        };
        let memory_total_bytes = memory_total_bytes.max(64 * 1024 * 1024);

        let mut engine = Self {
            style,
            active_tab: match style {
                TaskManagerStyle::Classic => TaskManagerTab::Processes,
                TaskManagerStyle::Modern => TaskManagerTab::Processes,
            },
            compact_view: false,
            always_on_top: false,
            show_kernel_times: false,
            logical_processors,
            cpu_speed_mhz: 3200,
            memory_total_bytes,
            memory_commit_limit_bytes: memory_total_bytes + memory_total_bytes / 2,
            uptime_seconds: 120,
            processes: BTreeMap::new(),
            terminated_exit_codes: BTreeMap::new(),
            services: BTreeMap::new(),
            startup_items: Vec::new(),
            cpu_history: HistoryRingBuffer::new(),
            kernel_cpu_history: HistoryRingBuffer::new(),
            memory_history: HistoryRingBuffer::new(),
            disk_history: HistoryRingBuffer::new(),
            network_history: HistoryRingBuffer::new(),
        };

        let seed_procs = [
            (0, 0, "System Idle Process", "SYSTEM", 0, 91.5, 4 * 1024, 0, logical_processors, PriorityClass::Idle, "", true),
            (4, 0, "System", "SYSTEM", 0, 1.2, 16 * 1024 * 1024, 940, 88, PriorityClass::Normal, "", true),
            (284, 4, "smss.exe", "SYSTEM", 0, 0.0, 1_200_000, 52, 2, PriorityClass::Normal, r"\SystemRoot\System32\smss.exe", true),
            (412, 284, "csrss.exe", "SYSTEM", 0, 0.3, 4_800_000, 410, 11, PriorityClass::High, r"C:\Windows\system32\csrss.exe", true),
            (488, 284, "wininit.exe", "SYSTEM", 0, 0.0, 3_600_000, 96, 3, PriorityClass::High, r"C:\Windows\system32\wininit.exe", true),
            (540, 488, "services.exe", "SYSTEM", 0, 0.4, 8_200_000, 290, 9, PriorityClass::Normal, r"C:\Windows\system32\services.exe", true),
            (564, 488, "lsass.exe", "SYSTEM", 0, 0.2, 11_400_000, 512, 8, PriorityClass::Normal, r"C:\Windows\system32\lsass.exe", true),
            (712, 540, "svchost.exe", "SYSTEM", 0, 0.8, 24_000_000, 620, 18, PriorityClass::Normal, r"C:\Windows\system32\svchost.exe -k netsvcs", false),
            (920, 540, "dwm.exe", "DWM-1", 1, 1.6, 48_000_000, 380, 14, PriorityClass::High, r"C:\Windows\system32\dwm.exe", false),
            (1420, 920, "explorer.exe", "User", 1, 2.1, 64_000_000, 1120, 32, PriorityClass::Normal, r"C:\Windows\explorer.exe", false),
            (2180, 1420, "taskmgr.exe", "User", 1, 1.9, 28_000_000, 460, 12, PriorityClass::High, r"C:\Windows\system32\taskmgr.exe", false),
        ];

        for (pid, ppid, name, user, sess, cpu, ws, handles, threads, prio, cmd, crit) in seed_procs {
            engine.processes.insert(
                pid,
                ProcessEntry {
                    pid,
                    parent_pid: ppid,
                    name: name.to_string(),
                    user_name: user.to_string(),
                    session_id: sess,
                    cpu_percent: cpu,
                    cpu_time_ms: (cpu * 1000.0) as u64,
                    working_set_bytes: ws,
                    commit_bytes: ws + ws / 4,
                    handle_count: handles,
                    thread_count: threads,
                    priority_class: prio,
                    affinity_mask: system_mask,
                    command_line: cmd.to_string(),
                    status: ProcessStatus::Running,
                    critical: crit,
                    io_read_bytes_per_sec: if pid == 4 { 4096 } else { 1024 },
                    io_write_bytes_per_sec: if pid == 4 { 2048 } else { 512 },
                    net_bytes_per_sec: if pid == 712 { 16_384 } else { 0 },
                },
            );
        }

        let seed_services = [
            ("RpcSs", "Remote Procedure Call (RPC)", Some(712), Some("rpcss"), ServiceRunState::Running, ServiceStartMode::Automatic),
            ("Dhcp", "DHCP Client", Some(712), Some("LocalServiceNetworkRestricted"), ServiceRunState::Running, ServiceStartMode::Automatic),
            ("Dnscache", "DNS Client", Some(712), Some("NetworkService"), ServiceRunState::Running, ServiceStartMode::Automatic),
            ("EventLog", "Windows Event Log", Some(712), Some("LocalServiceNetworkRestricted"), ServiceRunState::Running, ServiceStartMode::Automatic),
            ("Spooler", "Print Spooler", Some(712), None, ServiceRunState::Running, ServiceStartMode::Automatic),
            ("W32Time", "Windows Time", None, Some("LocalService"), ServiceRunState::Stopped, ServiceStartMode::Manual),
        ];
        for (name, display, pid, group, status, start_type) in seed_services {
            engine.services.insert(
                name.to_string(),
                TaskMgrServiceEntry {
                    name: name.to_string(),
                    display_name: display.to_string(),
                    pid,
                    group: group.map(str::to_string),
                    status,
                    start_type,
                },
            );
        }

        engine.startup_items = vec![
            StartupItem {
                name: "Windows Security notification icon".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                command: r"C:\Windows\System32\SecurityHealthSystray.exe".to_string(),
                location: StartupLocation::HklmRun,
                enabled: true,
                impact: StartupImpact::Low,
            },
            StartupItem {
                name: "OneDrive".to_string(),
                publisher: "Microsoft Corporation".to_string(),
                command: r"C:\Users\User\AppData\Local\Microsoft\OneDrive\OneDrive.exe /background".to_string(),
                location: StartupLocation::HkcuRun,
                enabled: true,
                impact: StartupImpact::Medium,
            },
        ];

        engine.sample_tick();
        engine
    }

    /// Returns the system-wide processor affinity mask.
    pub const fn system_affinity_mask(&self) -> u64 {
        if self.logical_processors >= 64 {
            u64::MAX
        } else {
            (1u64 << self.logical_processors) - 1
        }
    }

    /// Returns the tabs available for the current `TaskManagerStyle`.
    pub fn available_tabs(&self) -> &'static [TaskManagerTab] {
        match self.style {
            TaskManagerStyle::Classic => &[
                TaskManagerTab::Applications,
                TaskManagerTab::Processes,
                TaskManagerTab::Services,
                TaskManagerTab::Performance,
                TaskManagerTab::Networking,
                TaskManagerTab::Users,
            ],
            TaskManagerStyle::Modern => &[
                TaskManagerTab::Processes,
                TaskManagerTab::Performance,
                TaskManagerTab::AppHistory,
                TaskManagerTab::Startup,
                TaskManagerTab::Users,
                TaskManagerTab::Details,
                TaskManagerTab::Services,
            ],
        }
    }

    /// Inserts or replaces a process entry.
    pub fn upsert_process(&mut self, entry: ProcessEntry) {
        self.processes.insert(entry.pid, entry);
    }

    /// Returns a process by PID.
    pub fn get_process(&self, pid: u32) -> Option<&ProcessEntry> {
        self.processes.get(&pid)
    }

    /// Win32 `TerminateProcess`: terminates a non-critical process and records its exit code.
    pub fn terminate_process(&mut self, pid: u32, exit_code: u32) -> Result<(), TaskMgrError> {
        let Some(proc_entry) = self.processes.get(&pid) else {
            return Err(TaskMgrError::ProcessNotFound(pid));
        };
        if proc_entry.critical || pid == 0 || pid == 4 {
            return Err(TaskMgrError::AccessDeniedCriticalProcess(pid));
        }
        self.processes.remove(&pid);
        self.terminated_exit_codes.insert(pid, exit_code);
        Ok(())
    }

    /// Win32 `SetPriorityClass`.
    pub fn set_priority_class(
        &mut self,
        pid: u32,
        priority: PriorityClass,
    ) -> Result<(), TaskMgrError> {
        let proc_entry = self
            .processes
            .get_mut(&pid)
            .ok_or(TaskMgrError::ProcessNotFound(pid))?;
        proc_entry.priority_class = priority;
        Ok(())
    }

    /// Win32 `SetProcessAffinityMask`.
    pub fn set_process_affinity_mask(&mut self, pid: u32, mask: u64) -> Result<(), TaskMgrError> {
        let system_mask = self.system_affinity_mask();
        if mask == 0 || (mask & !system_mask) != 0 {
            return Err(TaskMgrError::InvalidAffinityMask {
                requested: mask,
                system_mask,
            });
        }
        let proc_entry = self
            .processes
            .get_mut(&pid)
            .ok_or(TaskMgrError::ProcessNotFound(pid))?;
        proc_entry.affinity_mask = mask;
        Ok(())
    }

    /// Suspends a running process.
    pub fn suspend_process(&mut self, pid: u32) -> Result<(), TaskMgrError> {
        let proc_entry = self
            .processes
            .get_mut(&pid)
            .ok_or(TaskMgrError::ProcessNotFound(pid))?;
        if proc_entry.critical {
            return Err(TaskMgrError::AccessDeniedCriticalProcess(pid));
        }
        proc_entry.status = ProcessStatus::Suspended;
        Ok(())
    }

    /// Resumes a suspended process.
    pub fn resume_process(&mut self, pid: u32) -> Result<(), TaskMgrError> {
        let proc_entry = self
            .processes
            .get_mut(&pid)
            .ok_or(TaskMgrError::ProcessNotFound(pid))?;
        proc_entry.status = ProcessStatus::Running;
        Ok(())
    }

    /// Starts a service from the Services tab.
    pub fn start_service(&mut self, name: &str) -> Result<(), TaskMgrError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| TaskMgrError::ServiceNotFound(name.to_string()))?;
        if svc.start_type == ServiceStartMode::Disabled {
            return Err(TaskMgrError::ServiceDisabled(name.to_string()));
        }
        svc.status = ServiceRunState::Running;
        if svc.pid.is_none() {
            svc.pid = Some(712);
        }
        Ok(())
    }

    /// Stops a service from the Services tab.
    pub fn stop_service(&mut self, name: &str) -> Result<(), TaskMgrError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| TaskMgrError::ServiceNotFound(name.to_string()))?;
        svc.status = ServiceRunState::Stopped;
        svc.pid = None;
        Ok(())
    }

    /// Enables or disables a startup item on the Startup tab.
    pub fn set_startup_enabled(&mut self, name: &str, enabled: bool) -> Result<(), TaskMgrError> {
        let item = self
            .startup_items
            .iter_mut()
            .find(|s| s.name.eq_ignore_ascii_case(name))
            .ok_or_else(|| TaskMgrError::StartupItemNotFound(name.to_string()))?;
        item.enabled = enabled;
        Ok(())
    }

    /// Returns processes sorted by `column` and direction.
    pub fn sorted_processes(
        &self,
        column: ProcessSortColumn,
        descending: bool,
    ) -> Vec<&ProcessEntry> {
        let mut list: Vec<&ProcessEntry> = self.processes.values().collect();
        list.sort_by(|a, b| {
            let ord = match column {
                ProcessSortColumn::Name => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
                ProcessSortColumn::Pid => a.pid.cmp(&b.pid),
                ProcessSortColumn::Cpu => a
                    .cpu_percent
                    .partial_cmp(&b.cpu_percent)
                    .unwrap_or(std::cmp::Ordering::Equal),
                ProcessSortColumn::Memory => a.working_set_bytes.cmp(&b.working_set_bytes),
                ProcessSortColumn::Handles => a.handle_count.cmp(&b.handle_count),
                ProcessSortColumn::Threads => a.thread_count.cmp(&b.thread_count),
                ProcessSortColumn::Priority => a
                    .priority_class
                    .sort_rank()
                    .cmp(&b.priority_class.sort_rank()),
            };
            let ord = if descending { ord.reverse() } else { ord };
            ord.then_with(|| a.pid.cmp(&b.pid))
        });
        list
    }

    /// Computes the live Performance tab summary from current process metrics.
    pub fn performance_summary(&self) -> PerformanceSummary {
        let mut non_idle_cpu = 0.0_f32;
        let mut kernel_cpu = 0.0_f32;
        let mut mem_in_use = 0u64;
        let mut mem_committed = 0u64;
        let mut threads = 0u64;
        let mut handles = 0u64;
        let mut io_total = 0u64;
        let mut net_total = 0u64;

        for p in self.processes.values() {
            threads += u64::from(p.thread_count);
            handles += u64::from(p.handle_count);
            if p.pid != 0 {
                non_idle_cpu += p.cpu_percent;
                if p.pid == 4 || p.critical {
                    kernel_cpu += p.cpu_percent;
                }
                mem_in_use = mem_in_use.saturating_add(p.working_set_bytes);
                mem_committed = mem_committed.saturating_add(p.commit_bytes);
            }
            io_total = io_total
                .saturating_add(p.io_read_bytes_per_sec)
                .saturating_add(p.io_write_bytes_per_sec);
            net_total = net_total.saturating_add(p.net_bytes_per_sec);
        }

        let cpu_pct = non_idle_cpu.round().clamp(0.0, 100.0) as u8;
        let kernel_pct = kernel_cpu.round().clamp(0.0, f32::from(cpu_pct)) as u8;
        let mem_in_use = mem_in_use.min(self.memory_total_bytes);
        let mem_avail = self.memory_total_bytes.saturating_sub(mem_in_use);
        let disk_active = ((io_total / 1024).min(100)) as u8;
        let net_kbps = ((net_total * 8) / 1000).min(u64::from(u32::MAX)) as u32;

        PerformanceSummary {
            cpu_utilization_percent: cpu_pct,
            kernel_time_percent: kernel_pct,
            cpu_speed_mhz: self.cpu_speed_mhz,
            logical_processors: self.logical_processors,
            sockets: 1,
            process_count: self.processes.len(),
            thread_count: threads,
            handle_count: handles,
            uptime_seconds: self.uptime_seconds,
            memory_total_bytes: self.memory_total_bytes,
            memory_in_use_bytes: mem_in_use,
            memory_available_bytes: mem_avail,
            memory_committed_bytes: mem_committed,
            memory_commit_limit_bytes: self.memory_commit_limit_bytes,
            paged_pool_bytes: 128 * 1024 * 1024,
            non_paged_pool_bytes: 64 * 1024 * 1024,
            disk_active_percent: disk_active,
            network_kbps: net_kbps,
        }
    }

    /// Advances uptime by 1 second and records a sample in all 60-second rolling ring buffers.
    pub fn sample_tick(&mut self) -> PerformanceSummary {
        self.uptime_seconds = self.uptime_seconds.saturating_add(1);
        let summary = self.performance_summary();
        let mem_pct = if summary.memory_total_bytes > 0 {
            ((summary.memory_in_use_bytes.saturating_mul(100)) / summary.memory_total_bytes)
                .min(100) as u8
        } else {
            0
        };
        self.cpu_history.push(summary.cpu_utilization_percent);
        self.kernel_cpu_history.push(summary.kernel_time_percent);
        self.memory_history.push(mem_pct);
        self.disk_history.push(summary.disk_active_percent);
        self.network_history.push(summary.network_kbps);
        summary
    }
}

// ============================================================================
// Registry Editor (`regedit.exe`)
// ============================================================================

/// Standard Windows Registry root hives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RegistryHive {
    Hkcr,
    Hkcu,
    Hklm,
    Hku,
    Hkcc,
}

impl RegistryHive {
    pub const ALL: [Self; 5] = [Self::Hkcr, Self::Hkcu, Self::Hklm, Self::Hku, Self::Hkcc];

    pub const fn full_name(self) -> &'static str {
        match self {
            Self::Hkcr => "HKEY_CLASSES_ROOT",
            Self::Hkcu => "HKEY_CURRENT_USER",
            Self::Hklm => "HKEY_LOCAL_MACHINE",
            Self::Hku => "HKEY_USERS",
            Self::Hkcc => "HKEY_CURRENT_CONFIG",
        }
    }

    pub const fn short_name(self) -> &'static str {
        match self {
            Self::Hkcr => "HKCR",
            Self::Hkcu => "HKCU",
            Self::Hklm => "HKLM",
            Self::Hku => "HKU",
            Self::Hkcc => "HKCC",
        }
    }

    pub fn parse(token: &str) -> Option<Self> {
        match token.trim().to_ascii_uppercase().as_str() {
            "HKEY_CLASSES_ROOT" | "HKCR" => Some(Self::Hkcr),
            "HKEY_CURRENT_USER" | "HKCU" => Some(Self::Hkcu),
            "HKEY_LOCAL_MACHINE" | "HKLM" => Some(Self::Hklm),
            "HKEY_USERS" | "HKU" => Some(Self::Hku),
            "HKEY_CURRENT_CONFIG" | "HKCC" => Some(Self::Hkcc),
            _ => None,
        }
    }
}

/// Registry value variants matching Win32 `REG_*` types.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    /// `REG_NONE` (0)
    None(Vec<u8>),
    /// `REG_SZ` (1)
    Sz(String),
    /// `REG_EXPAND_SZ` (2)
    ExpandSz(String),
    /// `REG_BINARY` (3)
    Binary(Vec<u8>),
    /// `REG_DWORD` (4)
    Dword(u32),
    /// `REG_MULTI_SZ` (7)
    MultiSz(Vec<String>),
    /// `REG_QWORD` (11)
    Qword(u64),
    /// Any other `hex(N):` value type.
    Raw { reg_type: u32, data: Vec<u8> },
}

impl RegValue {
    /// Returns the numeric Win32 `REG_*` type identifier.
    pub const fn reg_type(&self) -> u32 {
        match self {
            Self::None(_) => 0,
            Self::Sz(_) => 1,
            Self::ExpandSz(_) => 2,
            Self::Binary(_) => 3,
            Self::Dword(_) => 4,
            Self::MultiSz(_) => 7,
            Self::Qword(_) => 11,
            Self::Raw { reg_type, .. } => *reg_type,
        }
    }

    /// Formats a human-readable summary string for search and display.
    pub fn display_data(&self) -> String {
        match self {
            Self::None(b) => format_hex_bytes(b),
            Self::Sz(s) | Self::ExpandSz(s) => s.clone(),
            Self::Binary(b) => format_hex_bytes(b),
            Self::Dword(v) => format!("0x{v:08x} ({v})"),
            Self::MultiSz(items) => items.join(" "),
            Self::Qword(v) => format!("0x{v:016x} ({v})"),
            Self::Raw { data, .. } => format_hex_bytes(data),
        }
    }
}

/// `.reg` file format version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegFileVersion {
    /// `Windows Registry Editor Version 5.00` (Windows 2000/XP/7/10/11, UTF-16LE strings in `hex(2)`/`hex(7)`).
    V500,
    /// `REGEDIT4` (Windows 95/98/NT4, ANSI strings in `hex(2)`/`hex(7)`).
    Regedit4,
}

impl RegFileVersion {
    pub const fn header(self) -> &'static str {
        match self {
            Self::V500 => "Windows Registry Editor Version 5.00",
            Self::Regedit4 => "REGEDIT4",
        }
    }
}

/// Node in the hierarchical registry tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegKeyNode {
    pub name: String,
    pub subkeys: BTreeMap<String, RegKeyNode>,
    pub values: BTreeMap<String, (String, RegValue)>,
}

impl RegKeyNode {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            subkeys: BTreeMap::new(),
            values: BTreeMap::new(),
        }
    }
}

/// Search options for `RegeditEngine::search`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegSearchOptions {
    pub match_keys: bool,
    pub match_values: bool,
    pub match_data: bool,
    pub match_whole_string: bool,
    pub case_sensitive: bool,
}

impl Default for RegSearchOptions {
    fn default() -> Self {
        Self {
            match_keys: true,
            match_values: true,
            match_data: true,
            match_whole_string: false,
            case_sensitive: false,
        }
    }
}

/// Kind of match returned by `RegeditEngine::search`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegSearchMatchKind {
    KeyName,
    ValueName,
    ValueData,
}

/// Single search result in `RegeditEngine`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegSearchHit {
    pub key_path: String,
    pub value_name: Option<String>,
    pub kind: RegSearchMatchKind,
}

/// Summary of a `.reg` file import operation.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RegImportStats {
    pub version: Option<RegFileVersion>,
    pub keys_created: usize,
    pub keys_deleted: usize,
    pub values_set: usize,
    pub values_deleted: usize,
}

/// Errors returned by Registry Editor operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegeditError {
    InvalidPath(String),
    KeyNotFound(String),
    ValueNotFound { key: String, value: String },
    AlreadyExists(String),
    CannotModifyHiveRoot,
    InvalidRegHeader(String),
    ParseError { line: usize, message: String },
    NothingToUndo,
}

impl fmt::Display for RegeditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPath(p) => write!(f, "invalid registry path '{p}'"),
            Self::KeyNotFound(p) => write!(f, "registry key not found: '{p}'"),
            Self::ValueNotFound { key, value } => {
                write!(f, "value '{value}' not found in '{key}'")
            }
            Self::AlreadyExists(p) => write!(f, "already exists: '{p}'"),
            Self::CannotModifyHiveRoot => write!(f, "cannot rename or delete a root hive"),
            Self::InvalidRegHeader(h) => write!(f, "invalid .reg file header: '{h}'"),
            Self::ParseError { line, message } => {
                write!(f, ".reg parse error at line {line}: {message}")
            }
            Self::NothingToUndo => write!(f, "undo stack is empty"),
        }
    }
}

/// Description of an undone operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegUndoEntry {
    pub description: String,
}

#[derive(Debug, Clone)]
enum UndoAction {
    RestoreTree {
        description: String,
        hives: BTreeMap<RegistryHive, RegKeyNode>,
    },
}

/// Windows Registry Editor engine (`regedit.exe`).
#[derive(Debug, Clone)]
pub struct RegeditEngine {
    hives: BTreeMap<RegistryHive, RegKeyNode>,
    undo_stack: Vec<UndoAction>,
    max_undo: usize,
}

impl Default for RegeditEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl RegeditEngine {
    /// Creates a new Registry Editor with the five authentic Windows root hives
    /// and baseline Windows keys.
    pub fn new() -> Self {
        let mut hives = BTreeMap::new();
        for hive in RegistryHive::ALL {
            hives.insert(hive, RegKeyNode::new(hive.full_name()));
        }
        let mut engine = Self {
            hives,
            undo_stack: Vec::new(),
            max_undo: 64,
        };

        // Populate baseline keys without polluting the undo stack.
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "ProductName",
            RegValue::Sz("Windows 10 Pro".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "CurrentBuild",
            RegValue::Sz("19045".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            "RegisteredOwner",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon",
            "DefaultUserName",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon",
            "DisplayName",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\S-1-5-21-1001",
            "Image96",
            RegValue::Sz(r"C:\ProgramData\Microsoft\User Account Pictures\user.png".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\S-1-5-21-1001",
            "DisplayName",
            RegValue::Sz("Darcy Reed".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\S-1-5-21-1001",
            "SourceAssetUrl",
            RegValue::Sz("/electron-apps/claude/avatar.png".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKCU\Control Panel\Desktop",
            "Wallpaper",
            RegValue::Sz(r"C:\Windows\Web\Wallpaper\Windows\img0.jpg".to_string()),
        );
        let _ = engine.set_value_raw(
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "",
            RegValue::Sz(String::new()),
        );
        let _ = engine.set_value_raw(
            r"HKCR\.txt",
            "",
            RegValue::Sz("txtfile".to_string()),
        );
        let _ = engine.create_key_raw(r"HKU\.DEFAULT\Control Panel");
        let _ = engine.create_key_raw(r"HKCC\System\CurrentControlSet\Control\Print");

        engine
    }

    /// Creates an empty Registry Editor with only the five root hives.
    pub fn new_empty() -> Self {
        let mut hives = BTreeMap::new();
        for hive in RegistryHive::ALL {
            hives.insert(hive, RegKeyNode::new(hive.full_name()));
        }
        Self {
            hives,
            undo_stack: Vec::new(),
            max_undo: 64,
        }
    }

    fn push_undo(&mut self, description: impl Into<String>) {
        if self.undo_stack.len() >= self.max_undo {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(UndoAction::RestoreTree {
            description: description.into(),
            hives: self.hives.clone(),
        });
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn undo_depth(&self) -> usize {
        self.undo_stack.len()
    }

    pub fn clear_undo(&mut self) {
        self.undo_stack.clear();
    }

    /// Reverts the most recent mutating registry operation.
    pub fn undo(&mut self) -> Result<RegUndoEntry, RegeditError> {
        let Some(action) = self.undo_stack.pop() else {
            return Err(RegeditError::NothingToUndo);
        };
        match action {
            UndoAction::RestoreTree { description, hives } => {
                self.hives = hives;
                Ok(RegUndoEntry { description })
            }
        }
    }

    fn parse_path(path: &str) -> Result<(RegistryHive, Vec<String>), RegeditError> {
        let trimmed = path.trim().trim_matches('\\');
        if trimmed.is_empty() {
            return Err(RegeditError::InvalidPath(path.to_string()));
        }
        let mut parts = trimmed.split('\\').filter(|s| !s.is_empty());
        let first = parts
            .next()
            .ok_or_else(|| RegeditError::InvalidPath(path.to_string()))?;
        let hive =
            RegistryHive::parse(first).ok_or_else(|| RegeditError::InvalidPath(path.to_string()))?;
        let subkeys: Vec<String> = parts.map(str::to_string).collect();
        Ok((hive, subkeys))
    }

    fn get_node(&self, hive: RegistryHive, parts: &[String]) -> Option<&RegKeyNode> {
        let mut cur = self.hives.get(&hive)?;
        for part in parts {
            let key = part.to_ascii_uppercase();
            cur = cur.subkeys.get(&key)?;
        }
        Some(cur)
    }

    fn get_node_mut(&mut self, hive: RegistryHive, parts: &[String]) -> Option<&mut RegKeyNode> {
        let mut cur = self.hives.get_mut(&hive)?;
        for part in parts {
            let key = part.to_ascii_uppercase();
            cur = cur.subkeys.get_mut(&key)?;
        }
        Some(cur)
    }

    fn create_key_raw(&mut self, path: &str) -> Result<bool, RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        let mut cur = self
            .hives
            .get_mut(&hive)
            .ok_or_else(|| RegeditError::InvalidPath(path.to_string()))?;
        let mut created = false;
        for part in parts {
            let norm = part.to_ascii_uppercase();
            if !cur.subkeys.contains_key(&norm) {
                cur.subkeys.insert(norm.clone(), RegKeyNode::new(part));
                created = true;
            }
            cur = cur.subkeys.get_mut(&norm).expect("inserted subkey");
        }
        Ok(created)
    }

    fn delete_key_raw(&mut self, path: &str) -> Result<bool, RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        if parts.is_empty() {
            return Err(RegeditError::CannotModifyHiveRoot);
        }
        let (last, parent_parts) = parts.split_last().expect("non-empty parts");
        let Some(parent) = self.get_node_mut(hive, parent_parts) else {
            return Ok(false);
        };
        Ok(parent.subkeys.remove(&last.to_ascii_uppercase()).is_some())
    }

    fn set_value_raw(
        &mut self,
        path: &str,
        value_name: &str,
        value: RegValue,
    ) -> Result<(), RegeditError> {
        self.create_key_raw(path)?;
        let (hive, parts) = Self::parse_path(path)?;
        let node = self
            .get_node_mut(hive, &parts)
            .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
        node.values
            .insert(value_name.to_ascii_uppercase(), (value_name.to_string(), value));
        Ok(())
    }

    fn delete_value_raw(&mut self, path: &str, value_name: &str) -> Result<bool, RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        let Some(node) = self.get_node_mut(hive, &parts) else {
            return Ok(false);
        };
        Ok(node
            .values
            .remove(&value_name.to_ascii_uppercase())
            .is_some())
    }

    /// Checks whether a registry key exists.
    pub fn key_exists(&self, path: &str) -> bool {
        let Ok((hive, parts)) = Self::parse_path(path) else {
            return false;
        };
        self.get_node(hive, &parts).is_some()
    }

    /// Creates a registry key (and any missing ancestor keys).
    pub fn create_key(&mut self, path: &str) -> Result<bool, RegeditError> {
        Self::parse_path(path)?;
        self.push_undo(format!("Create key {path}"));
        self.create_key_raw(path)
    }

    /// Recursively deletes a registry key and all its subkeys.
    pub fn delete_key(&mut self, path: &str) -> Result<(), RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        if parts.is_empty() {
            return Err(RegeditError::CannotModifyHiveRoot);
        }
        if self.get_node(hive, &parts).is_none() {
            return Err(RegeditError::KeyNotFound(path.to_string()));
        }
        self.push_undo(format!("Delete key {path}"));
        self.delete_key_raw(path)?;
        Ok(())
    }

    /// Lists direct subkey names of `path`.
    pub fn list_subkeys(&self, path: &str) -> Result<Vec<String>, RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        let node = self
            .get_node(hive, &parts)
            .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
        Ok(node.subkeys.values().map(|k| k.name.clone()).collect())
    }

    /// Lists all `(name, value)` entries in `path`.
    pub fn list_values(&self, path: &str) -> Result<Vec<(String, RegValue)>, RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        let node = self
            .get_node(hive, &parts)
            .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
        Ok(node
            .values
            .values()
            .map(|(n, v)| (n.clone(), v.clone()))
            .collect())
    }

    /// Reads a value by key path and value name (`""` for `(Default)`).
    pub fn get_value(&self, path: &str, value_name: &str) -> Option<&RegValue> {
        let (hive, parts) = Self::parse_path(path).ok()?;
        let node = self.get_node(hive, &parts)?;
        node.values
            .get(&value_name.to_ascii_uppercase())
            .map(|(_, v)| v)
    }

    /// Sets a value under `path`, creating the key if needed.
    pub fn set_value(
        &mut self,
        path: &str,
        value_name: &str,
        value: RegValue,
    ) -> Result<(), RegeditError> {
        Self::parse_path(path)?;
        self.push_undo(format!("Set value {path}\\{value_name}"));
        self.set_value_raw(path, value_name, value)
    }

    /// Deletes a value from `path`.
    pub fn delete_value(&mut self, path: &str, value_name: &str) -> Result<(), RegeditError> {
        let (hive, parts) = Self::parse_path(path)?;
        let node = self
            .get_node(hive, &parts)
            .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
        if !node.values.contains_key(&value_name.to_ascii_uppercase()) {
            return Err(RegeditError::ValueNotFound {
                key: path.to_string(),
                value: value_name.to_string(),
            });
        }
        self.push_undo(format!("Delete value {path}\\{value_name}"));
        self.delete_value_raw(path, value_name)?;
        Ok(())
    }

    /// Renames a registry key in place.
    pub fn rename_key(&mut self, path: &str, new_name: &str) -> Result<(), RegeditError> {
        let new_name = new_name.trim();
        if new_name.is_empty() || new_name.contains('\\') {
            return Err(RegeditError::InvalidPath(new_name.to_string()));
        }
        let (hive, parts) = Self::parse_path(path)?;
        if parts.is_empty() {
            return Err(RegeditError::CannotModifyHiveRoot);
        }
        let (old_last, parent_parts) = parts.split_last().expect("non-empty parts");
        let old_norm = old_last.to_ascii_uppercase();
        let new_norm = new_name.to_ascii_uppercase();

        {
            let parent = self
                .get_node(hive, parent_parts)
                .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
            if !parent.subkeys.contains_key(&old_norm) {
                return Err(RegeditError::KeyNotFound(path.to_string()));
            }
            if old_norm != new_norm && parent.subkeys.contains_key(&new_norm) {
                return Err(RegeditError::AlreadyExists(new_name.to_string()));
            }
        }

        self.push_undo(format!("Rename key {path} -> {new_name}"));
        let parent = self
            .get_node_mut(hive, parent_parts)
            .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
        let mut node = parent
            .subkeys
            .remove(&old_norm)
            .ok_or_else(|| RegeditError::KeyNotFound(path.to_string()))?;
        node.name = new_name.to_string();
        parent.subkeys.insert(new_norm, node);
        Ok(())
    }

    /// Renames a value within `key_path`.
    pub fn rename_value(
        &mut self,
        key_path: &str,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), RegeditError> {
        let (hive, parts) = Self::parse_path(key_path)?;
        let old_norm = old_name.to_ascii_uppercase();
        let new_norm = new_name.to_ascii_uppercase();
        {
            let node = self
                .get_node(hive, &parts)
                .ok_or_else(|| RegeditError::KeyNotFound(key_path.to_string()))?;
            if !node.values.contains_key(&old_norm) {
                return Err(RegeditError::ValueNotFound {
                    key: key_path.to_string(),
                    value: old_name.to_string(),
                });
            }
            if old_norm != new_norm && node.values.contains_key(&new_norm) {
                return Err(RegeditError::AlreadyExists(new_name.to_string()));
            }
        }

        self.push_undo(format!("Rename value {key_path}\\{old_name} -> {new_name}"));
        let node = self
            .get_node_mut(hive, &parts)
            .ok_or_else(|| RegeditError::KeyNotFound(key_path.to_string()))?;
        let (_, val) = node
            .values
            .remove(&old_norm)
            .ok_or_else(|| RegeditError::ValueNotFound {
                key: key_path.to_string(),
                value: old_name.to_string(),
            })?;
        node.values.insert(new_norm, (new_name.to_string(), val));
        Ok(())
    }

    /// Searches across all hives for matching keys, value names, and/or value data.
    pub fn search(&self, query: &str, options: RegSearchOptions) -> Vec<RegSearchHit> {
        if query.is_empty() {
            return Vec::new();
        }
        let mut hits = Vec::new();
        for hive in RegistryHive::ALL {
            if let Some(root) = self.hives.get(&hive) {
                search_node(root, hive.full_name(), query, options, &mut hits);
            }
        }
        hits
    }

    /// Imports a `.reg` file (`Windows Registry Editor Version 5.00` or `REGEDIT4`).
    pub fn import_reg(&mut self, text: &str) -> Result<RegImportStats, RegeditError> {
        let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
        let raw_lines: Vec<&str> = text.lines().collect();

        // Find first non-empty, non-comment line as header.
        let mut idx = 0usize;
        let version = loop {
            if idx >= raw_lines.len() {
                return Err(RegeditError::InvalidRegHeader(String::new()));
            }
            let line = raw_lines[idx].trim();
            idx += 1;
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line == RegFileVersion::V500.header() {
                break RegFileVersion::V500;
            } else if line == RegFileVersion::Regedit4.header() {
                break RegFileVersion::Regedit4;
            } else {
                return Err(RegeditError::InvalidRegHeader(line.to_string()));
            }
        };

        // Join backslash-continued lines while tracking original line numbers.
        let mut logical_lines: Vec<(usize, String)> = Vec::new();
        while idx < raw_lines.len() {
            let start_line = idx + 1;
            let mut acc = raw_lines[idx].trim_end_matches('\r').to_string();
            idx += 1;
            while acc.trim_end().ends_with('\\') && idx < raw_lines.len() {
                // Only treat trailing `\` as continuation when it is not a quoted string ending in `\"`.
                let trimmed_end = acc.trim_end();
                if trimmed_end.ends_with(r"\\") && !trimmed_end.contains("hex") {
                    break;
                }
                let cut_len = trimmed_end.len() - 1;
                acc.truncate(cut_len);
                acc.push_str(raw_lines[idx].trim_start().trim_end_matches('\r'));
                idx += 1;
            }
            logical_lines.push((start_line, acc));
        }

        // Validate and apply on a cloned staging copy so errors leave state untouched.
        let mut staged = self.hives.clone();
        let mut stats = RegImportStats {
            version: Some(version),
            ..RegImportStats::default()
        };

        let mut helper = RegeditEngine {
            hives: std::mem::take(&mut staged),
            undo_stack: Vec::new(),
            max_undo: 0,
        };

        let mut current_key: Option<String> = None;

        for (line_no, raw) in logical_lines {
            let line = raw.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }

            if line.starts_with('[') && line.ends_with(']') {
                let inner = &line[1..line.len() - 1];
                if let Some(del_path) = inner.strip_prefix('-') {
                    if helper.delete_key_raw(del_path)? {
                        stats.keys_deleted += 1;
                    }
                    current_key = None;
                } else {
                    if helper.create_key_raw(inner)? {
                        stats.keys_created += 1;
                    }
                    current_key = Some(inner.to_string());
                }
                continue;
            }

            let key_path = current_key.as_deref().ok_or_else(|| RegeditError::ParseError {
                line: line_no,
                message: "value assignment before any [Key] section".to_string(),
            })?;

            let (val_name, rhs) = parse_reg_assignment(line, line_no)?;
            let rhs_trimmed = rhs.trim();

            if rhs_trimmed == "-" {
                if helper.delete_value_raw(key_path, &val_name)? {
                    stats.values_deleted += 1;
                }
                continue;
            }

            let value = parse_reg_rhs(rhs_trimmed, version, line_no)?;
            helper.set_value_raw(key_path, &val_name, value)?;
            stats.values_set += 1;
        }

        self.push_undo("Import .reg file");
        self.hives = helper.hives;
        Ok(stats)
    }

    /// Exports `root_path` and all its subkeys to a `.reg` file string.
    pub fn export_reg(
        &self,
        root_path: &str,
        version: RegFileVersion,
    ) -> Result<String, RegeditError> {
        let (hive, parts) = Self::parse_path(root_path)?;
        let node = self
            .get_node(hive, &parts)
            .ok_or_else(|| RegeditError::KeyNotFound(root_path.to_string()))?;

        let mut full_path = hive.full_name().to_string();
        for p in &parts {
            full_path.push('\\');
            full_path.push_str(p);
        }

        let mut out = String::new();
        out.push_str(version.header());
        out.push_str("\r\n\r\n");
        export_node(node, &full_path, version, &mut out);
        Ok(out)
    }
}

fn matches_query(haystack: &str, query: &str, options: RegSearchOptions) -> bool {
    if options.case_sensitive {
        if options.match_whole_string {
            haystack == query
        } else {
            haystack.contains(query)
        }
    } else {
        let h = haystack.to_ascii_lowercase();
        let q = query.to_ascii_lowercase();
        if options.match_whole_string {
            h == q
        } else {
            h.contains(&q)
        }
    }
}

fn search_node(
    node: &RegKeyNode,
    path: &str,
    query: &str,
    options: RegSearchOptions,
    hits: &mut Vec<RegSearchHit>,
) {
    if options.match_keys && matches_query(&node.name, query, options) {
        hits.push(RegSearchHit {
            key_path: path.to_string(),
            value_name: None,
            kind: RegSearchMatchKind::KeyName,
        });
    }

    for (val_name, val) in node.values.values() {
        if options.match_values && !val_name.is_empty() && matches_query(val_name, query, options) {
            hits.push(RegSearchHit {
                key_path: path.to_string(),
                value_name: Some(val_name.clone()),
                kind: RegSearchMatchKind::ValueName,
            });
        }
        if options.match_data && matches_query(&val.display_data(), query, options) {
            hits.push(RegSearchHit {
                key_path: path.to_string(),
                value_name: Some(val_name.clone()),
                kind: RegSearchMatchKind::ValueData,
            });
        }
    }

    for child in node.subkeys.values() {
        let child_path = format!("{path}\\{}", child.name);
        search_node(child, &child_path, query, options, hits);
    }
}

fn escape_reg_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str(r"\\"),
            '"' => out.push_str(r#"\""#),
            other => out.push(other),
        }
    }
    out
}

fn unescape_reg_string(s: &str, line: usize) -> Result<String, RegeditError> {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('\\') => out.push('\\'),
                Some('"') => out.push('"'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => {
                    return Err(RegeditError::ParseError {
                        line,
                        message: "dangling backslash in quoted string".to_string(),
                    });
                }
            }
        } else {
            out.push(ch);
        }
    }
    Ok(out)
}

fn parse_reg_assignment(line: &str, line_no: usize) -> Result<(String, &str), RegeditError> {
    if let Some(rest) = line.strip_prefix('@') {
        let rest = rest.trim_start();
        let rhs = rest.strip_prefix('=').ok_or_else(|| RegeditError::ParseError {
            line: line_no,
            message: "expected '=' after '@'".to_string(),
        })?;
        return Ok((String::new(), rhs));
    }

    if !line.starts_with('"') {
        return Err(RegeditError::ParseError {
            line: line_no,
            message: "expected '@' or quoted value name".to_string(),
        });
    }

    // Scan until unescaped closing quote.
    let bytes = line.as_bytes();
    let mut i = 1usize;
    let mut escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if escaped {
            escaped = false;
        } else if b == b'\\' {
            escaped = true;
        } else if b == b'"' {
            let raw_name = &line[1..i];
            let name = unescape_reg_string(raw_name, line_no)?;
            let after = line[i + 1..].trim_start();
            let rhs = after
                .strip_prefix('=')
                .ok_or_else(|| RegeditError::ParseError {
                    line: line_no,
                    message: "expected '=' after value name".to_string(),
                })?;
            return Ok((name, rhs));
        }
        i += 1;
    }

    Err(RegeditError::ParseError {
        line: line_no,
        message: "unterminated quoted value name".to_string(),
    })
}

fn parse_hex_list(s: &str, line_no: usize) -> Result<Vec<u8>, RegeditError> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for tok in trimmed.split(',') {
        let tok = tok.trim();
        if tok.is_empty() {
            continue;
        }
        let byte = u8::from_str_radix(tok, 16).map_err(|_| RegeditError::ParseError {
            line: line_no,
            message: format!("invalid hex byte '{tok}'"),
        })?;
        out.push(byte);
    }
    Ok(out)
}

fn decode_utf16le_sz(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        let u = u16::from_le_bytes([chunk[0], chunk[1]]);
        if u == 0 {
            break;
        }
        units.push(u);
    }
    String::from_utf16_lossy(&units)
}

fn encode_utf16le_sz(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out.extend_from_slice(&[0, 0]);
    out
}

fn decode_ansi_sz(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    bytes[..end].iter().map(|&b| b as char).collect()
}

fn encode_ansi_sz(s: &str) -> Vec<u8> {
    let mut out: Vec<u8> = s.bytes().collect();
    out.push(0);
    out
}

fn decode_utf16le_multi_sz(bytes: &[u8]) -> Vec<String> {
    let mut items = Vec::new();
    let mut cur = Vec::new();
    for chunk in bytes.chunks_exact(2) {
        let u = u16::from_le_bytes([chunk[0], chunk[1]]);
        if u == 0 {
            if cur.is_empty() {
                break;
            }
            items.push(String::from_utf16_lossy(&cur));
            cur.clear();
        } else {
            cur.push(u);
        }
    }
    if !cur.is_empty() {
        items.push(String::from_utf16_lossy(&cur));
    }
    items
}

fn encode_utf16le_multi_sz(items: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    for item in items {
        for u in item.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out.extend_from_slice(&[0, 0]);
    }
    out.extend_from_slice(&[0, 0]);
    out
}

fn decode_ansi_multi_sz(bytes: &[u8]) -> Vec<String> {
    let mut items = Vec::new();
    let mut cur = Vec::new();
    for &b in bytes {
        if b == 0 {
            if cur.is_empty() {
                break;
            }
            items.push(cur.iter().map(|&c| c as char).collect());
            cur.clear();
        } else {
            cur.push(b);
        }
    }
    if !cur.is_empty() {
        items.push(cur.iter().map(|&c| c as char).collect());
    }
    items
}

fn encode_ansi_multi_sz(items: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    for item in items {
        out.extend_from_slice(item.as_bytes());
        out.push(0);
    }
    out.push(0);
    out
}

fn parse_reg_rhs(
    rhs: &str,
    version: RegFileVersion,
    line_no: usize,
) -> Result<RegValue, RegeditError> {
    if rhs.starts_with('"') {
        if rhs.len() < 2 || !rhs.ends_with('"') {
            return Err(RegeditError::ParseError {
                line: line_no,
                message: "unterminated string value".to_string(),
            });
        }
        let s = unescape_reg_string(&rhs[1..rhs.len() - 1], line_no)?;
        return Ok(RegValue::Sz(s));
    }

    if let Some(hex_str) = rhs
        .strip_prefix("dword:")
        .or_else(|| rhs.strip_prefix("DWORD:"))
    {
        let val = u32::from_str_radix(hex_str.trim(), 16).map_err(|_| RegeditError::ParseError {
            line: line_no,
            message: format!("invalid dword value '{hex_str}'"),
        })?;
        return Ok(RegValue::Dword(val));
    }

    if let Some(hex_str) = rhs
        .strip_prefix("hex:")
        .or_else(|| rhs.strip_prefix("HEX:"))
    {
        let bytes = parse_hex_list(hex_str, line_no)?;
        return Ok(RegValue::Binary(bytes));
    }

    if let Some(rest) = rhs
        .strip_prefix("hex(")
        .or_else(|| rhs.strip_prefix("HEX("))
    {
        let close = rest.find("):").ok_or_else(|| RegeditError::ParseError {
            line: line_no,
            message: "expected '):' in hex(type): value".to_string(),
        })?;
        let type_str = &rest[..close];
        let reg_type =
            u32::from_str_radix(type_str.trim(), 16).map_err(|_| RegeditError::ParseError {
                line: line_no,
                message: format!("invalid hex type '{type_str}'"),
            })?;
        let bytes = parse_hex_list(&rest[close + 2..], line_no)?;
        return match reg_type {
            0 => Ok(RegValue::None(bytes)),
            2 => {
                let s = match version {
                    RegFileVersion::V500 => decode_utf16le_sz(&bytes),
                    RegFileVersion::Regedit4 => decode_ansi_sz(&bytes),
                };
                Ok(RegValue::ExpandSz(s))
            }
            7 => {
                let items = match version {
                    RegFileVersion::V500 => decode_utf16le_multi_sz(&bytes),
                    RegFileVersion::Regedit4 => decode_ansi_multi_sz(&bytes),
                };
                Ok(RegValue::MultiSz(items))
            }
            11 => {
                if bytes.len() != 8 {
                    return Err(RegeditError::ParseError {
                        line: line_no,
                        message: format!("qword requires 8 bytes, got {}", bytes.len()),
                    });
                }
                let arr: [u8; 8] = bytes.try_into().expect("8 bytes");
                Ok(RegValue::Qword(u64::from_le_bytes(arr)))
            }
            other => Ok(RegValue::Raw {
                reg_type: other,
                data: bytes,
            }),
        };
    }

    Err(RegeditError::ParseError {
        line: line_no,
        message: format!("unrecognized value syntax '{rhs}'"),
    })
}

fn format_hex_bytes(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn write_wrapped_hex(prefix: &str, bytes: &[u8], out: &mut String) {
    out.push_str(prefix);
    let mut col = prefix.len();
    for (i, b) in bytes.iter().enumerate() {
        let token = if i + 1 < bytes.len() {
            format!("{b:02x},")
        } else {
            format!("{b:02x}")
        };
        if col + token.len() > 78 && i > 0 {
            out.push_str("\\\r\n  ");
            col = 2;
        }
        out.push_str(&token);
        col += token.len();
    }
    out.push_str("\r\n");
}

fn export_node(node: &RegKeyNode, path: &str, version: RegFileVersion, out: &mut String) {
    out.push('[');
    out.push_str(path);
    out.push_str("]\r\n");

    // Emit default value first if present, matching regedit.exe ordering.
    if let Some((_, def_val)) = node.values.get("") {
        write_reg_value("@", def_val, version, out);
    }
    for (norm, (display_name, val)) in &node.values {
        if norm.is_empty() {
            continue;
        }
        let lhs = format!("\"{}\"", escape_reg_string(display_name));
        write_reg_value(&lhs, val, version, out);
    }
    out.push_str("\r\n");

    for child in node.subkeys.values() {
        let child_path = format!("{path}\\{}", child.name);
        export_node(child, &child_path, version, out);
    }
}

fn write_reg_value(lhs: &str, val: &RegValue, version: RegFileVersion, out: &mut String) {
    match val {
        RegValue::Sz(s) => {
            out.push_str(lhs);
            out.push_str("=\"");
            out.push_str(&escape_reg_string(s));
            out.push_str("\"\r\n");
        }
        RegValue::Dword(v) => {
            out.push_str(lhs);
            out.push_str(&format!("=dword:{v:08x}\r\n"));
        }
        RegValue::Binary(bytes) => {
            let prefix = format!("{lhs}=hex:");
            write_wrapped_hex(&prefix, bytes, out);
        }
        RegValue::None(bytes) => {
            let prefix = format!("{lhs}=hex(0):");
            write_wrapped_hex(&prefix, bytes, out);
        }
        RegValue::ExpandSz(s) => {
            let bytes = match version {
                RegFileVersion::V500 => encode_utf16le_sz(s),
                RegFileVersion::Regedit4 => encode_ansi_sz(s),
            };
            let prefix = format!("{lhs}=hex(2):");
            write_wrapped_hex(&prefix, &bytes, out);
        }
        RegValue::MultiSz(items) => {
            let bytes = match version {
                RegFileVersion::V500 => encode_utf16le_multi_sz(items),
                RegFileVersion::Regedit4 => encode_ansi_multi_sz(items),
            };
            let prefix = format!("{lhs}=hex(7):");
            write_wrapped_hex(&prefix, &bytes, out);
        }
        RegValue::Qword(v) => {
            let prefix = format!("{lhs}=hex(b):");
            write_wrapped_hex(&prefix, &v.to_le_bytes(), out);
        }
        RegValue::Raw { reg_type, data } => {
            let prefix = format!("{lhs}=hex({reg_type:x}):");
            write_wrapped_hex(&prefix, data, out);
        }
    }
}
