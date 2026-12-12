//! Zero-dependency safe Rust implementation of the Windows C/C++ runtimes:
//! `msvcrt.dll`, `vcruntime140.dll`, and `msvcp140.dll`.
//!
//! Provides formatted I/O (`_vsnprintf_s`, `swprintf_s`, `sscanf_s`),
//! string/number conversions (`strtol`, `wcstol`, `strtod`, `_i64tow_s`),
//! context-aware sort/search (`qsort_s`, `bsearch_s`), path splitting/making
//! (`_splitpath_s`, `_makepath_s`), locale management (`setlocale`,
//! `_create_locale`), per-thread `errno`/`_doserrno`, LIFO `atexit`/`_onexit`,
//! SEH/C++ EH frame unwinding (`__C_specific_handler`, `_CxxThrowException`),
//! and `<mutex>`/`<condition_variable>` primitives (`_Mtx_*`, `_Cnd_*`).

use std::cmp::Ordering;
use std::collections::{BTreeMap, VecDeque};

// Standard MSVC CRT errno constants.
pub const EPERM: i32 = 1;
pub const ENOENT: i32 = 2;
pub const EIO: i32 = 5;
pub const EBADF: i32 = 9;
pub const ENOMEM: i32 = 12;
pub const EACCES: i32 = 13;
pub const EBUSY: i32 = 16;
pub const EEXIST: i32 = 17;
pub const EINVAL: i32 = 22;
pub const ERANGE: i32 = 34;
pub const EDEADLK: i32 = 36;
pub const EILSEQ: i32 = 42;
pub const STRUNCATE: i32 = 80;

/// Sentinel count passed to `_vsnprintf_s` to request silent truncation.
pub const _TRUNCATE: usize = usize::MAX;

/// Standard Windows exception codes used by SEH and MSVC C++ EH.
pub const EXCEPTION_ACCESS_VIOLATION: u32 = 0xC000_0005;
pub const EXCEPTION_INT_DIVIDE_BY_ZERO: u32 = 0xC000_0094;
pub const EXCEPTION_CPP_EH: u32 = 0xE06D_7363; // 'msc' | 0xE0000000

/// Typed argument for `_vsnprintf_s` and `swprintf_s`.
#[derive(Debug, Clone, PartialEq)]
pub enum FmtArg {
    Int(i64),
    UInt(u64),
    Float(f64),
    Str(String),
    WideStr(Vec<u16>),
    Char(char),
    Ptr(u64),
}

impl FmtArg {
    fn as_i64(&self) -> i64 {
        match *self {
            FmtArg::Int(v) => v,
            FmtArg::UInt(v) => v as i64,
            FmtArg::Char(c) => c as i64,
            FmtArg::Ptr(p) => p as i64,
            FmtArg::Float(f) => f as i64,
            _ => 0,
        }
    }

    fn as_u64(&self) -> u64 {
        match *self {
            FmtArg::UInt(v) => v,
            FmtArg::Int(v) => v as u64,
            FmtArg::Char(c) => c as u64,
            FmtArg::Ptr(p) => p,
            FmtArg::Float(f) => f as u64,
            _ => 0,
        }
    }

    fn as_f64(&self) -> f64 {
        match *self {
            FmtArg::Float(f) => f,
            FmtArg::Int(v) => v as f64,
            FmtArg::UInt(v) => v as f64,
            _ => 0.0,
        }
    }

    fn as_string(&self) -> String {
        match self {
            FmtArg::Str(s) => s.clone(),
            FmtArg::WideStr(w) => utf16_to_string(w),
            FmtArg::Char(c) => c.to_string(),
            _ => "(null)".to_string(),
        }
    }
}

/// Typed value parsed by `sscanf_s`.
#[derive(Debug, Clone, PartialEq)]
pub enum ScanValue {
    Int(i64),
    UInt(u64),
    Float(f64),
    Str(String),
    WideStr(Vec<u16>),
    Char(char),
    Ptr(u64),
}

/// Decomposed Windows path components from `_splitpath_s`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SplitPath {
    pub drive: String,
    pub dir: String,
    pub fname: String,
    pub ext: String,
}

/// Locale category matching MSVC `LC_*` constants.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(i32)]
pub enum LocaleCategory {
    LcAll = 0,
    LcCollate = 1,
    LcCtype = 2,
    LcMonetary = 3,
    LcNumeric = 4,
    LcTime = 5,
}

impl LocaleCategory {
    pub const ALL_SPECIFIC: [LocaleCategory; 5] = [
        LocaleCategory::LcCollate,
        LocaleCategory::LcCtype,
        LocaleCategory::LcMonetary,
        LocaleCategory::LcNumeric,
        LocaleCategory::LcTime,
    ];
}

/// Opaque handle returned by `_create_locale`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct LocaleId(pub u64);

/// Locale configuration record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocaleData {
    pub categories: BTreeMap<LocaleCategory, String>,
    pub codepage: u32,
    pub decimal_point: char,
    pub thousands_sep: String,
}

impl Default for LocaleData {
    fn default() -> Self {
        Self::c_locale()
    }
}

impl LocaleData {
    pub fn c_locale() -> Self {
        let mut categories = BTreeMap::new();
        for cat in LocaleCategory::ALL_SPECIFIC {
            categories.insert(cat, "C".to_string());
        }
        Self {
            categories,
            codepage: 1252,
            decimal_point: '.',
            thousands_sep: String::new(),
        }
    }

    pub fn format_summary(&self) -> String {
        let first = self
            .categories
            .values()
            .next()
            .cloned()
            .unwrap_or_else(|| "C".to_string());
        if self.categories.values().all(|v| v == &first) {
            first
        } else {
            let mut parts = Vec::new();
            for (cat, name) in &self.categories {
                let label = match cat {
                    LocaleCategory::LcCollate => "LC_COLLATE",
                    LocaleCategory::LcCtype => "LC_CTYPE",
                    LocaleCategory::LcMonetary => "LC_MONETARY",
                    LocaleCategory::LcNumeric => "LC_NUMERIC",
                    LocaleCategory::LcTime => "LC_TIME",
                    LocaleCategory::LcAll => "LC_ALL",
                };
                parts.push(format!("{label}={name}"));
            }
            parts.join(";")
        }
    }
}

/// SEH / C++ EH handler disposition (`EXCEPTION_DISPOSITION`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExceptionDisposition {
    ContinueExecution = 0,
    ContinueSearch = 1,
    NestedException = 2,
    CollidedUnwind = 3,
}

