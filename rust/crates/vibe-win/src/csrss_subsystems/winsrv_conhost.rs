//! Zero-dependency `#![forbid(unsafe_code)]` Rust implementation of
//! `winsrv.dll` (USER server DLL) and `conhostv2.dll` / `conhost.exe`
//! (multi-console screen buffer host, VT100/ANSI parser, UTF-16 input queue,
//! selection copy/paste, and resize reflow).

use std::collections::{BTreeMap, HashMap, VecDeque};

use super::csrsrv_basesrv::{
    CSR_MAX_SHUTDOWN_LEVEL, CSR_MIN_SHUTDOWN_LEVEL, CsrApiReply, CsrApiRequest, Luid, NtStatus,
    STATUS_ACCESS_DENIED, STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND,
    STATUS_NOT_IMPLEMENTED, STATUS_SUCCESS, STATUS_UNSUCCESSFUL,
};

/// Standard `winsrv.dll` (`USERSRV_SERVERDLL_INDEX = 3`) API ordinals.
pub const USERP_EXIT_WINDOWS_EX: u16 = 0;
pub const USERP_END_TASK: u16 = 1;
pub const USERP_LOGON: u16 = 2;
pub const USERP_REGISTER_SERVICES_PROCESS: u16 = 3;
pub const USERP_REGISTER_LOGON_PROCESS: u16 = 4;
pub const USERP_GET_THREAD_CONSOLE_DESKTOP: u16 = 5;
pub const USERP_HARD_ERROR: u16 = 6;

/// `ExitWindowsEx` flags.
pub const EWX_LOGOFF: u32 = 0x0000_0000;
pub const EWX_SHUTDOWN: u32 = 0x0000_0001;
pub const EWX_REBOOT: u32 = 0x0000_0002;
pub const EWX_FORCE: u32 = 0x0000_0004;
pub const EWX_POWEROFF: u32 = 0x0000_0008;
pub const EWX_FORCEIFHUNG: u32 = 0x0000_0010;
pub const EWX_RESTARTAPPS: u32 = 0x0000_0040;
pub const EWX_HYBRID_SHUTDOWN: u32 = 0x0040_0000;

/// `WM_QUERYENDSESSION` / `WM_ENDSESSION` message constants and lParam flags.
pub const WM_QUERYENDSESSION: u32 = 0x0011;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const ENDSESSION_CLOSEAPP: u32 = 0x0000_0001;
pub const ENDSESSION_CRITICAL: u32 = 0x4000_0000;
pub const ENDSESSION_LOGOFF: u32 = 0x8000_0000;

/// Policy governing `UserHardError` behavior in `winsrv.dll`.
/// vibeOS defaults to `SilentNonBlocking` so no modal dialog ever stalls
/// headless or automated execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HardErrorPolicy {
    /// Never block; return an immediate safe non-fatal response and log the event.
    SilentNonBlocking,
    /// Always answer OK / Ignore immediately.
    AutoOk,
    /// Always answer Cancel / No immediately.
    AutoCancel,
}

/// NT `HARDERROR_RESPONSE_OPTION` values passed to `UserHardError`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HardErrorResponseOption {
    AbortRetryIgnore,
    Ok,
    OkCancel,
    RetryCancel,
    YesNo,
    YesNoCancel,
    ShutdownSystem,
    OkNoWait,
    CancelTryContinue,
}

/// NT `HARDERROR_RESPONSE` values returned from `UserHardError`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HardErrorResponse {
    ReturnToCaller,
    NotHandled,
    Abort,
    Cancel,
    Ignore,
    No,
    Ok,
    Retry,
    Yes,
    TryAgain,
    Continue,
}

/// Logged record of a `UserHardError` invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardErrorRecord {
    pub error_status: NtStatus,
    pub process_id: u32,
    pub thread_id: u32,
    pub option: HardErrorResponseOption,
    pub response: HardErrorResponse,
    pub title: String,
    pub message: String,
    pub blocked: bool,
}

/// Registered interactive logon session tracked by `SrvLogon`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogonSession {
    pub luid: Luid,
    pub session_id: u32,
    pub user_name: String,
    pub desktop_name: String,
    pub active: bool,
}

/// Top-level window client participating in `SrvExitWindowsEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutdownWindowClient {
    pub hwnd: u64,
    pub pid: u32,
    pub title: String,
    pub shutdown_level: u32,
    pub veto_query: bool,
}

/// Message sent to a top-level window during `SrvExitWindowsEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowShutdownMessage {
    pub hwnd: u64,
    pub pid: u32,
    pub message: u32,
    pub wparam: usize,
    pub lparam: u32,
    pub accepted: bool,
}

/// Outcome of `SrvExitWindowsEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExitWindowsOutcome {
    Completed {
        flags: u32,
        messages: Vec<WindowShutdownMessage>,
    },
    Vetoed {
        flags: u32,
        vetoing_pid: u32,
        vetoing_hwnd: u64,
        messages: Vec<WindowShutdownMessage>,
    },
}

/// `winsrv.dll` USER server state.
#[derive(Debug, Clone)]
pub struct WinSrv {
    initialized: bool,
    dll_version: (u16, u16),
    hard_error_policy: HardErrorPolicy,
    hard_error_log: Vec<HardErrorRecord>,
    logon_process_pid: Option<u32>,
    services_process_pid: Option<u32>,
    active_logon: Option<LogonSession>,
    active_desktop: String,
    desktops: BTreeMap<u64, String>,
    thread_console_desktops: HashMap<u32, u64>,
    shutdown_windows: Vec<ShutdownWindowClient>,
    next_desktop_handle: u64,
}

impl Default for WinSrv {
    fn default() -> Self {
        Self::new()
    }
}

impl WinSrv {
    pub fn new() -> Self {
        Self {
            initialized: false,
            dll_version: (10, 0),
            hard_error_policy: HardErrorPolicy::SilentNonBlocking,
            hard_error_log: Vec::new(),
            logon_process_pid: None,
            services_process_pid: None,
            active_logon: None,
            active_desktop: "WinSta0\\Default".to_string(),
            desktops: BTreeMap::new(),
            thread_console_desktops: HashMap::new(),
            shutdown_windows: Vec::new(),
            next_desktop_handle: 0x0100,
        }
    }

    /// `UserServerDllInitialization`: initializes `winsrv.dll`, creates the
    /// standard interactive desktops (`WinSta0\Default`, `WinSta0\Winlogon`,
    /// `WinSta0\Disconnect`), and installs the silent/non-blocking hard-error
    /// policy for vibeOS.
    pub fn user_server_dll_initialization(&mut self, major: u16, minor: u16) -> NtStatus {
        self.dll_version = (major, minor);
        self.hard_error_policy = HardErrorPolicy::SilentNonBlocking;
        self.desktops.clear();
        self.next_desktop_handle = 0x0100;
        let default_hdesk = self.alloc_desktop("WinSta0\\Default");
        let _ = self.alloc_desktop("WinSta0\\Winlogon");
        let _ = self.alloc_desktop("WinSta0\\Disconnect");
        self.active_desktop = self
            .desktops
            .get(&default_hdesk)
            .cloned()
            .unwrap_or_else(|| "WinSta0\\Default".to_string());
        self.initialized = true;
        STATUS_SUCCESS
    }

    pub fn set_hard_error_policy(&mut self, policy: HardErrorPolicy) {
        self.hard_error_policy = policy;
    }

