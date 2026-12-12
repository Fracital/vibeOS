//! WMI/CIM (`wmiprvse.exe`), Task Scheduler (`taskeng.exe` / `schtasks`), and Performance Counters
//! (`taskmgr.exe` / `pdh.dll`).
//!
//! Pure-Rust, zero-dependency implementation targeting both `x86_64` and
//! `wasm32-unknown-unknown`.

#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fmt;

pub mod pdh;
pub mod providers;
pub mod taskeng;
pub mod wql;

pub use pdh::{
    PDH_CSTATUS_INVALID_DATA, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_NO_COUNTER, PDH_CSTATUS_NO_OBJECT,
    PDH_CSTATUS_VALID_DATA, PDH_HISTORY_LEN, PDH_INVALID_ARGUMENT, PDH_INVALID_HANDLE,
    PDH_INVALID_PATH, PDH_MORE_DATA, PDH_NO_DATA, PdhCounterHandle, PdhCounterPath, PdhEngine,
    PdhFmt, PdhFmtCounterValue, PdhQuery, PdhQueryHandle, PdhValue, RingBuffer60,
    SystemProcessInformation, TaskMgrSnapshot, parse_counter_path,
};
pub use providers::{
    BiosInfo, ComputerSystemInfo, LogicalDiskInfo, NetworkAdapterConfigInfo, OsInfo, ProcessInfo,
    ProcessorInfo, ServiceInfo, VideoControllerInfo, WmiProvider, WmiService, WmiSystemState,
    normalize_namespace,
};
pub use taskeng::{
    DueTaskLaunch, LogonType, RegisteredTask, RunLevel, SchtasksCommand, SchtasksOutput,
    SchtasksSchedule, TaskAction, TaskDefinition, TaskPrincipal, TaskScheduler, TaskState,
    TaskTrigger, parse_schtasks_args, parse_schtasks_cmdline,
};
pub use wql::{
    BinaryOp, Projection, Token, WqlExpr, WqlQuery, eval_expr, eval_query, parse_wql, tokenize,
    wql_like_match,
};

// ---------------------------------------------------------------------------
// WBEM / WMI HRESULT status codes
// ---------------------------------------------------------------------------

pub const WBEM_S_NO_ERROR: u32 = 0x0000_0000;
pub const WBEM_E_FAILED: u32 = 0x8004_1001;
pub const WBEM_E_NOT_FOUND: u32 = 0x8004_1002;
pub const WBEM_E_ACCESS_DENIED: u32 = 0x8004_1003;
pub const WBEM_E_TYPE_MISMATCH: u32 = 0x8004_1005;
pub const WBEM_E_INVALID_PARAMETER: u32 = 0x8004_1008;
pub const WBEM_E_INVALID_NAMESPACE: u32 = 0x8004_100E;
pub const WBEM_E_INVALID_CLASS: u32 = 0x8004_1010;
pub const WBEM_E_INVALID_QUERY: u32 = 0x8004_1017;
pub const WBEM_E_INVALID_SYNTAX: u32 = 0x8004_1021;

/// Result alias for WMI, Task Scheduler, and PDH operations.
pub type WmiResult<T> = Result<T, WmiError>;

/// Error type for WMI/CIM, WQL, Task Scheduler, and PDH subsystems.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WmiError {
    InvalidNamespace(String),
    InvalidClass(String),
    InvalidQuery(String),
    InvalidSyntax(String),
    NotFound(String),
    AlreadyExists(String),
    InvalidParameter(String),
    TypeMismatch(String),
    InvalidHandle,
    PdhError { code: u32, message: String },
}

