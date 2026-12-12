//! `taskmgr.exe` Performance Backend and `pdh.dll` (Performance Data Helper).
//!
//! Provides:
//! - Counter path parsing (`\Processor(_Total)\% Processor Time`, `\Memory\Available MBytes`,
//!   `\Process(explorer)\Working Set`, `\System\Processes`, and optional `\\Machine` / `#index`)
//! - [`PdhQuery`] (`open_query`, `add_counter`, `remove_counter`, `collect_query_data`,
//!   `get_formatted_counter_value`) and [`PdhEngine`] handle-table wrapper
//! - 60-sample ring buffer history ([`RingBuffer60`]) per counter
//! - [`TaskMgrSnapshot`] and [`SystemProcessInformation`] with per-vCPU utilization,
//!   commit/working-set/handle/GDI/USER metrics

use std::collections::BTreeMap;

use super::providers::WmiSystemState;
use super::{WmiError, WmiResult};

// ---------------------------------------------------------------------------
// PDH status codes (from pdhmsg.h)
// ---------------------------------------------------------------------------

pub const PDH_CSTATUS_VALID_DATA: u32 = 0x0000_0000;
pub const PDH_CSTATUS_NEW_DATA: u32 = 0x0000_0001;
pub const PDH_CSTATUS_NO_OBJECT: u32 = 0xC000_0BB8;
pub const PDH_CSTATUS_NO_COUNTER: u32 = 0xC000_0BB9;
pub const PDH_CSTATUS_INVALID_DATA: u32 = 0xC000_0BBA;
pub const PDH_INVALID_HANDLE: u32 = 0xC000_0BBC;
pub const PDH_INVALID_ARGUMENT: u32 = 0xC000_0BBD;
pub const PDH_NO_DATA: u32 = 0x8000_07D5;
pub const PDH_INVALID_PATH: u32 = 0xC000_0BC0;
pub const PDH_MORE_DATA: u32 = 0x8000_07D2;

/// Number of historical samples retained per counter in [`RingBuffer60`].
pub const PDH_HISTORY_LEN: usize = 60;

// ---------------------------------------------------------------------------
// Counter path parser
// ---------------------------------------------------------------------------

/// Parsed components of a Windows PDH counter path.
///
/// Format: `[\\Machine]\Object[(Parent/Instance[#Index])]\Counter`
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdhCounterPath {
    pub machine: Option<String>,
    pub object: String,
    pub parent_instance: Option<String>,
    pub instance: Option<String>,
    pub instance_index: Option<u32>,
    pub counter: String,
}

impl PdhCounterPath {
    /// Formats the parsed path back into canonical Windows PDH notation.
    pub fn format_counter_path(&self) -> String {
        let mut out = String::new();
        if let Some(m) = &self.machine {
            out.push_str(r"\\");
            out.push_str(m);
        }
        out.push('\\');
        out.push_str(&self.object);
        if let Some(inst) = &self.instance {
            out.push('(');
            if let Some(parent) = &self.parent_instance {
                out.push_str(parent);
                out.push('/');
            }
            out.push_str(inst);
            if let Some(idx) = self.instance_index {
                out.push('#');
                out.push_str(&idx.to_string());
            }
            out.push(')');
        }
        out.push('\\');
        out.push_str(&self.counter);
        out
    }
}