    pub fn hard_error_policy(&self) -> HardErrorPolicy {
        self.hard_error_policy
    }

    /// `UserHardError`: handles a kernel or application hard error without
    /// blocking under vibeOS's `SilentNonBlocking` policy.
    pub fn user_hard_error(
        &mut self,
        error_status: NtStatus,
        process_id: u32,
        thread_id: u32,
        option: HardErrorResponseOption,
        title: impl Into<String>,
        message: impl Into<String>,
    ) -> HardErrorResponse {
        let response = match self.hard_error_policy {
            HardErrorPolicy::SilentNonBlocking => match option {
                HardErrorResponseOption::Ok | HardErrorResponseOption::OkNoWait => {
                    HardErrorResponse::Ok
                }
                HardErrorResponseOption::OkCancel => HardErrorResponse::Ok,
                HardErrorResponseOption::AbortRetryIgnore => HardErrorResponse::Ignore,
                HardErrorResponseOption::RetryCancel => HardErrorResponse::Cancel,
                HardErrorResponseOption::YesNo | HardErrorResponseOption::YesNoCancel => {
                    HardErrorResponse::No
                }
                HardErrorResponseOption::ShutdownSystem => HardErrorResponse::ReturnToCaller,
                HardErrorResponseOption::CancelTryContinue => HardErrorResponse::Continue,
            },
            HardErrorPolicy::AutoOk => match option {
                HardErrorResponseOption::AbortRetryIgnore => HardErrorResponse::Ignore,
                HardErrorResponseOption::YesNo | HardErrorResponseOption::YesNoCancel => {
                    HardErrorResponse::Yes
                }
                HardErrorResponseOption::CancelTryContinue => HardErrorResponse::Continue,
                _ => HardErrorResponse::Ok,
            },
            HardErrorPolicy::AutoCancel => match option {
                HardErrorResponseOption::AbortRetryIgnore => HardErrorResponse::Abort,
                HardErrorResponseOption::YesNo | HardErrorResponseOption::YesNoCancel => {
                    HardErrorResponse::No
                }
                _ => HardErrorResponse::Cancel,
            },
        };

        self.hard_error_log.push(HardErrorRecord {
            error_status,
            process_id,
            thread_id,
            option,
            response,
            title: title.into(),
            message: message.into(),
            blocked: false,
        });
        response
    }

    /// `SrvRegisterLogonProcess`: registers or unregisters `winlogon.exe`.
    pub fn srv_register_logon_process(&mut self, pid: u32, register: bool) -> NtStatus {
        if pid == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        if register {
            if let Some(existing) = self.logon_process_pid {
                if existing != pid {
                    return STATUS_ACCESS_DENIED;
                }
            }
            self.logon_process_pid = Some(pid);
            STATUS_SUCCESS
        } else {
            if self.logon_process_pid == Some(pid) {
                self.logon_process_pid = None;
                STATUS_SUCCESS
            } else {
                STATUS_ACCESS_DENIED
            }
        }
    }

    /// `SrvLogon`: processes interactive logon or logoff from the registered
    /// logon process (`winlogon.exe`).
    pub fn srv_logon(
        &mut self,
        caller_pid: u32,
        is_logon: bool,
        luid: Luid,
        session_id: u32,
        user_name: impl Into<String>,
    ) -> NtStatus {
        if self.logon_process_pid != Some(caller_pid) {
            return STATUS_ACCESS_DENIED;
        }
        if is_logon {
            self.active_desktop = "WinSta0\\Default".to_string();
            self.active_logon = Some(LogonSession {
                luid,
                session_id,
                user_name: user_name.into(),
                desktop_name: self.active_desktop.clone(),
                active: true,
            });
        } else {
            if let Some(session) = self.active_logon.as_mut() {
                session.active = false;
            }
            self.active_desktop = "WinSta0\\Winlogon".to_string();
        }
        STATUS_SUCCESS
    }

    /// `SrvRegisterServicesProcess`: registers `services.exe` (once per session).
    pub fn srv_register_services_process(&mut self, pid: u32) -> NtStatus {
        if pid == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        if self.services_process_pid.is_some() {
            return STATUS_ACCESS_DENIED;
        }
        self.services_process_pid = Some(pid);
        STATUS_SUCCESS
    }

    /// Associates a thread with a console desktop handle.
    pub fn bind_thread_console_desktop(&mut self, tid: u32, hdesk: u64) -> NtStatus {
        if tid == 0 || !self.desktops.contains_key(&hdesk) {
            return STATUS_INVALID_HANDLE;
        }
        self.thread_console_desktops.insert(tid, hdesk);
        STATUS_SUCCESS
    }

    /// `SrvGetThreadConsoleDesktop`: returns `(hdesk, desktop_name)` for the
    /// given thread, falling back to `WinSta0\Default` when unbound.
    pub fn srv_get_thread_console_desktop(&self, tid: u32) -> Result<(u64, String), NtStatus> {
        if tid == 0 {
            return Err(STATUS_INVALID_PARAMETER);
        }
        if let Some(&hdesk) = self.thread_console_desktops.get(&tid) {
            if let Some(name) = self.desktops.get(&hdesk) {
                return Ok((hdesk, name.clone()));
            }
        }
        self.desktops
            .iter()
            .find(|(_, name)| name.as_str() == "WinSta0\\Default")
            .map(|(&hdesk, name)| (hdesk, name.clone()))
            .ok_or(STATUS_NOT_FOUND)
    }

    /// Registers a top-level window client for `SrvExitWindowsEx` orchestration.
    pub fn register_shutdown_window(&mut self, client: ShutdownWindowClient) {
        self.shutdown_windows.retain(|w| w.hwnd != client.hwnd);
        self.shutdown_windows.push(client);
    }

    /// `SrvExitWindowsEx`: orchestrates `WM_QUERYENDSESSION` followed by
    /// `WM_ENDSESSION` across registered top-level windows in reverse shutdown
    /// priority order (`0x4FF` down to `0x000`).
    ///
    /// If any window vetoes `WM_QUERYENDSESSION` and neither `EWX_FORCE` nor
    /// `EWX_FORCEIFHUNG` is set, already-queried windows receive
    /// `WM_ENDSESSION(wparam=0)` to cancel shutdown cleanly.
    pub fn srv_exit_windows_ex(&mut self, flags: u32) -> ExitWindowsOutcome {
        let force = (flags & (EWX_FORCE | EWX_FORCEIFHUNG)) != 0;
        let mut lparam = 0u32;
        if (flags & (EWX_SHUTDOWN | EWX_REBOOT | EWX_POWEROFF)) == 0 {
            lparam |= ENDSESSION_LOGOFF;
        }
        if (flags & EWX_RESTARTAPPS) != 0 {
            lparam |= ENDSESSION_CLOSEAPP;
        }
        if force {
            lparam |= ENDSESSION_CRITICAL;
        }

        let mut ordered = self.shutdown_windows.clone();
        ordered.sort_by(|a, b| {
            let la = a
                .shutdown_level
                .clamp(CSR_MIN_SHUTDOWN_LEVEL, CSR_MAX_SHUTDOWN_LEVEL);
            let lb = b
                .shutdown_level
                .clamp(CSR_MIN_SHUTDOWN_LEVEL, CSR_MAX_SHUTDOWN_LEVEL);
            lb.cmp(&la).then_with(|| b.pid.cmp(&a.pid))
        });

        let mut messages = Vec::new();
        let mut queried: Vec<ShutdownWindowClient> = Vec::new();

        for client in &ordered {
            let accepted = !client.veto_query || force;
            messages.push(WindowShutdownMessage {
                hwnd: client.hwnd,
                pid: client.pid,
                message: WM_QUERYENDSESSION,
                wparam: 0,
                lparam,
                accepted,
            });
            queried.push(client.clone());

            if !accepted {
                // Roll back shutdown for all already-queried windows.
                for prev in &queried {
                    messages.push(WindowShutdownMessage {
                        hwnd: prev.hwnd,
                        pid: prev.pid,
                        message: WM_ENDSESSION,
                        wparam: 0,
                        lparam,
                        accepted: true,
                    });
                }
                return ExitWindowsOutcome::Vetoed {
                    flags,
                    vetoing_pid: client.pid,
                    vetoing_hwnd: client.hwnd,
                    messages,
                };
            }
        }

        for client in &ordered {
            messages.push(WindowShutdownMessage {
                hwnd: client.hwnd,
                pid: client.pid,
                message: WM_ENDSESSION,
                wparam: 1,
                lparam,
                accepted: true,
            });
        }

        self.shutdown_windows.clear();
        ExitWindowsOutcome::Completed { flags, messages }
    }

