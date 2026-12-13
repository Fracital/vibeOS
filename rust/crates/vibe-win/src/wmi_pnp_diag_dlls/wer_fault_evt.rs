#![forbid(unsafe_code)]

//! Diagnostics, Crash Reporting, and Windows Event Log stack:
//! `wer.dll`, `faultrep.dll`, and `wevtapi.dll`.

use std::collections::{BTreeMap, BTreeSet};

// ---------------------------------------------------------------------------
// HRESULT / Win32 error codes
// ---------------------------------------------------------------------------

pub const S_OK: u32 = 0x0000_0000;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const E_HANDLE: u32 = 0x8007_0006;
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const ERROR_EVT_CHANNEL_NOT_FOUND: u32 = 15007;
pub const ERROR_EVT_INVALID_QUERY: u32 = 15001;

// ===========================================================================
// 1. wer.dll: Windows Error Reporting & local crash report store
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WerReportType {
    NonCritical = 0,
    Critical = 1,
    ApplicationCrash = 2,
    ApplicationHang = 3,
    Kernel = 4,
    Invalid = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WerConsent {
    NotAsked = 1,
    Approved = 2,
    Denied = 3,
    AlwaysPrompt = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WerSubmitResult {
    ReportQueued = 1,
    ReportUploaded = 2,
    ReportDebug = 3,
    ReportFailed = 4,
    Disabled = 5,
    ReportCancelled = 6,
    DisabledQueue = 7,
    ReportAsync = 8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WerFileType {
    Microdump = 1,
    Minidump = 2,
    Heapdump = 3,
    UserDocument = 4,
    Other = 5,
    Triagedump = 6,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WerReportInfo {
    pub application_name: String,
    pub application_path: String,
    pub description: String,
    pub friendly_event_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WerAttachedFile {
    pub path: String,
    pub file_type: WerFileType,
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WerReportRecord {
    pub report_id: u64,
    pub event_type: String,
    pub report_type: WerReportType,
    pub info: WerReportInfo,
    pub parameters: BTreeMap<u32, (String, String)>,
    pub files: Vec<WerAttachedFile>,
    pub consent: Option<WerConsent>,
    pub submit_result: Option<WerSubmitResult>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeExceptionModule {
    pub dll_path: String,
    pub context_id: u64,
}

#[derive(Debug, Clone, Default)]
pub struct WerState {
    next_handle: u64,
    open_reports: BTreeMap<u64, WerReportRecord>,
    pub local_store: Vec<WerReportRecord>,
    pub runtime_exception_modules: Vec<RuntimeExceptionModule>,
}

impl WerState {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            open_reports: BTreeMap::new(),
            local_store: Vec::new(),
            runtime_exception_modules: Vec::new(),
        }
    }

    /// `WerReportCreate`
    pub fn wer_report_create(
        &mut self,
        event_type: &str,
        report_type: WerReportType,
        info: WerReportInfo,
    ) -> Result<u64, u32> {
        if event_type.is_empty() || matches!(report_type, WerReportType::Invalid) {
            return Err(E_INVALIDARG);
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.open_reports.insert(
            handle,
            WerReportRecord {
                report_id: handle,
                event_type: event_type.to_string(),
                report_type,
                info,
                parameters: BTreeMap::new(),
                files: Vec::new(),
                consent: None,
                submit_result: None,
            },
        );
        Ok(handle)
    }

    /// `WerReportSetParameter` (param_id 0..=9)
    pub fn wer_report_set_parameter(
        &mut self,
        report_handle: u64,
        param_id: u32,
        name: &str,
        value: &str,
    ) -> u32 {
        if param_id > 9 {
            return E_INVALIDARG;
        }
        let Some(rec) = self.open_reports.get_mut(&report_handle) else {
            return E_HANDLE;
        };
        rec.parameters
            .insert(param_id, (name.to_string(), value.to_string()));
        S_OK
    }

    /// `WerReportAddFile`
    pub fn wer_report_add_file(
        &mut self,
        report_handle: u64,
        path: &str,
        file_type: WerFileType,
        flags: u32,
    ) -> u32 {
        if path.is_empty() {
            return E_INVALIDARG;
        }
        let Some(rec) = self.open_reports.get_mut(&report_handle) else {
            return E_HANDLE;
        };
        rec.files.push(WerAttachedFile {
            path: path.to_string(),
            file_type,
            flags,
        });
        S_OK
    }

    /// `WerReportSubmit` (always stores report locally without showing blocking UI)
    pub fn wer_report_submit(
        &mut self,
        report_handle: u64,
        consent: WerConsent,
        _flags: u32,
    ) -> Result<WerSubmitResult, u32> {
        let Some(rec) = self.open_reports.get_mut(&report_handle) else {
            return Err(E_HANDLE);
        };
        let result = match consent {
            WerConsent::Denied => WerSubmitResult::ReportCancelled,
            WerConsent::Approved | WerConsent::NotAsked | WerConsent::AlwaysPrompt => {
                WerSubmitResult::ReportQueued
            }
        };
        rec.consent = Some(consent);
        rec.submit_result = Some(result);
        self.local_store.push(rec.clone());
        Ok(result)
    }

    /// `WerReportCloseHandle`
    pub fn wer_report_close_handle(&mut self, report_handle: u64) -> u32 {
        if self.open_reports.remove(&report_handle).is_some() {
            S_OK
        } else {
            E_HANDLE
        }
    }

    /// `WerRegisterRuntimeExceptionModule`
    pub fn wer_register_runtime_exception_module(
        &mut self,
        dll_path: &str,
        context_id: u64,
    ) -> u32 {
        if dll_path.is_empty() {
            return E_INVALIDARG;
        }
        if !self
            .runtime_exception_modules
            .iter()
            .any(|m| m.dll_path.eq_ignore_ascii_case(dll_path) && m.context_id == context_id)
        {
            self.runtime_exception_modules.push(RuntimeExceptionModule {
                dll_path: dll_path.to_string(),
                context_id,
            });
        }
        S_OK
    }

    /// `WerUnregisterRuntimeExceptionModule`
    pub fn wer_unregister_runtime_exception_module(
        &mut self,
        dll_path: &str,
        context_id: u64,
    ) -> u32 {
        let before = self.runtime_exception_modules.len();
        self.runtime_exception_modules
            .retain(|m| !(m.dll_path.eq_ignore_ascii_case(dll_path) && m.context_id == context_id));
        if self.runtime_exception_modules.len() < before {
            S_OK
        } else {
            E_INVALIDARG
        }
    }
}

// ===========================================================================
// 2. faultrep.dll: Legacy XP/7 Fault Reporting
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum EFaultRepRetVal {
    FrRvOk = 0,
    FrRvOkManifest = 1,
    FrRvOkQueued = 2,
    FrRvErr = 3,
    FrRvErrNoDW = 4,
    FrRvErrTimeout = 5,
    FrRvErrAnotherInstance = 6,
    FrRvErrNoMemory = 7,
    FrRvErrDoubleFault = 8,
    FrRvOkHeadless = 9,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FaultExceptionInfo {
    pub application_name: String,
    pub module_name: String,
    pub exception_code: u32,
    pub exception_address: u64,
}

#[derive(Debug, Clone, Default)]
pub struct FaultRepState {
    excluded_apps: BTreeSet<String>,
    pub reported_faults: Vec<FaultExceptionInfo>,
}

impl FaultRepState {
    pub fn new() -> Self {
        Self::default()
    }

    /// `AddERExcludedApplicationW`
    pub fn add_er_excluded_application_w(&mut self, exe_name: &str) -> bool {
        let trimmed = exe_name.trim();
        if trimmed.is_empty() {
            return false;
        }
        self.excluded_apps.insert(trimmed.to_ascii_lowercase());
        true
    }

    pub fn is_excluded(&self, exe_name: &str) -> bool {
        let base = exe_name
            .rsplit(|c| c == '\\' || c == '/')
            .next()
            .unwrap_or(exe_name)
            .to_ascii_lowercase();
        self.excluded_apps.contains(&base)
    }

    /// `ReportFault`: routes non-excluded crashes to local `WerState` without UI.
    pub fn report_fault(
        &mut self,
        wer: &mut WerState,
        fault: FaultExceptionInfo,
        _opt: u32,
    ) -> EFaultRepRetVal {
        if self.is_excluded(&fault.application_name) {
            return EFaultRepRetVal::FrRvOkHeadless;
        }
        self.reported_faults.push(fault.clone());

        let Ok(h) = wer.wer_report_create(
            "APPCRASH",
            WerReportType::ApplicationCrash,
            WerReportInfo {
                application_name: fault.application_name.clone(),
                application_path: fault.application_name.clone(),
                description: format!(
                    "Exception 0x{:08X} in {}",
                    fault.exception_code, fault.module_name
                ),
                friendly_event_name: "Stopped working".to_string(),
            },
        ) else {
            return EFaultRepRetVal::FrRvErr;
        };
        let _ = wer.wer_report_set_parameter(h, 0, "AppName", &fault.application_name);
        let _ = wer.wer_report_set_parameter(h, 3, "ModName", &fault.module_name);
        let _ = wer.wer_report_set_parameter(
            h,
            6,
            "ExceptionCode",
            &format!("{:08x}", fault.exception_code),
        );
        let _ = wer.wer_report_set_parameter(
            h,
            7,
            "ExceptionOffset",
            &format!("{:016x}", fault.exception_address),
        );
        let submit = wer.wer_report_submit(h, WerConsent::Approved, 0);
        let _ = wer.wer_report_close_handle(h);

        match submit {
            Ok(WerSubmitResult::ReportQueued) => EFaultRepRetVal::FrRvOkQueued,
            Ok(_) => EFaultRepRetVal::FrRvOk,
            Err(_) => EFaultRepRetVal::FrRvErr,
        }
    }
}

// ===========================================================================
// 3. wevtapi.dll: Windows Event Log (System / Application / Security)
// ===========================================================================

pub const EVT_QUERY_CHANNEL_PATH: u32 = 0x0000_0001;
pub const EVT_QUERY_FORWARD_DIRECTION: u32 = 0x0000_0100;
pub const EVT_QUERY_REVERSE_DIRECTION: u32 = 0x0000_0200;

pub const EVT_SUBSCRIBE_TO_FUTURE_EVENTS: u32 = 1;
pub const EVT_SUBSCRIBE_START_AT_OLDEST_RECORD: u32 = 2;

pub const EVT_RENDER_EVENT_VALUES: u32 = 0;
pub const EVT_RENDER_EVENT_XML: u32 = 1;

pub const EVT_LEVEL_CRITICAL: u8 = 1;
pub const EVT_LEVEL_ERROR: u8 = 2;
pub const EVT_LEVEL_WARNING: u8 = 3;
pub const EVT_LEVEL_INFORMATION: u8 = 4;
pub const EVT_LEVEL_VERBOSE: u8 = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvtChannelConfig {
    pub name: String,
    pub enabled: bool,
    pub max_size_bytes: u64,
    pub retention: bool,
    pub log_file_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvtEventRecord {
    pub record_id: u64,
    pub event_id: u32,
    pub provider_name: String,
    pub channel: String,
    pub level: u8,
    pub task: u16,
    pub opcode: u8,
    pub time_created_ticks: u64,
    pub computer: String,
    pub message: String,
    pub data_fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EvtRenderOutput {
    Xml(String),
    Values(BTreeMap<String, String>),
}

#[derive(Debug, Clone)]
struct EvtSession {
    server: String,
}

#[derive(Debug, Clone)]
struct EvtQueryCursor {
    records: Vec<EvtEventRecord>,
    index: usize,
}

#[derive(Debug, Clone)]
struct EvtSubscription {
    channel: String,
    query: String,
    delivered: Vec<EvtEventRecord>,
}

#[derive(Debug, Clone)]
enum EvtHandleObj {
    Session(EvtSession),
    Query(EvtQueryCursor),
    Event(EvtEventRecord),
    Subscription(EvtSubscription),
    ChannelConfig(EvtChannelConfig),
}

#[derive(Debug, Clone)]
pub struct WevtApiState {
    next_handle: u64,
    next_record_id: u64,
    channels: BTreeMap<String, EvtChannelConfig>,
    logs: BTreeMap<String, Vec<EvtEventRecord>>,
    handles: BTreeMap<u64, EvtHandleObj>,
}

impl Default for WevtApiState {
    fn default() -> Self {
        Self::new()
    }
}

impl WevtApiState {
    pub fn new() -> Self {
        let mut api = Self {
            next_handle: 1,
            next_record_id: 1,
            channels: BTreeMap::new(),
            logs: BTreeMap::new(),
            handles: BTreeMap::new(),
        };

        for ch in ["System", "Application", "Security"] {
            api.channels.insert(
                ch.to_ascii_lowercase(),
                EvtChannelConfig {
                    name: ch.to_string(),
                    enabled: true,
                    max_size_bytes: 20 * 1024 * 1024,
                    retention: false,
                    log_file_path: format!("%SystemRoot%\\System32\\Winevt\\Logs\\{ch}.evtx"),
                },
            );
            api.logs.insert(ch.to_ascii_lowercase(), Vec::new());
        }

        // Seed realistic boot/audit events in System, Application, and Security channels
        api.publish_event(
            "System",
            "Microsoft-Windows-Kernel-General",
            12,
            EVT_LEVEL_INFORMATION,
            "The operating system started at system time 2026-12-13T00:00:00Z.",
            BTreeMap::new(),
        );
        api.publish_event(
            "System",
            "Service Control Manager",
            7036,
            EVT_LEVEL_INFORMATION,
            "The Windows Management Instrumentation service entered the running state.",
            BTreeMap::new(),
        );
        api.publish_event(
            "Application",
            "Application Error",
            1000,
            EVT_LEVEL_ERROR,
            "Faulting application name: sample.exe, version: 1.0.0.0.",
            BTreeMap::new(),
        );
        api.publish_event(
            "Security",
            "Microsoft-Windows-Security-Auditing",
            4624,
            EVT_LEVEL_INFORMATION,
            "An account was successfully logged on.",
            BTreeMap::new(),
        );

        api
    }

    fn alloc_handle(&mut self, obj: EvtHandleObj) -> u64 {
        let h = self.next_handle;
        self.next_handle += 1;
        self.handles.insert(h, obj);
        h
    }

    /// Publish an event into a channel and notify matching subscriptions.
    pub fn publish_event(
        &mut self,
        channel: &str,
        provider_name: &str,
        event_id: u32,
        level: u8,
        message: &str,
        data_fields: BTreeMap<String, String>,
    ) -> u64 {
        let record_id = self.next_record_id;
        self.next_record_id += 1;
        let rec = EvtEventRecord {
            record_id,
            event_id,
            provider_name: provider_name.to_string(),
            channel: channel.to_string(),
            level,
            task: 0,
            opcode: 0,
            time_created_ticks: 133_785_000_000_000_000 + record_id * 10_000,
            computer: "VIBEOS-PC".to_string(),
            message: message.to_string(),
            data_fields,
        };
        let key = channel.to_ascii_lowercase();
        self.logs.entry(key.clone()).or_default().push(rec.clone());

        // Deliver to any active matching subscription
        for obj in self.handles.values_mut() {
            if let EvtHandleObj::Subscription(sub) = obj {
                if sub.channel.eq_ignore_ascii_case(channel) && evt_query_matches(&sub.query, &rec)
                {
                    sub.delivered.push(rec.clone());
                }
            }
        }
        record_id
    }

    /// `EvtOpenSession`
    pub fn evt_open_session(&mut self, server: Option<&str>) -> u64 {
        let srv = server.unwrap_or("localhost").to_string();
        self.alloc_handle(EvtHandleObj::Session(EvtSession { server: srv }))
    }

    pub fn evt_session_server(&self, session_handle: u64) -> Result<&str, u32> {
        match self.handles.get(&session_handle) {
            Some(EvtHandleObj::Session(s)) => Ok(&s.server),
            _ => Err(ERROR_INVALID_HANDLE),
        }
    }

    /// `EvtQuery`
    pub fn evt_query(
        &mut self,
        session: Option<u64>,
        channel_path: &str,
        query: Option<&str>,
        flags: u32,
    ) -> Result<u64, u32> {
        if let Some(sh) = session {
            if !matches!(self.handles.get(&sh), Some(EvtHandleObj::Session(_))) {
                return Err(ERROR_INVALID_HANDLE);
            }
        }
        let key = channel_path.to_ascii_lowercase();
        let records = self.logs.get(&key).ok_or(ERROR_EVT_CHANNEL_NOT_FOUND)?;
        let q = query.unwrap_or("*").trim();
        if q.is_empty() {
            return Err(ERROR_EVT_INVALID_QUERY);
        }

        let mut matched: Vec<EvtEventRecord> = records
            .iter()
            .filter(|r| evt_query_matches(q, r))
            .cloned()
            .collect();

        if (flags & EVT_QUERY_REVERSE_DIRECTION) != 0 {
            matched.reverse();
        }

        Ok(self.alloc_handle(EvtHandleObj::Query(EvtQueryCursor {
            records: matched,
            index: 0,
        })))
    }

    /// `EvtNext` (returns up to `max_events` event handles)
    pub fn evt_next(&mut self, query_handle: u64, max_events: usize) -> Result<Vec<u64>, u32> {
        let batch = {
            let Some(EvtHandleObj::Query(cursor)) = self.handles.get_mut(&query_handle) else {
                return Err(ERROR_INVALID_HANDLE);
            };
            if cursor.index >= cursor.records.len() {
                return Err(ERROR_NO_MORE_ITEMS);
            }
            let end = (cursor.index + max_events).min(cursor.records.len());
            let slice = cursor.records[cursor.index..end].to_vec();
            cursor.index = end;
            slice
        };

        let mut out_handles = Vec::with_capacity(batch.len());
        for rec in batch {
            out_handles.push(self.alloc_handle(EvtHandleObj::Event(rec)));
        }
        Ok(out_handles)
    }

    /// `EvtRender`
    pub fn evt_render(&self, event_handle: u64, flags: u32) -> Result<EvtRenderOutput, u32> {
        let Some(EvtHandleObj::Event(rec)) = self.handles.get(&event_handle) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        if flags == EVT_RENDER_EVENT_XML {
            let xml = format!(
                "<Event xmlns=\"http://schemas.microsoft.com/win/2004/08/events/event\">\
                 <System>\
                 <Provider Name=\"{}\"/>\
                 <EventID>{}</EventID>\
                 <Level>{}</Level>\
                 <EventRecordID>{}</EventRecordID>\
                 <Channel>{}</Channel>\
                 <Computer>{}</Computer>\
                 </System>\
                 <RenderingInfo><Message>{}</Message></RenderingInfo>\
                 </Event>",
                rec.provider_name,
                rec.event_id,
                rec.level,
                rec.record_id,
                rec.channel,
                rec.computer,
                rec.message
            );
            Ok(EvtRenderOutput::Xml(xml))
        } else if flags == EVT_RENDER_EVENT_VALUES {
            let mut vals = BTreeMap::new();
            vals.insert("ProviderName".into(), rec.provider_name.clone());
            vals.insert("EventID".into(), rec.event_id.to_string());
            vals.insert("Level".into(), rec.level.to_string());
            vals.insert("EventRecordID".into(), rec.record_id.to_string());
            vals.insert("Channel".into(), rec.channel.clone());
            vals.insert("Computer".into(), rec.computer.clone());
            vals.insert("Message".into(), rec.message.clone());
            for (k, v) in &rec.data_fields {
                vals.insert(k.clone(), v.clone());
            }
            Ok(EvtRenderOutput::Values(vals))
        } else {
            Err(ERROR_INVALID_PARAMETER)
        }
    }

    /// `EvtSubscribe`
    pub fn evt_subscribe(
        &mut self,
        session: Option<u64>,
        channel_path: &str,
        query: Option<&str>,
        flags: u32,
    ) -> Result<u64, u32> {
        if let Some(sh) = session {
            if !matches!(self.handles.get(&sh), Some(EvtHandleObj::Session(_))) {
                return Err(ERROR_INVALID_HANDLE);
            }
        }
        let key = channel_path.to_ascii_lowercase();
        let existing = self.logs.get(&key).ok_or(ERROR_EVT_CHANNEL_NOT_FOUND)?;
        let q = query.unwrap_or("*").trim().to_string();

        let delivered = if (flags & EVT_SUBSCRIBE_START_AT_OLDEST_RECORD) != 0 {
            existing
                .iter()
                .filter(|r| evt_query_matches(&q, r))
                .cloned()
                .collect()
        } else {
            Vec::new()
        };

        Ok(self.alloc_handle(EvtHandleObj::Subscription(EvtSubscription {
            channel: channel_path.to_string(),
            query: q,
            delivered,
        })))
    }

    /// Inspect events delivered to an `EvtSubscribe` handle.
    pub fn subscription_events(&self, sub_handle: u64) -> Result<&[EvtEventRecord], u32> {
        match self.handles.get(&sub_handle) {
            Some(EvtHandleObj::Subscription(sub)) => Ok(&sub.delivered),
            _ => Err(ERROR_INVALID_HANDLE),
        }
    }

    /// `EvtOpenChannelConfig`
    pub fn evt_open_channel_config(
        &mut self,
        session: Option<u64>,
        channel_path: &str,
    ) -> Result<u64, u32> {
        if let Some(sh) = session {
            if !matches!(self.handles.get(&sh), Some(EvtHandleObj::Session(_))) {
                return Err(ERROR_INVALID_HANDLE);
            }
        }
        let cfg = self
            .channels
            .get(&channel_path.to_ascii_lowercase())
            .cloned()
            .ok_or(ERROR_EVT_CHANNEL_NOT_FOUND)?;
        Ok(self.alloc_handle(EvtHandleObj::ChannelConfig(cfg)))
    }

    /// Inspect an open channel config handle.
    pub fn get_channel_config(&self, config_handle: u64) -> Result<&EvtChannelConfig, u32> {
        match self.handles.get(&config_handle) {
            Some(EvtHandleObj::ChannelConfig(cfg)) => Ok(cfg),
            _ => Err(ERROR_INVALID_HANDLE),
        }
    }

    /// Modify and persist a channel config handle (`EvtSetChannelConfigProperty` + `EvtSaveChannelConfig`).
    pub fn save_channel_config(
        &mut self,
        config_handle: u64,
        enabled: bool,
        max_size_bytes: u64,
    ) -> u32 {
        let Some(EvtHandleObj::ChannelConfig(cfg)) = self.handles.get_mut(&config_handle) else {
            return ERROR_INVALID_HANDLE;
        };
        cfg.enabled = enabled;
        cfg.max_size_bytes = max_size_bytes;
        let updated = cfg.clone();
        self.channels
            .insert(updated.name.to_ascii_lowercase(), updated);
        ERROR_SUCCESS
    }

    /// `EvtClose`
    pub fn evt_close(&mut self, handle: u64) -> bool {
        self.handles.remove(&handle).is_some()
    }
}

/// Evaluates common Windows Event Log XPath filter expressions:
/// `*`, `*[System[EventID=1000]]`, `*[System[Level=2]]`, `*[System[(Level=1 or Level=2)]]`,
/// `*[System[Provider[@Name='Service Control Manager']]]`.
fn evt_query_matches(query: &str, rec: &EvtEventRecord) -> bool {
    let q = query.trim();
    if q == "*" {
        return true;
    }
    let ql = q.to_ascii_lowercase();

    if let Some(pos) = ql.find("eventid=") {
        let rest = &ql[pos + "eventid=".len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(target_id) = digits.parse::<u32>() {
            if rec.event_id != target_id {
                return false;
            }
        }
    }

    if ql.contains("level=") {
        // Collect all `level=N` predicates (supports `Level=1 or Level=2`)
        let mut allowed_levels = Vec::new();
        let mut scan = ql.as_str();
        while let Some(idx) = scan.find("level=") {
            let after = &scan[idx + "level=".len()..];
            let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(lv) = digits.parse::<u8>() {
                allowed_levels.push(lv);
            }
            scan = &after[digits.len()..];
        }
        if !allowed_levels.is_empty() && !allowed_levels.contains(&rec.level) {
            return false;
        }
    }

    if let Some(pos) = ql.find("provider[@name='") {
        let after = &q[pos + "provider[@name='".len()..];
        if let Some(end) = after.find('\'') {
            let expected = &after[..end];
            if !rec.provider_name.eq_ignore_ascii_case(expected) {
                return false;
            }
        }
    }

    true
}