/// Parses a Windows PDH counter path string into a [`PdhCounterPath`].
pub fn parse_counter_path(path: &str) -> WmiResult<PdhCounterPath> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(WmiError::PdhError {
            code: PDH_INVALID_PATH,
            message: "empty counter path".to_string(),
        });
    }

    let (machine, rest) = if let Some(after_unc) = trimmed.strip_prefix(r"\\") {
        let slash = after_unc.find('\\').ok_or_else(|| WmiError::PdhError {
            code: PDH_INVALID_PATH,
            message: format!("missing object segment after machine name in '{path}'"),
        })?;
        let m = after_unc[..slash].trim();
        if m.is_empty() {
            return Err(WmiError::PdhError {
                code: PDH_INVALID_PATH,
                message: format!("empty machine name in '{path}'"),
            });
        }
        (Some(m.to_string()), &after_unc[slash + 1..])
    } else if let Some(after_bs) = trimmed.strip_prefix('\\') {
        (None, after_bs)
    } else {
        return Err(WmiError::PdhError {
            code: PDH_INVALID_PATH,
            message: format!("counter path must start with '\\': '{path}'"),
        });
    };

    // Find the separator between Object[(Instance)] and Counter, ignoring backslashes inside `(...)`.
    let mut paren_depth = 0usize;
    let mut sep_idx = None;
    for (i, ch) in rest.char_indices() {
        match ch {
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '\\' if paren_depth == 0 => {
                sep_idx = Some(i);
                break;
            }
            _ => {}
        }
    }

    let sep = sep_idx.ok_or_else(|| WmiError::PdhError {
        code: PDH_INVALID_PATH,
        message: format!("missing counter name segment in '{path}'"),
    })?;

    let obj_part = rest[..sep].trim();
    let counter_part = rest[sep + 1..].trim();
    if obj_part.is_empty() || counter_part.is_empty() {
        return Err(WmiError::PdhError {
            code: PDH_INVALID_PATH,
            message: format!("empty object or counter name in '{path}'"),
        });
    }

    let (object, parent_instance, instance, instance_index) =
        if let Some(lparen) = obj_part.find('(') {
            if !obj_part.ends_with(')') {
                return Err(WmiError::PdhError {
                    code: PDH_INVALID_PATH,
                    message: format!("unclosed '(' in object segment of '{path}'"),
                });
            }
            let obj_name = obj_part[..lparen].trim();
            if obj_name.is_empty() {
                return Err(WmiError::PdhError {
                    code: PDH_INVALID_PATH,
                    message: format!("empty object name before '(' in '{path}'"),
                });
            }
            let raw_inst = &obj_part[lparen + 1..obj_part.len() - 1];
            let (parent, inst_with_idx) = match raw_inst.split_once('/') {
                Some((p, child)) => (Some(p.to_string()), child),
                None => (None, raw_inst),
            };
            let (inst_name, idx) = match inst_with_idx.rsplit_once('#') {
                Some((base, idx_str)) => {
                    let parsed = idx_str.parse::<u32>().map_err(|_| WmiError::PdhError {
                        code: PDH_INVALID_PATH,
                        message: format!("invalid instance index '#{idx_str}' in '{path}'"),
                    })?;
                    (base.to_string(), Some(parsed))
                }
                None => (inst_with_idx.to_string(), None),
            };
            if inst_name.is_empty() {
                return Err(WmiError::PdhError {
                    code: PDH_INVALID_PATH,
                    message: format!("empty instance name in '{path}'"),
                });
            }
            (obj_name.to_string(), parent, Some(inst_name), idx)
        } else {
            (obj_part.to_string(), None, None, None)
        };

    Ok(PdhCounterPath {
        machine,
        object,
        parent_instance,
        instance,
        instance_index,
        counter: counter_part.to_string(),
    })
}

// ---------------------------------------------------------------------------
// 60-sample ring buffer
// ---------------------------------------------------------------------------

/// Fixed-capacity 60-sample ring buffer for Task Manager / PDH counter history.
#[derive(Debug, Clone)]
pub struct RingBuffer60 {
    buf: [f64; PDH_HISTORY_LEN],
    head: usize,
    len: usize,
}

impl Default for RingBuffer60 {
    fn default() -> Self {
        Self::new()
    }
}

impl RingBuffer60 {
    pub fn new() -> Self {
        Self {
            buf: [0.0; PDH_HISTORY_LEN],
            head: 0,
            len: 0,
        }
    }

    pub fn push(&mut self, value: f64) {
        self.buf[self.head] = value;
        self.head = (self.head + 1) % PDH_HISTORY_LEN;
        if self.len < PDH_HISTORY_LEN {
            self.len += 1;
        }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn latest(&self) -> Option<f64> {
        if self.len == 0 {
            None
        } else {
            let idx = (self.head + PDH_HISTORY_LEN - 1) % PDH_HISTORY_LEN;
            Some(self.buf[idx])
        }
    }

    /// Returns samples ordered from oldest to newest.
    pub fn samples_in_order(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.len);
        let start = if self.len < PDH_HISTORY_LEN {
            0
        } else {
            self.head
        };
        for i in 0..self.len {
            out.push(self.buf[(start + i) % PDH_HISTORY_LEN]);
        }
        out
    }