    /// Dispatches an LPC request targeting `USERSRV_SERVERDLL_INDEX` (3).
    pub fn dispatch_api(&mut self, request: &CsrApiRequest) -> CsrApiReply {
        match request.api_number.api_index() {
            USERP_EXIT_WINDOWS_EX => {
                let flags = request.numeric_args.first().copied().unwrap_or(EWX_LOGOFF as u64) as u32;
                match self.srv_exit_windows_ex(flags) {
                    ExitWindowsOutcome::Completed { messages, .. } => {
                        CsrApiReply::ok(messages.len() as u64)
                    }
                    ExitWindowsOutcome::Vetoed { .. } => CsrApiReply::err(STATUS_UNSUCCESSFUL),
                }
            }
            USERP_REGISTER_SERVICES_PROCESS => {
                let pid = request
                    .numeric_args
                    .first()
                    .copied()
                    .unwrap_or(request.client_id.unique_process as u64)
                    as u32;
                let status = self.srv_register_services_process(pid);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(pid as u64)
                } else {
                    CsrApiReply::err(status)
                }
            }
            USERP_REGISTER_LOGON_PROCESS => {
                let pid = request
                    .numeric_args
                    .first()
                    .copied()
                    .unwrap_or(request.client_id.unique_process as u64)
                    as u32;
                let register = request.numeric_args.get(1).copied().unwrap_or(1) != 0;
                let status = self.srv_register_logon_process(pid, register);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(pid as u64)
                } else {
                    CsrApiReply::err(status)
                }
            }
            USERP_LOGON => {
                let is_logon = request.numeric_args.first().copied().unwrap_or(1) != 0;
                let session_id = request.numeric_args.get(1).copied().unwrap_or(1) as u32;
                let luid_low = request.numeric_args.get(2).copied().unwrap_or(0x1000) as u32;
                let user = request
                    .text_args
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "User".to_string());
                let status = self.srv_logon(
                    request.client_id.unique_process,
                    is_logon,
                    Luid::new(luid_low, 0),
                    session_id,
                    user,
                );
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(1)
                } else {
                    CsrApiReply::err(status)
                }
            }
            USERP_GET_THREAD_CONSOLE_DESKTOP => {
                match self.srv_get_thread_console_desktop(request.client_id.unique_thread) {
                    Ok((hdesk, name)) => CsrApiReply {
                        status: STATUS_SUCCESS,
                        return_value: hdesk,
                        payload: Vec::new(),
                        text_result: Some(name),
                    },
                    Err(status) => CsrApiReply::err(status),
                }
            }
            USERP_HARD_ERROR => {
                let err_status = request
                    .numeric_args
                    .first()
                    .copied()
                    .unwrap_or(STATUS_UNSUCCESSFUL as u32 as u64)
                    as i32;
                let title = request
                    .text_args
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "Application Error".to_string());
                let msg = request
                    .text_args
                    .get(1)
                    .cloned()
                    .unwrap_or_default();
                let resp = self.user_hard_error(
                    err_status,
                    request.client_id.unique_process,
                    request.client_id.unique_thread,
                    HardErrorResponseOption::Ok,
                    title,
                    msg,
                );
                CsrApiReply::ok(resp as u64)
            }
            _ => CsrApiReply::err(STATUS_NOT_IMPLEMENTED),
        }
    }

    pub fn is_initialized(&self) -> bool {
        self.initialized
    }

    pub fn dll_version(&self) -> (u16, u16) {
        self.dll_version
    }

    pub fn hard_error_log(&self) -> &[HardErrorRecord] {
        &self.hard_error_log
    }

    pub fn logon_process_pid(&self) -> Option<u32> {
        self.logon_process_pid
    }

    pub fn services_process_pid(&self) -> Option<u32> {
        self.services_process_pid
    }

    pub fn active_logon(&self) -> Option<&LogonSession> {
        self.active_logon.as_ref()
    }

    pub fn active_desktop(&self) -> &str {
        &self.active_desktop
    }

    pub fn desktop_handle_by_name(&self, name: &str) -> Option<u64> {
        self.desktops
            .iter()
            .find(|(_, v)| v.eq_ignore_ascii_case(name))
            .map(|(&h, _)| h)
    }

    fn alloc_desktop(&mut self, name: &str) -> u64 {
        let h = self.next_desktop_handle;
        self.next_desktop_handle += 4;
        self.desktops.insert(h, name.to_string());
        h
    }
}

// ---------------------------------------------------------------------------
// ConHostV2 (`conhostv2.dll` / `conhost.exe` server)
// ---------------------------------------------------------------------------

/// Standard `conhostv2.dll` (`CONSRV_SERVERDLL_INDEX = 2`) API ordinals.
pub const CONP_ALLOC_CONSOLE: u16 = 0;
pub const CONP_WRITE_CONSOLE: u16 = 1;
pub const CONP_READ_CONSOLE_INPUT: u16 = 2;
pub const CONP_SET_TITLE: u16 = 3;
pub const CONP_RESIZE_BUFFER: u16 = 4;

/// Win32 console output mode flags.
pub const ENABLE_PROCESSED_OUTPUT: u32 = 0x0001;
pub const ENABLE_WRAP_AT_EOL_OUTPUT: u32 = 0x0002;
pub const ENABLE_VIRTUAL_TERMINAL_PROCESSING: u32 = 0x0004;

/// Win32 console input mode flags.
pub const ENABLE_PROCESSED_INPUT: u32 = 0x0001;
pub const ENABLE_LINE_INPUT: u32 = 0x0002;
pub const ENABLE_ECHO_INPUT: u32 = 0x0004;
pub const ENABLE_WINDOW_INPUT: u32 = 0x0008;
pub const ENABLE_QUICK_EDIT_MODE: u32 = 0x0040;
pub const ENABLE_VIRTUAL_TERMINAL_INPUT: u32 = 0x0200;

/// Identifier for a console instance hosted by `ConHostV2`.
pub type ConsoleId = u32;
/// Identifier for a screen buffer inside a console instance.
pub type ScreenBufferId = u32;

/// Color representation supporting default, 16 ANSI colors, 256-color indexed,
/// and 24-bit RGB truecolor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleColor {
    Default,
    Indexed(u8),
    Rgb(u8, u8, u8),
}

