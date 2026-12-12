//! `taskeng.exe` / `schtasks` Task Scheduler engine.
//!
//! Supports hierarchical task folders (`\`, `\Microsoft\Windows\...`), principals and
//! run levels, triggers (`Boot`, `Logon`, `Daily`, `Weekly`, `Interval`, `Idle`, `Event`),
//! actions (`Exec`, `ComHandler`), task lifecycle state (`Ready`, `Running`, `Disabled`,
//! `Queued`), `tick(now_ms)` due-task evaluation, and `schtasks.exe` CLI parsing and execution.

use std::collections::{BTreeMap, BTreeSet};

use super::{WmiError, WmiResult};

const MS_PER_MINUTE: u64 = 60_000;
const MS_PER_HOUR: u64 = 3_600_000;
const MS_PER_DAY: u64 = 86_400_000;
const MS_PER_WEEK: u64 = 7 * MS_PER_DAY;

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/// Normalizes a task folder path (always starts with `\`, no trailing `\` except root `\`).
pub fn normalize_folder_path(path: &str) -> String {
    let replaced = path.trim().replace('/', "\\");
    let parts: Vec<&str> = replaced.split('\\').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        "\\".to_string()
    } else {
        format!("\\{}", parts.join("\\"))
    }
}

/// Splits a full task path (for example `\Microsoft\Windows\Update`) into `(folder, name)`.
pub fn split_task_path(full_path: &str) -> WmiResult<(String, String)> {
    let replaced = full_path.trim().replace('/', "\\");
    let parts: Vec<&str> = replaced.split('\\').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return Err(WmiError::InvalidParameter(
            "task name cannot be empty".to_string(),
        ));
    }
    let name = parts[parts.len() - 1].to_string();
    let folder = if parts.len() == 1 {
        "\\".to_string()
    } else {
        format!("\\{}", parts[..parts.len() - 1].join("\\"))
    };
    Ok((folder, name))
}

/// Joins a normalized folder and task name into a canonical full task path.
pub fn join_task_path(folder: &str, name: &str) -> String {
    let f = normalize_folder_path(folder);
    let n = name.trim().trim_matches('\\');
    if f == "\\" {
        format!("\\{n}")
    } else {
        format!("{f}\\{n}")
    }
}

// ---------------------------------------------------------------------------
// Task model
// ---------------------------------------------------------------------------

/// Privilege level for a scheduled task principal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunLevel {
    LeastPrivilege,
    Highest,
}

/// Logon type for a scheduled task principal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogonType {
    InteractiveToken,
    ServiceAccount,
    Password,
    S4U,
}

/// Security context under which a scheduled task executes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskPrincipal {
    pub user_id: String,
    pub run_level: RunLevel,
    pub logon_type: LogonType,
}

impl Default for TaskPrincipal {
    fn default() -> Self {
        Self {
            user_id: "SYSTEM".to_string(),
            run_level: RunLevel::LeastPrivilege,
            logon_type: LogonType::ServiceAccount,
        }
    }
}

/// Trigger conditions that start a scheduled task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskTrigger {
    /// Runs at system startup after `delay_ms`.
    Boot { delay_ms: u64 },
    /// Runs at user logon (any user when `user_id` is `None`) after `delay_ms`.
    Logon {
        user_id: Option<String>,
        delay_ms: u64,
    },
    /// Runs every `interval_days` days starting at `start_ms` (epoch milliseconds).
    Daily { start_ms: u64, interval_days: u32 },
    /// Runs every `interval_weeks` weeks on days specified by `days_of_week` bitmask
    /// (bit 0 = Sunday .. bit 6 = Saturday; `0x7F` = every day).
    Weekly {
        start_ms: u64,
        interval_weeks: u32,
        days_of_week: u8,
    },
    /// Runs repeatedly every `interval_ms` starting at `start_ms`.
    Interval {
        start_ms: u64,
        interval_ms: u64,
        repeat_limit: Option<u32>,
    },
    /// Runs when the machine has been idle for at least `idle_duration_ms`.
    Idle { idle_duration_ms: u64 },
    /// Runs when an event with `event_id` arrives on `channel`.
    Event { channel: String, event_id: u32 },
}

/// Action executed when a scheduled task fires.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskAction {
    Exec {
        command: String,
        arguments: String,
        working_directory: Option<String>,
    },
    ComHandler {
        class_id: String,
        data: Option<String>,
    },
}

/// Current execution state of a registered task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskState {
    Ready,
    Running,
    Disabled,
    Queued,
}

impl TaskState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ready => "Ready",
            Self::Running => "Running",
            Self::Disabled => "Disabled",
            Self::Queued => "Queued",
        }
    }
}

/// Static definition of a scheduled task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskDefinition {
    pub name: String,
    pub folder: String,
    pub description: String,
    pub author: String,
    pub principal: TaskPrincipal,
    pub triggers: Vec<TaskTrigger>,
    pub actions: Vec<TaskAction>,
    pub enabled: bool,
    pub allow_demand_start: bool,
    pub hidden: bool,
}

impl TaskDefinition {
    pub fn new(full_path: &str, action: TaskAction) -> WmiResult<Self> {
        let (folder, name) = split_task_path(full_path)?;
        Ok(Self {
            name,
            folder,
            description: String::new(),
            author: "SYSTEM".to_string(),
            principal: TaskPrincipal::default(),
            triggers: Vec::new(),
            actions: vec![action],
            enabled: true,
            allow_demand_start: true,
            hidden: false,
        })
    }

    pub fn full_path(&self) -> String {
        join_task_path(&self.folder, &self.name)
    }
}

/// A registered task together with its runtime scheduling state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegisteredTask {
    pub definition: TaskDefinition,
    pub state: TaskState,
    pub last_run_ms: Option<u64>,
    pub next_run_ms: Option<u64>,
    pub last_task_result: u32,
    pub run_count: u64,
    pub active_pid: Option<u32>,
    pending_delayed_run_ms: Option<u64>,
}

/// Launch record emitted when a task becomes due or is triggered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DueTaskLaunch {
    pub task_path: String,
    pub actions: Vec<TaskAction>,
    pub trigger_reason: String,
    pub scheduled_at_ms: u64,
}