/// Entry in an x64 SEH scope table (`SCOPE_TABLE_AMD64`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeTableEntry {
    pub begin_addr: u64,
    pub end_addr: u64,
    pub handler_addr: u64,
    pub target_addr: u64,
    pub is_finally: bool,
    pub filter_accepts: bool,
}

/// Active exception handling frame registered on a thread's unwind stack.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EhFrame {
    pub frame_id: u64,
    pub establisher_sp: u64,
    pub scope_table: Vec<ScopeTableEntry>,
    /// C++ type names caught by this frame (empty or `"..."` matches all).
    pub catch_types: Vec<String>,
    pub catch_target_addr: u64,
    pub unwound: bool,
}

/// Record describing an active C++ exception thrown via `_CxxThrowException`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CxxExceptionRecord {
    pub exception_code: u32,
    pub type_name: String,
    pub message: String,
    pub throw_ip: u64,
    pub is_rethrown: bool,
}

/// Result of dispatching an SEH or C++ exception through the unwind stack.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnwindTrace {
    pub matched_frame_id: Option<u64>,
    pub target_addr: Option<u64>,
    pub finally_handlers_run: Vec<u64>,
    pub unwound_frames: Vec<u64>,
    pub disposition: ExceptionDisposition,
}

/// Threading return code matching `msvcp140.dll` `_Thrd_result`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum ThrdStatus {
    Success = 0,
    Nomem = 1,
    Timedout = 2,
    Busy = 3,
    Error = 4,
}

/// Mutex flags matching `msvcp140.dll` `_Mtx_type`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MtxType(pub u32);

impl MtxType {
    pub const PLAIN: Self = Self(0x01);
    pub const TRY: Self = Self(0x02);
    pub const TIMED: Self = Self(0x04);
    pub const RECURSIVE: Self = Self(0x100);

    pub fn is_recursive(self) -> bool {
        (self.0 & Self::RECURSIVE.0) != 0
    }
}

/// Opaque handle for `_Mtx_t`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MtxHandle(pub u64);

/// Opaque handle for `_Cnd_t`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct CndHandle(pub u64);

#[derive(Debug, Clone)]
struct MutexState {
    mtx_type: MtxType,
    owner: Option<u32>,
    lock_count: u32,
    waiters: VecDeque<u32>,
}

#[derive(Debug, Clone, Default)]
struct CondVarState {
    waiters: VecDeque<u32>,
    pending_signals: u32,
}

/// Per-thread CRT state (`_ptiddata`).
#[derive(Debug, Clone, Default)]
pub struct ThreadCrtState {
    pub errno: i32,
    pub doserrno: u32,
    pub thread_locale: Option<LocaleId>,
    pub eh_frames: Vec<EhFrame>,
    pub active_exception: Option<CxxExceptionRecord>,
}

/// Registered `atexit` / `_onexit` callback entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AtExitEntry {
    pub id: u64,
    pub name: String,
    pub callback_addr: u64,
}

/// Unified safe Rust runtime for `msvcrt.dll`, `vcruntime140.dll`, and
/// `msvcp140.dll`.
#[derive(Debug, Default)]
pub struct MsvcrtRuntime {
    threads: BTreeMap<u32, ThreadCrtState>,
    global_locale: LocaleData,
    locales: BTreeMap<LocaleId, LocaleData>,
    next_locale_id: u64,
    atexit_stack: Vec<AtExitEntry>,
    next_atexit_id: u64,
    mutexes: BTreeMap<MtxHandle, MutexState>,
    next_mtx_id: u64,
    condvars: BTreeMap<CndHandle, CondVarState>,
    next_cnd_id: u64,
}

impl MsvcrtRuntime {
    pub fn new() -> Self {
        Self {
            threads: BTreeMap::new(),
            global_locale: LocaleData::c_locale(),
            locales: BTreeMap::new(),
            next_locale_id: 1,
            atexit_stack: Vec::new(),
            next_atexit_id: 1,
            mutexes: BTreeMap::new(),
            next_mtx_id: 1,
            condvars: BTreeMap::new(),
            next_cnd_id: 1,
        }
    }

    fn thread_mut(&mut self, tid: u32) -> &mut ThreadCrtState {
        self.threads.entry(tid).or_default()
    }

    /// Reads per-thread `errno` (`_errno()`).
    pub fn get_errno(&self, tid: u32) -> i32 {
        self.threads.get(&tid).map(|t| t.errno).unwrap_or(0)
    }

    /// Sets per-thread `errno` (`_set_errno`).
    pub fn set_errno(&mut self, tid: u32, err: i32) {
        self.thread_mut(tid).errno = err;
    }

    /// Reads per-thread `_doserrno` (`__doserrno()`).
    pub fn get_doserrno(&self, tid: u32) -> u32 {
        self.threads.get(&tid).map(|t| t.doserrno).unwrap_or(0)
    }

    /// Sets per-thread `_doserrno` (`_set_doserrno`).
    pub fn set_doserrno(&mut self, tid: u32, err: u32) {
        self.thread_mut(tid).doserrno = err;
    }

    // -----------------------------------------------------------------------
    // Formatted I/O: _vsnprintf_s, swprintf_s, sscanf_s
    // -----------------------------------------------------------------------

    /// Secure formatted narrow string output (`_vsnprintf_s`).
    ///
    /// `buf_size` includes the trailing NUL terminator. `count_limit` is the
    /// maximum characters to write (or `_TRUNCATE` to silently truncate up to
    /// `buf_size - 1`).
    pub fn vsnprintf_s(
        &mut self,
        tid: u32,
        buf_size: usize,
        count_limit: usize,
        format: &str,
        args: &[FmtArg],
    ) -> Result<(String, usize), i32> {
        if buf_size == 0 {
            self.set_errno(tid, EINVAL);
            return Err(EINVAL);
        }
        let formatted = format_printf(format, args)?;
        let max_chars = if count_limit == _TRUNCATE {
            buf_size - 1
        } else {
            count_limit.min(buf_size - 1)
        };
        if formatted.len() <= max_chars {
            let len = formatted.len();
            Ok((formatted, len))
        } else if count_limit == _TRUNCATE {
            let truncated = truncate_utf8_bytes(&formatted, max_chars);
            self.set_errno(tid, STRUNCATE);
            Ok((truncated, buf_size - 1))
        } else {
            self.set_errno(tid, ERANGE);
            Err(ERANGE)
        }
    }