/// Visual attributes of a console character cell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CellAttributes {
    pub fg: ConsoleColor,
    pub bg: ConsoleColor,
    pub bold: bool,
    pub dim: bool,
    pub italic: bool,
    pub underline: bool,
    pub inverse: bool,
    pub strikethrough: bool,
}

impl Default for CellAttributes {
    fn default() -> Self {
        Self {
            fg: ConsoleColor::Default,
            bg: ConsoleColor::Default,
            bold: false,
            dim: false,
            italic: false,
            underline: false,
            inverse: false,
            strikethrough: false,
        }
    }
}

/// A single character cell in a `ScreenBuffer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConsoleCell {
    pub ch: char,
    pub attr: CellAttributes,
}

impl Default for ConsoleCell {
    fn default() -> Self {
        Self {
            ch: ' ',
            attr: CellAttributes::default(),
        }
    }
}

/// A single row in a `ScreenBuffer`, recording whether it soft-wrapped to the
/// next row (used during resize reflow).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenRow {
    pub cells: Vec<ConsoleCell>,
    pub wrapped: bool,
}

impl ScreenRow {
    fn blank(cols: usize, attr: CellAttributes) -> Self {
        Self {
            cells: vec![ConsoleCell { ch: ' ', attr }; cols],
            wrapped: false,
        }
    }
}

/// Active screen buffer state for a console.
#[derive(Debug, Clone)]
pub struct ScreenBuffer {
    pub id: ScreenBufferId,
    pub cols: usize,
    pub rows: usize,
    pub cursor_col: usize,
    pub cursor_row: usize,
    pub saved_cursor: (usize, usize),
    pub cursor_visible: bool,
    pub current_attr: CellAttributes,
    pub lines: Vec<ScreenRow>,
    pub scrollback: VecDeque<ScreenRow>,
    pub max_scrollback: usize,
}

impl ScreenBuffer {
    pub fn new(id: ScreenBufferId, cols: usize, rows: usize) -> Self {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let lines = (0..rows)
            .map(|_| ScreenRow::blank(cols, CellAttributes::default()))
            .collect();
        Self {
            id,
            cols,
            rows,
            cursor_col: 0,
            cursor_row: 0,
            saved_cursor: (0, 0),
            cursor_visible: true,
            current_attr: CellAttributes::default(),
            lines,
            scrollback: VecDeque::new(),
            max_scrollback: 1000,
        }
    }

    /// Returns the trimmed text of a visible row.
    pub fn row_text(&self, row: usize) -> String {
        let Some(line) = self.lines.get(row) else {
            return String::new();
        };
        let s: String = line.cells.iter().map(|c| c.ch).collect();
        s.trim_end_matches(' ').to_string()
    }

    /// Returns a reference to the cell at `(col, row)`.
    pub fn cell(&self, col: usize, row: usize) -> Option<&ConsoleCell> {
        self.lines.get(row).and_then(|r| r.cells.get(col))
    }

    /// Clears the entire visible screen buffer with the current background attribute.
    pub fn clear_all(&mut self) {
        let blank_attr = CellAttributes {
            bg: self.current_attr.bg,
            ..CellAttributes::default()
        };
        for row in &mut self.lines {
            for cell in &mut row.cells {
                cell.ch = ' ';
                cell.attr = blank_attr;
            }
            row.wrapped = false;
        }
    }

    /// Scrolls the visible buffer up by one line, preserving the top row in scrollback.
    fn scroll_up(&mut self) {
        if self.lines.is_empty() {
            return;
        }
        let evicted = self.lines.remove(0);
        if self.max_scrollback > 0 {
            if self.scrollback.len() >= self.max_scrollback {
                self.scrollback.pop_front();
            }
            self.scrollback.push_back(evicted);
        }
        let blank_attr = CellAttributes {
            bg: self.current_attr.bg,
            ..CellAttributes::default()
        };
        self.lines.push(ScreenRow::blank(self.cols, blank_attr));
    }

    /// Writes a printable character at the cursor and advances, wrapping if needed.
    fn put_char(&mut self, ch: char, wrap_at_eol: bool) {
        if self.cursor_col >= self.cols {
            if wrap_at_eol {
                if let Some(cur) = self.lines.get_mut(self.cursor_row) {
                    cur.wrapped = true;
                }
                self.cursor_col = 0;
                if self.cursor_row + 1 >= self.rows {
                    self.scroll_up();
                } else {
                    self.cursor_row += 1;
                }
            } else {
                self.cursor_col = self.cols - 1;
            }
        }
        if let Some(row) = self.lines.get_mut(self.cursor_row) {
            if let Some(cell) = row.cells.get_mut(self.cursor_col) {
                cell.ch = ch;
                cell.attr = self.current_attr;
            }
        }
        self.cursor_col += 1;
    }

    fn newline(&mut self) {
        if let Some(cur) = self.lines.get_mut(self.cursor_row) {
            cur.wrapped = false;
        }
        if self.cursor_row + 1 >= self.rows {
            self.scroll_up();
        } else {
            self.cursor_row += 1;
        }
    }

    /// Reflows wrapped lines across the new `(new_cols, new_rows)` geometry.
    pub fn resize_reflow(&mut self, new_cols: usize, new_rows: usize) {
        let new_cols = new_cols.max(1);
        let new_rows = new_rows.max(1);

        // Combine scrollback + active rows up to the last non-empty or cursor row.
        let mut all_rows: Vec<ScreenRow> = Vec::with_capacity(self.scrollback.len() + self.lines.len());
        all_rows.extend(self.scrollback.drain(..));
        let scrollback_len = all_rows.len();

        let last_active_row = self
            .lines
            .iter()
            .enumerate()
            .rev()
            .find(|(idx, r)| {
                *idx == self.cursor_row
                    || r.wrapped
                    || r.cells.iter().any(|c| c.ch != ' ')
            })
            .map(|(idx, _)| idx)
            .unwrap_or(0);

        for r in self.lines.drain(..=last_active_row) {
            all_rows.push(r);
        }

        let abs_cursor_row = scrollback_len + self.cursor_row;
        let abs_cursor_col = self.cursor_col.min(self.cols);

        // Unwrap logical paragraphs while tracking the cursor offset inside its paragraph.
        let mut reflowed: Vec<ScreenRow> = Vec::new();
        let mut new_cursor_abs_row = 0usize;
        let mut new_cursor_col = 0usize;

        let mut i = 0usize;
        while i < all_rows.len() {
            let mut para_cells: Vec<ConsoleCell> = Vec::new();
            let mut cursor_offset_in_para: Option<usize> = None;

            loop {
                let row = &all_rows[i];
                let row_start = para_cells.len();
                if i == abs_cursor_row {
                    cursor_offset_in_para = Some(row_start + abs_cursor_col);
                }

                if row.wrapped {
                    para_cells.extend_from_slice(&row.cells);
                    i += 1;
                    if i >= all_rows.len() {
                        break;
                    }
                } else {
                    let mut end = row.cells.len();
                    while end > 0 && row.cells[end - 1].ch == ' ' {
                        end -= 1;
                    }
                    if i == abs_cursor_row && abs_cursor_col > end {
                        end = abs_cursor_col.min(row.cells.len());
                    }
                    para_cells.extend_from_slice(&row.cells[..end]);
                    i += 1;
                    break;
                }
            }

            if para_cells.is_empty() {
                if cursor_offset_in_para.is_some() {
                    new_cursor_abs_row = reflowed.len();
                    new_cursor_col = 0;
                }
                reflowed.push(ScreenRow::blank(new_cols, CellAttributes::default()));
                continue;
            }

            let chunks = para_cells.len().div_ceil(new_cols);
            for c in 0..chunks {
                let start = c * new_cols;
                let end = (start + new_cols).min(para_cells.len());
                let mut new_row = ScreenRow::blank(new_cols, CellAttributes::default());
                for (dst_idx, cell) in para_cells[start..end].iter().enumerate() {
                    new_row.cells[dst_idx] = *cell;
                }
                new_row.wrapped = c + 1 < chunks;

                if let Some(cur_off) = cursor_offset_in_para {
                    if cur_off >= start && cur_off < start + new_cols {
                        new_cursor_abs_row = reflowed.len();
                        new_cursor_col = cur_off - start;
                    } else if cur_off == para_cells.len() && c + 1 == chunks {
                        new_cursor_abs_row = reflowed.len();
                        new_cursor_col = end - start;
                    }
                }
                reflowed.push(new_row);
            }
        }

        if reflowed.is_empty() {
            reflowed.push(ScreenRow::blank(new_cols, CellAttributes::default()));
        }

        let total = reflowed.len();
        let visible_start = total.saturating_sub(new_rows);
        let mut new_scrollback = VecDeque::new();
        for row in reflowed.drain(..visible_start) {
            if self.max_scrollback > 0 {
                if new_scrollback.len() >= self.max_scrollback {
                    new_scrollback.pop_front();
                }
                new_scrollback.push_back(row);
            }
        }

        let mut new_lines = reflowed;
        while new_lines.len() < new_rows {
            new_lines.push(ScreenRow::blank(new_cols, CellAttributes::default()));
        }

        self.cols = new_cols;
        self.rows = new_rows;
        self.scrollback = new_scrollback;
        self.lines = new_lines;
        self.cursor_row = new_cursor_abs_row
            .saturating_sub(visible_start)
            .min(new_rows - 1);
        self.cursor_col = new_cursor_col.min(new_cols);
    }
}