// ---------------------------------------------------------------------------
// Next-run calculation helpers
// ---------------------------------------------------------------------------

/// Computes day-of-week (0 = Sunday .. 6 = Saturday) from Unix epoch milliseconds.
/// 1970-01-01 was a Thursday (4).
fn day_of_week_from_ms(ms: u64) -> u8 {
    let days = ms / MS_PER_DAY;
    ((days + 4) % 7) as u8
}

fn next_trigger_fire_ms(trigger: &TaskTrigger, after_ms: u64, run_count: u64) -> Option<u64> {
    match trigger {
        TaskTrigger::Interval {
            start_ms,
            interval_ms,
            repeat_limit,
        } => {
            if *interval_ms == 0 {
                return None;
            }
            if let Some(limit) = repeat_limit {
                if run_count >= u64::from(*limit) {
                    return None;
                }
            }
            if after_ms <= *start_ms {
                Some(*start_ms)
            } else {
                let elapsed = after_ms - *start_ms;
                let steps = (elapsed + interval_ms - 1) / interval_ms;
                let candidate = start_ms.saturating_add(steps.saturating_mul(*interval_ms));
                if let Some(limit) = repeat_limit {
                    if steps >= u64::from(*limit) {
                        return None;
                    }
                }
                Some(candidate)
            }
        }
        TaskTrigger::Daily {
            start_ms,
            interval_days,
        } => {
            let period = u64::from((*interval_days).max(1)) * MS_PER_DAY;
            if after_ms <= *start_ms {
                Some(*start_ms)
            } else {
                let elapsed = after_ms - *start_ms;
                let steps = (elapsed + period - 1) / period;
                Some(start_ms.saturating_add(steps.saturating_mul(period)))
            }
        }
        TaskTrigger::Weekly {
            start_ms,
            interval_weeks,
            days_of_week,
        } => {
            let mask = if *days_of_week == 0 {
                1u8 << day_of_week_from_ms(*start_ms)
            } else {
                *days_of_week
            };
            let week_step = u64::from((*interval_weeks).max(1));
            let base_time_of_day = *start_ms % MS_PER_DAY;
            let start_day = *start_ms / MS_PER_DAY;
            let search_start = after_ms.max(*start_ms);
            let mut day = search_start / MS_PER_DAY;

            // Scan up to 7 * week_step + 7 days to find the next matching weekday.
            let max_scan = 7 * week_step + 7;
            for _ in 0..max_scan {
                let candidate = day * MS_PER_DAY + base_time_of_day;
                if candidate >= search_start && day >= start_day {
                    let weeks_since = (day - start_day) / 7;
                    if weeks_since % week_step == 0 {
                        let dow = day_of_week_from_ms(candidate);
                        if (mask & (1u8 << dow)) != 0 {
                            return Some(candidate);
                        }
                    }
                }
                day += 1;
            }
            None
        }
        TaskTrigger::Boot { .. }
        | TaskTrigger::Logon { .. }
        | TaskTrigger::Idle { .. }
        | TaskTrigger::Event { .. } => None,
    }
}

fn compute_next_run_ms(def: &TaskDefinition, after_ms: u64, run_count: u64) -> Option<u64> {
    def.triggers
        .iter()
        .filter_map(|t| next_trigger_fire_ms(t, after_ms, run_count))
        .min()
}

// ---------------------------------------------------------------------------
// TaskScheduler (`taskeng.exe`)
// ---------------------------------------------------------------------------

/// Windows Task Scheduler service (`taskeng.exe` / `Schedule`).
#[derive(Debug, Clone)]
pub struct TaskScheduler {
    /// Canonical folder paths keyed by lowercase path.
    folders: BTreeMap<String, String>,
    /// Registered tasks keyed by lowercase full task path.
    tasks: BTreeMap<String, RegisteredTask>,
    next_pid: u32,
}

impl Default for TaskScheduler {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskScheduler {
    /// Creates a new scheduler pre-populated with standard Windows task folders.
    pub fn new() -> Self {
        let mut sched = Self {
            folders: BTreeMap::new(),
            tasks: BTreeMap::new(),
            next_pid: 2000,
        };
        for folder in [
            r"\",
            r"\Microsoft",
            r"\Microsoft\Windows",
            r"\Microsoft\Windows\Maintenance",
            r"\Microsoft\Windows\TaskScheduler",
            r"\Microsoft\Windows\UpdateOrchestrator",
        ] {
            sched.create_folder(folder);
        }
        sched
    }

    /// Creates a folder and any missing parent folders.
    pub fn create_folder(&mut self, path: &str) {
        let norm = normalize_folder_path(path);
        self.folders
            .entry("\\".to_string())
            .or_insert_with(|| "\\".to_string());
        if norm == "\\" {
            return;
        }
        let mut current = String::new();
        for seg in norm.split('\\').filter(|s| !s.is_empty()) {
            current.push('\\');
            current.push_str(seg);
            let key = current.to_ascii_lowercase();
            self.folders.entry(key).or_insert_with(|| current.clone());
        }
    }

    pub fn folder_exists(&self, path: &str) -> bool {
        let key = normalize_folder_path(path).to_ascii_lowercase();
        self.folders.contains_key(&key)
    }

    pub fn list_folders(&self) -> Vec<String> {
        self.folders.values().cloned().collect()
    }

    /// Deletes an empty non-root folder.
    pub fn delete_folder(&mut self, path: &str) -> WmiResult<()> {
        let norm = normalize_folder_path(path);
        if norm == "\\" {
            return Err(WmiError::InvalidParameter(
                "cannot delete root task folder".to_string(),
            ));
        }
        let key = norm.to_ascii_lowercase();
        if !self.folders.contains_key(&key) {
            return Err(WmiError::NotFound(format!("task folder {norm}")));
        }
        let prefix = format!("{key}\\");
        let has_children = self.folders.keys().any(|k| k.starts_with(&prefix))
            || self
                .tasks
                .values()
                .any(|t| t.definition.folder.eq_ignore_ascii_case(&norm));
        if has_children {
            return Err(WmiError::InvalidParameter(format!(
                "task folder {norm} is not empty"
            )));
        }
        self.folders.remove(&key);
        Ok(())
    }

