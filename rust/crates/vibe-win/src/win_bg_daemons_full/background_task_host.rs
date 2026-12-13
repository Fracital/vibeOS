//! `backgroundTaskHost.exe` - WinRT Background Task Host.
//!
//! Dispatches time, system, and network triggers for UWP/WinRT background tasks
//! while enforcing per-task CPU and memory quotas.

use std::collections::BTreeMap;

/// Windows Runtime `SystemTriggerType` events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemTriggerEvent {
    UserPresent,
    UserAway,
    InternetAvailable,
    SessionConnected,
    ServicingComplete,
}

/// Trigger registered for a background task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BgTrigger {
    Time { interval_minutes: u32 },
    System(SystemTriggerEvent),
    NetworkStateChange,
}

/// CPU and memory quota enforced by `backgroundTaskHost.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BgTaskQuota {
    pub max_cpu_ms: u32,
    pub max_memory_kb: u32,
}

impl Default for BgTaskQuota {
    fn default() -> Self {
        Self {
            max_cpu_ms: 2_000,
            max_memory_kb: 32_768,
        }
    }
}

/// Execution state of a registered background task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BgTaskState {
    Registered,
    Running,
    Completed,
    CanceledQuotaCpu,
    CanceledQuotaMemory,
}

/// Single WinRT background task entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundTaskEntry {
    pub task_id: u32,
    pub aumid: String,
    pub entry_point: String,
    pub trigger: BgTrigger,
    pub quota: BgTaskQuota,
    pub cpu_used_ms: u32,
    pub memory_used_kb: u32,
    pub state: BgTaskState,
    pub run_count: u32,
}

/// WinRT Background Task Host (`backgroundTaskHost.exe`).
#[derive(Debug, Clone)]
pub struct BackgroundTaskHostDaemon {
    pub tasks: BTreeMap<u32, BackgroundTaskEntry>,
    next_task_id: u32,
}

impl Default for BackgroundTaskHostDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl BackgroundTaskHostDaemon {
    pub fn new() -> Self {
        Self {
            tasks: BTreeMap::new(),
            next_task_id: 1,
        }
    }

    pub fn register_task(
        &mut self,
        aumid: impl Into<String>,
        entry_point: impl Into<String>,
        trigger: BgTrigger,
        quota: BgTaskQuota,
    ) -> u32 {
        let id = self.next_task_id;
        self.next_task_id += 1;
        self.tasks.insert(
            id,
            BackgroundTaskEntry {
                task_id: id,
                aumid: aumid.into(),
                entry_point: entry_point.into(),
                trigger,
                quota,
                cpu_used_ms: 0,
                memory_used_kb: 0,
                state: BgTaskState::Registered,
                run_count: 0,
            },
        );
        id
    }

    pub fn fire_time_trigger(&mut self, elapsed_minutes: u32) -> Vec<u32> {
        let mut started = Vec::new();
        for task in self.tasks.values_mut() {
            if let BgTrigger::Time { interval_minutes } = task.trigger {
                if elapsed_minutes >= interval_minutes && interval_minutes > 0 {
                    task.state = BgTaskState::Running;
                    task.cpu_used_ms = 0;
                    task.memory_used_kb = 0;
                    task.run_count += 1;
                    started.push(task.task_id);
                }
            }
        }
        started
    }

    pub fn fire_system_trigger(&mut self, event: SystemTriggerEvent) -> Vec<u32> {
        let mut started = Vec::new();
        for task in self.tasks.values_mut() {
            if task.trigger == BgTrigger::System(event) {
                task.state = BgTaskState::Running;
                task.cpu_used_ms = 0;
                task.memory_used_kb = 0;
                task.run_count += 1;
                started.push(task.task_id);
            }
        }
        started
    }

    pub fn fire_network_trigger(&mut self) -> Vec<u32> {
        let mut started = Vec::new();
        for task in self.tasks.values_mut() {
            if task.trigger == BgTrigger::NetworkStateChange {
                task.state = BgTaskState::Running;
                task.cpu_used_ms = 0;
                task.memory_used_kb = 0;
                task.run_count += 1;
                started.push(task.task_id);
            }
        }
        started
    }

    /// Charges CPU/memory usage to a running task and cancels it if quota is breached.
    pub fn charge_resource_usage(
        &mut self,
        task_id: u32,
        add_cpu_ms: u32,
        current_memory_kb: u32,
    ) -> Option<BgTaskState> {
        let task = self.tasks.get_mut(&task_id)?;
        if task.state != BgTaskState::Running {
            return Some(task.state);
        }
        task.cpu_used_ms = task.cpu_used_ms.saturating_add(add_cpu_ms);
        task.memory_used_kb = current_memory_kb;

        if task.cpu_used_ms > task.quota.max_cpu_ms {
            task.state = BgTaskState::CanceledQuotaCpu;
        } else if task.memory_used_kb > task.quota.max_memory_kb {
            task.state = BgTaskState::CanceledQuotaMemory;
        }
        Some(task.state)
    }

    pub fn complete_task(&mut self, task_id: u32) -> bool {
        if let Some(task) = self.tasks.get_mut(&task_id) {
            if task.state == BgTaskState::Running {
                task.state = BgTaskState::Completed;
                return true;
            }
        }
        false
    }
}