    /// Secure formatted UTF-16 wide string output (`swprintf_s`).
    ///
    /// Returns the NUL-terminated UTF-16 code unit buffer and the number of
    /// UTF-16 code units written (excluding the NUL terminator).
    pub fn swprintf_s(
        &mut self,
        tid: u32,
        buf_len: usize,
        format: &str,
        args: &[FmtArg],
    ) -> Result<(Vec<u16>, usize), i32> {
        if buf_len == 0 {
            self.set_errno(tid, EINVAL);
            return Err(EINVAL);
        }
        let formatted = format_printf(format, args)?;
        let mut units: Vec<u16> = formatted.encode_utf16().collect();
        if units.len() >= buf_len {
            self.set_errno(tid, ERANGE);
            return Err(ERANGE);
        }
        let written = units.len();
        units.push(0);
        Ok((units, written))
    }

    /// Secure formatted string scanning (`sscanf_s`).
    ///
    /// `max_str_lens` provides the destination buffer length (including NUL for
    /// `%s`/`%ls`, or exact char count for `%c`) for each string/char specifier
    /// in order; if omitted, an unbounded length is assumed.
    pub fn sscanf_s(
        &mut self,
        tid: u32,
        input: &str,
        format: &str,
        max_str_lens: &[usize],
    ) -> Result<Vec<ScanValue>, i32> {
        match scan_printf(input, format, max_str_lens) {
            Ok(vals) => Ok(vals),
            Err(err) => {
                self.set_errno(tid, err);
                Err(err)
            }
        }
    }

    // -----------------------------------------------------------------------
    // Locale management: setlocale, _create_locale, _free_locale
    // -----------------------------------------------------------------------

    /// Queries or sets the C runtime locale (`setlocale`).
    pub fn setlocale(
        &mut self,
        tid: u32,
        category: LocaleCategory,
        locale: Option<&str>,
    ) -> Option<String> {
        let Some(spec) = locale else {
            return Some(self.query_locale(tid, category));
        };
        let normalized = normalize_locale_name(spec)?;
        let (codepage, decimal_point, thousands_sep) = locale_traits(&normalized);
        match category {
            LocaleCategory::LcAll => {
                for cat in LocaleCategory::ALL_SPECIFIC {
                    self.global_locale
                        .categories
                        .insert(cat, normalized.clone());
                }
                self.global_locale.codepage = codepage;
                self.global_locale.decimal_point = decimal_point;
                self.global_locale.thousands_sep = thousands_sep;
            }
            specific => {
                self.global_locale
                    .categories
                    .insert(specific, normalized.clone());
                if specific == LocaleCategory::LcNumeric {
                    self.global_locale.decimal_point = decimal_point;
                    self.global_locale.thousands_sep = thousands_sep;
                }
                if specific == LocaleCategory::LcCtype {
                    self.global_locale.codepage = codepage;
                }
            }
        }
        Some(self.query_locale(tid, category))
    }

    fn query_locale(&self, tid: u32, category: LocaleCategory) -> String {
        let loc = self
            .threads
            .get(&tid)
            .and_then(|t| t.thread_locale)
            .and_then(|id| self.locales.get(&id))
            .unwrap_or(&self.global_locale);
        match category {
            LocaleCategory::LcAll => loc.format_summary(),
            specific => loc
                .categories
                .get(&specific)
                .cloned()
                .unwrap_or_else(|| "C".to_string()),
        }
    }

    /// Creates a detached locale object (`_create_locale`).
    pub fn create_locale(&mut self, category: LocaleCategory, locale: &str) -> Option<LocaleId> {
        let normalized = normalize_locale_name(locale)?;
        let (codepage, decimal_point, thousands_sep) = locale_traits(&normalized);
        let mut data = LocaleData::c_locale();
        match category {
            LocaleCategory::LcAll => {
                for cat in LocaleCategory::ALL_SPECIFIC {
                    data.categories.insert(cat, normalized.clone());
                }
            }
            specific => {
                data.categories.insert(specific, normalized);
            }
        }
        data.codepage = codepage;
        data.decimal_point = decimal_point;
        data.thousands_sep = thousands_sep;
        let id = LocaleId(self.next_locale_id);
        self.next_locale_id += 1;
        self.locales.insert(id, data);
        Some(id)
    }

    /// Binds a locale created by `_create_locale` to a thread.
    pub fn set_thread_locale(&mut self, tid: u32, locale_id: Option<LocaleId>) -> bool {
        if let Some(id) = locale_id
            && !self.locales.contains_key(&id)
        {
            return false;
        }
        self.thread_mut(tid).thread_locale = locale_id;
        true
    }

    /// Frees a locale created by `_create_locale` (`_free_locale`).
    pub fn free_locale(&mut self, id: LocaleId) -> bool {
        self.locales.remove(&id).is_some()
    }

    /// Inspects a created locale object.
    pub fn get_locale(&self, id: LocaleId) -> Option<&LocaleData> {
        self.locales.get(&id)
    }

    // -----------------------------------------------------------------------
    // atexit / _onexit LIFO registry
    // -----------------------------------------------------------------------

    /// Registers an exit handler (`atexit`). Returns 0 on success.
    pub fn atexit(&mut self, name: impl Into<String>, callback_addr: u64) -> i32 {
        let id = self.next_atexit_id;
        self.next_atexit_id += 1;
        self.atexit_stack.push(AtExitEntry {
            id,
            name: name.into(),
            callback_addr,
        });
        0
    }

    /// Registers an exit handler (`_onexit`). Returns the callback address on success.
    pub fn onexit(&mut self, name: impl Into<String>, callback_addr: u64) -> u64 {
        let _ = self.atexit(name, callback_addr);
        callback_addr
    }

    /// Drains and executes all registered `atexit`/`_onexit` handlers in strict
    /// LIFO order, passing each entry to `invoker`. Handlers registered during
    /// execution are also drained in LIFO order.
    pub fn run_atexit<F>(&mut self, mut invoker: F) -> Vec<AtExitEntry>
    where
        F: FnMut(&AtExitEntry, &mut Self),
    {
        let mut executed = Vec::new();
        while let Some(entry) = self.atexit_stack.pop() {
            invoker(&entry, self);
            executed.push(entry);
        }
        executed
    }

    /// Returns the number of currently queued `atexit` handlers.
    pub fn atexit_count(&self) -> usize {
        self.atexit_stack.len()
    }

    // -----------------------------------------------------------------------
    // SEH / C++ EH frame unwind tracker (vcruntime140.dll)
    // -----------------------------------------------------------------------

    /// Pushes an exception handling frame onto a thread's unwind stack.
    pub fn push_eh_frame(&mut self, tid: u32, frame: EhFrame) {
        self.thread_mut(tid).eh_frames.push(frame);
    }

    /// Pops the topmost exception handling frame on normal scope exit.
    pub fn pop_eh_frame(&mut self, tid: u32) -> Option<EhFrame> {
        self.thread_mut(tid).eh_frames.pop()
    }