impl WmiError {
    /// Returns the corresponding WBEM or PDH status code.
    pub fn status_code(&self) -> u32 {
        match self {
            Self::InvalidNamespace(_) => WBEM_E_INVALID_NAMESPACE,
            Self::InvalidClass(_) => WBEM_E_INVALID_CLASS,
            Self::InvalidQuery(_) => WBEM_E_INVALID_QUERY,
            Self::InvalidSyntax(_) => WBEM_E_INVALID_SYNTAX,
            Self::NotFound(_) => WBEM_E_NOT_FOUND,
            Self::AlreadyExists(_) => WBEM_E_FAILED,
            Self::InvalidParameter(_) => WBEM_E_INVALID_PARAMETER,
            Self::TypeMismatch(_) => WBEM_E_TYPE_MISMATCH,
            Self::InvalidHandle => PDH_INVALID_HANDLE,
            Self::PdhError { code, .. } => *code,
        }
    }
}

impl fmt::Display for WmiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidNamespace(ns) => write!(f, "invalid WMI namespace: {ns}"),
            Self::InvalidClass(cls) => write!(f, "invalid WMI class: {cls}"),
            Self::InvalidQuery(msg) => write!(f, "invalid WQL query: {msg}"),
            Self::InvalidSyntax(msg) => write!(f, "invalid syntax: {msg}"),
            Self::NotFound(msg) => write!(f, "not found: {msg}"),
            Self::AlreadyExists(msg) => write!(f, "already exists: {msg}"),
            Self::InvalidParameter(msg) => write!(f, "invalid parameter: {msg}"),
            Self::TypeMismatch(msg) => write!(f, "CIM type mismatch: {msg}"),
            Self::InvalidHandle => write!(f, "invalid handle"),
            Self::PdhError { code, message } => write!(f, "PDH error 0x{code:08X}: {message}"),
        }
    }
}

impl std::error::Error for WmiError {}

// ---------------------------------------------------------------------------
// CIM types and values
// ---------------------------------------------------------------------------

/// DMTF CIM data type tag.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CimType {
    Null,
    Bool,
    Sint64,
    Uint64,
    Real64,
    String,
    DateTime,
    StringArray,
    UintArray,
}

/// A typed CIM property value stored inside a [`CimInstance`].
#[derive(Debug, Clone)]
pub enum CimValue {
    Null,
    Bool(bool),
    Int(i64),
    Uint(u64),
    Float(f64),
    String(String),
    DateTime(String),
    StringArray(Vec<String>),
    UintArray(Vec<u64>),
}

impl PartialEq for CimValue {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Null, Self::Null) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Int(a), Self::Int(b)) => a == b,
            (Self::Uint(a), Self::Uint(b)) => a == b,
            (Self::Float(a), Self::Float(b)) => a.to_bits() == b.to_bits(),
            (Self::String(a), Self::String(b)) => a == b,
            (Self::DateTime(a), Self::DateTime(b)) => a == b,
            (Self::StringArray(a), Self::StringArray(b)) => a == b,
            (Self::UintArray(a), Self::UintArray(b)) => a == b,
            _ => false,
        }
    }
}

impl CimValue {
    pub fn cim_type(&self) -> CimType {
        match self {
            Self::Null => CimType::Null,
            Self::Bool(_) => CimType::Bool,
            Self::Int(_) => CimType::Sint64,
            Self::Uint(_) => CimType::Uint64,
            Self::Float(_) => CimType::Real64,
            Self::String(_) => CimType::String,
            Self::DateTime(_) => CimType::DateTime,
            Self::StringArray(_) => CimType::StringArray,
            Self::UintArray(_) => CimType::UintArray,
        }
    }

