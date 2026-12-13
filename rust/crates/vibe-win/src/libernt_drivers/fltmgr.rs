//! Clean-room Filesystem Minifilter Manager (`fltmgr.sys`), ported from
//! LiberNT's `drivers/filters` architecture.
//!
//! Covers:
//! - Filter lifecycle (`flt_register_filter`, `flt_start_filtering`,
//!   `flt_unregister_filter`).
//! - Exact numeric altitude parsing and ordering (high-to-low for pre-op
//!   callbacks, low-to-high for post-op callbacks).
//! - `FLT_PREOP_SUCCESS_WITH_CALLBACK`, `FLT_PREOP_SUCCESS_NO_CALLBACK`, and
//!   `FLT_PREOP_COMPLETE` short-circuit semantics with completion-context handoff.
//! - Per-instance and per-stream filter contexts.

use super::alloc::boxed::Box;
use super::alloc::collections::BTreeMap;
use super::alloc::string::{String, ToString};
use super::alloc::vec::Vec;

pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_ACCESS_DENIED: u32 = 0xC000_0022;
pub const STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xC000_0034;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FltError {
    InvalidAltitude(String),
    DuplicateAltitude(String),
    FilterNotFound(u64),
    FilterAlreadyStarted(u64),
    InstanceNotFound { filter_id: u64, volume: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum IrpMajorFunction {
    Create = 0x00,
    Close = 0x02,
    Read = 0x03,
    Write = 0x04,
    QueryInformation = 0x05,
    SetInformation = 0x06,
    DirectoryControl = 0x0C,
    Cleanup = 0x12,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltPreopCallbackStatus {
    /// Invoke this filter's post-op callback on completion (`FLT_PREOP_SUCCESS_WITH_CALLBACK`).
    SuccessWithCallback,
    /// Do not invoke post-op for this filter (`FLT_PREOP_SUCCESS_NO_CALLBACK`).
    SuccessNoCallback,
    /// Complete the I/O immediately without calling lower filters or the filesystem (`FLT_PREOP_COMPLETE`).
    Complete,
    /// Defer completion (`FLT_PREOP_PENDING`).
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltPostopCallbackStatus {
    FinishedProcessing,
    MoreProcessingRequired,
}

/// Numeric minifilter altitude (e.g. `"320000"` or `"328010.5"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Altitude {
    pub major: u64,
    pub minor: u64,
}

impl Altitude {
    /// Parses a numeric altitude string with optional decimal fraction (up to 6 digits).
    pub fn parse(raw: &str) -> Result<Self, FltError> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(FltError::InvalidAltitude(raw.to_string()));
        }
        let mut parts = trimmed.split('.');
        let major_str = parts.next().unwrap_or("");
        let minor_str = parts.next();
        if parts.next().is_some() || major_str.is_empty() {
            return Err(FltError::InvalidAltitude(raw.to_string()));
        }
        let major = major_str
            .parse::<u64>()
            .map_err(|_| FltError::InvalidAltitude(raw.to_string()))?;
        let minor = if let Some(frac) = minor_str {
            if frac.is_empty() || frac.len() > 6 || !frac.bytes().all(|b| b.is_ascii_digit()) {
                return Err(FltError::InvalidAltitude(raw.to_string()));
            }
            let mut scaled = frac
                .parse::<u64>()
                .map_err(|_| FltError::InvalidAltitude(raw.to_string()))?;
            for _ in frac.len()..6 {
                scaled *= 10;
            }
            scaled
        } else {
            0
        };
        Ok(Self { major, minor })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FltContextType {
    Instance,
    Stream,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FltContext {
    pub context_id: u64,
    pub context_type: FltContextType,
    pub filter_id: u64,
    pub data: Vec<u8>,
}

/// Stores per-instance (`(filter_id, volume)`) and per-stream (`(filter_id, stream_id)`) contexts.
#[derive(Debug, Clone, Default)]
pub struct FltContextStore {
    next_context_id: u64,
    instance_contexts: BTreeMap<(u64, String), FltContext>,
    stream_contexts: BTreeMap<(u64, u64), FltContext>,
}

impl FltContextStore {
    pub fn new() -> Self {
        Self {
            next_context_id: 1,
            instance_contexts: BTreeMap::new(),
            stream_contexts: BTreeMap::new(),
        }
    }

    pub fn set_instance_context(&mut self, filter_id: u64, volume: &str, data: Vec<u8>) -> u64 {
        let id = self.next_context_id;
        self.next_context_id += 1;
        self.instance_contexts.insert(
            (filter_id, volume.to_string()),
            FltContext {
                context_id: id,
                context_type: FltContextType::Instance,
                filter_id,
                data,
            },
        );
        id
    }

    pub fn get_instance_context(&self, filter_id: u64, volume: &str) -> Option<&[u8]> {
        self.instance_contexts
            .get(&(filter_id, volume.to_string()))
            .map(|c| c.data.as_slice())
    }

    pub fn set_stream_context(&mut self, filter_id: u64, stream_id: u64, data: Vec<u8>) -> u64 {
        let id = self.next_context_id;
        self.next_context_id += 1;
        self.stream_contexts.insert(
            (filter_id, stream_id),
            FltContext {
                context_id: id,
                context_type: FltContextType::Stream,
                filter_id,
                data,
            },
        );
        id
    }

    pub fn get_stream_context(&self, filter_id: u64, stream_id: u64) -> Option<&[u8]> {
        self.stream_contexts
            .get(&(filter_id, stream_id))
            .map(|c| c.data.as_slice())
    }

    pub fn remove_filter_contexts(&mut self, filter_id: u64) {
        self.instance_contexts.retain(|(fid, _), _| *fid != filter_id);
        self.stream_contexts.retain(|(fid, _), _| *fid != filter_id);
    }
}

/// I/O packet passed through pre-op and post-op minifilter callbacks (`FLT_CALLBACK_DATA`).
#[derive(Debug, Clone)]
pub struct FltCallbackData {
    pub major_function: IrpMajorFunction,
    pub volume: String,
    pub file_path: String,
    pub stream_id: u64,
    pub io_status: u32,
    pub io_information: usize,
    pub buffer: Vec<u8>,
    pub trace: Vec<String>,
    pub reached_filesystem: bool,
}

impl FltCallbackData {
    pub fn new(
        major_function: IrpMajorFunction,
        volume: &str,
        file_path: &str,
        stream_id: u64,
    ) -> Self {
        Self {
            major_function,
            volume: volume.to_string(),
            file_path: file_path.to_string(),
            stream_id,
            io_status: STATUS_SUCCESS,
            io_information: 0,
            buffer: Vec::new(),
            trace: Vec::new(),
            reached_filesystem: false,
        }
    }
}

pub type PreOpCallback =
    Box<dyn Fn(&mut FltCallbackData, u64, &mut FltContextStore) -> (FltPreopCallbackStatus, Option<Vec<u8>>)>;

pub type PostOpCallback =
    Box<dyn Fn(&mut FltCallbackData, u64, Option<Vec<u8>>, &mut FltContextStore) -> FltPostopCallbackStatus>;

pub struct FilterRegistration {
    pub name: String,
    pub altitude: String,
    pub pre_ops: BTreeMap<IrpMajorFunction, PreOpCallback>,
    pub post_ops: BTreeMap<IrpMajorFunction, PostOpCallback>,
}

impl FilterRegistration {
    pub fn new(name: &str, altitude: &str) -> Self {
        Self {
            name: name.to_string(),
            altitude: altitude.to_string(),
            pre_ops: BTreeMap::new(),
            post_ops: BTreeMap::new(),
        }
    }

    pub fn with_pre_op<F>(mut self, op: IrpMajorFunction, cb: F) -> Self
    where
        F: Fn(&mut FltCallbackData, u64, &mut FltContextStore) -> (FltPreopCallbackStatus, Option<Vec<u8>>)
            + 'static,
    {
        self.pre_ops.insert(op, Box::new(cb));
        self
    }

    pub fn with_post_op<F>(mut self, op: IrpMajorFunction, cb: F) -> Self
    where
        F: Fn(&mut FltCallbackData, u64, Option<Vec<u8>>, &mut FltContextStore) -> FltPostopCallbackStatus
            + 'static,
    {
        self.post_ops.insert(op, Box::new(cb));
        self
    }
}

struct RegisteredFilter {
    filter_id: u64,
    name: String,
    altitude: Altitude,
    altitude_str: String,
    filtering_active: bool,
    attached_volumes: Vec<String>,
    pre_ops: BTreeMap<IrpMajorFunction, PreOpCallback>,
    post_ops: BTreeMap<IrpMajorFunction, PostOpCallback>,
}

/// Filesystem Minifilter Manager (`fltmgr.sys`).
pub struct FilterManager {
    next_filter_id: u64,
    filters: BTreeMap<u64, RegisteredFilter>,
    pub contexts: FltContextStore,
}

impl Default for FilterManager {
    fn default() -> Self {
        Self::new()
    }
}

impl FilterManager {
    pub fn new() -> Self {
        Self {
            next_filter_id: 1,
            filters: BTreeMap::new(),
            contexts: FltContextStore::new(),
        }
    }

    pub fn flt_register_filter(&mut self, reg: FilterRegistration) -> Result<u64, FltError> {
        let altitude = Altitude::parse(&reg.altitude)?;
        if self.filters.values().any(|f| f.altitude == altitude) {
            return Err(FltError::DuplicateAltitude(reg.altitude));
        }
        let filter_id = self.next_filter_id;
        self.next_filter_id += 1;
        self.filters.insert(
            filter_id,
            RegisteredFilter {
                filter_id,
                name: reg.name,
                altitude,
                altitude_str: reg.altitude,
                filtering_active: false,
                attached_volumes: Vec::new(),
                pre_ops: reg.pre_ops,
                post_ops: reg.post_ops,
            },
        );
        Ok(filter_id)
    }

    pub fn flt_start_filtering(&mut self, filter_id: u64) -> Result<(), FltError> {
        let filter = self
            .filters
            .get_mut(&filter_id)
            .ok_or(FltError::FilterNotFound(filter_id))?;
        if filter.filtering_active {
            return Err(FltError::FilterAlreadyStarted(filter_id));
        }
        filter.filtering_active = true;
        Ok(())
    }

    pub fn flt_unregister_filter(&mut self, filter_id: u64) -> Result<(), FltError> {
        if self.filters.remove(&filter_id).is_none() {
            return Err(FltError::FilterNotFound(filter_id));
        }
        self.contexts.remove_filter_contexts(filter_id);
        Ok(())
    }

    pub fn attach_volume(&mut self, filter_id: u64, volume: &str) -> Result<(), FltError> {
        let filter = self
            .filters
            .get_mut(&filter_id)
            .ok_or(FltError::FilterNotFound(filter_id))?;
        if !filter.attached_volumes.iter().any(|v| v == volume) {
            filter.attached_volumes.push(volume.to_string());
        }
        Ok(())
    }

    pub fn set_instance_context(
        &mut self,
        filter_id: u64,
        volume: &str,
        data: Vec<u8>,
    ) -> Result<u64, FltError> {
        if !self.filters.contains_key(&filter_id) {
            return Err(FltError::FilterNotFound(filter_id));
        }
        Ok(self.contexts.set_instance_context(filter_id, volume, data))
    }

    pub fn get_instance_context(&self, filter_id: u64, volume: &str) -> Option<&[u8]> {
        self.contexts.get_instance_context(filter_id, volume)
    }

    pub fn set_stream_context(
        &mut self,
        filter_id: u64,
        stream_id: u64,
        data: Vec<u8>,
    ) -> Result<u64, FltError> {
        if !self.filters.contains_key(&filter_id) {
            return Err(FltError::FilterNotFound(filter_id));
        }
        Ok(self.contexts.set_stream_context(filter_id, stream_id, data))
    }

    pub fn get_stream_context(&self, filter_id: u64, stream_id: u64) -> Option<&[u8]> {
        self.contexts.get_stream_context(filter_id, stream_id)
    }

    /// Returns active filter names sorted from highest altitude to lowest.
    pub fn active_filter_order(&self) -> Vec<(u64, String, String)> {
        let mut active: Vec<&RegisteredFilter> = self
            .filters
            .values()
            .filter(|f| f.filtering_active)
            .collect();
        active.sort_by(|a, b| b.altitude.cmp(&a.altitude));
        active
            .into_iter()
            .map(|f| (f.filter_id, f.name.clone(), f.altitude_str.clone()))
            .collect()
    }

    /// Dispatches an I/O operation through active minifilters:
    /// 1. Pre-op callbacks execute from highest altitude to lowest.
    /// 2. `FLT_PREOP_COMPLETE` short-circuits lower filters and the filesystem.
    /// 3. Post-op callbacks unwind in reverse order (lowest-to-highest altitude)
    ///    only for filters that returned `FLT_PREOP_SUCCESS_WITH_CALLBACK`.
    pub fn dispatch_io(&mut self, data: &mut FltCallbackData) -> u32 {
        let mut ordered_ids: Vec<(Altitude, u64)> = self
            .filters
            .values()
            .filter(|f| {
                f.filtering_active
                    && (f.attached_volumes.is_empty()
                        || f.attached_volumes.iter().any(|v| v == &data.volume))
            })
            .map(|f| (f.altitude, f.filter_id))
            .collect();
        // High-to-low altitude for pre-op.
        ordered_ids.sort_by(|a, b| b.0.cmp(&a.0));

        let mut post_stack: Vec<(u64, Option<Vec<u8>>)> = Vec::new();
        let mut short_circuited = false;

        for (_, fid) in &ordered_ids {
            if let Some(filter) = self.filters.get(fid) {
                if let Some(pre_cb) = filter.pre_ops.get(&data.major_function) {
                    let (status, comp_ctx) = pre_cb(data, *fid, &mut self.contexts);
                    match status {
                        FltPreopCallbackStatus::SuccessWithCallback => {
                            post_stack.push((*fid, comp_ctx));
                        }
                        FltPreopCallbackStatus::SuccessNoCallback
                        | FltPreopCallbackStatus::Pending => {}
                        FltPreopCallbackStatus::Complete => {
                            short_circuited = true;
                            break;
                        }
                    }
                }
            }
        }

        if !short_circuited {
            data.reached_filesystem = true;
        }

        // Low-to-high altitude for post-op (LIFO unwind of post_stack).
        while let Some((fid, comp_ctx)) = post_stack.pop() {
            if let Some(filter) = self.filters.get(&fid) {
                if let Some(post_cb) = filter.post_ops.get(&data.major_function) {
                    let _ = post_cb(data, fid, comp_ctx, &mut self.contexts);
                }
            }
        }

        data.io_status
    }
}