    /// Structured Exception Handling dispatcher (`__C_specific_handler`).
    ///
    /// Walks frames from innermost to outermost looking for a scope table entry
    /// covering `faulting_ip` whose filter accepts the exception, executing any
    /// intervening `__finally` termination handlers along the unwind path.
    pub fn c_specific_handler(
        &mut self,
        tid: u32,
        _exception_code: u32,
        faulting_ip: u64,
    ) -> UnwindTrace {
        let thread = self.thread_mut(tid);
        let mut finally_handlers_run = Vec::new();
        let mut unwound_frames = Vec::new();

        for idx in (0..thread.eh_frames.len()).rev() {
            let frame = &mut thread.eh_frames[idx];
            for entry in &frame.scope_table {
                let in_scope = faulting_ip >= entry.begin_addr && faulting_ip < entry.end_addr;
                if !in_scope {
                    continue;
                }
                if entry.is_finally {
                    finally_handlers_run.push(entry.handler_addr);
                } else if entry.filter_accepts {
                    let matched_id = frame.frame_id;
                    let target = entry.target_addr;
                    return UnwindTrace {
                        matched_frame_id: Some(matched_id),
                        target_addr: Some(target),
                        finally_handlers_run,
                        unwound_frames,
                        disposition: ExceptionDisposition::ContinueExecution,
                    };
                }
            }
            frame.unwound = true;
            unwound_frames.push(frame.frame_id);
        }

        UnwindTrace {
            matched_frame_id: None,
            target_addr: None,
            finally_handlers_run,
            unwound_frames,
            disposition: ExceptionDisposition::ContinueSearch,
        }
    }

    /// C++ exception throw and stack unwind (`_CxxThrowException`).
    ///
    /// Matches against `catch_types` (exact type name or `"..."` catch-all),
    /// runs any `__finally` / destructor scope entries on unwound frames, and
    /// records the active exception for `std::current_exception` / `throw;`.
    pub fn cxx_throw_exception(
        &mut self,
        tid: u32,
        type_name: impl Into<String>,
        message: impl Into<String>,
        throw_ip: u64,
    ) -> UnwindTrace {
        let type_name = type_name.into();
        let record = CxxExceptionRecord {
            exception_code: EXCEPTION_CPP_EH,
            type_name: type_name.clone(),
            message: message.into(),
            throw_ip,
            is_rethrown: false,
        };
        let thread = self.thread_mut(tid);
        thread.active_exception = Some(record);

        let mut finally_handlers_run = Vec::new();
        let mut unwound_frames = Vec::new();

        for idx in (0..thread.eh_frames.len()).rev() {
            let frame = &mut thread.eh_frames[idx];
            let catches = frame
                .catch_types
                .iter()
                .any(|t| t == &type_name || t == "...");
            if catches {
                let matched_id = frame.frame_id;
                let target = frame.catch_target_addr;
                return UnwindTrace {
                    matched_frame_id: Some(matched_id),
                    target_addr: Some(target),
                    finally_handlers_run,
                    unwound_frames,
                    disposition: ExceptionDisposition::ContinueExecution,
                };
            }
            for entry in &frame.scope_table {
                if entry.is_finally {
                    finally_handlers_run.push(entry.handler_addr);
                }
            }
            frame.unwound = true;
            unwound_frames.push(frame.frame_id);
        }

        UnwindTrace {
            matched_frame_id: None,
            target_addr: None,
            finally_handlers_run,
            unwound_frames,
            disposition: ExceptionDisposition::ContinueSearch,
        }
    }

    /// Returns the active C++ exception on thread `tid`, if any.
    pub fn active_cxx_exception(&self, tid: u32) -> Option<&CxxExceptionRecord> {
        self.threads
            .get(&tid)
            .and_then(|t| t.active_exception.as_ref())
    }

    // -----------------------------------------------------------------------
    // msvcp140.dll std::mutex / std::condition_variable (_Mtx_*, _Cnd_*)
    // -----------------------------------------------------------------------

    /// Initializes a mutex (`_Mtx_init`).
    pub fn mtx_init(&mut self, mtx_type: MtxType) -> MtxHandle {
        let handle = MtxHandle(self.next_mtx_id);
        self.next_mtx_id += 1;
        self.mutexes.insert(
            handle,
            MutexState {
                mtx_type,
                owner: None,
                lock_count: 0,
                waiters: VecDeque::new(),
            },
        );
        handle
    }

    /// Destroys a mutex (`_Mtx_destroy`).
    pub fn mtx_destroy(&mut self, handle: MtxHandle) -> ThrdStatus {
        if self.mutexes.remove(&handle).is_some() {
            ThrdStatus::Success
        } else {
            ThrdStatus::Error
        }
    }

    /// Acquires a mutex (`_Mtx_lock`).
    pub fn mtx_lock(&mut self, handle: MtxHandle, tid: u32) -> ThrdStatus {
        let Some(mtx) = self.mutexes.get_mut(&handle) else {
            return ThrdStatus::Error;
        };
        match mtx.owner {
            None => {
                mtx.owner = Some(tid);
                mtx.lock_count = 1;
                ThrdStatus::Success
            }
            Some(owner) if owner == tid => {
                if mtx.mtx_type.is_recursive() {
                    mtx.lock_count += 1;
                    ThrdStatus::Success
                } else {
                    ThrdStatus::Error
                }
            }
            Some(_) => {
                if !mtx.waiters.contains(&tid) {
                    mtx.waiters.push_back(tid);
                }
                ThrdStatus::Busy
            }
        }
    }

    /// Non-blocking mutex acquisition (`_Mtx_trylock`).
    pub fn mtx_trylock(&mut self, handle: MtxHandle, tid: u32) -> ThrdStatus {
        let Some(mtx) = self.mutexes.get_mut(&handle) else {
            return ThrdStatus::Error;
        };
        match mtx.owner {
            None => {
                mtx.owner = Some(tid);
                mtx.lock_count = 1;
                ThrdStatus::Success
            }
            Some(owner) if owner == tid && mtx.mtx_type.is_recursive() => {
                mtx.lock_count += 1;
                ThrdStatus::Success
            }
            Some(_) => ThrdStatus::Busy,
        }
    }