/// Win32 `KEY_EVENT_RECORD` carrying a UTF-16 code unit (`u16`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyEventRecord {
    pub key_down: bool,
    pub repeat_count: u16,
    pub virtual_key_code: u16,
    pub virtual_scan_code: u16,
    pub unicode_char: u16,
    pub control_key_state: u32,
}

/// Win32 `MOUSE_EVENT_RECORD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MouseEventRecord {
    pub x: i16,
    pub y: i16,
    pub button_state: u32,
    pub control_key_state: u32,
    pub event_flags: u32,
}

/// Win32 `INPUT_RECORD` queued for `ReadConsoleInputW`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputRecord {
    KeyEvent(KeyEventRecord),
    MouseEvent(MouseEventRecord),
    WindowBufferSizeEvent { cols: u16, rows: u16 },
    FocusEvent { set_focus: bool },
    MenuEvent { command_id: u32 },
}

/// Selection geometry mode for console copy/paste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectionMode {
    Stream,
    Rectangular,
}

/// Active text selection region inside a console screen buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SelectionRegion {
    pub start_col: usize,
    pub start_row: usize,
    pub end_col: usize,
    pub end_row: usize,
    pub mode: SelectionMode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum VtParserState {
    Ground,
    Escape,
    Csi { params: String, private: bool },
    Osc { buffer: String },
    OscEsc { buffer: String },
}

/// A hosted console instance inside `ConHostV2`.
#[derive(Debug, Clone)]
pub struct ConsoleInstance {
    pub id: ConsoleId,
    pub title: String,
    pub attached_pids: Vec<u32>,
    pub input_mode: u32,
    pub output_mode: u32,
    pub input_cp: u32,
    pub output_cp: u32,
    pub active_buffer_id: ScreenBufferId,
    pub main_buffer_id: ScreenBufferId,
    pub alt_buffer_id: ScreenBufferId,
    pub buffers: BTreeMap<ScreenBufferId, ScreenBuffer>,
    pub input_queue: VecDeque<InputRecord>,
    pub selection: Option<SelectionRegion>,
    pub bell_count: u64,
    pub bracketed_paste_mode: bool,
    parser_state: VtParserState,
    next_buffer_id: ScreenBufferId,
}

impl ConsoleInstance {
    fn new(id: ConsoleId, cols: usize, rows: usize, title: impl Into<String>) -> Self {
        let mut buffers = BTreeMap::new();
        buffers.insert(1, ScreenBuffer::new(1, cols, rows));
        buffers.insert(2, ScreenBuffer::new(2, cols, rows));
        Self {
            id,
            title: title.into(),
            attached_pids: Vec::new(),
            input_mode: ENABLE_PROCESSED_INPUT
                | ENABLE_LINE_INPUT
                | ENABLE_ECHO_INPUT
                | ENABLE_QUICK_EDIT_MODE,
            output_mode: ENABLE_PROCESSED_OUTPUT
                | ENABLE_WRAP_AT_EOL_OUTPUT
                | ENABLE_VIRTUAL_TERMINAL_PROCESSING,
            input_cp: 65001,
            output_cp: 65001,
            active_buffer_id: 1,
            main_buffer_id: 1,
            alt_buffer_id: 2,
            buffers,
            input_queue: VecDeque::new(),
            selection: None,
            bell_count: 0,
            bracketed_paste_mode: false,
            parser_state: VtParserState::Ground,
            next_buffer_id: 3,
        }
    }

    pub fn active_buffer(&self) -> &ScreenBuffer {
        self.buffers
            .get(&self.active_buffer_id)
            .expect("active buffer always exists")
    }

    pub fn active_buffer_mut(&mut self) -> &mut ScreenBuffer {
        self.buffers
            .get_mut(&self.active_buffer_id)
            .expect("active buffer always exists")
    }
}

/// `conhostv2.dll` / `conhost.exe` multi-console host.
#[derive(Debug, Clone)]
pub struct ConHostV2 {
    consoles: BTreeMap<ConsoleId, ConsoleInstance>,
    pid_to_console: HashMap<u32, ConsoleId>,
    next_console_id: ConsoleId,
}

impl Default for ConHostV2 {
    fn default() -> Self {
        Self::new()
    }
}

impl ConHostV2 {
    pub fn new() -> Self {
        Self {
            consoles: BTreeMap::new(),
            pid_to_console: HashMap::new(),
            next_console_id: 1,
        }
    }

    /// Allocates a new console instance with `(cols, rows)` and optionally
    /// attaches `owner_pid`.
    pub fn create_console(
        &mut self,
        owner_pid: u32,
        cols: usize,
        rows: usize,
        title: impl Into<String>,
    ) -> ConsoleId {
        let id = self.next_console_id;
        self.next_console_id += 1;
        let mut instance = ConsoleInstance::new(id, cols, rows, title);
        if owner_pid != 0 {
            instance.attached_pids.push(owner_pid);
            self.pid_to_console.insert(owner_pid, id);
        }
        self.consoles.insert(id, instance);
        id
    }