    pub fn min(&self) -> Option<f64> {
        self.samples_in_order()
            .into_iter()
            .reduce(f64::min)
    }

    pub fn max(&self) -> Option<f64> {
        self.samples_in_order()
            .into_iter()
            .reduce(f64::max)
    }

    pub fn average(&self) -> Option<f64> {
        if self.len == 0 {
            None
        } else {
            let sum: f64 = self.samples_in_order().into_iter().sum();
            Some(sum / self.len as f64)
        }
    }
}

// ---------------------------------------------------------------------------
// Task Manager snapshot (`SystemProcessInformation` + system counters)
// ---------------------------------------------------------------------------

/// Per-process performance metrics corresponding to `SYSTEM_PROCESS_INFORMATION`.
#[derive(Debug, Clone, PartialEq)]
pub struct SystemProcessInformation {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub session_id: u32,
    pub thread_count: u32,
    pub handle_count: u32,
    pub gdi_objects: u32,
    pub user_objects: u32,
    pub working_set_bytes: u64,
    pub peak_working_set_bytes: u64,
    pub private_bytes: u64,
    pub virtual_bytes: u64,
    pub cpu_percent: f64,
    pub kernel_time_100ns: u64,
    pub user_time_100ns: u64,
    pub io_read_bytes: u64,
    pub io_write_bytes: u64,
    pub base_priority: u32,
}

/// Complete Task Manager performance snapshot sampled by `pdh.dll` and `taskmgr.exe`.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskMgrSnapshot {
    pub timestamp_ms: u64,
    pub uptime_ms: u64,
    pub per_cpu_utilization: Vec<f64>,
    pub total_cpu_utilization: f64,
    pub total_physical_bytes: u64,
    pub available_physical_bytes: u64,
    pub commit_charge_bytes: u64,
    pub commit_limit_bytes: u64,
    pub kernel_paged_bytes: u64,
    pub kernel_nonpaged_bytes: u64,
    pub total_handles: u32,
    pub total_threads: u32,
    pub total_gdi_objects: u32,
    pub total_user_objects: u32,
    pub context_switches_per_sec: u64,
    pub system_calls_per_sec: u64,
    pub processes: Vec<SystemProcessInformation>,
}

impl Default for TaskMgrSnapshot {
    fn default() -> Self {
        Self::from_wmi_state(&WmiSystemState::default(), 0)
    }
}