    /// Releases a mutex (`_Mtx_unlock`), handing ownership to the next waiter if
    /// one is queued.
    pub fn mtx_unlock(&mut self, handle: MtxHandle, tid: u32) -> ThrdStatus {
        let Some(mtx) = self.mutexes.get_mut(&handle) else {
            return ThrdStatus::Error;
        };
        if mtx.owner != Some(tid) || mtx.lock_count == 0 {
            return ThrdStatus::Error;
        }
        mtx.lock_count -= 1;
        if mtx.lock_count == 0 {
            if let Some(next_tid) = mtx.waiters.pop_front() {
                mtx.owner = Some(next_tid);
                mtx.lock_count = 1;
            } else {
                mtx.owner = None;
            }
        }
        ThrdStatus::Success
    }

    /// Returns the current owner thread ID of a mutex, if locked.
    pub fn mtx_owner(&self, handle: MtxHandle) -> Option<u32> {
        self.mutexes.get(&handle).and_then(|m| m.owner)
    }

    /// Initializes a condition variable (`_Cnd_init`).
    pub fn cnd_init(&mut self) -> CndHandle {
        let handle = CndHandle(self.next_cnd_id);
        self.next_cnd_id += 1;
        self.condvars.insert(handle, CondVarState::default());
        handle
    }

    /// Destroys a condition variable (`_Cnd_destroy`).
    pub fn cnd_destroy(&mut self, handle: CndHandle) -> ThrdStatus {
        if self.condvars.remove(&handle).is_some() {
            ThrdStatus::Success
        } else {
            ThrdStatus::Error
        }
    }

    /// Atomically releases `mtx` and parks `tid` on `cnd` (`_Cnd_wait`).
    ///
    /// If a signal was already queued before wait, consumes it and reacquires
    /// the mutex immediately.
    pub fn cnd_wait(&mut self, cnd: CndHandle, mtx: MtxHandle, tid: u32) -> ThrdStatus {
        if !self.condvars.contains_key(&cnd) {
            return ThrdStatus::Error;
        }
        if self.mtx_unlock(mtx, tid) != ThrdStatus::Success {
            return ThrdStatus::Error;
        }
        let Some(cv) = self.condvars.get_mut(&cnd) else {
            return ThrdStatus::Error;
        };
        if cv.pending_signals > 0 {
            cv.pending_signals -= 1;
            return self.mtx_lock(mtx, tid);
        }
        cv.waiters.push_back(tid);
        ThrdStatus::Success
    }

    /// Wakes a single thread waiting on `cnd` (`_Cnd_signal`).
    pub fn cnd_signal(&mut self, cnd: CndHandle) -> (ThrdStatus, Option<u32>) {
        let Some(cv) = self.condvars.get_mut(&cnd) else {
            return (ThrdStatus::Error, None);
        };
        if let Some(woken) = cv.waiters.pop_front() {
            (ThrdStatus::Success, Some(woken))
        } else {
            cv.pending_signals += 1;
            (ThrdStatus::Success, None)
        }
    }

    /// Wakes all threads waiting on `cnd` (`_Cnd_broadcast`).
    pub fn cnd_broadcast(&mut self, cnd: CndHandle) -> (ThrdStatus, Vec<u32>) {
        let Some(cv) = self.condvars.get_mut(&cnd) else {
            return (ThrdStatus::Error, Vec::new());
        };
        let woken: Vec<u32> = cv.waiters.drain(..).collect();
        (ThrdStatus::Success, woken)
    }
}

// ---------------------------------------------------------------------------
// Standalone CRT functions: strtol, wcstol, strtod, _i64tow_s, qsort_s,
// bsearch_s, _splitpath_s, _makepath_s
// ---------------------------------------------------------------------------

/// Parses a signed integer from a narrow string (`strtol`), returning
/// `(value, bytes_consumed, errno)`.
pub fn strtol(input: &str, base: i32) -> (i64, usize, i32) {
    if base != 0 && !(2..=36).contains(&base) {
        return (0, 0, EINVAL);
    }
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return (0, 0, 0);
    }
    let mut neg = false;
    if bytes[i] == b'-' {
        neg = true;
        i += 1;
    } else if bytes[i] == b'+' {
        i += 1;
    }

    let radix: u32 = if base == 0 {
        if i + 1 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
        {
            i += 2;
            16
        } else if i < bytes.len() && bytes[i] == b'0' {
            8
        } else {
            10
        }
    } else {
        if base == 16
            && i + 1 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
        {
            i += 2;
        }
        base as u32
    };

    let start_digits = i;
    let mut acc: u64 = 0;
    let mut overflow = false;
    let limit = if neg {
        (i64::MAX as u64) + 1
    } else {
        i64::MAX as u64
    };

    while i < bytes.len() {
        let Some(digit) = (bytes[i] as char).to_digit(radix) else {
            break;
        };
        if !overflow {
            if let Some(next) = acc
                .checked_mul(radix as u64)
                .and_then(|v| v.checked_add(digit as u64))
            {
                if next > limit {
                    overflow = true;
                } else {
                    acc = next;
                }
            } else {
                overflow = true;
            }
        }
        i += 1;
    }

    if i == start_digits {
        return (0, 0, 0);
    }
    if overflow {
        let clamped = if neg { i64::MIN } else { i64::MAX };
        return (clamped, i, ERANGE);
    }
    let val = if neg {
        if acc == (i64::MAX as u64) + 1 {
            i64::MIN
        } else {
            -(acc as i64)
        }
    } else {
        acc as i64
    };
    (val, i, 0)
}

/// Parses a signed integer from a UTF-16 wide string (`wcstol`).
pub fn wcstol(input: &[u16], base: i32) -> (i64, usize, i32) {
    let narrow = utf16_to_string(input);
    strtol(&narrow, base)
}

/// Parses a double-precision floating-point number (`strtod`), returning
/// `(value, bytes_consumed, errno)`.
pub fn strtod(input: &str) -> (f64, usize, i32) {
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let start_token = i;
    if i >= bytes.len() {
        return (0.0, 0, 0);
    }
    if bytes[i] == b'+' || bytes[i] == b'-' {
        i += 1;
    }
    let rest_lower = input[i..].to_ascii_lowercase();
    if rest_lower.starts_with("infinity") {
        let sign = if bytes[start_token] == b'-' { -1.0 } else { 1.0 };
        return (sign * f64::INFINITY, i + 8, 0);
    }
    if rest_lower.starts_with("inf") {
        let sign = if bytes[start_token] == b'-' { -1.0 } else { 1.0 };
        return (sign * f64::INFINITY, i + 3, 0);
    }
    if rest_lower.starts_with("nan") {
        return (f64::NAN, i + 3, 0);
    }

    let mut has_digits = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        has_digits = true;
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            has_digits = true;
            i += 1;
        }
    }
    if !has_digits {
        return (0.0, 0, 0);
    }
    let before_exp = i;
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_digits_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_digits_start {
            i = before_exp;
        }
    }

    let token = &input[start_token..i];
    match token.parse::<f64>() {
        Ok(v) if v.is_infinite() => (v, i, ERANGE),
        Ok(v) => (v, i, 0),
        Err(_) => (0.0, 0, EINVAL),
    }
}