    /// Attaches an additional process to an existing console.
    pub fn attach_process(&mut self, console_id: ConsoleId, pid: u32) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        if !console.attached_pids.contains(&pid) {
            console.attached_pids.push(pid);
        }
        self.pid_to_console.insert(pid, console_id);
        STATUS_SUCCESS
    }

    /// Creates an extra screen buffer inside a console (`CreateConsoleScreenBuffer`).
    pub fn create_screen_buffer(
        &mut self,
        console_id: ConsoleId,
        cols: usize,
        rows: usize,
    ) -> Result<ScreenBufferId, NtStatus> {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return Err(STATUS_INVALID_HANDLE);
        };
        let buf_id = console.next_buffer_id;
        console.next_buffer_id += 1;
        console
            .buffers
            .insert(buf_id, ScreenBuffer::new(buf_id, cols, rows));
        Ok(buf_id)
    }

    /// Switches the active screen buffer (`SetConsoleActiveScreenBuffer`).
    pub fn set_active_screen_buffer(
        &mut self,
        console_id: ConsoleId,
        buffer_id: ScreenBufferId,
    ) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        if !console.buffers.contains_key(&buffer_id) {
            return STATUS_INVALID_HANDLE;
        }
        console.active_buffer_id = buffer_id;
        STATUS_SUCCESS
    }

    /// Writes text (including VT100/ANSI escape sequences when
    /// `ENABLE_VIRTUAL_TERMINAL_PROCESSING` is set) to the console's active
    /// screen buffer.
    pub fn write_output(&mut self, console_id: ConsoleId, text: &str) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        let vt_enabled = (console.output_mode & ENABLE_VIRTUAL_TERMINAL_PROCESSING) != 0;
        let wrap = (console.output_mode & ENABLE_WRAP_AT_EOL_OUTPUT) != 0;
        let processed = (console.output_mode & ENABLE_PROCESSED_OUTPUT) != 0;

        for ch in text.chars() {
            if !vt_enabled {
                process_ground_char(console, ch, processed, wrap);
                continue;
            }
            let state = std::mem::replace(&mut console.parser_state, VtParserState::Ground);
            match state {
                VtParserState::Ground => {
                    if ch == '\x1b' {
                        console.parser_state = VtParserState::Escape;
                    } else {
                        process_ground_char(console, ch, processed, wrap);
                    }
                }
                VtParserState::Escape => match ch {
                    '[' => {
                        console.parser_state = VtParserState::Csi {
                            params: String::new(),
                            private: false,
                        };
                    }
                    ']' => {
                        console.parser_state = VtParserState::Osc {
                            buffer: String::new(),
                        };
                    }
                    '7' => {
                        let buf = console.active_buffer_mut();
                        buf.saved_cursor = (buf.cursor_col, buf.cursor_row);
                    }
                    '8' => {
                        let buf = console.active_buffer_mut();
                        let (sc, sr) = buf.saved_cursor;
                        buf.cursor_col = sc.min(buf.cols.saturating_sub(1));
                        buf.cursor_row = sr.min(buf.rows.saturating_sub(1));
                    }
                    _ => {}
                },
                VtParserState::Csi {
                    mut params,
                    mut private,
                } => {
                    if params.is_empty() && ch == '?' {
                        private = true;
                        console.parser_state = VtParserState::Csi { params, private };
                    } else if ch.is_ascii_digit() || ch == ';' {
                        params.push(ch);
                        console.parser_state = VtParserState::Csi { params, private };
                    } else if ('@'..='~').contains(&ch) {
                        execute_csi(console, &params, private, ch);
                    }
                }
                VtParserState::Osc { mut buffer } => {
                    if ch == '\x07' {
                        execute_osc(console, &buffer);
                    } else if ch == '\x1b' {
                        console.parser_state = VtParserState::OscEsc { buffer };
                    } else {
                        buffer.push(ch);
                        console.parser_state = VtParserState::Osc { buffer };
                    }
                }
                VtParserState::OscEsc { buffer } => {
                    if ch == '\\' {
                        execute_osc(console, &buffer);
                    }
                }
            }
        }
        STATUS_SUCCESS
    }

    /// Enqueues a raw `InputRecord` into the console's input queue.
    pub fn push_input_record(&mut self, console_id: ConsoleId, record: InputRecord) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        console.input_queue.push_back(record);
        STATUS_SUCCESS
    }

    /// Encodes a Rust UTF-8 string into UTF-16 `KEY_EVENT_RECORD`s (including
    /// surrogate pairs for non-BMP characters) and pushes them onto the input
    /// queue.
    pub fn push_utf16_text(&mut self, console_id: ConsoleId, text: &str) -> Result<usize, NtStatus> {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return Err(STATUS_INVALID_HANDLE);
        };
        let mut pushed = 0usize;
        for unit in text.encode_utf16() {
            console
                .input_queue
                .push_back(InputRecord::KeyEvent(KeyEventRecord {
                    key_down: true,
                    repeat_count: 1,
                    virtual_key_code: 0,
                    virtual_scan_code: 0,
                    unicode_char: unit,
                    control_key_state: 0,
                }));
            pushed += 1;
        }
        Ok(pushed)
    }

    /// Reads up to `max_count` input records from the console queue (`ReadConsoleInputW`).
    pub fn read_input_records(
        &mut self,
        console_id: ConsoleId,
        max_count: usize,
    ) -> Result<Vec<InputRecord>, NtStatus> {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return Err(STATUS_INVALID_HANDLE);
        };
        let mut out = Vec::with_capacity(max_count.min(console.input_queue.len()));
        for _ in 0..max_count {
            if let Some(rec) = console.input_queue.pop_front() {
                out.push(rec);
            } else {
                break;
            }
        }
        Ok(out)
    }

    /// Sets the active selection region on a console.
    pub fn set_selection(&mut self, console_id: ConsoleId, region: SelectionRegion) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        console.selection = Some(region);
        STATUS_SUCCESS
    }

    /// Clears the active selection region.
    pub fn clear_selection(&mut self, console_id: ConsoleId) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        console.selection = None;
        STATUS_SUCCESS
    }

    /// Copies the currently selected text from the active screen buffer.
    pub fn copy_selection(&self, console_id: ConsoleId) -> Result<String, NtStatus> {
        let Some(console) = self.consoles.get(&console_id) else {
            return Err(STATUS_INVALID_HANDLE);
        };
        let Some(sel) = console.selection else {
            return Ok(String::new());
        };
        let buf = console.active_buffer();
        if buf.rows == 0 || buf.cols == 0 {
            return Ok(String::new());
        }

        let (r0, c0, r1, c1) = match sel.mode {
            SelectionMode::Stream => {
                if (sel.start_row, sel.start_col) <= (sel.end_row, sel.end_col) {
                    (sel.start_row, sel.start_col, sel.end_row, sel.end_col)
                } else {
                    (sel.end_row, sel.end_col, sel.start_row, sel.start_col)
                }
            }
            SelectionMode::Rectangular => (
                sel.start_row.min(sel.end_row),
                sel.start_col.min(sel.end_col),
                sel.start_row.max(sel.end_row),
                sel.start_col.max(sel.end_col),
            ),
        };

        let r0 = r0.min(buf.rows - 1);
        let r1 = r1.min(buf.rows - 1);
        let mut out = String::new();

        for r in r0..=r1 {
            let row = &buf.lines[r];
            let (col_start, col_end) = match sel.mode {
                SelectionMode::Rectangular => (c0.min(buf.cols - 1), c1.min(buf.cols - 1)),
                SelectionMode::Stream => {
                    let s = if r == r0 { c0.min(buf.cols - 1) } else { 0 };
                    let e = if r == r1 {
                        c1.min(buf.cols - 1)
                    } else {
                        buf.cols - 1
                    };
                    (s, e)
                }
            };
            if col_start <= col_end {
                let slice: String = row.cells[col_start..=col_end].iter().map(|c| c.ch).collect();
                let should_trim = match sel.mode {
                    SelectionMode::Rectangular => true,
                    SelectionMode::Stream => !row.wrapped || r == r1,
                };
                if should_trim {
                    out.push_str(slice.trim_end_matches(' '));
                } else {
                    out.push_str(&slice);
                }
            }
            if r < r1 {
                let join_wrapped = sel.mode == SelectionMode::Stream && row.wrapped;
                if !join_wrapped {
                    out.push('\n');
                }
            }
        }
        Ok(out)
    }

    /// Pastes text into the console's UTF-16 input queue (wrapping with
    /// bracketed paste sequences if enabled).
    pub fn paste_text(&mut self, console_id: ConsoleId, text: &str) -> Result<usize, NtStatus> {
        let bracketed = self
            .consoles
            .get(&console_id)
            .ok_or(STATUS_INVALID_HANDLE)?
            .bracketed_paste_mode;
        if bracketed {
            let wrapped = format!("\x1b[200~{text}\x1b[201~");
            self.push_utf16_text(console_id, &wrapped)
        } else {
            self.push_utf16_text(console_id, text)
        }
    }

    /// Resizes the active screen buffer with line reflow and enqueues a
    /// `WindowBufferSizeEvent` into the console input queue.
    pub fn resize_console(
        &mut self,
        console_id: ConsoleId,
        new_cols: usize,
        new_rows: usize,
    ) -> NtStatus {
        let Some(console) = self.consoles.get_mut(&console_id) else {
            return STATUS_INVALID_HANDLE;
        };
        if new_cols == 0 || new_rows == 0 {
            return STATUS_INVALID_PARAMETER;
        }
        console.active_buffer_mut().resize_reflow(new_cols, new_rows);
        console
            .input_queue
            .push_back(InputRecord::WindowBufferSizeEvent {
                cols: new_cols.min(u16::MAX as usize) as u16,
                rows: new_rows.min(u16::MAX as usize) as u16,
            });
        STATUS_SUCCESS
    }

    /// Dispatches an LPC request targeting `CONSRV_SERVERDLL_INDEX` (2).
    pub fn dispatch_api(&mut self, request: &CsrApiRequest) -> CsrApiReply {
        match request.api_number.api_index() {
            CONP_ALLOC_CONSOLE => {
                let cols = request.numeric_args.first().copied().unwrap_or(80) as usize;
                let rows = request.numeric_args.get(1).copied().unwrap_or(25) as usize;
                let title = request
                    .text_args
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "Command Prompt".to_string());
                let id = self.create_console(request.client_id.unique_process, cols, rows, title);
                CsrApiReply::ok(id as u64)
            }
            CONP_WRITE_CONSOLE => {
                let Some(console_id) = self.console_for_pid(request.client_id.unique_process) else {
                    return CsrApiReply::err(STATUS_INVALID_HANDLE);
                };
                let text = request
                    .text_args
                    .first()
                    .map(String::as_str)
                    .unwrap_or("");
                let status = self.write_output(console_id, text);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(text.len() as u64)
                } else {
                    CsrApiReply::err(status)
                }
            }
            CONP_SET_TITLE => {
                let Some(console_id) = self.console_for_pid(request.client_id.unique_process) else {
                    return CsrApiReply::err(STATUS_INVALID_HANDLE);
                };
                if let Some(console) = self.consoles.get_mut(&console_id) {
                    if let Some(title) = request.text_args.first() {
                        console.title = title.clone();
                    }
                    CsrApiReply::ok(1)
                } else {
                    CsrApiReply::err(STATUS_INVALID_HANDLE)
                }
            }
            CONP_RESIZE_BUFFER => {
                let Some(console_id) = self.console_for_pid(request.client_id.unique_process) else {
                    return CsrApiReply::err(STATUS_INVALID_HANDLE);
                };
                let cols = request.numeric_args.first().copied().unwrap_or(80) as usize;
                let rows = request.numeric_args.get(1).copied().unwrap_or(25) as usize;
                let status = self.resize_console(console_id, cols, rows);
                if status == STATUS_SUCCESS {
                    CsrApiReply::ok(1)
                } else {
                    CsrApiReply::err(status)
                }
            }
            CONP_READ_CONSOLE_INPUT => {
                let Some(console_id) = self.console_for_pid(request.client_id.unique_process) else {
                    return CsrApiReply::err(STATUS_INVALID_HANDLE);
                };
                let max = request.numeric_args.first().copied().unwrap_or(16) as usize;
                match self.read_input_records(console_id, max) {
                    Ok(recs) => CsrApiReply::ok(recs.len() as u64),
                    Err(status) => CsrApiReply::err(status),
                }
            }
            _ => CsrApiReply::err(STATUS_NOT_IMPLEMENTED),
        }
    }

    pub fn console(&self, console_id: ConsoleId) -> Option<&ConsoleInstance> {
        self.consoles.get(&console_id)
    }

    pub fn console_mut(&mut self, console_id: ConsoleId) -> Option<&mut ConsoleInstance> {
        self.consoles.get_mut(&console_id)
    }

    pub fn console_for_pid(&self, pid: u32) -> Option<ConsoleId> {
        self.pid_to_console.get(&pid).copied()
    }

    pub fn console_count(&self) -> usize {
        self.consoles.len()
    }

    /// Detaches a process and destroys its console if no processes remain.
    pub fn detach_process(&mut self, pid: u32) -> NtStatus {
        let Some(console_id) = self.pid_to_console.remove(&pid) else {
            return STATUS_NOT_FOUND;
        };
        if let Some(console) = self.consoles.get_mut(&console_id) {
            console.attached_pids.retain(|&p| p != pid);
            if console.attached_pids.is_empty() {
                self.consoles.remove(&console_id);
            }
        }
        STATUS_SUCCESS
    }
}