impl TaskMgrSnapshot {
    /// Builds a [`TaskMgrSnapshot`] from a live [`WmiSystemState`].
    pub fn from_wmi_state(state: &WmiSystemState, timestamp_ms: u64) -> Self {
        let total_vcpus = state
            .computer_system
            .number_of_logical_processors
            .max(1) as usize;
        let base_load = state
            .processors
            .first()
            .map(|p| f64::from(p.load_percentage))
            .unwrap_or(0.0);
        let per_cpu_utilization = vec![base_load; total_vcpus];

        let processes: Vec<SystemProcessInformation> = state
            .processes
            .iter()
            .map(|p| {
                let is_gui = p.session_id > 0;
                SystemProcessInformation {
                    pid: p.process_id,
                    parent_pid: p.parent_process_id,
                    name: p.name.clone(),
                    session_id: p.session_id,
                    thread_count: p.thread_count,
                    handle_count: p.handle_count,
                    gdi_objects: if is_gui { 128 } else { 0 },
                    user_objects: if is_gui { 96 } else { 0 },
                    working_set_bytes: p.working_set_size,
                    peak_working_set_bytes: p.working_set_size.saturating_add(p.working_set_size / 8),
                    private_bytes: p.working_set_size,
                    virtual_bytes: p.virtual_size,
                    cpu_percent: if p.process_id == 4 { 0.5 } else { 1.0 },
                    kernel_time_100ns: p.kernel_mode_time,
                    user_time_100ns: p.user_mode_time,
                    io_read_bytes: 0,
                    io_write_bytes: 0,
                    base_priority: p.priority,
                }
            })
            .collect();

        let total_physical_bytes = state.os.total_visible_memory_kb.saturating_mul(1024);
        let available_physical_bytes = state.os.free_physical_memory_kb.saturating_mul(1024);
        let commit_limit_bytes = state.os.total_virtual_memory_kb.saturating_mul(1024);
        let commit_charge_bytes = total_physical_bytes.saturating_sub(available_physical_bytes);

        let mut snap = Self {
            timestamp_ms,
            uptime_ms: timestamp_ms,
            per_cpu_utilization,
            total_cpu_utilization: base_load,
            total_physical_bytes,
            available_physical_bytes,
            commit_charge_bytes,
            commit_limit_bytes,
            kernel_paged_bytes: 128 * 1024 * 1024,
            kernel_nonpaged_bytes: 64 * 1024 * 1024,
            total_handles: 0,
            total_threads: 0,
            total_gdi_objects: 0,
            total_user_objects: 0,
            context_switches_per_sec: 4_200,
            system_calls_per_sec: 18_500,
            processes,
        };
        snap.recompute_totals();
        snap
    }

    /// Recomputes aggregate handle, thread, GDI, USER, and total CPU totals from per-item arrays.
    pub fn recompute_totals(&mut self) {
        self.total_handles = self.processes.iter().map(|p| p.handle_count).sum();
        self.total_threads = self.processes.iter().map(|p| p.thread_count).sum();
        self.total_gdi_objects = self.processes.iter().map(|p| p.gdi_objects).sum();
        self.total_user_objects = self.processes.iter().map(|p| p.user_objects).sum();
        if !self.per_cpu_utilization.is_empty() {
            let sum: f64 = self.per_cpu_utilization.iter().copied().sum();
            self.total_cpu_utilization = sum / self.per_cpu_utilization.len() as f64;
        }
    }

    pub fn available_mbytes(&self) -> f64 {
        self.available_physical_bytes as f64 / (1024.0 * 1024.0)
    }

    /// Finds a process matching `name` (with or without `.exe` suffix), optionally disambiguated
    /// by PDH `#index` (0-based match index).
    pub fn find_process(&self, name: &str, index: Option<u32>) -> Option<&SystemProcessInformation> {
        let target = strip_exe_suffix(name);
        let want = index.unwrap_or(0) as usize;
        self.processes
            .iter()
            .filter(|p| strip_exe_suffix(&p.name).eq_ignore_ascii_case(target))
            .nth(want)
    }
}

fn strip_exe_suffix(name: &str) -> &str {
    if name.len() > 4 && name[name.len() - 4..].eq_ignore_ascii_case(".exe") {
        &name[..name.len() - 4]
    } else {
        name
    }
}

// ---------------------------------------------------------------------------
// PDH Query & Formatted Values
// ---------------------------------------------------------------------------

/// Handle identifying an open PDH query inside [`PdhEngine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PdhQueryHandle(pub u32);

/// Handle identifying a counter added to a [`PdhQuery`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PdhCounterHandle(pub u32);

/// Requested output format for `PdhGetFormattedCounterValue`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PdhFmt {
    /// `PDH_FMT_LONG` (`i32`)
    Long,
    /// `PDH_FMT_DOUBLE` (`f64`)
    Double,
    /// `PDH_FMT_LARGE` (`i64`)
    Large,
}

/// Formatted counter value union (`PDH_FMT_COUNTERVALUE`).
#[derive(Debug, Clone, PartialEq)]
pub enum PdhValue {
    Long(i32),
    Double(f64),
    Large(i64),
}

/// Result returned by [`PdhQuery::get_formatted_counter_value`].
#[derive(Debug, Clone, PartialEq)]
pub struct PdhFmtCounterValue {
    pub status: u32,
    pub value: PdhValue,
}