/// Converts a 64-bit integer to a NUL-terminated UTF-16 string (`_i64tow_s`).
pub fn i64tow_s(value: i64, buf_len: usize, radix: u32) -> Result<Vec<u16>, i32> {
    if !(2..=36).contains(&radix) || buf_len == 0 {
        return Err(EINVAL);
    }
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = String::new();
    let (neg, mut mag) = if radix == 10 && value < 0 {
        (true, value.unsigned_abs())
    } else {
        (false, value as u64)
    };
    if mag == 0 {
        out.push('0');
    } else {
        let mut rev = Vec::new();
        while mag > 0 {
            let rem = (mag % (radix as u64)) as usize;
            rev.push(digits[rem] as char);
            mag /= radix as u64;
        }
        if neg {
            rev.push('-');
        }
        rev.reverse();
        for ch in rev {
            out.push(ch);
        }
    }
    let mut units: Vec<u16> = out.encode_utf16().collect();
    if units.len() + 1 > buf_len {
        return Err(ERANGE);
    }
    units.push(0);
    Ok(units)
}

/// Context-passing sort (`qsort_s`).
pub fn qsort_s<T, C, F>(slice: &mut [T], context: &mut C, mut compare: F)
where
    F: FnMut(&mut C, &T, &T) -> i32,
{
    slice.sort_by(|a, b| match compare(context, a, b) {
        n if n < 0 => Ordering::Less,
        n if n > 0 => Ordering::Greater,
        _ => Ordering::Equal,
    });
}

/// Context-passing binary search (`bsearch_s`), returning the matched index.
pub fn bsearch_s<T, K, C, F>(slice: &[T], key: &K, context: &mut C, mut compare: F) -> Option<usize>
where
    F: FnMut(&mut C, &K, &T) -> i32,
{
    slice
        .binary_search_by(|elem| match compare(context, key, elem) {
            n if n < 0 => Ordering::Greater,
            n if n > 0 => Ordering::Less,
            _ => Ordering::Equal,
        })
        .ok()
}

/// Splits a Windows path into drive, directory, file name, and extension
/// (`_splitpath_s`).
pub fn splitpath_s(
    path: &str,
    drive_max: usize,
    dir_max: usize,
    fname_max: usize,
    ext_max: usize,
) -> Result<SplitPath, i32> {
    let bytes = path.as_bytes();
    let (drive, rest) = if bytes.len() >= 2 && bytes[1] == b':' {
        (&path[..2], &path[2..])
    } else {
        ("", path)
    };

    let last_sep = rest.rfind(['\\', '/']);
    let (dir, filename) = match last_sep {
        Some(idx) => (&rest[..=idx], &rest[idx + 1..]),
        None => ("", rest),
    };

    let (fname, ext) = match filename.rfind('.') {
        Some(dot) => (&filename[..dot], &filename[dot..]),
        None => (filename, ""),
    };

    if (drive_max > 0 && drive.len() + 1 > drive_max)
        || (dir_max > 0 && dir.len() + 1 > dir_max)
        || (fname_max > 0 && fname.len() + 1 > fname_max)
        || (ext_max > 0 && ext.len() + 1 > ext_max)
    {
        return Err(ERANGE);
    }

    Ok(SplitPath {
        drive: drive.to_string(),
        dir: dir.to_string(),
        fname: fname.to_string(),
        ext: ext.to_string(),
    })
}

/// Composes a Windows path from drive, directory, file name, and extension
/// (`_makepath_s`).
pub fn makepath_s(
    buf_len: usize,
    drive: &str,
    dir: &str,
    fname: &str,
    ext: &str,
) -> Result<String, i32> {
    if buf_len == 0 {
        return Err(EINVAL);
    }
    let mut result = String::new();
    if !drive.is_empty() {
        result.push_str(drive);
        if !drive.ends_with(':') {
            result.push(':');
        }
    }
    if !dir.is_empty() {
        result.push_str(dir);
        if !dir.ends_with('\\') && !dir.ends_with('/') {
            result.push('\\');
        }
    }
    result.push_str(fname);
    if !ext.is_empty() {
        if !ext.starts_with('.') {
            result.push('.');
        }
        result.push_str(ext);
    }
    if result.len() + 1 > buf_len {
        return Err(ERANGE);
    }
    Ok(result)
}

// ---------------------------------------------------------------------------
// Internal helpers: printf formatter, scanf parser, locale normalization
// ---------------------------------------------------------------------------

pub fn utf16_to_string(units: &[u16]) -> String {
    let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end])
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

fn normalize_locale_name(spec: &str) -> Option<String> {
    match spec {
        "C" | "POSIX" => Some("C".to_string()),
        "" | "en-US" | "en_US" | "English_United States.1252" => {
            Some("English_United States.1252".to_string())
        }
        ".UTF8" | ".UTF-8" | ".65001" | "en_US.UTF-8" | "en-US.UTF-8" => {
            Some("English_United States.utf8".to_string())
        }
        "de-DE" | "de_DE" | "German_Germany.1252" => Some("German_Germany.1252".to_string()),
        "fr-FR" | "fr_FR" | "French_France.1252" => Some("French_France.1252".to_string()),
        "ja-JP" | "ja_JP" | "Japanese_Japan.932" => Some("Japanese_Japan.932".to_string()),
        _ => None,
    }
}

fn locale_traits(normalized: &str) -> (u32, char, String) {
    if normalized == "C" {
        (1252, '.', String::new())
    } else if normalized.ends_with(".utf8") {
        (65001, '.', ",".to_string())
    } else if normalized.starts_with("German_") {
        (1252, ',', ".".to_string())
    } else if normalized.starts_with("French_") {
        (1252, ',', " ".to_string())
    } else if normalized.starts_with("Japanese_") {
        (932, '.', ",".to_string())
    } else {
        (1252, '.', ",".to_string())
    }
}

#[derive(Default)]
struct PrintfSpec {
    left_align: bool,
    force_sign: bool,
    space_sign: bool,
    alt_form: bool,
    zero_pad: bool,
    width: Option<usize>,
    precision: Option<usize>,
}