    /// Registers a task definition. When `force` is true, overwrites any existing task at the same path.
    pub fn register_task(
        &mut self,
        mut def: TaskDefinition,
        now_ms: u64,
        force: bool,
    ) -> WmiResult<String> {
        def.folder = normalize_folder_path(&def.folder);
        if def.name.trim().is_empty() {
            return Err(WmiError::InvalidParameter(
                "task name cannot be empty".to_string(),
            ));
        }
        self.create_folder(&def.folder);
        let full = def.full_path();
        let key = full.to_ascii_lowercase();
        if self.tasks.contains_key(&key) && !force {
            return Err(WmiError::AlreadyExists(format!("task {full}")));
        }
        let state = if def.enabled {
            TaskState::Ready
        } else {
            TaskState::Disabled
        };
        let next_run_ms = if def.enabled {
            compute_next_run_ms(&def, now_ms, 0)
        } else {
            None
        };
        self.tasks.insert(
            key,
            RegisteredTask {
                definition: def,
                state,
                last_run_ms: None,
                next_run_ms,
                last_task_result: 0,
                run_count: 0,
                active_pid: None,
                pending_delayed_run_ms: None,
            },
        );
        Ok(full)
    }

    pub fn delete_task(&mut self, full_path: &str) -> WmiResult<()> {
        let (folder, name) = split_task_path(full_path)?;
        let key = join_task_path(&folder, &name).to_ascii_lowercase();
        self.tasks
            .remove(&key)
            .map(|_| ())
            .ok_or_else(|| WmiError::NotFound(format!("task {full_path}")))
    }

    pub fn get_task(&self, full_path: &str) -> Option<&RegisteredTask> {
        let (folder, name) = split_task_path(full_path).ok()?;
        let key = join_task_path(&folder, &name).to_ascii_lowercase();
        self.tasks.get(&key)
    }

    pub fn get_task_mut(&mut self, full_path: &str) -> Option<&mut RegisteredTask> {
        let (folder, name) = split_task_path(full_path).ok()?;
        let key = join_task_path(&folder, &name).to_ascii_lowercase();
        self.tasks.get_mut(&key)
    }

    /// Lists tasks in `folder` (or all folders when `folder` is `None`).
    pub fn list_tasks(&self, folder: Option<&str>, recursive: bool) -> Vec<&RegisteredTask> {
        match folder {
            None => self.tasks.values().collect(),
            Some(f) => {
                let norm = normalize_folder_path(f);
                let norm_lc = norm.to_ascii_lowercase();
                let prefix = if norm_lc == "\\" {
                    "\\".to_string()
                } else {
                    format!("{norm_lc}\\")
                };
                self.tasks
                    .values()
                    .filter(|t| {
                        let tf = t.definition.folder.to_ascii_lowercase();
                        if recursive {
                            tf == norm_lc || tf.starts_with(&prefix)
                        } else {
                            tf == norm_lc
                        }
                    })
                    .collect()
            }
        }
    }

    pub fn enable_task(&mut self, full_path: &str, now_ms: u64) -> WmiResult<()> {
        let task = self
            .get_task_mut(full_path)
            .ok_or_else(|| WmiError::NotFound(format!("task {full_path}")))?;
        task.definition.enabled = true;
        if task.state == TaskState::Disabled {
            task.state = TaskState::Ready;
        }
        task.next_run_ms = compute_next_run_ms(&task.definition, now_ms, task.run_count);
        Ok(())
    }

    pub fn disable_task(&mut self, full_path: &str) -> WmiResult<()> {
        let task = self
            .get_task_mut(full_path)
            .ok_or_else(|| WmiError::NotFound(format!("task {full_path}")))?;
        task.definition.enabled = false;
        if task.state != TaskState::Running {
            task.state = TaskState::Disabled;
        }
        task.next_run_ms = None;
        task.pending_delayed_run_ms = None;
        Ok(())
    }

    /// Runs a task immediately on demand.
    pub fn run_task(&mut self, full_path: &str, now_ms: u64) -> WmiResult<DueTaskLaunch> {
        let pid = self.alloc_pid();
        let task = self
            .get_task_mut(full_path)
            .ok_or_else(|| WmiError::NotFound(format!("task {full_path}")))?;
        if !task.definition.enabled || task.state == TaskState::Disabled {
            return Err(WmiError::InvalidParameter(format!(
                "task {} is disabled",
                task.definition.full_path()
            )));
        }
        if !task.definition.allow_demand_start {
            return Err(WmiError::InvalidParameter(format!(
                "task {} does not allow demand start",
                task.definition.full_path()
            )));
        }
        task.state = TaskState::Running;
        task.last_run_ms = Some(now_ms);
        task.run_count += 1;
        task.active_pid = Some(pid);
        task.next_run_ms = compute_next_run_ms(
            &task.definition,
            now_ms.saturating_add(1),
            task.run_count,
        );
        Ok(DueTaskLaunch {
            task_path: task.definition.full_path(),
            actions: task.definition.actions.clone(),
            trigger_reason: "Demand".to_string(),
            scheduled_at_ms: now_ms,
        })
    }

    /// Marks a running task as finished (or stops it via `/End`), transitioning it back to `Ready` or `Disabled`.
    pub fn end_task(&mut self, full_path: &str, exit_code: u32) -> WmiResult<()> {
        let task = self
            .get_task_mut(full_path)
            .ok_or_else(|| WmiError::NotFound(format!("task {full_path}")))?;
        task.last_task_result = exit_code;
        task.active_pid = None;
        task.state = if task.definition.enabled {
            TaskState::Ready
        } else {
            TaskState::Disabled
        };
        Ok(())
    }