struct CounterEntry {
    raw_path: String,
    parsed: PdhCounterPath,
    history: RingBuffer60,
    last_status: u32,
}

/// Active PDH performance counter query with per-counter 60-sample ring buffer history.
pub struct PdhQuery {
    counters: BTreeMap<PdhCounterHandle, CounterEntry>,
    next_counter_id: u32,
    collected_samples: u64,
}

impl Default for PdhQuery {
    fn default() -> Self {
        Self::open_query()
    }
}

impl PdhQuery {
    /// Opens a new PDH query (`PdhOpenQuery`).
    pub fn open_query() -> Self {
        Self {
            counters: BTreeMap::new(),
            next_counter_id: 1,
            collected_samples: 0,
        }
    }

    /// Adds a counter path to the query (`PdhAddCounter`).
    pub fn add_counter(&mut self, path: &str) -> WmiResult<PdhCounterHandle> {
        let parsed = parse_counter_path(path)?;
        let handle = PdhCounterHandle(self.next_counter_id);
        self.next_counter_id += 1;
        self.counters.insert(
            handle,
            CounterEntry {
                raw_path: path.to_string(),
                parsed,
                history: RingBuffer60::new(),
                last_status: PDH_NO_DATA,
            },
        );
        Ok(handle)
    }

    /// Removes a counter from the query (`PdhRemoveCounter`).
    pub fn remove_counter(&mut self, handle: PdhCounterHandle) -> WmiResult<()> {
        self.counters
            .remove(&handle)
            .map(|_| ())
            .ok_or(WmiError::InvalidHandle)
    }

    /// Samples all registered counters against `snapshot` (`PdhCollectQueryData`),
    /// pushing each sample into its 60-sample ring buffer.
    pub fn collect_query_data(&mut self, snapshot: &TaskMgrSnapshot) -> WmiResult<()> {
        self.collected_samples += 1;
        for entry in self.counters.values_mut() {
            match sample_counter(&entry.parsed, snapshot) {
                Ok(val) => {
                    entry.history.push(val);
                    entry.last_status = PDH_CSTATUS_VALID_DATA;
                }
                Err(code) => {
                    entry.last_status = code;
                }
            }
        }
        Ok(())
    }

    /// Reads the latest formatted value for a counter (`PdhGetFormattedCounterValue`).
    pub fn get_formatted_counter_value(
        &self,
        handle: PdhCounterHandle,
        format: PdhFmt,
    ) -> WmiResult<PdhFmtCounterValue> {
        let entry = self.counters.get(&handle).ok_or(WmiError::InvalidHandle)?;
        let raw = entry.history.latest().ok_or_else(|| WmiError::PdhError {
            code: entry.last_status,
            message: format!("no data collected for counter '{}'", entry.raw_path),
        })?;
        let value = match format {
            PdhFmt::Long => PdhValue::Long(raw.round() as i32),
            PdhFmt::Double => PdhValue::Double(raw),
            PdhFmt::Large => PdhValue::Large(raw.round() as i64),
        };
        Ok(PdhFmtCounterValue {
            status: entry.last_status,
            value,
        })
    }

    /// Returns the 60-sample ring buffer history (oldest to newest) for a counter.
    pub fn get_counter_history(&self, handle: PdhCounterHandle) -> WmiResult<Vec<f64>> {
        let entry = self.counters.get(&handle).ok_or(WmiError::InvalidHandle)?;
        Ok(entry.history.samples_in_order())
    }

    /// Returns a reference to the underlying [`RingBuffer60`] for a counter.
    pub fn counter_ring(&self, handle: PdhCounterHandle) -> WmiResult<&RingBuffer60> {
        let entry = self.counters.get(&handle).ok_or(WmiError::InvalidHandle)?;
        Ok(&entry.history)
    }

    /// Lists all active `(handle, path)` pairs in this query.
    pub fn counter_paths(&self) -> Vec<(PdhCounterHandle, String)> {
        self.counters
            .iter()
            .map(|(h, e)| (*h, e.raw_path.clone()))
            .collect()
    }
}