fn format_printf(format: &str, args: &[FmtArg]) -> Result<String, i32> {
    let bytes = format.as_bytes();
    let mut out = String::with_capacity(format.len());
    let mut i = 0;
    let mut arg_idx = 0;

    while i < bytes.len() {
        if bytes[i] != b'%' {
            let ch = format[i..].chars().next().ok_or(EINVAL)?;
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        i += 1;
        if i >= bytes.len() {
            return Err(EINVAL);
        }
        if bytes[i] == b'%' {
            out.push('%');
            i += 1;
            continue;
        }

        let mut spec = PrintfSpec::default();
        // Parse flags.
        while i < bytes.len() {
            match bytes[i] {
                b'-' => spec.left_align = true,
                b'+' => spec.force_sign = true,
                b' ' => spec.space_sign = true,
                b'#' => spec.alt_form = true,
                b'0' => spec.zero_pad = true,
                _ => break,
            }
            i += 1;
        }

        // Parse width.
        if i < bytes.len() && bytes[i] == b'*' {
            i += 1;
            let w = args.get(arg_idx).map(FmtArg::as_i64).unwrap_or(0);
            arg_idx += 1;
            if w < 0 {
                spec.left_align = true;
                spec.width = Some(w.unsigned_abs() as usize);
            } else {
                spec.width = Some(w as usize);
            }
        } else {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i > start {
                spec.width = format[start..i].parse::<usize>().ok();
            }
        }

        // Parse precision.
        if i < bytes.len() && bytes[i] == b'.' {
            i += 1;
            if i < bytes.len() && bytes[i] == b'*' {
                i += 1;
                let p = args.get(arg_idx).map(FmtArg::as_i64).unwrap_or(0);
                arg_idx += 1;
                if p >= 0 {
                    spec.precision = Some(p as usize);
                }
            } else {
                let start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i > start {
                    spec.precision = format[start..i].parse::<usize>().ok();
                } else {
                    spec.precision = Some(0);
                }
            }
        }

        // Parse length modifier (h, hh, l, ll, I64, I32, z, t, w).
        if i < bytes.len() {
            if bytes[i] == b'l' {
                i += 1;
                if i < bytes.len() && bytes[i] == b'l' {
                    i += 1;
                }
            } else if bytes[i] == b'h' {
                i += 1;
                if i < bytes.len() && bytes[i] == b'h' {
                    i += 1;
                }
            } else if bytes[i] == b'I' {
                i += 1;
                if format[i..].starts_with("64") || format[i..].starts_with("32") {
                    i += 2;
                }
            } else if matches!(bytes[i], b'z' | b't' | b'w' | b'j') {
                i += 1;
            }
        }

        if i >= bytes.len() {
            return Err(EINVAL);
        }
        let conv = bytes[i] as char;
        i += 1;
        let arg = args.get(arg_idx);
        arg_idx += 1;

        let formatted_piece = match conv {
            'd' | 'i' => {
                let val = arg.map(FmtArg::as_i64).unwrap_or(0);
                let sign = if val < 0 {
                    "-"
                } else if spec.force_sign {
                    "+"
                } else if spec.space_sign {
                    " "
                } else {
                    ""
                };
                let digits = val.unsigned_abs().to_string();
                apply_numeric_padding(sign, &digits, &spec)
            }
            'u' => {
                let val = arg.map(FmtArg::as_u64).unwrap_or(0);
                apply_numeric_padding("", &val.to_string(), &spec)
            }
            'x' => {
                let val = arg.map(FmtArg::as_u64).unwrap_or(0);
                let prefix = if spec.alt_form && val != 0 { "0x" } else { "" };
                apply_numeric_padding(prefix, &format!("{val:x}"), &spec)
            }
            'X' => {
                let val = arg.map(FmtArg::as_u64).unwrap_or(0);
                let prefix = if spec.alt_form && val != 0 { "0X" } else { "" };
                apply_numeric_padding(prefix, &format!("{val:X}"), &spec)
            }
            'o' => {
                let val = arg.map(FmtArg::as_u64).unwrap_or(0);
                let prefix = if spec.alt_form && val != 0 { "0" } else { "" };
                apply_numeric_padding(prefix, &format!("{val:o}"), &spec)
            }
            'p' => {
                let val = arg.map(FmtArg::as_u64).unwrap_or(0);
                let hex = if val <= u32::MAX as u64 {
                    format!("{val:08X}")
                } else {
                    format!("{val:016X}")
                };
                apply_string_padding(&hex, &spec)
            }
            'c' | 'C' => {
                let ch = match arg {
                    Some(FmtArg::Char(c)) => *c,
                    Some(FmtArg::Int(v)) => char::from_u32(*v as u32).unwrap_or('\0'),
                    Some(FmtArg::UInt(v)) => char::from_u32(*v as u32).unwrap_or('\0'),
                    _ => '\0',
                };
                apply_string_padding(&ch.to_string(), &spec)
            }
            's' | 'S' => {
                let mut s = arg.map(FmtArg::as_string).unwrap_or_else(|| "(null)".to_string());
                if let Some(prec) = spec.precision {
                    s = s.chars().take(prec).collect();
                }
                apply_string_padding(&s, &spec)
            }
            'f' | 'F' | 'e' | 'E' | 'g' | 'G' => {
                let val = arg.map(FmtArg::as_f64).unwrap_or(0.0);
                let prec = spec.precision.unwrap_or(6);
                let sign = if val.is_sign_negative() && !val.is_nan() {
                    "-"
                } else if spec.force_sign {
                    "+"
                } else if spec.space_sign {
                    " "
                } else {
                    ""
                };
                let abs = val.abs();
                let body = match conv {
                    'f' | 'F' => format!("{abs:.prec$}"),
                    'e' => format!("{abs:.prec$e}"),
                    'E' => format!("{abs:.prec$E}"),
                    'g' | 'G' => {
                        let s = format!("{abs:.prec$}");
                        if s.contains('.') {
                            s.trim_end_matches('0').trim_end_matches('.').to_string()
                        } else {
                            s
                        }
                    }
                    _ => unreachable!(),
                };
                apply_float_padding(sign, &body, &spec)
            }
            _ => return Err(EINVAL),
        };
        out.push_str(&formatted_piece);
    }

    Ok(out)
}

fn apply_numeric_padding(prefix: &str, digits: &str, spec: &PrintfSpec) -> String {
    let mut num = digits.to_string();
    if let Some(prec) = spec.precision {
        if prec == 0 && num == "0" {
            num.clear();
        } else if num.len() < prec {
            num = format!("{}{}", "0".repeat(prec - num.len()), num);
        }
    }
    let total_len = prefix.len() + num.len();
    let Some(width) = spec.width else {
        return format!("{prefix}{num}");
    };
    if total_len >= width {
        return format!("{prefix}{num}");
    }
    let pad = width - total_len;
    if spec.left_align {
        format!("{prefix}{num}{}", " ".repeat(pad))
    } else if spec.zero_pad && spec.precision.is_none() {
        format!("{prefix}{}{num}", "0".repeat(pad))
    } else {
        format!("{}{prefix}{num}", " ".repeat(pad))
    }
}

fn apply_float_padding(sign: &str, body: &str, spec: &PrintfSpec) -> String {
    let total_len = sign.len() + body.len();
    let Some(width) = spec.width else {
        return format!("{sign}{body}");
    };
    if total_len >= width {
        return format!("{sign}{body}");
    }
    let pad = width - total_len;
    if spec.left_align {
        format!("{sign}{body}{}", " ".repeat(pad))
    } else if spec.zero_pad {
        format!("{sign}{}{body}", "0".repeat(pad))
    } else {
        format!("{}{sign}{body}", " ".repeat(pad))
    }
}

fn apply_string_padding(s: &str, spec: &PrintfSpec) -> String {
    let char_len = s.chars().count();
    let Some(width) = spec.width else {
        return s.to_string();
    };
    if char_len >= width {
        return s.to_string();
    }
    let pad = " ".repeat(width - char_len);
    if spec.left_align {
        format!("{s}{pad}")
    } else {
        format!("{pad}{s}")
    }
}

fn scan_printf(input: &str, format: &str, max_str_lens: &[usize]) -> Result<Vec<ScanValue>, i32> {
    let fbytes = format.as_bytes();
    let ibytes = input.as_bytes();
    let mut fi = 0;
    let mut ii = 0;
    let mut str_limit_idx = 0;
    let mut values = Vec::new();

    while fi < fbytes.len() {
        if fbytes[fi].is_ascii_whitespace() {
            while fi < fbytes.len() && fbytes[fi].is_ascii_whitespace() {
                fi += 1;
            }
            while ii < ibytes.len() && ibytes[ii].is_ascii_whitespace() {
                ii += 1;
            }
            continue;
        }
        if fbytes[fi] != b'%' {
            if ii >= ibytes.len() || ibytes[ii] != fbytes[fi] {
                break;
            }
            fi += 1;
            ii += 1;
            continue;
        }
        fi += 1;
        if fi >= fbytes.len() {
            return Err(EINVAL);
        }
        if fbytes[fi] == b'%' {
            if ii >= ibytes.len() || ibytes[ii] != b'%' {
                break;
            }
            fi += 1;
            ii += 1;
            continue;
        }

        let suppress = if fbytes[fi] == b'*' {
            fi += 1;
            true
        } else {
            false
        };

        let wstart = fi;
        while fi < fbytes.len() && fbytes[fi].is_ascii_digit() {
            fi += 1;
        }
        let field_width = if fi > wstart {
            format[wstart..fi].parse::<usize>().ok()
        } else {
            None
        };

        let mut is_wide = false;
        if fi < fbytes.len() {
            if fbytes[fi] == b'l' {
                is_wide = true;
                fi += 1;
                if fi < fbytes.len() && fbytes[fi] == b'l' {
                    fi += 1;
                }
            } else if fbytes[fi] == b'h' {
                fi += 1;
                if fi < fbytes.len() && fbytes[fi] == b'h' {
                    fi += 1;
                }
            } else if fbytes[fi] == b'I' {
                fi += 1;
                if format[fi..].starts_with("64") || format[fi..].starts_with("32") {
                    fi += 2;
                }
            }
        }
        if fi >= fbytes.len() {
            return Err(EINVAL);
        }
        let conv = fbytes[fi] as char;
        fi += 1;

        if conv != 'c' {
            while ii < ibytes.len() && ibytes[ii].is_ascii_whitespace() {
                ii += 1;
            }
        }
        if ii >= ibytes.len() {
            break;
        }

        let slice_end = match field_width {
            Some(w) => (ii + w).min(ibytes.len()),
            None => ibytes.len(),
        };
        let window = &input[ii..slice_end];

        match conv {
            'd' | 'i' => {
                let base = if conv == 'd' { 10 } else { 0 };
                let (val, consumed, _) = strtol(window, base);
                if consumed == 0 {
                    break;
                }
                ii += consumed;
                if !suppress {
                    values.push(ScanValue::Int(val));
                }
            }
            'u' => {
                let (val, consumed, _) = strtol(window, 10);
                if consumed == 0 {
                    break;
                }
                ii += consumed;
                if !suppress {
                    values.push(ScanValue::UInt(val as u64));
                }
            }
            'x' | 'X' | 'p' => {
                let (val, consumed, _) = strtol(window, 16);
                if consumed == 0 {
                    break;
                }
                ii += consumed;
                if !suppress {
                    if conv == 'p' {
                        values.push(ScanValue::Ptr(val as u64));
                    } else {
                        values.push(ScanValue::UInt(val as u64));
                    }
                }
            }
            'o' => {
                let (val, consumed, _) = strtol(window, 8);
                if consumed == 0 {
                    break;
                }
                ii += consumed;
                if !suppress {
                    values.push(ScanValue::UInt(val as u64));
                }
            }
            'f' | 'e' | 'g' | 'E' | 'G' => {
                let (val, consumed, _) = strtod(window);
                if consumed == 0 {
                    break;
                }
                ii += consumed;
                if !suppress {
                    values.push(ScanValue::Float(val));
                }
            }
            'c' => {
                let ch = window.chars().next().ok_or(EINVAL)?;
                ii += ch.len_utf8();
                if !suppress {
                    if let Some(&limit) = max_str_lens.get(str_limit_idx) {
                        if limit == 0 {
                            return Err(ERANGE);
                        }
                    }
                    str_limit_idx += 1;
                    values.push(ScanValue::Char(ch));
                }
            }
            's' => {
                let mut end = 0;
                for (idx, ch) in window.char_indices() {
                    if ch.is_ascii_whitespace() {
                        break;
                    }
                    end = idx + ch.len_utf8();
                }
                if end == 0 {
                    break;
                }
                let token = &window[..end];
                ii += end;
                if !suppress {
                    if let Some(&limit) = max_str_lens.get(str_limit_idx) {
                        if token.chars().count() + 1 > limit {
                            return Err(ERANGE);
                        }
                    }
                    str_limit_idx += 1;
                    if is_wide {
                        let mut wide: Vec<u16> = token.encode_utf16().collect();
                        wide.push(0);
                        values.push(ScanValue::WideStr(wide));
                    } else {
                        values.push(ScanValue::Str(token.to_string()));
                    }
                }
            }
            _ => return Err(EINVAL),
        }
    }

    Ok(values)
}