    /// Fires `Boot` triggers (immediate when `delay_ms == 0`, otherwise queued for `tick`).
    pub fn notify_boot(&mut self, now_ms: u64) -> Vec<DueTaskLaunch> {
        let mut launches = Vec::new();
        let mut next_pid = self.next_pid;
        for task in self.tasks.values_mut() {
            if !task.definition.enabled || task.state != TaskState::Ready {
                continue;
            }
            for trig in &task.definition.triggers {
                if let TaskTrigger::Boot { delay_ms } = trig {
                    if *delay_ms == 0 {
                        task.state = TaskState::Running;
                        task.last_run_ms = Some(now_ms);
                        task.run_count += 1;
                        task.active_pid = Some(next_pid);
                        next_pid += 1;
                        launches.push(DueTaskLaunch {
                            task_path: task.definition.full_path(),
                            actions: task.definition.actions.clone(),
                            trigger_reason: "Boot".to_string(),
                            scheduled_at_ms: now_ms,
                        });
                    } else {
                        task.state = TaskState::Queued;
                        task.pending_delayed_run_ms = Some(now_ms.saturating_add(*delay_ms));
                    }
                    break;
                }
            }
        }
        self.next_pid = next_pid;
        launches
    }

    /// Fires `Logon` triggers matching `user_id` (or wildcard `None`).
    pub fn notify_logon(&mut self, user_id: &str, now_ms: u64) -> Vec<DueTaskLaunch> {
        let mut launches = Vec::new();
        let mut next_pid = self.next_pid;
        for task in self.tasks.values_mut() {
            if !task.definition.enabled || task.state != TaskState::Ready {
                continue;
            }
            for trig in &task.definition.triggers {
                if let TaskTrigger::Logon {
                    user_id: target_user,
                    delay_ms,
                } = trig
                {
                    let matches_user = target_user
                        .as_deref()
                        .map(|u| u.eq_ignore_ascii_case(user_id))
                        .unwrap_or(true);
                    if !matches_user {
                        continue;
                    }
                    if *delay_ms == 0 {
                        task.state = TaskState::Running;
                        task.last_run_ms = Some(now_ms);
                        task.run_count += 1;
                        task.active_pid = Some(next_pid);
                        next_pid += 1;
                        launches.push(DueTaskLaunch {
                            task_path: task.definition.full_path(),
                            actions: task.definition.actions.clone(),
                            trigger_reason: format!("Logon({user_id})"),
                            scheduled_at_ms: now_ms,
                        });
                    } else {
                        task.state = TaskState::Queued;
                        task.pending_delayed_run_ms = Some(now_ms.saturating_add(*delay_ms));
                    }
                    break;
                }
            }
        }
        self.next_pid = next_pid;
        launches
    }

    /// Fires `Idle` triggers whose threshold is met by `idle_duration_ms`.
    pub fn notify_idle(&mut self, idle_duration_ms: u64, now_ms: u64) -> Vec<DueTaskLaunch> {
        let mut launches = Vec::new();
        let mut next_pid = self.next_pid;
        for task in self.tasks.values_mut() {
            if !task.definition.enabled || task.state != TaskState::Ready {
                continue;
            }
            let matched = task.definition.triggers.iter().any(|t| {
                matches!(t, TaskTrigger::Idle { idle_duration_ms: req } if idle_duration_ms >= *req)
            });
            if matched {
                task.state = TaskState::Running;
                task.last_run_ms = Some(now_ms);
                task.run_count += 1;
                task.active_pid = Some(next_pid);
                next_pid += 1;
                launches.push(DueTaskLaunch {
                    task_path: task.definition.full_path(),
                    actions: task.definition.actions.clone(),
                    trigger_reason: "Idle".to_string(),
                    scheduled_at_ms: now_ms,
                });
            }
        }
        self.next_pid = next_pid;
        launches
    }

    /// Fires `Event` triggers matching `(channel, event_id)`.
    pub fn notify_event(
        &mut self,
        channel: &str,
        event_id: u32,
        now_ms: u64,
    ) -> Vec<DueTaskLaunch> {
        let mut launches = Vec::new();
        let mut next_pid = self.next_pid;
        for task in self.tasks.values_mut() {
            if !task.definition.enabled || task.state != TaskState::Ready {
                continue;
            }
            let matched = task.definition.triggers.iter().any(|t| {
                matches!(
                    t,
                    TaskTrigger::Event { channel: ch, event_id: id }
                        if *id == event_id && ch.eq_ignore_ascii_case(channel)
                )
            });
            if matched {
                task.state = TaskState::Running;
                task.last_run_ms = Some(now_ms);
                task.run_count += 1;
                task.active_pid = Some(next_pid);
                next_pid += 1;
                launches.push(DueTaskLaunch {
                    task_path: task.definition.full_path(),
                    actions: task.definition.actions.clone(),
                    trigger_reason: format!("Event({channel}:{event_id})"),
                    scheduled_at_ms: now_ms,
                });
            }
        }
        self.next_pid = next_pid;
        launches
    }

    /// Evaluates all time-based and delayed triggers at `now_ms` and returns due launches.
    pub fn tick(&mut self, now_ms: u64) -> Vec<DueTaskLaunch> {
        let mut launches = Vec::new();
        let mut next_pid = self.next_pid;

        for task in self.tasks.values_mut() {
            if !task.definition.enabled {
                continue;
            }

            // 1. Delayed Boot/Logon queued tasks
            if task.state == TaskState::Queued {
                if let Some(due_ms) = task.pending_delayed_run_ms {
                    if now_ms >= due_ms {
                        task.pending_delayed_run_ms = None;
                        task.state = TaskState::Running;
                        task.last_run_ms = Some(now_ms);
                        task.run_count += 1;
                        task.active_pid = Some(next_pid);
                        next_pid += 1;
                        launches.push(DueTaskLaunch {
                            task_path: task.definition.full_path(),
                            actions: task.definition.actions.clone(),
                            trigger_reason: "DelayedTrigger".to_string(),
                            scheduled_at_ms: due_ms,
                        });
                    }
                }
                continue;
            }

            // 2. Scheduled time-based triggers (Daily / Weekly / Interval)
            if task.state != TaskState::Ready {
                continue;
            }
            if let Some(due_ms) = task.next_run_ms {
                if now_ms >= due_ms {
                    task.state = TaskState::Running;
                    task.last_run_ms = Some(now_ms);
                    task.run_count += 1;
                    task.active_pid = Some(next_pid);
                    next_pid += 1;
                    task.next_run_ms = compute_next_run_ms(
                        &task.definition,
                        now_ms.saturating_add(1),
                        task.run_count,
                    );
                    launches.push(DueTaskLaunch {
                        task_path: task.definition.full_path(),
                        actions: task.definition.actions.clone(),
                        trigger_reason: "Schedule".to_string(),
                        scheduled_at_ms: due_ms,
                    });
                }
            }
        }

        self.next_pid = next_pid;
        launches
    }