/// Handle-table wrapper matching `pdh.dll` C-API query handles.
pub struct PdhEngine {
    queries: BTreeMap<PdhQueryHandle, PdhQuery>,
    next_query_id: u32,
}

impl Default for PdhEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl PdhEngine {
    pub fn new() -> Self {
        Self {
            queries: BTreeMap::new(),
            next_query_id: 1,
        }
    }

    pub fn open_query(&mut self) -> PdhQueryHandle {
        let h = PdhQueryHandle(self.next_query_id);
        self.next_query_id += 1;
        self.queries.insert(h, PdhQuery::open_query());
        h
    }

    pub fn close_query(&mut self, query: PdhQueryHandle) -> WmiResult<()> {
        self.queries
            .remove(&query)
            .map(|_| ())
            .ok_or(WmiError::InvalidHandle)
    }

    pub fn add_counter(&mut self, query: PdhQueryHandle, path: &str) -> WmiResult<PdhCounterHandle> {
        self.queries
            .get_mut(&query)
            .ok_or(WmiError::InvalidHandle)?
            .add_counter(path)
    }

    pub fn remove_counter(
        &mut self,
        query: PdhQueryHandle,
        counter: PdhCounterHandle,
    ) -> WmiResult<()> {
        self.queries
            .get_mut(&query)
            .ok_or(WmiError::InvalidHandle)?
            .remove_counter(counter)
    }

    pub fn collect_query_data(
        &mut self,
        query: PdhQueryHandle,
        snapshot: &TaskMgrSnapshot,
    ) -> WmiResult<()> {
        self.queries
            .get_mut(&query)
            .ok_or(WmiError::InvalidHandle)?
            .collect_query_data(snapshot)
    }

    pub fn get_formatted_counter_value(
        &self,
        query: PdhQueryHandle,
        counter: PdhCounterHandle,
        format: PdhFmt,
    ) -> WmiResult<PdhFmtCounterValue> {
        self.queries
            .get(&query)
            .ok_or(WmiError::InvalidHandle)?
            .get_formatted_counter_value(counter, format)
    }

    pub fn get_counter_history(
        &self,
        query: PdhQueryHandle,
        counter: PdhCounterHandle,
    ) -> WmiResult<Vec<f64>> {
        self.queries
            .get(&query)
            .ok_or(WmiError::InvalidHandle)?
            .get_counter_history(counter)
    }
}

// ---------------------------------------------------------------------------
// Counter sampler against TaskMgrSnapshot
// ---------------------------------------------------------------------------