fn process_ground_char(console: &mut ConsoleInstance, ch: char, processed: bool, wrap: bool) {
    if processed {
        match ch {
            '\r' => {
                console.active_buffer_mut().cursor_col = 0;
                return;
            }
            '\n' => {
                let buf = console.active_buffer_mut();
                buf.cursor_col = 0;
                buf.newline();
                return;
            }
            '\x08' => {
                let buf = console.active_buffer_mut();
                buf.cursor_col = buf.cursor_col.saturating_sub(1);
                return;
            }
            '\t' => {
                let next_tab = ((console.active_buffer().cursor_col / 8) + 1) * 8;
                let cols = console.active_buffer().cols;
                let target = next_tab.min(cols.saturating_sub(1));
                while console.active_buffer().cursor_col < target {
                    console.active_buffer_mut().put_char(' ', wrap);
                }
                return;
            }
            '\x07' => {
                console.bell_count += 1;
                return;
            }
            _ => {}
        }
    }
    console.active_buffer_mut().put_char(ch, wrap);
}

fn parse_csi_params(params: &str) -> Vec<usize> {
    if params.is_empty() {
        return Vec::new();
    }
    params
        .split(';')
        .map(|part| part.parse::<usize>().unwrap_or(0))
        .collect()
}

fn execute_csi(console: &mut ConsoleInstance, params_str: &str, private: bool, final_ch: char) {
    let params = parse_csi_params(params_str);

    if private {
        let code = params.first().copied().unwrap_or(0);
        match (code, final_ch) {
            (25, 'h') => console.active_buffer_mut().cursor_visible = true,
            (25, 'l') => console.active_buffer_mut().cursor_visible = false,
            (1049, 'h') => {
                let main_cols = console.active_buffer().cols;
                let main_rows = console.active_buffer().rows;
                let alt_id = console.alt_buffer_id;
                console
                    .buffers
                    .insert(alt_id, ScreenBuffer::new(alt_id, main_cols, main_rows));
                console.active_buffer_id = alt_id;
            }
            (1049, 'l') => {
                console.active_buffer_id = console.main_buffer_id;
            }
            (2004, 'h') => console.bracketed_paste_mode = true,
            (2004, 'l') => console.bracketed_paste_mode = false,
            _ => {}
        }
        return;
    }

    match final_ch {
        'm' => apply_sgr(&mut console.active_buffer_mut().current_attr, &params),
        'H' | 'f' => {
            let row = params.first().copied().unwrap_or(1).max(1) - 1;
            let col = params.get(1).copied().unwrap_or(1).max(1) - 1;
            let buf = console.active_buffer_mut();
            buf.cursor_row = row.min(buf.rows.saturating_sub(1));
            buf.cursor_col = col.min(buf.cols.saturating_sub(1));
        }
        'A' => {
            let n = params.first().copied().unwrap_or(1).max(1);
            let buf = console.active_buffer_mut();
            buf.cursor_row = buf.cursor_row.saturating_sub(n);
        }
        'B' => {
            let n = params.first().copied().unwrap_or(1).max(1);
            let buf = console.active_buffer_mut();
            buf.cursor_row = (buf.cursor_row + n).min(buf.rows.saturating_sub(1));
        }
        'C' => {
            let n = params.first().copied().unwrap_or(1).max(1);
            let buf = console.active_buffer_mut();
            buf.cursor_col = (buf.cursor_col + n).min(buf.cols.saturating_sub(1));
        }
        'D' => {
            let n = params.first().copied().unwrap_or(1).max(1);
            let buf = console.active_buffer_mut();
            buf.cursor_col = buf.cursor_col.saturating_sub(n);
        }
        'G' => {
            let col = params.first().copied().unwrap_or(1).max(1) - 1;
            let buf = console.active_buffer_mut();
            buf.cursor_col = col.min(buf.cols.saturating_sub(1));
        }
        'J' => {
            let mode = params.first().copied().unwrap_or(0);
            let buf = console.active_buffer_mut();
            let blank = ConsoleCell {
                ch: ' ',
                attr: CellAttributes {
                    bg: buf.current_attr.bg,
                    ..CellAttributes::default()
                },
            };
            match mode {
                0 => {
                    let cur_r = buf.cursor_row;
                    let cur_c = buf.cursor_col;
                    if let Some(row) = buf.lines.get_mut(cur_r) {
                        for cell in row.cells.iter_mut().skip(cur_c) {
                            *cell = blank;
                        }
                        row.wrapped = false;
                    }
                    for row in buf.lines.iter_mut().skip(cur_r + 1) {
                        for cell in &mut row.cells {
                            *cell = blank;
                        }
                        row.wrapped = false;
                    }
                }
                1 => {
                    let cur_r = buf.cursor_row;
                    let cur_c = buf.cursor_col;
                    for row in buf.lines.iter_mut().take(cur_r) {
                        for cell in &mut row.cells {
                            *cell = blank;
                        }
                        row.wrapped = false;
                    }
                    if let Some(row) = buf.lines.get_mut(cur_r) {
                        for cell in row.cells.iter_mut().take(cur_c + 1) {
                            *cell = blank;
                        }
                    }
                }
                2 => buf.clear_all(),
                3 => {
                    buf.clear_all();
                    buf.scrollback.clear();
                }
                _ => {}
            }
        }
        'K' => {
            let mode = params.first().copied().unwrap_or(0);
            let buf = console.active_buffer_mut();
            let blank = ConsoleCell {
                ch: ' ',
                attr: CellAttributes {
                    bg: buf.current_attr.bg,
                    ..CellAttributes::default()
                },
            };
            let cur_r = buf.cursor_row;
            let cur_c = buf.cursor_col;
            if let Some(row) = buf.lines.get_mut(cur_r) {
                match mode {
                    0 => {
                        for cell in row.cells.iter_mut().skip(cur_c) {
                            *cell = blank;
                        }
                    }
                    1 => {
                        for cell in row.cells.iter_mut().take(cur_c + 1) {
                            *cell = blank;
                        }
                    }
                    2 => {
                        for cell in &mut row.cells {
                            *cell = blank;
                        }
                    }
                    _ => {}
                }
            }
        }
        's' => {
            let buf = console.active_buffer_mut();
            buf.saved_cursor = (buf.cursor_col, buf.cursor_row);
        }
        'u' => {
            let buf = console.active_buffer_mut();
            let (sc, sr) = buf.saved_cursor;
            buf.cursor_col = sc.min(buf.cols.saturating_sub(1));
            buf.cursor_row = sr.min(buf.rows.saturating_sub(1));
        }
        _ => {}
    }
}