    fn alloc_pid(&mut self) -> u32 {
        let pid = self.next_pid;
        self.next_pid = self.next_pid.wrapping_add(1);
        pid
    }

    /// Executes a parsed [`SchtasksCommand`] against this scheduler.
    pub fn execute_schtasks(
        &mut self,
        cmd: &SchtasksCommand,
        now_ms: u64,
    ) -> WmiResult<SchtasksOutput> {
        match cmd {
            SchtasksCommand::Create {
                task_name,
                task_run,
                schedule,
                modifier,
                start_time,
                days,
                run_as,
                run_level,
                event_channel,
                event_id,
                force,
            } => {
                let (exe, args) = split_command_and_args(task_run);
                let mut def = TaskDefinition::new(
                    task_name,
                    TaskAction::Exec {
                        command: exe,
                        arguments: args,
                        working_directory: None,
                    },
                )?;
                if let Some(user) = run_as {
                    def.principal.user_id = user.clone();
                }
                if let Some(rl) = run_level {
                    def.principal.run_level = *rl;
                }

                let start_offset_ms = start_time
                    .as_deref()
                    .map(parse_hhmm_ms)
                    .transpose()?
                    .unwrap_or(0);
                let base_day_ms = (now_ms / MS_PER_DAY) * MS_PER_DAY;
                let start_ms = if start_time.is_some() {
                    base_day_ms + start_offset_ms
                } else {
                    now_ms
                };
                let mo = modifier.unwrap_or(1).max(1);

                let trigger = match schedule {
                    SchtasksSchedule::Minute => TaskTrigger::Interval {
                        start_ms: now_ms.saturating_add(u64::from(mo) * MS_PER_MINUTE),
                        interval_ms: u64::from(mo) * MS_PER_MINUTE,
                        repeat_limit: None,
                    },
                    SchtasksSchedule::Hourly => TaskTrigger::Interval {
                        start_ms: now_ms.saturating_add(u64::from(mo) * MS_PER_HOUR),
                        interval_ms: u64::from(mo) * MS_PER_HOUR,
                        repeat_limit: None,
                    },
                    SchtasksSchedule::Daily => TaskTrigger::Daily {
                        start_ms,
                        interval_days: mo,
                    },
                    SchtasksSchedule::Weekly => TaskTrigger::Weekly {
                        start_ms,
                        interval_weeks: mo,
                        days_of_week: days
                            .as_deref()
                            .map(parse_days_mask)
                            .transpose()?
                            .unwrap_or(1u8 << day_of_week_from_ms(start_ms)),
                    },
                    SchtasksSchedule::Once => TaskTrigger::Interval {
                        start_ms,
                        interval_ms: MS_PER_DAY,
                        repeat_limit: Some(1),
                    },
                    SchtasksSchedule::OnStart => TaskTrigger::Boot { delay_ms: 0 },
                    SchtasksSchedule::OnLogon => TaskTrigger::Logon {
                        user_id: run_as.clone(),
                        delay_ms: 0,
                    },
                    SchtasksSchedule::OnIdle => TaskTrigger::Idle {
                        idle_duration_ms: u64::from(mo) * MS_PER_MINUTE,
                    },
                    SchtasksSchedule::OnEvent => TaskTrigger::Event {
                        channel: event_channel
                            .clone()
                            .unwrap_or_else(|| "Application".to_string()),
                        event_id: event_id.unwrap_or(0),
                    },
                };
                def.triggers.push(trigger);
                let full = self.register_task(def, now_ms, *force)?;
                Ok(SchtasksOutput {
                    exit_code: 0,
                    stdout: format!("SUCCESS: The scheduled task \"{full}\" has successfully been created."),
                })
            }
            SchtasksCommand::Delete { task_name, .. } => {
                self.delete_task(task_name)?;
                Ok(SchtasksOutput {
                    exit_code: 0,
                    stdout: format!("SUCCESS: The scheduled task \"{task_name}\" was successfully deleted."),
                })
            }
            SchtasksCommand::Query {
                task_name,
                format,
                verbose,
            } => {
                let tasks: Vec<&RegisteredTask> = if let Some(name) = task_name {
                    let t = self
                        .get_task(name)
                        .ok_or_else(|| WmiError::NotFound(format!("task {name}")))?;
                    vec![t]
                } else {
                    self.list_tasks(None, true)
                };
                let stdout = format_query_output(&tasks, format.as_deref().unwrap_or("TABLE"), *verbose);
                Ok(SchtasksOutput {
                    exit_code: 0,
                    stdout,
                })
            }
            SchtasksCommand::Run { task_name } => {
                let launch = self.run_task(task_name, now_ms)?;
                Ok(SchtasksOutput {
                    exit_code: 0,
                    stdout: format!(
                        "SUCCESS: Attempted to run the scheduled task \"{}\".",
                        launch.task_path
                    ),
                })
            }
            SchtasksCommand::End { task_name } => {
                self.end_task(task_name, 0)?;
                Ok(SchtasksOutput {
                    exit_code: 0,
                    stdout: format!("SUCCESS: The scheduled task \"{task_name}\" has been terminated successfully."),
                })
            }
            SchtasksCommand::Change {
                task_name,
                task_run,
                enable,
                disable,
                run_as,
                run_level,
            } => {
                {
                    let task = self
                        .get_task_mut(task_name)
                        .ok_or_else(|| WmiError::NotFound(format!("task {task_name}")))?;
                    if let Some(tr) = task_run {
                        let (exe, args) = split_command_and_args(tr);
                        task.definition.actions = vec![TaskAction::Exec {
                            command: exe,
                            arguments: args,
                            working_directory: None,
                        }];
                    }
                    if let Some(user) = run_as {
                        task.definition.principal.user_id = user.clone();
                    }
                    if let Some(rl) = run_level {
                        task.definition.principal.run_level = *rl;
                    }
                }
                if *enable {
                    self.enable_task(task_name, now_ms)?;
                }
                if *disable {
                    self.disable_task(task_name)?;
                }
                Ok(SchtasksOutput {
                    exit_code: 0,
                    stdout: format!("SUCCESS: The parameters of scheduled task \"{task_name}\" have been changed."),
                })
            }
        }
    }
}

// ---------------------------------------------------------------------------
// `schtasks` CLI parser
// ---------------------------------------------------------------------------

/// Schedule frequency for `schtasks /Create /SC ...`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchtasksSchedule {
    Minute,
    Hourly,
    Daily,
    Weekly,
    Once,
    OnStart,
    OnLogon,
    OnIdle,
    OnEvent,
}