fn sample_counter(path: &PdhCounterPath, snap: &TaskMgrSnapshot) -> Result<f64, u32> {
    let obj = path.object.to_ascii_lowercase();
    let ctr = path.counter.to_ascii_lowercase();

    match obj.as_str() {
        "processor" | "processor information" => {
            let inst = path.instance.as_deref().unwrap_or("_Total");
            let util = if inst.eq_ignore_ascii_case("_total") {
                snap.total_cpu_utilization
            } else if let Ok(cpu_idx) = inst.parse::<usize>() {
                *snap
                    .per_cpu_utilization
                    .get(cpu_idx)
                    .ok_or(PDH_CSTATUS_INVALID_DATA)?
            } else {
                return Err(PDH_CSTATUS_INVALID_DATA);
            };
            match ctr.as_str() {
                "% processor time" => Ok(util.clamp(0.0, 100.0)),
                "% idle time" => Ok((100.0 - util).clamp(0.0, 100.0)),
                "% user time" => Ok((util * 0.7).clamp(0.0, 100.0)),
                "% privileged time" => Ok((util * 0.3).clamp(0.0, 100.0)),
                _ => Err(PDH_CSTATUS_NO_COUNTER),
            }
        }
        "memory" => match ctr.as_str() {
            "available mbytes" => Ok(snap.available_mbytes()),
            "available kbytes" => Ok(snap.available_physical_bytes as f64 / 1024.0),
            "available bytes" => Ok(snap.available_physical_bytes as f64),
            "committed bytes" => Ok(snap.commit_charge_bytes as f64),
            "commit limit" => Ok(snap.commit_limit_bytes as f64),
            "% committed bytes in use" => {
                if snap.commit_limit_bytes == 0 {
                    Ok(0.0)
                } else {
                    Ok((snap.commit_charge_bytes as f64 / snap.commit_limit_bytes as f64) * 100.0)
                }
            }
            "pool paged bytes" => Ok(snap.kernel_paged_bytes as f64),
            "pool nonpaged bytes" => Ok(snap.kernel_nonpaged_bytes as f64),
            _ => Err(PDH_CSTATUS_NO_COUNTER),
        },
        "system" => match ctr.as_str() {
            "processes" => Ok(snap.processes.len() as f64),
            "threads" => Ok(f64::from(snap.total_threads)),
            "system up time" => Ok(snap.uptime_ms as f64 / 1000.0),
            "context switches/sec" => Ok(snap.context_switches_per_sec as f64),
            "system calls/sec" => Ok(snap.system_calls_per_sec as f64),
            _ => Err(PDH_CSTATUS_NO_COUNTER),
        },
        "process" => {
            let inst = path.instance.as_deref().ok_or(PDH_CSTATUS_INVALID_DATA)?;
            if inst.eq_ignore_ascii_case("_total") {
                return match ctr.as_str() {
                    "working set" => Ok(snap
                        .processes
                        .iter()
                        .map(|p| p.working_set_bytes as f64)
                        .sum()),
                    "private bytes" => Ok(snap
                        .processes
                        .iter()
                        .map(|p| p.private_bytes as f64)
                        .sum()),
                    "virtual bytes" => Ok(snap
                        .processes
                        .iter()
                        .map(|p| p.virtual_bytes as f64)
                        .sum()),
                    "handle count" => Ok(f64::from(snap.total_handles)),
                    "thread count" => Ok(f64::from(snap.total_threads)),
                    "% processor time" => Ok(snap.processes.iter().map(|p| p.cpu_percent).sum()),
                    "gdi objects" => Ok(f64::from(snap.total_gdi_objects)),
                    "user objects" => Ok(f64::from(snap.total_user_objects)),
                    _ => Err(PDH_CSTATUS_NO_COUNTER),
                };
            }
            let proc_info = snap
                .find_process(inst, path.instance_index)
                .ok_or(PDH_CSTATUS_INVALID_DATA)?;
            match ctr.as_str() {
                "working set" => Ok(proc_info.working_set_bytes as f64),
                "working set peak" => Ok(proc_info.peak_working_set_bytes as f64),
                "private bytes" => Ok(proc_info.private_bytes as f64),
                "virtual bytes" => Ok(proc_info.virtual_bytes as f64),
                "handle count" => Ok(f64::from(proc_info.handle_count)),
                "thread count" => Ok(f64::from(proc_info.thread_count)),
                "% processor time" => Ok(proc_info.cpu_percent),
                "id process" => Ok(f64::from(proc_info.pid)),
                "creating process id" => Ok(f64::from(proc_info.parent_pid)),
                "gdi objects" => Ok(f64::from(proc_info.gdi_objects)),
                "user objects" => Ok(f64::from(proc_info.user_objects)),
                _ => Err(PDH_CSTATUS_NO_COUNTER),
            }
        }
        _ => Err(PDH_CSTATUS_NO_OBJECT),
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_standard_pdh_counter_paths() {
        let p1 = parse_counter_path(r"\Processor(_Total)\% Processor Time").unwrap();
        assert_eq!(p1.machine, None);
        assert_eq!(p1.object, "Processor");
        assert_eq!(p1.instance.as_deref(), Some("_Total"));
        assert_eq!(p1.counter, "% Processor Time");
        assert_eq!(p1.format_counter_path(), r"\Processor(_Total)\% Processor Time");

        let p2 = parse_counter_path(r"\Memory\Available MBytes").unwrap();
        assert_eq!(p2.object, "Memory");
        assert_eq!(p2.instance, None);
        assert_eq!(p2.counter, "Available MBytes");

        let p3 = parse_counter_path(r"\\VIBEOS-PC\Process(svchost#2)\Working Set").unwrap();
        assert_eq!(p3.machine.as_deref(), Some("VIBEOS-PC"));
        assert_eq!(p3.object, "Process");
        assert_eq!(p3.instance.as_deref(), Some("svchost"));
        assert_eq!(p3.instance_index, Some(2));
        assert_eq!(p3.counter, "Working Set");

        assert!(parse_counter_path("invalid_no_backslash").is_err());
        assert!(parse_counter_path(r"\Memory").is_err());
    }

    #[test]
    fn ring_buffer_60_rolls_over_in_order() {
        let mut ring = RingBuffer60::new();
        assert!(ring.is_empty());
        for i in 1..=75 {
            ring.push(i as f64);
        }
        assert_eq!(ring.len(), PDH_HISTORY_LEN);
        assert_eq!(ring.latest(), Some(75.0));
        let samples = ring.samples_in_order();
        assert_eq!(samples.len(), 60);
        assert_eq!(samples[0], 16.0);
        assert_eq!(samples[59], 75.0);
        assert_eq!(ring.min(), Some(16.0));
        assert_eq!(ring.max(), Some(75.0));
    }

    #[test]
    fn pdh_query_collects_and_formats_all_core_counters() {
        let mut snap = TaskMgrSnapshot::default();
        snap.per_cpu_utilization = vec![10.0, 20.0, 30.0, 40.0];
        snap.recompute_totals();

        let mut q = PdhQuery::open_query();
        let c_cpu = q.add_counter(r"\Processor(_Total)\% Processor Time").unwrap();
        let c_cpu2 = q.add_counter(r"\Processor(2)\% Processor Time").unwrap();
        let c_mem = q.add_counter(r"\Memory\Available MBytes").unwrap();
        let c_proc = q.add_counter(r"\Process(explorer)\Working Set").unwrap();
        let c_sys = q.add_counter(r"\System\Processes").unwrap();

        q.collect_query_data(&snap).unwrap();

        let v_cpu = q.get_formatted_counter_value(c_cpu, PdhFmt::Double).unwrap();
        assert_eq!(v_cpu.status, PDH_CSTATUS_VALID_DATA);
        assert_eq!(v_cpu.value, PdhValue::Double(25.0));

        let v_cpu2 = q.get_formatted_counter_value(c_cpu2, PdhFmt::Long).unwrap();
        assert_eq!(v_cpu2.value, PdhValue::Long(30));

        let v_mem = q.get_formatted_counter_value(c_mem, PdhFmt::Double).unwrap();
        assert!(matches!(v_mem.value, PdhValue::Double(mb) if (mb - 3072.0).abs() < 0.01));

        let v_proc = q.get_formatted_counter_value(c_proc, PdhFmt::Large).unwrap();
        assert_eq!(v_proc.value, PdhValue::Large(67_108_864));

        let v_sys = q.get_formatted_counter_value(c_sys, PdhFmt::Long).unwrap();
        assert_eq!(v_sys.value, PdhValue::Long(snap.processes.len() as i32));

        // Remove counter and verify invalid handle
        q.remove_counter(c_cpu2).unwrap();
        assert_eq!(
            q.get_formatted_counter_value(c_cpu2, PdhFmt::Long).unwrap_err(),
            WmiError::InvalidHandle
        );
    }

    #[test]
    fn pdh_engine_handle_table_and_history_tracking() {
        let mut engine = PdhEngine::new();
        let qh = engine.open_query();
        let ch = engine
            .add_counter(qh, r"\Processor(_Total)\% Processor Time")
            .unwrap();

        let mut snap = TaskMgrSnapshot::default();
        for step in 0..65 {
            snap.per_cpu_utilization = vec![step as f64; 4];
            snap.recompute_totals();
            engine.collect_query_data(qh, &snap).unwrap();
        }

        let history = engine.get_counter_history(qh, ch).unwrap();
        assert_eq!(history.len(), 60);
        assert_eq!(history[0], 5.0);
        assert_eq!(history[59], 64.0);

        engine.close_query(qh).unwrap();
        assert_eq!(
            engine.collect_query_data(qh, &snap).unwrap_err(),
            WmiError::InvalidHandle
        );
    }
}