    pub fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(v) => Some(*v),
            _ => None,
        }
    }

    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Int(v) => Some(*v),
            Self::Uint(v) => i64::try_from(*v).ok(),
            _ => None,
        }
    }

    pub fn as_u64(&self) -> Option<u64> {
        match self {
            Self::Uint(v) => Some(*v),
            Self::Int(v) if *v >= 0 => Some(*v as u64),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Float(v) => Some(*v),
            Self::Int(v) => Some(*v as f64),
            Self::Uint(v) => Some(*v as f64),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) | Self::DateTime(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_string_array(&self) -> Option<&[String]> {
        match self {
            Self::StringArray(v) => Some(v.as_slice()),
            _ => None,
        }
    }

    pub fn as_uint_array(&self) -> Option<&[u64]> {
        match self {
            Self::UintArray(v) => Some(v.as_slice()),
            _ => None,
        }
    }

    /// Formats a DMTF CIM datetime string (`yyyymmddHHMMSS.mmmmmmsUUU`).
    pub fn format_cim_datetime(
        year: u16,
        month: u8,
        day: u8,
        hour: u8,
        minute: u8,
        second: u8,
        micros: u32,
        utc_offset_minutes: i16,
    ) -> Self {
        let sign = if utc_offset_minutes >= 0 { '+' } else { '-' };
        let abs_off = utc_offset_minutes.unsigned_abs();
        Self::DateTime(format!(
            "{year:04}{month:02}{day:02}{hour:02}{minute:02}{second:02}.{micros:06}{sign}{abs_off:03}"
        ))
    }

    /// Compares two CIM values using WQL semantics (case-insensitive strings,
    /// numeric cross-promotion across signed/unsigned/float).
    pub fn wql_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        use std::cmp::Ordering;
        match (self, other) {
            (Self::Null, Self::Null) => Some(Ordering::Equal),
            (Self::Null, _) | (_, Self::Null) => None,
            (Self::Bool(a), Self::Bool(b)) => Some(a.cmp(b)),
            (Self::Int(a), Self::Int(b)) => Some(a.cmp(b)),
            (Self::Uint(a), Self::Uint(b)) => Some(a.cmp(b)),
            (Self::Int(a), Self::Uint(b)) => {
                if *a < 0 {
                    Some(Ordering::Less)
                } else {
                    Some((*a as u64).cmp(b))
                }
            }
            (Self::Uint(a), Self::Int(b)) => {
                if *b < 0 {
                    Some(Ordering::Greater)
                } else {
                    Some(a.cmp(&(*b as u64)))
                }
            }
            (Self::Float(a), b) => b.as_f64().and_then(|bf| a.partial_cmp(&bf)),
            (a, Self::Float(b)) => a.as_f64().and_then(|af| af.partial_cmp(b)),
            (Self::String(a) | Self::DateTime(a), Self::String(b) | Self::DateTime(b)) => {
                Some(cmp_ascii_ci(a, b))
            }
            _ => None,
        }
    }
}

impl From<bool> for CimValue {
    fn from(v: bool) -> Self {
        Self::Bool(v)
    }
}

impl From<i32> for CimValue {
    fn from(v: i32) -> Self {
        Self::Int(i64::from(v))
    }
}

impl From<i64> for CimValue {
    fn from(v: i64) -> Self {
        Self::Int(v)
    }
}

impl From<u16> for CimValue {
    fn from(v: u16) -> Self {
        Self::Uint(u64::from(v))
    }
}

impl From<u32> for CimValue {
    fn from(v: u32) -> Self {
        Self::Uint(u64::from(v))
    }
}

impl From<u64> for CimValue {
    fn from(v: u64) -> Self {
        Self::Uint(v)
    }
}

impl From<f64> for CimValue {
    fn from(v: f64) -> Self {
        Self::Float(v)
    }
}

impl From<&str> for CimValue {
    fn from(v: &str) -> Self {
        Self::String(v.to_string())
    }
}

impl From<String> for CimValue {
    fn from(v: String) -> Self {
        Self::String(v)
    }
}

impl From<Vec<String>> for CimValue {
    fn from(v: Vec<String>) -> Self {
        Self::StringArray(v)
    }
}

impl fmt::Display for CimValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Null => f.write_str("NULL"),
            Self::Bool(v) => write!(f, "{v}"),
            Self::Int(v) => write!(f, "{v}"),
            Self::Uint(v) => write!(f, "{v}"),
            Self::Float(v) => write!(f, "{v}"),
            Self::String(s) | Self::DateTime(s) => f.write_str(s),
            Self::StringArray(items) => {
                f.write_str("[")?;
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        f.write_str(", ")?;
                    }
                    f.write_str(item)?;
                }
                f.write_str("]")
            }
            Self::UintArray(items) => {
                f.write_str("[")?;
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{item}")?;
                }
                f.write_str("]")
            }
        }
    }
}