/// Parsed `schtasks.exe` CLI subcommand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SchtasksCommand {
    Create {
        task_name: String,
        task_run: String,
        schedule: SchtasksSchedule,
        modifier: Option<u32>,
        start_time: Option<String>,
        days: Option<String>,
        run_as: Option<String>,
        run_level: Option<RunLevel>,
        event_channel: Option<String>,
        event_id: Option<u32>,
        force: bool,
    },
    Delete {
        task_name: String,
        force: bool,
    },
    Query {
        task_name: Option<String>,
        format: Option<String>,
        verbose: bool,
    },
    Run {
        task_name: String,
    },
    End {
        task_name: String,
    },
    Change {
        task_name: String,
        task_run: Option<String>,
        enable: bool,
        disable: bool,
        run_as: Option<String>,
        run_level: Option<RunLevel>,
    },
}

/// Result of executing a `schtasks.exe` command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchtasksOutput {
    pub exit_code: u32,
    pub stdout: String,
}

/// Splits a command line string into argv tokens respecting double quotes.
pub fn split_cmdline(cmdline: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = cmdline.chars().peekable();

    while let Some(c) = chars.next() {
        match c {
            '"' => {
                if in_quotes && chars.peek() == Some(&'"') {
                    cur.push('"');
                    chars.next();
                } else {
                    in_quotes = !in_quotes;
                }
            }
            c if c.is_whitespace() && !in_quotes => {
                if !cur.is_empty() {
                    args.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(c),
        }
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    args
}

/// Parses a `schtasks` command line string (with or without leading `schtasks` / `schtasks.exe`).
pub fn parse_schtasks_cmdline(cmdline: &str) -> WmiResult<SchtasksCommand> {
    let owned = split_cmdline(cmdline);
    let mut refs: Vec<&str> = owned.iter().map(String::as_str).collect();
    if let Some(first) = refs.first() {
        if first.eq_ignore_ascii_case("schtasks") || first.eq_ignore_ascii_case("schtasks.exe") {
            refs.remove(0);
        }
    }
    parse_schtasks_args(&refs)
}

/// Parses `schtasks.exe` CLI arguments (`/Create`, `/Delete`, `/Query`, `/Run`, `/End`, `/Change`).
pub fn parse_schtasks_args(args: &[&str]) -> WmiResult<SchtasksCommand> {
    if args.is_empty() {
        return Ok(SchtasksCommand::Query {
            task_name: None,
            format: None,
            verbose: false,
        });
    }

    let sub = args[0].to_ascii_uppercase();
    let rest = &args[1..];

    let mut kv: BTreeMap<String, String> = BTreeMap::new();
    let mut flags: BTreeSet<String> = BTreeSet::new();
    let mut i = 0usize;
    while i < rest.len() {
        let tok = rest[i];
        let upper = tok.to_ascii_uppercase();
        if matches!(
            upper.as_str(),
            "/F" | "/V" | "/ENABLE" | "/DISABLE" | "/NH"
        ) {
            flags.insert(upper);
            i += 1;
        } else if upper.starts_with('/') {
            let val = rest.get(i + 1).ok_or_else(|| {
                WmiError::InvalidSyntax(format!("missing value for option {tok}"))
            })?;
            kv.insert(upper, (*val).to_string());
            i += 2;
        } else {
            return Err(WmiError::InvalidSyntax(format!(
                "unexpected schtasks argument '{tok}'"
            )));
        }
    }

    match sub.as_str() {
        "/CREATE" => {
            let task_name = kv
                .get("/TN")
                .cloned()
                .ok_or_else(|| WmiError::InvalidParameter("missing /TN for /Create".to_string()))?;
            let task_run = kv
                .get("/TR")
                .cloned()
                .ok_or_else(|| WmiError::InvalidParameter("missing /TR for /Create".to_string()))?;
            let sc_str = kv
                .get("/SC")
                .ok_or_else(|| WmiError::InvalidParameter("missing /SC for /Create".to_string()))?;
            let schedule = match sc_str.to_ascii_uppercase().as_str() {
                "MINUTE" => SchtasksSchedule::Minute,
                "HOURLY" => SchtasksSchedule::Hourly,
                "DAILY" => SchtasksSchedule::Daily,
                "WEEKLY" => SchtasksSchedule::Weekly,
                "ONCE" => SchtasksSchedule::Once,
                "ONSTART" => SchtasksSchedule::OnStart,
                "ONLOGON" => SchtasksSchedule::OnLogon,
                "ONIDLE" => SchtasksSchedule::OnIdle,
                "ONEVENT" => SchtasksSchedule::OnEvent,
                other => {
                    return Err(WmiError::InvalidParameter(format!(
                        "unsupported /SC schedule '{other}'"
                    )));
                }
            };
            let modifier = kv
                .get("/MO")
                .map(|v| {
                    v.parse::<u32>()
                        .map_err(|_| WmiError::InvalidParameter(format!("invalid /MO '{v}'")))
                })
                .transpose()?;
            let run_level = kv.get("/RL").map(|v| parse_run_level(v)).transpose()?;
            let event_id = kv
                .get("/ID")
                .map(|v| {
                    v.parse::<u32>()
                        .map_err(|_| WmiError::InvalidParameter(format!("invalid /ID '{v}'")))
                })
                .transpose()?;
            Ok(SchtasksCommand::Create {
                task_name,
                task_run,
                schedule,
                modifier,
                start_time: kv.get("/ST").cloned(),
                days: kv.get("/D").cloned(),
                run_as: kv.get("/RU").cloned(),
                run_level,
                event_channel: kv.get("/EC").cloned(),
                event_id,
                force: flags.contains("/F"),
            })
        }
        "/DELETE" => {
            let task_name = kv
                .get("/TN")
                .cloned()
                .ok_or_else(|| WmiError::InvalidParameter("missing /TN for /Delete".to_string()))?;
            Ok(SchtasksCommand::Delete {
                task_name,
                force: flags.contains("/F"),
            })
        }
        "/QUERY" => Ok(SchtasksCommand::Query {
            task_name: kv.get("/TN").cloned(),
            format: kv.get("/FO").cloned(),
            verbose: flags.contains("/V"),
        }),
        "/RUN" => {
            let task_name = kv
                .get("/TN")
                .cloned()
                .ok_or_else(|| WmiError::InvalidParameter("missing /TN for /Run".to_string()))?;
            Ok(SchtasksCommand::Run { task_name })
        }
        "/END" => {
            let task_name = kv
                .get("/TN")
                .cloned()
                .ok_or_else(|| WmiError::InvalidParameter("missing /TN for /End".to_string()))?;
            Ok(SchtasksCommand::End { task_name })
        }
        "/CHANGE" => {
            let task_name = kv
                .get("/TN")
                .cloned()
                .ok_or_else(|| WmiError::InvalidParameter("missing /TN for /Change".to_string()))?;
            let run_level = kv.get("/RL").map(|v| parse_run_level(v)).transpose()?;
            Ok(SchtasksCommand::Change {
                task_name,
                task_run: kv.get("/TR").cloned(),
                enable: flags.contains("/ENABLE"),
                disable: flags.contains("/DISABLE"),
                run_as: kv.get("/RU").cloned(),
                run_level,
            })
        }
        other => Err(WmiError::InvalidSyntax(format!(
            "unsupported schtasks command '{other}'"
        ))),
    }
}

fn parse_run_level(s: &str) -> WmiResult<RunLevel> {
    match s.to_ascii_uppercase().as_str() {
        "LIMITED" => Ok(RunLevel::LeastPrivilege),
        "HIGHEST" => Ok(RunLevel::Highest),
        _ => Err(WmiError::InvalidParameter(format!(
            "invalid /RL value '{s}'; expected LIMITED or HIGHEST"
        ))),
    }
}

fn parse_hhmm_ms(s: &str) -> WmiResult<u64> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return Err(WmiError::InvalidParameter(format!(
            "invalid /ST time '{s}'; expected HH:MM"
        )));
    }
    let h: u64 = parts[0]
        .parse()
        .map_err(|_| WmiError::InvalidParameter(format!("invalid hour in '{s}'")))?;
    let m: u64 = parts[1]
        .parse()
        .map_err(|_| WmiError::InvalidParameter(format!("invalid minute in '{s}'")))?;
    let sec: u64 = if parts.len() == 3 {
        parts[2]
            .parse()
            .map_err(|_| WmiError::InvalidParameter(format!("invalid second in '{s}'")))?
    } else {
        0
    };
    if h >= 24 || m >= 60 || sec >= 60 {
        return Err(WmiError::InvalidParameter(format!(
            "time out of range in '{s}'"
        )));
    }
    Ok(h * MS_PER_HOUR + m * MS_PER_MINUTE + sec * 1000)
}

fn parse_days_mask(s: &str) -> WmiResult<u8> {
    if s.trim() == "*" {
        return Ok(0x7F);
    }
    let mut mask = 0u8;
    for part in s.split(',') {
        let bit = match part.trim().to_ascii_uppercase().as_str() {
            "SUN" => 0,
            "MON" => 1,
            "TUE" => 2,
            "WED" => 3,
            "THU" => 4,
            "FRI" => 5,
            "SAT" => 6,
            other => {
                return Err(WmiError::InvalidParameter(format!(
                    "invalid weekday '{other}' in /D"
                )));
            }
        };
        mask |= 1u8 << bit;
    }
    Ok(mask)
}

fn split_command_and_args(task_run: &str) -> (String, String) {
    let trimmed = task_run.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            let exe = rest[..end].to_string();
            let args = rest[end + 1..].trim().to_string();
            return (exe, args);
        }
    }
    match trimmed.split_once(char::is_whitespace) {
        Some((exe, args)) => (exe.to_string(), args.trim().to_string()),
        None => (trimmed.to_string(), String::new()),
    }
}