fn apply_sgr(attr: &mut CellAttributes, params: &[usize]) {
    if params.is_empty() {
        *attr = CellAttributes::default();
        return;
    }
    let mut i = 0;
    while i < params.len() {
        match params[i] {
            0 => *attr = CellAttributes::default(),
            1 => attr.bold = true,
            2 => attr.dim = true,
            3 => attr.italic = true,
            4 => attr.underline = true,
            7 => attr.inverse = true,
            9 => attr.strikethrough = true,
            22 => {
                attr.bold = false;
                attr.dim = false;
            }
            23 => attr.italic = false,
            24 => attr.underline = false,
            27 => attr.inverse = false,
            29 => attr.strikethrough = false,
            30..=37 => attr.fg = ConsoleColor::Indexed((params[i] - 30) as u8),
            38 => {
                if i + 2 < params.len() && params[i + 1] == 5 {
                    attr.fg = ConsoleColor::Indexed(params[i + 2].min(255) as u8);
                    i += 2;
                } else if i + 4 < params.len() && params[i + 1] == 2 {
                    attr.fg = ConsoleColor::Rgb(
                        params[i + 2].min(255) as u8,
                        params[i + 3].min(255) as u8,
                        params[i + 4].min(255) as u8,
                    );
                    i += 4;
                }
            }
            39 => attr.fg = ConsoleColor::Default,
            40..=47 => attr.bg = ConsoleColor::Indexed((params[i] - 40) as u8),
            48 => {
                if i + 2 < params.len() && params[i + 1] == 5 {
                    attr.bg = ConsoleColor::Indexed(params[i + 2].min(255) as u8);
                    i += 2;
                } else if i + 4 < params.len() && params[i + 1] == 2 {
                    attr.bg = ConsoleColor::Rgb(
                        params[i + 2].min(255) as u8,
                        params[i + 3].min(255) as u8,
                        params[i + 4].min(255) as u8,
                    );
                    i += 4;
                }
            }
            49 => attr.bg = ConsoleColor::Default,
            90..=97 => attr.fg = ConsoleColor::Indexed((params[i] - 90 + 8) as u8),
            100..=107 => attr.bg = ConsoleColor::Indexed((params[i] - 100 + 8) as u8),
            _ => {}
        }
        i += 1;
    }
}

fn execute_osc(console: &mut ConsoleInstance, buffer: &str) {
    if let Some((cmd, value)) = buffer.split_once(';') {
        if cmd == "0" || cmd == "2" {
            console.title = value.to_string();
        }
    }
}