fn cmp_ascii_ci(a: &str, b: &str) -> std::cmp::Ordering {
    let mut ai = a.bytes().map(|c| c.to_ascii_lowercase());
    let mut bi = b.bytes().map(|c| c.to_ascii_lowercase());
    loop {
        match (ai.next(), bi.next()) {
            (Some(x), Some(y)) => {
                let ord = x.cmp(&y);
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
        }
    }
}

// ---------------------------------------------------------------------------
// CIM instance
// ---------------------------------------------------------------------------

/// A single CIM object instance belonging to a WMI class and namespace.
#[derive(Debug, Clone, PartialEq)]
pub struct CimInstance {
    pub class_name: String,
    pub namespace: String,
    pub properties: BTreeMap<String, CimValue>,
}

impl CimInstance {
    pub fn new(class_name: impl Into<String>, namespace: impl Into<String>) -> Self {
        Self {
            class_name: class_name.into(),
            namespace: namespace.into(),
            properties: BTreeMap::new(),
        }
    }

    /// Builder-style property setter.
    pub fn with_prop(mut self, name: impl Into<String>, value: impl Into<CimValue>) -> Self {
        self.set(name, value);
        self
    }

    /// Sets a property, replacing any existing key that matches case-insensitively.
    pub fn set(&mut self, name: impl Into<String>, value: impl Into<CimValue>) {
        let name = name.into();
        let existing = self
            .properties
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&name))
            .cloned();
        if let Some(old_key) = existing {
            if old_key != name {
                self.properties.remove(&old_key);
            }
        }
        self.properties.insert(name, value.into());
    }

    /// Case-insensitive property lookup. Also recognizes `__CLASS` and `__NAMESPACE`.
    pub fn get(&self, name: &str) -> Option<CimValue> {
        if name.eq_ignore_ascii_case("__CLASS") {
            return Some(CimValue::String(self.class_name.clone()));
        }
        if name.eq_ignore_ascii_case("__NAMESPACE") {
            return Some(CimValue::String(self.namespace.clone()));
        }
        if let Some(v) = self.properties.get(name) {
            return Some(v.clone());
        }
        self.properties
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.clone())
    }

    /// Borrowed case-insensitive lookup for stored properties.
    pub fn get_ref(&self, name: &str) -> Option<&CimValue> {
        if let Some(v) = self.properties.get(name) {
            return Some(v);
        }
        self.properties
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v)
    }

    pub fn get_str(&self, name: &str) -> Option<&str> {
        self.get_ref(name).and_then(CimValue::as_str)
    }

    pub fn get_u64(&self, name: &str) -> Option<u64> {
        self.get_ref(name).and_then(CimValue::as_u64)
    }

    pub fn get_i64(&self, name: &str) -> Option<i64> {
        self.get_ref(name).and_then(CimValue::as_i64)
    }

    pub fn get_bool(&self, name: &str) -> Option<bool> {
        self.get_ref(name).and_then(CimValue::as_bool)
    }

    pub fn remove(&mut self, name: &str) -> Option<CimValue> {
        let key = self
            .properties
            .keys()
            .find(|k| k.eq_ignore_ascii_case(name))
            .cloned()?;
        self.properties.remove(&key)
    }

    /// Returns a new [`CimInstance`] containing only the requested columns.
    pub fn project(&self, columns: &[String]) -> Self {
        let mut out = Self::new(self.class_name.clone(), self.namespace.clone());
        for col in columns {
            if col.eq_ignore_ascii_case("__CLASS") {
                out.properties
                    .insert("__CLASS".to_string(), CimValue::String(self.class_name.clone()));
                continue;
            }
            if col.eq_ignore_ascii_case("__NAMESPACE") {
                out.properties.insert(
                    "__NAMESPACE".to_string(),
                    CimValue::String(self.namespace.clone()),
                );
                continue;
            }
            if let Some((orig_key, val)) = self
                .properties
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(col))
            {
                out.properties.insert(orig_key.clone(), val.clone());
            } else {
                out.properties.insert(col.clone(), CimValue::Null);
            }
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering;

    #[test]
    fn cim_value_conversions_and_comparisons() {
        let a = CimValue::from(42u32);
        let b = CimValue::from(42i64);
        let c = CimValue::from(42.5f64);
        assert_eq!(a.wql_cmp(&b), Some(Ordering::Equal));
        assert_eq!(a.wql_cmp(&c), Some(Ordering::Less));
        assert_eq!(CimValue::from(-1i32).wql_cmp(&a), Some(Ordering::Less));

        let s1 = CimValue::from("Explorer.EXE");
        let s2 = CimValue::from("explorer.exe");
        assert_eq!(s1.wql_cmp(&s2), Some(Ordering::Equal));

        let dt = CimValue::format_cim_datetime(2026, 12, 12, 7, 30, 0, 123456, -300);
        assert_eq!(dt.as_str(), Some("20261212073000.123456-300"));
        assert_eq!(dt.cim_type(), CimType::DateTime);
    }

    #[test]
    fn cim_instance_case_insensitive_lookup_and_projection() {
        let mut inst = CimInstance::new("Win32_Process", r"root\cimv2")
            .with_prop("Name", "svchost.exe")
            .with_prop("ProcessId", 812u32)
            .with_prop("WorkingSetSize", 16_777_216u64);

        assert_eq!(inst.get_str("name"), Some("svchost.exe"));
        assert_eq!(inst.get_u64("processid"), Some(812));
        assert_eq!(
            inst.get("__CLASS"),
            Some(CimValue::String("Win32_Process".to_string()))
        );

        inst.set("NAME", "explorer.exe");
        assert_eq!(inst.properties.len(), 3);
        assert_eq!(inst.get_str("name"), Some("explorer.exe"));

        let projected = inst.project(&["name".to_string(), "ProcessId".to_string()]);
        assert_eq!(projected.properties.len(), 2);
        assert_eq!(projected.get_str("name"), Some("explorer.exe"));
        assert_eq!(projected.get_u64("ProcessId"), Some(812));
        assert!(projected.get_ref("WorkingSetSize").is_none());
    }

    #[test]
    fn end_to_end_wmi_taskeng_and_pdh_integration() {
        let wmi = WmiService::new();
        let procs = wmi
            .exec_query(
                r"root\cimv2",
                "SELECT Name, ProcessId FROM Win32_Process WHERE Name LIKE '%explorer%'",
            )
            .expect("WQL query should succeed");
        assert_eq!(procs.len(), 1);
        assert_eq!(procs[0].get_str("Name"), Some("explorer.exe"));

        let snap = TaskMgrSnapshot::from_wmi_state(wmi.state(), 10_000);
        let mut query = PdhQuery::open_query();
        let c_proc = query
            .add_counter(r"\Process(explorer)\Working Set")
            .expect("add_counter");
        query.collect_query_data(&snap).expect("collect");
        let val = query
            .get_formatted_counter_value(c_proc, PdhFmt::Large)
            .expect("formatted");
        assert_eq!(val.status, PDH_CSTATUS_VALID_DATA);
        assert!(matches!(val.value, PdhValue::Large(n) if n > 0));

        let mut sched = TaskScheduler::new();
        let cmd = parse_schtasks_cmdline(
            r#"/Create /TN "\Maintenance\Cleanup" /TR "cleanmgr.exe /sagerun:1" /SC MINUTE /MO 5"#,
        )
        .expect("parse schtasks");
        sched.execute_schtasks(&cmd, 0).expect("execute schtasks");
        let launches = sched.tick(5 * 60 * 1000);
        assert_eq!(launches.len(), 1);
        assert_eq!(launches[0].task_path, r"\Maintenance\Cleanup");
    }
}