fn format_query_output(tasks: &[&RegisteredTask], format: &str, verbose: bool) -> String {
    let mut out = String::new();
    match format.to_ascii_uppercase().as_str() {
        "CSV" => {
            if verbose {
                out.push_str("\"TaskName\",\"Next Run Time\",\"Status\",\"Last Run Time\",\"Last Result\",\"Run As User\"\n");
            } else {
                out.push_str("\"TaskName\",\"Next Run Time\",\"Status\"\n");
            }
            for t in tasks {
                let next = t
                    .next_run_ms
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "N/A".to_string());
                if verbose {
                    let last = t
                        .last_run_ms
                        .map(|v| v.to_string())
                        .unwrap_or_else(|| "N/A".to_string());
                    out.push_str(&format!(
                        "\"{}\",\"{}\",\"{}\",\"{}\",\"{}\",\"{}\"\n",
                        t.definition.full_path(),
                        next,
                        t.state.as_str(),
                        last,
                        t.last_task_result,
                        t.definition.principal.user_id
                    ));
                } else {
                    out.push_str(&format!(
                        "\"{}\",\"{}\",\"{}\"\n",
                        t.definition.full_path(),
                        next,
                        t.state.as_str()
                    ));
                }
            }
        }
        "LIST" => {
            for t in tasks {
                let next = t
                    .next_run_ms
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "N/A".to_string());
                out.push_str(&format!("Folder: {}\n", t.definition.folder));
                out.push_str(&format!("TaskName: {}\n", t.definition.full_path()));
                out.push_str(&format!("Next Run Time: {next}\n"));
                out.push_str(&format!("Status: {}\n", t.state.as_str()));
                if verbose {
                    out.push_str(&format!("Run As User: {}\n", t.definition.principal.user_id));
                    out.push_str(&format!("Last Result: {}\n", t.last_task_result));
                }
                out.push('\n');
            }
        }
        _ => {
            out.push_str("TaskName                                 Next Run Time          Status\n");
            out.push_str("======================================== ====================== ===============\n");
            for t in tasks {
                let next = t
                    .next_run_ms
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "N/A".to_string());
                out.push_str(&format!(
                    "{:<40} {:<22} {}\n",
                    t.definition.full_path(),
                    next,
                    t.state.as_str()
                ));
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_and_task_lifecycle() {
        let mut sched = TaskScheduler::new();
        assert!(sched.folder_exists(r"\Microsoft\Windows"));

        let mut def = TaskDefinition::new(
            r"\Microsoft\Windows\Maintenance\DiskCheck",
            TaskAction::Exec {
                command: "chkdsk.exe".to_string(),
                arguments: "C:".to_string(),
                working_directory: None,
            },
        )
        .unwrap();
        def.triggers.push(TaskTrigger::Interval {
            start_ms: 1000,
            interval_ms: 5000,
            repeat_limit: None,
        });

        let path = sched.register_task(def, 0, false).unwrap();
        assert_eq!(path, r"\Microsoft\Windows\Maintenance\DiskCheck");
        assert_eq!(sched.get_task(&path).unwrap().state, TaskState::Ready);

        // Before due time
        assert!(sched.tick(999).is_empty());

        // At due time
        let due = sched.tick(1000);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].task_path, path);
        assert_eq!(sched.get_task(&path).unwrap().state, TaskState::Running);

        // Finish task and advance to next interval
        sched.end_task(&path, 0).unwrap();
        assert_eq!(sched.get_task(&path).unwrap().state, TaskState::Ready);
        let due2 = sched.tick(6000);
        assert_eq!(due2.len(), 1);
        assert_eq!(sched.get_task(&path).unwrap().run_count, 2);
    }

    #[test]
    fn boot_logon_idle_and_event_triggers() {
        let mut sched = TaskScheduler::new();

        let mut boot_def = TaskDefinition::new(
            r"\StartupSync",
            TaskAction::ComHandler {
                class_id: "{11111111-2222-3333-4444-555555555555}".to_string(),
                data: Some("sync".to_string()),
            },
        )
        .unwrap();
        boot_def.triggers.push(TaskTrigger::Boot { delay_ms: 3000 });
        sched.register_task(boot_def, 0, false).unwrap();

        let mut logon_def = TaskDefinition::new(
            r"\UserGreeting",
            TaskAction::Exec {
                command: "cmd.exe".to_string(),
                arguments: "/c echo hi".to_string(),
                working_directory: None,
            },
        )
        .unwrap();
        logon_def.triggers.push(TaskTrigger::Logon {
            user_id: Some("vida".to_string()),
            delay_ms: 0,
        });
        sched.register_task(logon_def, 0, false).unwrap();

        let mut evt_def = TaskDefinition::new(
            r"\EventWatcher",
            TaskAction::Exec {
                command: "logger.exe".to_string(),
                arguments: String::new(),
                working_directory: None,
            },
        )
        .unwrap();
        evt_def.triggers.push(TaskTrigger::Event {
            channel: "System".to_string(),
            event_id: 7036,
        });
        sched.register_task(evt_def, 0, false).unwrap();

        // Boot queues delayed task, tick fires it at 3000ms
        assert!(sched.notify_boot(0).is_empty());
        assert_eq!(
            sched.get_task(r"\StartupSync").unwrap().state,
            TaskState::Queued
        );
        let fired = sched.tick(3000);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].task_path, r"\StartupSync");

        // Logon matches user case-insensitively
        assert!(sched.notify_logon("other", 3100).is_empty());
        let logon_fired = sched.notify_logon("VIDA", 3200);
        assert_eq!(logon_fired.len(), 1);
        assert_eq!(logon_fired[0].task_path, r"\UserGreeting");

        // Event trigger
        let evt_fired = sched.notify_event("system", 7036, 4000);
        assert_eq!(evt_fired.len(), 1);
        assert_eq!(evt_fired[0].task_path, r"\EventWatcher");
    }

    #[test]
    fn schtasks_cli_create_query_change_run_end_delete() {
        let mut sched = TaskScheduler::new();

        let create = parse_schtasks_cmdline(
            r#"schtasks /Create /TN "\Backup\Daily" /TR "robocopy.exe C:\Data D:\Backup" /SC DAILY /ST 02:30 /RU SYSTEM /RL HIGHEST /F"#,
        )
        .expect("parse create");
        let out = sched.execute_schtasks(&create, 0).expect("exec create");
        assert_eq!(out.exit_code, 0);
        assert!(out.stdout.contains("SUCCESS"));

        let query = parse_schtasks_cmdline(r#"/Query /TN "\Backup\Daily" /FO CSV /V"#).unwrap();
        let qout = sched.execute_schtasks(&query, 0).unwrap();
        assert!(qout.stdout.contains(r"\Backup\Daily"));
        assert!(qout.stdout.contains("Ready"));

        let disable = parse_schtasks_cmdline(r#"/Change /TN "\Backup\Daily" /DISABLE"#).unwrap();
        sched.execute_schtasks(&disable, 100).unwrap();
        assert_eq!(
            sched.get_task(r"\Backup\Daily").unwrap().state,
            TaskState::Disabled
        );

        let enable = parse_schtasks_cmdline(r#"/Change /TN "\Backup\Daily" /ENABLE"#).unwrap();
        sched.execute_schtasks(&enable, 200).unwrap();

        let run = parse_schtasks_cmdline(r#"/Run /TN "\Backup\Daily""#).unwrap();
        sched.execute_schtasks(&run, 300).unwrap();
        assert_eq!(
            sched.get_task(r"\Backup\Daily").unwrap().state,
            TaskState::Running
        );

        let end = parse_schtasks_cmdline(r#"/End /TN "\Backup\Daily""#).unwrap();
        sched.execute_schtasks(&end, 400).unwrap();
        assert_eq!(
            sched.get_task(r"\Backup\Daily").unwrap().state,
            TaskState::Ready
        );

        let del = parse_schtasks_cmdline(r#"/Delete /TN "\Backup\Daily" /F"#).unwrap();
        sched.execute_schtasks(&del, 500).unwrap();
        assert!(sched.get_task(r"\Backup\Daily").is_none());
    }
}
