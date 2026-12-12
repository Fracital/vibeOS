//! Windows Session 0 and Session 1 core user-mode boot processes:
//! - `WinInitHost` (`wininit.exe`)
//! - `LocalSessionManager` (`lsm.exe`)
//! - `FontDriverHost` (`fontdrvhost.exe` UMFD)
//! - `ShellInfraHost` (`sihost.exe` + `RuntimeBroker.exe` + `ctfmon.exe`)

use std::collections::{BTreeMap, BTreeSet};

// ---------------------------------------------------------------------------
// Common Win32 status and error constants
// ---------------------------------------------------------------------------

pub type Win32Error = u32;
pub type Win32Result<T> = Result<T, Win32Error>;

pub const ERROR_SUCCESS: Win32Error = 0;
pub const ERROR_FILE_NOT_FOUND: Win32Error = 2;
pub const ERROR_ACCESS_DENIED: Win32Error = 5;
pub const ERROR_INVALID_HANDLE: Win32Error = 6;
pub const ERROR_INVALID_PARAMETER: Win32Error = 87;
pub const ERROR_ALREADY_EXISTS: Win32Error = 183;
pub const ERROR_SHUTDOWN_IN_PROGRESS: Win32Error = 1115;
pub const ERROR_NO_SHUTDOWN_IN_PROGRESS: Win32Error = 1116;
pub const ERROR_NOT_FOUND: Win32Error = 1168;
pub const ERROR_INVALID_STATE: Win32Error = 5023;

// Shutdown reason flags (reason.h)
pub const SHTDN_REASON_MAJOR_OTHER: u32 = 0x0000_0000;
pub const SHTDN_REASON_MAJOR_OPERATINGSYSTEM: u32 = 0x0002_0000;
pub const SHTDN_REASON_MAJOR_APPLICATION: u32 = 0x0004_0000;
pub const SHTDN_REASON_MINOR_UPGRADE: u32 = 0x0000_0003;
pub const SHTDN_REASON_MINOR_RECONFIG: u32 = 0x0000_0004;
pub const SHTDN_REASON_MINOR_MAINTENANCE: u32 = 0x0000_0001;
pub const SHTDN_REASON_FLAG_PLANNED: u32 = 0x8000_0000;

// WTS constants (wtsapi32.h / winuser.h)
pub const WTS_CURRENT_SERVER_HANDLE: u64 = 0;
pub const WTS_CURRENT_SESSION: u32 = 0xFFFF_FFFF;

pub const WTS_PROTOCOL_TYPE_CONSOLE: u16 = 0;
pub const WTS_PROTOCOL_TYPE_ICA: u16 = 1;
pub const WTS_PROTOCOL_TYPE_RDP: u16 = 2;

pub const NOTIFY_FOR_THIS_SESSION: u32 = 0;
pub const NOTIFY_FOR_ALL_SESSIONS: u32 = 1;

pub const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
pub const WTS_CONSOLE_CONNECT: u32 = 0x1;
pub const WTS_CONSOLE_DISCONNECT: u32 = 0x2;
pub const WTS_REMOTE_CONNECT: u32 = 0x3;
pub const WTS_REMOTE_DISCONNECT: u32 = 0x4;
pub const WTS_SESSION_LOGON: u32 = 0x5;
pub const WTS_SESSION_LOGOFF: u32 = 0x6;
pub const WTS_SESSION_LOCK: u32 = 0x7;
pub const WTS_SESSION_UNLOCK: u32 = 0x8;
pub const WTS_SESSION_REMOTE_CONTROL: u32 = 0x9;
pub const WTS_SESSION_CREATE: u32 = 0xA;
pub const WTS_SESSION_TERMINATE: u32 = 0xB;

// Standard Windows HKL (keyboard layout) identifiers
pub type Hkl = u32;

pub const HKL_EN_US: Hkl = 0x0409_0409;
pub const HKL_EN_GB: Hkl = 0x0809_0809;
pub const HKL_DE_DE: Hkl = 0x0407_0407;
pub const HKL_FR_FR: Hkl = 0x040C_040C;
pub const HKL_JA_JP: Hkl = 0x0411_0411;
pub const HKL_ZH_CN: Hkl = 0x0804_0804;
pub const HKL_KO_KR: Hkl = 0x0412_0412;

// ---------------------------------------------------------------------------
// 1. WinInitHost (wininit.exe)
// ---------------------------------------------------------------------------

/// NT Object Manager object type created during Session 0 bootstrap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NtObjectKind {
    Directory,
    Event,
    Mutant,
    Section,
    SymbolicLink,
    AlpcPort,
}

/// Lifecycle state of a process spawned by `wininit.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessRunState {
    Starting,
    Running,
    Stopping,
    Terminated,
}

/// Process record tracked by `WinInitHost`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionProcess {
    pub pid: u32,
    pub parent_pid: u32,
    pub session_id: u32,
    pub image_name: String,
    pub command_line: String,
    pub account_sid: String,
    pub integrity_level: &'static str,
    pub state: ProcessRunState,
    pub start_time_us: u64,
    pub exit_code: Option<u32>,
}

/// Parameters for `InitiateSystemShutdownEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutdownRequest {
    pub machine_name: Option<String>,
    pub message: Option<String>,
    pub timeout_secs: u32,
    pub force_apps_closed: bool,
    pub reboot_after_shutdown: bool,
    pub reason: u32,
}

impl Default for ShutdownRequest {
    fn default() -> Self {
        Self {
            machine_name: None,
            message: None,
            timeout_secs: 30,
            force_apps_closed: false,
            reboot_after_shutdown: false,
            reason: SHTDN_REASON_MAJOR_OPERATINGSYSTEM
                | SHTDN_REASON_MINOR_MAINTENANCE
                | SHTDN_REASON_FLAG_PLANNED,
        }
    }
}

/// Current state of the `wininit.exe` shutdown state machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShutdownState {
    Idle,
    Pending {
        remaining_secs: u32,
        reboot: bool,
        force: bool,
        reason: u32,
        message: Option<String>,
    },
    Aborted,
    Completed {
        reboot: bool,
        reason: u32,
    },
}

/// `wininit.exe`: Windows Start-Up Application (Session 0 bootstrapper).
///
/// Creates the global and Session 0 NT object directories (`\BaseNamedObjects`,
/// `\Sessions\0`, etc.), spawns `services.exe`, `lsass.exe`, and
/// `fontdrvhost.exe` (plus `lsm.exe` when requested), and handles clean
/// `InitiateSystemShutdownEx` / `AbortSystemShutdown` lifecycles.
#[derive(Debug, Clone)]
pub struct WinInitHost {
    pub pid: u32,
    pub session_id: u32,
    pub bootstrapped: bool,
    pub boot_tick_us: u64,
    next_pid: u32,
    objects: BTreeMap<String, NtObjectKind>,
    processes: Vec<SessionProcess>,
    shutdown_state: ShutdownState,
}

impl Default for WinInitHost {
    fn default() -> Self {
        Self::new(440)
    }
}

impl WinInitHost {
    pub fn new(pid: u32) -> Self {
        Self {
            pid,
            session_id: 0,
            bootstrapped: false,
            boot_tick_us: 0,
            next_pid: pid.saturating_add(40),
            objects: BTreeMap::new(),
            processes: Vec::new(),
            shutdown_state: ShutdownState::Idle,
        }
    }

    /// Bootstraps Session 0: creates `\BaseNamedObjects`, `\Sessions\0`,
    /// standard NT object directories, and spawns `services.exe`, `lsass.exe`,
    /// `fontdrvhost.exe`, and optionally `lsm.exe`.
    pub fn bootstrap_session0(
        &mut self,
        spawn_lsm: bool,
        spawn_umfd: bool,
        start_tick_us: u64,
    ) -> Win32Result<Vec<u32>> {
        if self.bootstrapped {
            return Err(ERROR_ALREADY_EXISTS);
        }

        self.boot_tick_us = start_tick_us;

        // Populate required NT Object Manager namespace entries.
        let dirs = [
            "\\BaseNamedObjects",
            "\\Sessions",
            "\\Sessions\\0",
            "\\Sessions\\0\\BaseNamedObjects",
            "\\Sessions\\0\\DosDevices",
            "\\RPC Control",
            "\\Security",
            "\\KnownDlls",
            "\\Windows",
        ];
        for path in dirs {
            self.objects.insert(path.to_string(), NtObjectKind::Directory);
        }
        self.objects.insert(
            "\\BaseNamedObjects\\Session0Initialized".to_string(),
            NtObjectKind::Event,
        );
        self.objects.insert(
            "\\RPC Control\\InitShutdown".to_string(),
            NtObjectKind::AlpcPort,
        );
        self.objects.insert(
            "\\Security\\LSA_AUTHENTICATION_INITIALIZED".to_string(),
            NtObjectKind::Event,
        );

        let mut spawned_pids = Vec::new();

        // 1. services.exe (Service Control Manager)
        let scm_pid = self.spawn_system_process(
            "services.exe",
            "C:\\Windows\\System32\\services.exe",
            "S-1-5-18",
            "System",
            start_tick_us + 20,
        );
        spawned_pids.push(scm_pid);

        // 2. lsass.exe (Local Security Authority Subsystem)
        let lsa_pid = self.spawn_system_process(
            "lsass.exe",
            "C:\\Windows\\System32\\lsass.exe",
            "S-1-5-18",
            "System",
            start_tick_us + 40,
        );
        spawned_pids.push(lsa_pid);

        // 3. lsm.exe (Local Session Manager)
        if spawn_lsm {
            let lsm_pid = self.spawn_system_process(
                "lsm.exe",
                "C:\\Windows\\System32\\lsm.exe",
                "S-1-5-18",
                "System",
                start_tick_us + 55,
            );
            spawned_pids.push(lsm_pid);
        }

        // 4. fontdrvhost.exe (UMFD-0 User-Mode Font Driver Host)
        if spawn_umfd {
            let umfd_pid = self.spawn_system_process(
                "fontdrvhost.exe",
                "fontdrvhost.exe",
                "S-1-5-96-0-0",
                "Untrusted",
                start_tick_us + 70,
            );
            spawned_pids.push(umfd_pid);
        }

        self.bootstrapped = true;
        Ok(spawned_pids)
    }

    pub fn spawn_system_process(
        &mut self,
        image_name: &str,
        command_line: &str,
        account_sid: &str,
        integrity_level: &'static str,
        start_time_us: u64,
    ) -> u32 {
        let pid = self.next_pid;
        self.next_pid = self.next_pid.saturating_add(4);
        self.processes.push(SessionProcess {
            pid,
            parent_pid: self.pid,
            session_id: self.session_id,
            image_name: image_name.to_string(),
            command_line: command_line.to_string(),
            account_sid: account_sid.to_string(),
            integrity_level,
            state: ProcessRunState::Running,
            start_time_us,
            exit_code: None,
        });
        pid
    }

    pub fn create_named_object(&mut self, path: &str, kind: NtObjectKind) -> Win32Result<()> {
        if !path.starts_with('\\') || path.len() < 2 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        if self.objects.contains_key(path) {
            return Err(ERROR_ALREADY_EXISTS);
        }
        self.objects.insert(path.to_string(), kind);
        Ok(())
    }

    pub fn object_exists(&self, path: &str) -> bool {
        self.objects.contains_key(path)
    }

    pub fn object_kind(&self, path: &str) -> Option<NtObjectKind> {
        self.objects.get(path).copied()
    }

    pub fn objects(&self) -> &BTreeMap<String, NtObjectKind> {
        &self.objects
    }

    pub fn processes(&self) -> &[SessionProcess] {
        &self.processes
    }

    pub fn find_process(&self, image_name: &str) -> Option<&SessionProcess> {
        self.processes
            .iter()
            .find(|p| p.image_name.eq_ignore_ascii_case(image_name))
    }

    pub fn shutdown_state(&self) -> &ShutdownState {
        &self.shutdown_state
    }

    /// `InitiateSystemShutdownEx` implementation.
    pub fn initiate_system_shutdown_ex(&mut self, request: ShutdownRequest) -> Win32Result<()> {
        match self.shutdown_state {
            ShutdownState::Pending { .. } | ShutdownState::Completed { .. } => {
                return Err(ERROR_SHUTDOWN_IN_PROGRESS);
            }
            ShutdownState::Idle | ShutdownState::Aborted => {}
        }

        if request.timeout_secs == 0 {
            self.commit_shutdown(request.reboot_after_shutdown, request.reason);
        } else {
            self.shutdown_state = ShutdownState::Pending {
                remaining_secs: request.timeout_secs,
                reboot: request.reboot_after_shutdown,
                force: request.force_apps_closed,
                reason: request.reason,
                message: request.message,
            };
        }
        Ok(())
    }

    /// `AbortSystemShutdown` implementation.
    pub fn abort_system_shutdown(&mut self, _machine_name: Option<&str>) -> Win32Result<()> {
        match self.shutdown_state {
            ShutdownState::Pending { .. } => {
                self.shutdown_state = ShutdownState::Aborted;
                Ok(())
            }
            _ => Err(ERROR_NO_SHUTDOWN_IN_PROGRESS),
        }
    }

    /// Advances a pending shutdown countdown by `elapsed_secs`.
    pub fn tick_shutdown(&mut self, elapsed_secs: u32) -> ShutdownState {
        let next = match &self.shutdown_state {
            ShutdownState::Pending {
                remaining_secs,
                reboot,
                force,
                reason,
                message,
            } => {
                if elapsed_secs >= *remaining_secs {
                    self.commit_shutdown(*reboot, *reason);
                    return self.shutdown_state.clone();
                }
                ShutdownState::Pending {
                    remaining_secs: remaining_secs - elapsed_secs,
                    reboot: *reboot,
                    force: *force,
                    reason: *reason,
                    message: message.clone(),
                }
            }
            other => other.clone(),
        };
        self.shutdown_state = next.clone();
        next
    }

    fn commit_shutdown(&mut self, reboot: bool, reason: u32) {
        // Terminate Session 0 children in reverse startup order.
        for proc_entry in self.processes.iter_mut().rev() {
            if proc_entry.state == ProcessRunState::Running
                || proc_entry.state == ProcessRunState::Starting
            {
                proc_entry.state = ProcessRunState::Terminated;
                proc_entry.exit_code = Some(0);
            }
        }
        self.shutdown_state = ShutdownState::Completed { reboot, reason };
    }
}

// ---------------------------------------------------------------------------
// 2. LocalSessionManager (lsm.exe)
// ---------------------------------------------------------------------------

/// `WTS_CONNECTSTATE_CLASS` from `wtsapi32.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WtsConnectState {
    Active = 0,
    Connected = 1,
    ConnectQuery = 2,
    Shadow = 3,
    Disconnected = 4,
    Idle = 5,
    Listen = 6,
    Reset = 7,
    Down = 8,
    Init = 9,
}

/// `WTS_INFO_CLASS` subset for `WTSQuerySessionInformation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WtsInfoClass {
    InitialProgram,
    ApplicationName,
    WorkingDirectory,
    SessionId,
    UserName,
    WinStationName,
    DomainName,
    ConnectState,
    ClientBuildNumber,
    ClientName,
    ClientDisplay,
    ClientProtocolType,
    IsRemoteSession,
    SessionFlags,
}

/// Typed return value for `WTSQuerySessionInformation`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WtsInfoValue {
    String(String),
    U32(u32),
    U16(u16),
    Bool(bool),
    ConnectState(WtsConnectState),
    Display {
        horizontal_res: u32,
        vertical_res: u32,
        color_depth: u32,
    },
}

/// Summary entry returned by `WTSEnumerateSessions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsSessionInfo {
    pub session_id: u32,
    pub win_station_name: String,
    pub state: WtsConnectState,
}

/// Full session record maintained by `lsm.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WtsSession {
    pub session_id: u32,
    pub win_station_name: String,
    pub state: WtsConnectState,
    pub user_name: String,
    pub domain_name: String,
    pub client_name: String,
    pub client_build_number: u32,
    pub client_protocol_type: u16,
    pub horizontal_res: u32,
    pub vertical_res: u32,
    pub color_depth: u32,
    pub is_interactive: bool,
    pub is_locked: bool,
    pub desktop_name: String,
    pub initial_program: String,
    pub working_directory: String,
}

/// Registered `WTSRegisterSessionNotification` listener.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionNotificationRegistration {
    pub hwnd: u64,
    pub session_id: u32,
    pub flags: u32,
}

/// Delivered `WM_WTSSESSION_CHANGE` event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionNotification {
    pub hwnd: u64,
    pub message: u32,
    pub event_code: u32,
    pub session_id: u32,
}

/// `lsm.exe`: Local Session Manager.
///
/// Manages the multi-session table (Session 0 non-interactive Services +
/// Session 1 interactive Console + optional additional sessions for Fast User
/// Switching / RDP), `WTSEnumerateSessions`, `WTSQuerySessionInformation`,
/// `WTSRegisterSessionNotification`, and the Lock/Unlock/Switch state machine.
#[derive(Debug, Clone)]
pub struct LocalSessionManager {
    sessions: BTreeMap<u32, WtsSession>,
    active_console_session: u32,
    next_session_id: u32,
    registrations: Vec<SessionNotificationRegistration>,
    notifications: Vec<SessionNotification>,
    session0_isolated: bool,
}

impl Default for LocalSessionManager {
    fn default() -> Self {
        Self::new(true)
    }
}

impl LocalSessionManager {
    /// Creates an LSM instance.
    ///
    /// When `session0_isolated` is true (Windows Vista and later), Session 0 is
    /// non-interactive (`Services`) and Session 1 is the interactive `Console`.
    /// When false (Windows NT4/2000/XP), Session 0 is the interactive `Console`.
    pub fn new(session0_isolated: bool) -> Self {
        let mut sessions = BTreeMap::new();
        if session0_isolated {
            sessions.insert(
                0,
                WtsSession {
                    session_id: 0,
                    win_station_name: "Services".to_string(),
                    state: WtsConnectState::Disconnected,
                    user_name: String::new(),
                    domain_name: String::new(),
                    client_name: String::new(),
                    client_build_number: 0,
                    client_protocol_type: WTS_PROTOCOL_TYPE_CONSOLE,
                    horizontal_res: 0,
                    vertical_res: 0,
                    color_depth: 0,
                    is_interactive: false,
                    is_locked: false,
                    desktop_name: "Service-0x0-3e7$".to_string(),
                    initial_program: String::new(),
                    working_directory: String::new(),
                },
            );
            sessions.insert(
                1,
                WtsSession {
                    session_id: 1,
                    win_station_name: "Console".to_string(),
                    state: WtsConnectState::Active,
                    user_name: String::new(),
                    domain_name: String::new(),
                    client_name: String::new(),
                    client_build_number: 0,
                    client_protocol_type: WTS_PROTOCOL_TYPE_CONSOLE,
                    horizontal_res: 1920,
                    vertical_res: 1080,
                    color_depth: 32,
                    is_interactive: true,
                    is_locked: false,
                    desktop_name: "Default".to_string(),
                    initial_program: "explorer.exe".to_string(),
                    working_directory: "C:\\Users\\Default".to_string(),
                },
            );
            Self {
                sessions,
                active_console_session: 1,
                next_session_id: 2,
                registrations: Vec::new(),
                notifications: Vec::new(),
                session0_isolated: true,
            }
        } else {
            sessions.insert(
                0,
                WtsSession {
                    session_id: 0,
                    win_station_name: "Console".to_string(),
                    state: WtsConnectState::Active,
                    user_name: String::new(),
                    domain_name: String::new(),
                    client_name: String::new(),
                    client_build_number: 0,
                    client_protocol_type: WTS_PROTOCOL_TYPE_CONSOLE,
                    horizontal_res: 1024,
                    vertical_res: 768,
                    color_depth: 32,
                    is_interactive: true,
                    is_locked: false,
                    desktop_name: "Default".to_string(),
                    initial_program: "explorer.exe".to_string(),
                    working_directory: "C:\\Documents and Settings\\Default User".to_string(),
                },
            );
            Self {
                sessions,
                active_console_session: 0,
                next_session_id: 1,
                registrations: Vec::new(),
                notifications: Vec::new(),
                session0_isolated: false,
            }
        }
    }

    pub fn session0_isolated(&self) -> bool {
        self.session0_isolated
    }

    /// `WTSGetActiveConsoleSessionId`.
    pub fn active_console_session_id(&self) -> u32 {
        self.active_console_session
    }

    pub fn get_session(&self, session_id: u32) -> Option<&WtsSession> {
        let resolved = self.resolve_session_id(session_id);
        self.sessions.get(&resolved)
    }

    /// Creates a new interactive user session (for Fast User Switching or RDP).
    pub fn create_session(
        &mut self,
        win_station_name: &str,
        protocol_type: u16,
        user_name: &str,
        domain_name: &str,
    ) -> u32 {
        let id = self.next_session_id;
        self.next_session_id = self.next_session_id.saturating_add(1);
        let state = if protocol_type == WTS_PROTOCOL_TYPE_RDP {
            WtsConnectState::Active
        } else {
            WtsConnectState::Connected
        };
        let session = WtsSession {
            session_id: id,
            win_station_name: win_station_name.to_string(),
            state,
            user_name: user_name.to_string(),
            domain_name: domain_name.to_string(),
            client_name: if protocol_type == WTS_PROTOCOL_TYPE_RDP {
                format!("RDP-CLIENT-{id}")
            } else {
                String::new()
            },
            client_build_number: if protocol_type == WTS_PROTOCOL_TYPE_RDP {
                26100
            } else {
                0
            },
            client_protocol_type: protocol_type,
            horizontal_res: 1920,
            vertical_res: 1080,
            color_depth: 32,
            is_interactive: true,
            is_locked: false,
            desktop_name: "Default".to_string(),
            initial_program: "explorer.exe".to_string(),
            working_directory: format!("C:\\Users\\{user_name}"),
        };
        self.sessions.insert(id, session);
        self.dispatch_event(WTS_SESSION_CREATE, id);
        if !user_name.is_empty() {
            self.dispatch_event(WTS_SESSION_LOGON, id);
        }
        id
    }

    /// `WTSEnumerateSessions`.
    pub fn wts_enumerate_sessions(&self) -> Vec<WtsSessionInfo> {
        self.sessions
            .values()
            .map(|s| WtsSessionInfo {
                session_id: s.session_id,
                win_station_name: s.win_station_name.clone(),
                state: s.state,
            })
            .collect()
    }

    /// `WTSQuerySessionInformation`.
    pub fn wts_query_session_information(
        &self,
        session_id: u32,
        info_class: WtsInfoClass,
    ) -> Win32Result<WtsInfoValue> {
        let resolved = self.resolve_session_id(session_id);
        let session = self.sessions.get(&resolved).ok_or(ERROR_NOT_FOUND)?;
        let value = match info_class {
            WtsInfoClass::InitialProgram => WtsInfoValue::String(session.initial_program.clone()),
            WtsInfoClass::ApplicationName => WtsInfoValue::String(session.initial_program.clone()),
            WtsInfoClass::WorkingDirectory => {
                WtsInfoValue::String(session.working_directory.clone())
            }
            WtsInfoClass::SessionId => WtsInfoValue::U32(session.session_id),
            WtsInfoClass::UserName => WtsInfoValue::String(session.user_name.clone()),
            WtsInfoClass::WinStationName => WtsInfoValue::String(session.win_station_name.clone()),
            WtsInfoClass::DomainName => WtsInfoValue::String(session.domain_name.clone()),
            WtsInfoClass::ConnectState => WtsInfoValue::ConnectState(session.state),
            WtsInfoClass::ClientBuildNumber => WtsInfoValue::U32(session.client_build_number),
            WtsInfoClass::ClientName => WtsInfoValue::String(session.client_name.clone()),
            WtsInfoClass::ClientDisplay => WtsInfoValue::Display {
                horizontal_res: session.horizontal_res,
                vertical_res: session.vertical_res,
                color_depth: session.color_depth,
            },
            WtsInfoClass::ClientProtocolType => WtsInfoValue::U16(session.client_protocol_type),
            WtsInfoClass::IsRemoteSession => {
                WtsInfoValue::Bool(session.client_protocol_type != WTS_PROTOCOL_TYPE_CONSOLE)
            }
            WtsInfoClass::SessionFlags => {
                // WTS_SESSIONSTATE_LOCK = 0, WTS_SESSIONSTATE_UNLOCK = 1
                WtsInfoValue::U32(if session.is_locked { 0 } else { 1 })
            }
        };
        Ok(value)
    }

    /// `WTSRegisterSessionNotification`.
    pub fn wts_register_session_notification(
        &mut self,
        hwnd: u64,
        session_id: u32,
        flags: u32,
    ) -> Win32Result<()> {
        if hwnd == 0 || (flags != NOTIFY_FOR_THIS_SESSION && flags != NOTIFY_FOR_ALL_SESSIONS) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let resolved = self.resolve_session_id(session_id);
        if !self.sessions.contains_key(&resolved) {
            return Err(ERROR_NOT_FOUND);
        }
        if let Some(existing) = self.registrations.iter_mut().find(|r| r.hwnd == hwnd) {
            existing.session_id = resolved;
            existing.flags = flags;
        } else {
            self.registrations.push(SessionNotificationRegistration {
                hwnd,
                session_id: resolved,
                flags,
            });
        }
        Ok(())
    }

    /// `WTSUnRegisterSessionNotification`.
    pub fn wts_unregister_session_notification(&mut self, hwnd: u64) -> Win32Result<()> {
        let before = self.registrations.len();
        self.registrations.retain(|r| r.hwnd != hwnd);
        if self.registrations.len() == before {
            return Err(ERROR_NOT_FOUND);
        }
        Ok(())
    }

    /// Logs a user onto an interactive session.
    pub fn logon_user(
        &mut self,
        session_id: u32,
        user_name: &str,
        domain_name: &str,
    ) -> Win32Result<()> {
        let resolved = self.resolve_session_id(session_id);
        let session = self.sessions.get_mut(&resolved).ok_or(ERROR_NOT_FOUND)?;
        if !session.is_interactive {
            return Err(ERROR_ACCESS_DENIED);
        }
        session.user_name = user_name.to_string();
        session.domain_name = domain_name.to_string();
        session.working_directory = format!("C:\\Users\\{user_name}");
        session.is_locked = false;
        session.desktop_name = "Default".to_string();
        self.dispatch_event(WTS_SESSION_LOGON, resolved);
        Ok(())
    }

    /// Locks an interactive session (`Win+L` / `LockWorkStation`).
    pub fn lock_session(&mut self, session_id: u32) -> Win32Result<()> {
        let resolved = self.resolve_session_id(session_id);
        let session = self.sessions.get_mut(&resolved).ok_or(ERROR_NOT_FOUND)?;
        if !session.is_interactive {
            return Err(ERROR_ACCESS_DENIED);
        }
        if session.is_locked {
            return Err(ERROR_INVALID_STATE);
        }
        session.is_locked = true;
        session.desktop_name = "Winlogon".to_string();
        self.dispatch_event(WTS_SESSION_LOCK, resolved);
        Ok(())
    }

    /// Unlocks a previously locked interactive session.
    pub fn unlock_session(&mut self, session_id: u32) -> Win32Result<()> {
        let resolved = self.resolve_session_id(session_id);
        let session = self.sessions.get_mut(&resolved).ok_or(ERROR_NOT_FOUND)?;
        if !session.is_interactive {
            return Err(ERROR_ACCESS_DENIED);
        }
        if !session.is_locked {
            return Err(ERROR_INVALID_STATE);
        }
        session.is_locked = false;
        session.desktop_name = "Default".to_string();
        self.dispatch_event(WTS_SESSION_UNLOCK, resolved);
        Ok(())
    }

    /// Fast User Switch: disconnects the current console session and attaches
    /// `target_session_id` to the physical console.
    pub fn fast_user_switch(&mut self, target_session_id: u32) -> Win32Result<()> {
        let target = self
            .sessions
            .get(&target_session_id)
            .ok_or(ERROR_NOT_FOUND)?;
        if !target.is_interactive {
            return Err(ERROR_ACCESS_DENIED);
        }
        let previous_id = self.active_console_session;
        if previous_id == target_session_id {
            return Ok(());
        }

        if let Some(prev) = self.sessions.get_mut(&previous_id) {
            prev.state = WtsConnectState::Disconnected;
            prev.win_station_name = format!("Disconnected-{previous_id}");
            prev.is_locked = true;
            prev.desktop_name = "Winlogon".to_string();
        }
        self.dispatch_event(WTS_CONSOLE_DISCONNECT, previous_id);

        if let Some(next) = self.sessions.get_mut(&target_session_id) {
            next.state = WtsConnectState::Active;
            next.win_station_name = "Console".to_string();
            next.client_protocol_type = WTS_PROTOCOL_TYPE_CONSOLE;
            next.is_locked = false;
            next.desktop_name = "Default".to_string();
        }
        self.active_console_session = target_session_id;
        self.dispatch_event(WTS_CONSOLE_CONNECT, target_session_id);
        Ok(())
    }

    /// Logs off and terminates an interactive session (Session 0 cannot be logged off).
    pub fn logoff_session(&mut self, session_id: u32) -> Win32Result<()> {
        let resolved = self.resolve_session_id(session_id);
        if resolved == 0 && self.session0_isolated {
            return Err(ERROR_ACCESS_DENIED);
        }
        if !self.sessions.contains_key(&resolved) {
            return Err(ERROR_NOT_FOUND);
        }
        self.dispatch_event(WTS_SESSION_LOGOFF, resolved);
        self.dispatch_event(WTS_SESSION_TERMINATE, resolved);
        self.sessions.remove(&resolved);
        self.registrations.retain(|r| r.session_id != resolved);
        Ok(())
    }

    pub fn pending_notifications(&self) -> &[SessionNotification] {
        &self.notifications
    }

    pub fn drain_notifications(&mut self) -> Vec<SessionNotification> {
        std::mem::take(&mut self.notifications)
    }

    fn resolve_session_id(&self, session_id: u32) -> u32 {
        if session_id == WTS_CURRENT_SESSION {
            self.active_console_session
        } else {
            session_id
        }
    }

    fn dispatch_event(&mut self, event_code: u32, session_id: u32) {
        for reg in &self.registrations {
            let matches = reg.flags == NOTIFY_FOR_ALL_SESSIONS || reg.session_id == session_id;
            if matches {
                self.notifications.push(SessionNotification {
                    hwnd: reg.hwnd,
                    message: WM_WTSSESSION_CHANGE,
                    event_code,
                    session_id,
                });
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 3. FontDriverHost (fontdrvhost.exe UMFD)
// ---------------------------------------------------------------------------

/// Supported font container formats in `fontdrvhost.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontFormat {
    TrueType,
    OpenType,
    TrueTypeCollection,
    BitmapFon,
}

/// Registered font face descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontFaceRecord {
    pub family: String,
    pub style: String,
    pub file_name: String,
    pub format: FontFormat,
    pub weight: u16,
    pub units_per_em: u16,
    pub ascent: i16,
    pub descent: i16,
    pub line_gap: i16,
    pub cap_height: i16,
    pub x_height: i16,
    pub avg_char_width: u16,
    pub max_char_width: u16,
    pub is_fixed_pitch: bool,
    pub is_symbol_font: bool,
    pub face_count: u16,
    pub bitmap_sizes_px: Vec<u16>,
}

/// Cached glyph metrics at a specific pixel size (`ppem`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GlyphMetrics {
    pub codepoint: char,
    pub glyph_index: u16,
    pub ppem: u16,
    pub advance_width: u16,
    pub left_side_bearing: i16,
    pub right_side_bearing: i16,
    pub bbox_width: u16,
    pub bbox_height: u16,
    pub ascent_px: i16,
    pub descent_px: i16,
}

/// Measured string dimensions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextExtent {
    pub width_px: u32,
    pub height_px: u32,
    pub baseline_px: i32,
}

/// `fontdrvhost.exe`: User-Mode Font Driver Host (UMFD).
///
/// Hosts the system font registry (`.ttf`, `.otf`, `.ttc`, `.fon`) and a
/// deterministic glyph metric cache for standard Windows UI, console, and
/// symbol/icon fonts.
#[derive(Debug, Clone)]
pub struct FontDriverHost {
    pub session_id: u32,
    pub account_name: String,
    faces: BTreeMap<String, FontFaceRecord>,
    glyph_cache: BTreeMap<(String, u16, char), GlyphMetrics>,
    cache_hits: u64,
    cache_misses: u64,
}

impl Default for FontDriverHost {
    fn default() -> Self {
        Self::new_with_system_fonts(1)
    }
}

impl FontDriverHost {
    pub fn new_with_system_fonts(session_id: u32) -> Self {
        let mut host = Self {
            session_id,
            account_name: format!("Font Driver Host\\UMFD-{session_id}"),
            faces: BTreeMap::new(),
            glyph_cache: BTreeMap::new(),
            cache_hits: 0,
            cache_misses: 0,
        };
        host.register_builtin_windows_fonts();
        host
    }

    fn register_builtin_windows_fonts(&mut self) {
        let builtins = [
            FontFaceRecord {
                family: "Segoe UI".to_string(),
                style: "Regular".to_string(),
                file_name: "segoeui.ttf".to_string(),
                format: FontFormat::TrueType,
                weight: 400,
                units_per_em: 2048,
                ascent: 2210,
                descent: -514,
                line_gap: 0,
                cap_height: 1434,
                x_height: 1024,
                avg_char_width: 902,
                max_char_width: 2458,
                is_fixed_pitch: false,
                is_symbol_font: false,
                face_count: 1,
                bitmap_sizes_px: Vec::new(),
            },
            FontFaceRecord {
                family: "Tahoma".to_string(),
                style: "Regular".to_string(),
                file_name: "tahoma.ttf".to_string(),
                format: FontFormat::TrueType,
                weight: 400,
                units_per_em: 2048,
                ascent: 2049,
                descent: -423,
                line_gap: 0,
                cap_height: 1489,
                x_height: 1117,
                avg_char_width: 909,
                max_char_width: 2420,
                is_fixed_pitch: false,
                is_symbol_font: false,
                face_count: 1,
                bitmap_sizes_px: Vec::new(),
            },
            FontFaceRecord {
                family: "MS Sans Serif".to_string(),
                style: "Regular".to_string(),
                file_name: "sserife.fon".to_string(),
                format: FontFormat::BitmapFon,
                weight: 400,
                units_per_em: 16,
                ascent: 13,
                descent: -3,
                line_gap: 0,
                cap_height: 10,
                x_height: 7,
                avg_char_width: 7,
                max_char_width: 14,
                is_fixed_pitch: false,
                is_symbol_font: false,
                face_count: 6,
                bitmap_sizes_px: vec![8, 10, 12, 14, 18, 24],
            },
            FontFaceRecord {
                family: "Consolas".to_string(),
                style: "Regular".to_string(),
                file_name: "consola.ttf".to_string(),
                format: FontFormat::TrueType,
                weight: 400,
                units_per_em: 2048,
                ascent: 1521,
                descent: -498,
                line_gap: 379,
                cap_height: 1307,
                x_height: 1004,
                avg_char_width: 1126,
                max_char_width: 1126,
                is_fixed_pitch: true,
                is_symbol_font: false,
                face_count: 1,
                bitmap_sizes_px: Vec::new(),
            },
            FontFaceRecord {
                family: "Fixedsys".to_string(),
                style: "Regular".to_string(),
                file_name: "vgafix.fon".to_string(),
                format: FontFormat::BitmapFon,
                weight: 400,
                units_per_em: 16,
                ascent: 12,
                descent: -3,
                line_gap: 0,
                cap_height: 10,
                x_height: 8,
                avg_char_width: 8,
                max_char_width: 8,
                is_fixed_pitch: true,
                is_symbol_font: false,
                face_count: 1,
                bitmap_sizes_px: vec![15, 16],
            },
            FontFaceRecord {
                family: "Marlett".to_string(),
                style: "Regular".to_string(),
                file_name: "marlett.ttf".to_string(),
                format: FontFormat::TrueType,
                weight: 400,
                units_per_em: 2048,
                ascent: 2048,
                descent: 0,
                line_gap: 0,
                cap_height: 2048,
                x_height: 2048,
                avg_char_width: 2048,
                max_char_width: 2048,
                is_fixed_pitch: true,
                is_symbol_font: true,
                face_count: 1,
                bitmap_sizes_px: Vec::new(),
            },
            FontFaceRecord {
                family: "Segoe MDL2 Assets".to_string(),
                style: "Regular".to_string(),
                file_name: "segmdl2.ttf".to_string(),
                format: FontFormat::TrueType,
                weight: 400,
                units_per_em: 2048,
                ascent: 2048,
                descent: 0,
                line_gap: 0,
                cap_height: 2048,
                x_height: 2048,
                avg_char_width: 2048,
                max_char_width: 2048,
                is_fixed_pitch: true,
                is_symbol_font: true,
                face_count: 1,
                bitmap_sizes_px: Vec::new(),
            },
            FontFaceRecord {
                family: "Segoe Fluent Icons".to_string(),
                style: "Regular".to_string(),
                file_name: "SegoeIcons.ttf".to_string(),
                format: FontFormat::TrueType,
                weight: 400,
                units_per_em: 2048,
                ascent: 2048,
                descent: 0,
                line_gap: 0,
                cap_height: 2048,
                x_height: 2048,
                avg_char_width: 2048,
                max_char_width: 2048,
                is_fixed_pitch: true,
                is_symbol_font: true,
                face_count: 1,
                bitmap_sizes_px: Vec::new(),
            },
        ];

        for face in builtins {
            self.register_font(face);
        }
    }

    pub fn register_font(&mut self, face: FontFaceRecord) {
        let key = face.family.to_ascii_lowercase();
        self.faces.insert(key, face);
    }

    /// Parses a raw `.ttf`, `.otf`, `.ttc`, or `.fon` header and registers the
    /// font face in the UMFD registry without unsafe code.
    pub fn register_font_from_bytes(
        &mut self,
        family: &str,
        file_name: &str,
        bytes: &[u8],
    ) -> Win32Result<FontFormat> {
        if bytes.len() < 12 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let tag = [bytes[0], bytes[1], bytes[2], bytes[3]];
        let (format, face_count) = if tag == [0x00, 0x01, 0x00, 0x00] || tag == *b"true" {
            (FontFormat::TrueType, 1u16)
        } else if tag == *b"OTTO" {
            (FontFormat::OpenType, 1u16)
        } else if tag == *b"ttcf" {
            let count = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]])
                .clamp(1, u16::MAX as u32) as u16;
            (FontFormat::TrueTypeCollection, count)
        } else if bytes[0] == b'M' && bytes[1] == b'Z' {
            (FontFormat::BitmapFon, 1u16)
        } else {
            return Err(ERROR_INVALID_PARAMETER);
        };

        let is_fon = format == FontFormat::BitmapFon;
        let record = FontFaceRecord {
            family: family.to_string(),
            style: "Regular".to_string(),
            file_name: file_name.to_string(),
            format,
            weight: 400,
            units_per_em: if is_fon { 16 } else { 2048 },
            ascent: if is_fon { 13 } else { 1900 },
            descent: if is_fon { -3 } else { -450 },
            line_gap: 0,
            cap_height: if is_fon { 10 } else { 1450 },
            x_height: if is_fon { 7 } else { 1050 },
            avg_char_width: if is_fon { 8 } else { 1000 },
            max_char_width: if is_fon { 14 } else { 2200 },
            is_fixed_pitch: false,
            is_symbol_font: false,
            face_count,
            bitmap_sizes_px: if is_fon { vec![12, 16] } else { Vec::new() },
        };
        self.register_font(record);
        Ok(format)
    }

    pub fn resolve_fallback_family<'a>(&self, requested: &'a str) -> &'a str {
        if requested.eq_ignore_ascii_case("MS Shell Dlg") {
            "MS Sans Serif"
        } else if requested.eq_ignore_ascii_case("MS Shell Dlg 2") {
            "Tahoma"
        } else {
            requested
        }
    }

    pub fn get_face(&self, family: &str) -> Option<&FontFaceRecord> {
        let resolved = self.resolve_fallback_family(family);
        self.faces.get(&resolved.to_ascii_lowercase())
    }

    pub fn list_families(&self) -> Vec<&str> {
        self.faces.values().map(|f| f.family.as_str()).collect()
    }

    pub fn cache_hits(&self) -> u64 {
        self.cache_hits
    }

    pub fn cache_misses(&self) -> u64 {
        self.cache_misses
    }

    pub fn cache_len(&self) -> usize {
        self.glyph_cache.len()
    }

    /// Returns glyph metrics for `(family, ppem, ch)`, populating the UMFD
    /// glyph cache on miss.
    pub fn get_glyph_metrics(
        &mut self,
        family: &str,
        ppem: u16,
        ch: char,
    ) -> Option<GlyphMetrics> {
        let resolved = self.resolve_fallback_family(family);
        let key_family = resolved.to_ascii_lowercase();
        let cache_key = (key_family.clone(), ppem.max(1), ch);
        if let Some(hit) = self.glyph_cache.get(&cache_key).copied() {
            self.cache_hits += 1;
            return Some(hit);
        }

        let face = self.faces.get(&key_family)?.clone();
        self.cache_misses += 1;
        let metrics = compute_glyph_metrics(&face, ppem.max(1), ch);
        self.glyph_cache.insert(cache_key, metrics);
        Some(metrics)
    }

    /// Measures a single line of text using cached UMFD glyph metrics.
    pub fn measure_text(&mut self, family: &str, ppem: u16, text: &str) -> Option<TextExtent> {
        let face = self.get_face(family)?.clone();
        let eff_ppem = ppem.max(1);
        let mut total_width = 0u32;
        for ch in text.chars() {
            let m = self.get_glyph_metrics(family, eff_ppem, ch)?;
            total_width = total_width.saturating_add(m.advance_width as u32);
        }
        let upm = (face.units_per_em as i32).max(1);
        let ascent_px = ((face.ascent as i32 * eff_ppem as i32) + upm / 2) / upm;
        let descent_px = ((-face.descent as i32 * eff_ppem as i32) + upm / 2) / upm;
        let line_gap_px = ((face.line_gap as i32 * eff_ppem as i32) + upm / 2) / upm;
        let height_px = (ascent_px + descent_px + line_gap_px).max(eff_ppem as i32) as u32;
        Some(TextExtent {
            width_px: total_width,
            height_px,
            baseline_px: ascent_px,
        })
    }
}

fn compute_glyph_metrics(face: &FontFaceRecord, ppem: u16, ch: char) -> GlyphMetrics {
    let upm = (face.units_per_em as u32).max(1);
    let cp = ch as u32;

    let advance_units: u32 = if face.is_symbol_font || face.is_fixed_pitch {
        face.avg_char_width as u32
    } else {
        let base = face.avg_char_width as u32;
        match ch {
            ' ' => (base * 65) / 100,
            'i' | 'l' | 'I' | '!' | '|' | '.' | ',' | ':' | ';' | '\'' => (base * 52) / 100,
            'f' | 'j' | 'r' | 't' | '(' | ')' | '[' | ']' => (base * 72) / 100,
            'm' | 'w' | 'M' | 'W' | '@' | '%' => (base * 155) / 100,
            c if (c as u32) >= 0x3000 => face.units_per_em as u32,
            _ => base,
        }
    };

    let advance_width = (((advance_units * ppem as u32) + upm / 2) / upm).max(1) as u16;
    let lsb = if face.is_symbol_font || ch == ' ' {
        0
    } else {
        1
    };
    let rsb = lsb;
    let bbox_width = advance_width.saturating_sub((lsb + rsb) as u16);
    let ascent_px = (((face.ascent as i32 * ppem as i32) + (upm as i32) / 2) / upm as i32) as i16;
    let descent_px =
        (((face.descent as i32 * ppem as i32) - (upm as i32) / 2) / upm as i32) as i16;
    let bbox_height = if ch == ' ' {
        0
    } else {
        (ascent_px as i32 - descent_px as i32).max(1) as u16
    };
    let glyph_index = if face.is_symbol_font && (0xE000..=0xF8FF).contains(&cp) {
        (cp - 0xE000 + 1) as u16
    } else {
        (cp & 0xFFFF) as u16
    };

    GlyphMetrics {
        codepoint: ch,
        glyph_index,
        ppem,
        advance_width,
        left_side_bearing: lsb,
        right_side_bearing: rsb,
        bbox_width,
        bbox_height,
        ascent_px,
        descent_px,
    }
}

// ---------------------------------------------------------------------------
// 4. ShellInfraHost (sihost.exe + RuntimeBroker.exe + ctfmon.exe)
// ---------------------------------------------------------------------------

/// Result of `RuntimeBroker.exe` `CheckCapability`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CapabilityCheckResult {
    Allowed,
    Denied,
    UnknownPackage,
}

/// AppContainer package tracked by `RuntimeBroker.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppContainerPackage {
    pub package_family_name: String,
    pub app_sid: String,
    pub capabilities: BTreeSet<String>,
    pub is_restricted: bool,
}

/// Audit log record emitted by `RuntimeBroker.exe` on capability checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilityAuditEntry {
    pub package_family_name: String,
    pub capability: String,
    pub result: CapabilityCheckResult,
}

/// Installed keyboard layout descriptor managed by `ctfmon.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyboardLayoutInfo {
    pub hkl: Hkl,
    pub lang_id: u16,
    pub bcp47_tag: String,
    pub display_name: String,
    pub has_ime: bool,
}

/// TSF (`ITfThreadMgr`) client session registered with `ctfmon.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TfThreadClient {
    pub client_id: u32,
    pub thread_id: u32,
    pub active: bool,
    pub focused_doc_id: Option<u32>,
}

/// Active IME composition state inside `ctfmon.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImeComposition {
    pub doc_id: u32,
    pub reading_text: String,
    pub candidates: Vec<String>,
    pub selected_index: usize,
}

/// Shell visual theme state hosted by `sihost.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellThemeState {
    pub dark_mode_apps: bool,
    pub dark_mode_system: bool,
    pub accent_argb: u32,
    pub transparency_enabled: bool,
    pub hosted_surfaces: BTreeSet<String>,
}

/// Combined Win10/11 Session 1 shell infrastructure host:
/// - `sihost.exe`: Shell Infrastructure Host (Start, Action Center, Theme, Toasts)
/// - `RuntimeBroker.exe`: AppContainer `CheckCapability` broker
/// - `ctfmon.exe`: TSF `ITfThreadMgr`, IME composition, and Language Bar `HKL` switching
#[derive(Debug, Clone)]
pub struct ShellInfraHost {
    pub session_id: u32,
    pub sihost_pid: u32,
    pub runtime_broker_pid: u32,
    pub ctfmon_pid: u32,
    pub theme: ShellThemeState,
    packages: BTreeMap<String, AppContainerPackage>,
    audit_log: Vec<CapabilityAuditEntry>,
    layouts: Vec<KeyboardLayoutInfo>,
    active_layout_index: usize,
    language_bar_visible: bool,
    next_tf_client_id: u32,
    next_tf_doc_id: u32,
    tf_clients: BTreeMap<u32, TfThreadClient>,
    active_composition: Option<ImeComposition>,
    committed_texts: Vec<String>,
}

impl Default for ShellInfraHost {
    fn default() -> Self {
        Self::new(1, 3100, 3200, 3300)
    }
}

impl ShellInfraHost {
    pub fn new(
        session_id: u32,
        sihost_pid: u32,
        runtime_broker_pid: u32,
        ctfmon_pid: u32,
    ) -> Self {
        let mut surfaces = BTreeSet::new();
        for name in [
            "StartMenuExperienceHost",
            "ShellExperienceHost",
            "ActionCenter",
            "TaskbarJumpList",
            "NotificationCenter",
        ] {
            surfaces.insert(name.to_string());
        }

        let mut host = Self {
            session_id,
            sihost_pid,
            runtime_broker_pid,
            ctfmon_pid,
            theme: ShellThemeState {
                dark_mode_apps: false,
                dark_mode_system: false,
                accent_argb: 0xFF00_78D4,
                transparency_enabled: true,
                hosted_surfaces: surfaces,
            },
            packages: BTreeMap::new(),
            audit_log: Vec::new(),
            layouts: vec![
                KeyboardLayoutInfo {
                    hkl: HKL_EN_US,
                    lang_id: 0x0409,
                    bcp47_tag: "en-US".to_string(),
                    display_name: "English (United States) - US".to_string(),
                    has_ime: false,
                },
                KeyboardLayoutInfo {
                    hkl: HKL_JA_JP,
                    lang_id: 0x0411,
                    bcp47_tag: "ja-JP".to_string(),
                    display_name: "Japanese - Microsoft IME".to_string(),
                    has_ime: true,
                },
                KeyboardLayoutInfo {
                    hkl: HKL_DE_DE,
                    lang_id: 0x0407,
                    bcp47_tag: "de-DE".to_string(),
                    display_name: "German (Germany) - Standard".to_string(),
                    has_ime: false,
                },
            ],
            active_layout_index: 0,
            language_bar_visible: true,
            next_tf_client_id: 1,
            next_tf_doc_id: 100,
            tf_clients: BTreeMap::new(),
            active_composition: None,
            committed_texts: Vec::new(),
        };

        host.seed_inbox_appcontainers();
        host
    }

    fn seed_inbox_appcontainers(&mut self) {
        self.register_package(
            "Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy",
            "S-1-15-2-3825243222-1778791731-4134793748-1001",
            &[
                "shellExperience",
                "internetClient",
                "packageQuery",
                "appLicensing",
            ],
            false,
        );
        self.register_package(
            "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy",
            "S-1-15-2-155514346-2573954481-755741238-1654018636",
            &["shellExperience", "internetClient", "notifications"],
            false,
        );
        self.register_package(
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe",
            "S-1-15-2-1827651150-359128172-2158301012-1001",
            &["internetClient"],
            true,
        );
        self.register_package(
            "Microsoft.WindowsTerminal_8wekyb3d8bbwe",
            "S-1-15-2-2793251280-1122334455-998877665-1001",
            &["runFullTrust", "broadFileSystemAccess"],
            false,
        );
    }

    // -- sihost.exe helpers --

    pub fn set_shell_theme(&mut self, dark_system: bool, dark_apps: bool, accent_argb: u32) {
        self.theme.dark_mode_system = dark_system;
        self.theme.dark_mode_apps = dark_apps;
        self.theme.accent_argb = accent_argb;
    }

    pub fn register_shell_surface(&mut self, surface_name: &str) {
        self.theme.hosted_surfaces.insert(surface_name.to_string());
    }

    pub fn has_shell_surface(&self, surface_name: &str) -> bool {
        self.theme.hosted_surfaces.contains(surface_name)
    }

    // -- RuntimeBroker.exe AppContainer capability broker --

    pub fn register_package(
        &mut self,
        package_family_name: &str,
        app_sid: &str,
        capabilities: &[&str],
        is_restricted: bool,
    ) {
        let caps = capabilities.iter().map(|c| (*c).to_string()).collect();
        self.packages.insert(
            package_family_name.to_string(),
            AppContainerPackage {
                package_family_name: package_family_name.to_string(),
                app_sid: app_sid.to_string(),
                capabilities: caps,
                is_restricted,
            },
        );
    }

    /// `RuntimeBroker.exe` `CheckCapability`.
    pub fn check_capability(
        &mut self,
        package_family_name: &str,
        capability: &str,
    ) -> CapabilityCheckResult {
        let result = match self.packages.get(package_family_name) {
            None => CapabilityCheckResult::UnknownPackage,
            Some(pkg) => {
                if pkg.capabilities.contains(capability) || pkg.capabilities.contains("runFullTrust")
                {
                    CapabilityCheckResult::Allowed
                } else {
                    CapabilityCheckResult::Denied
                }
            }
        };
        self.audit_log.push(CapabilityAuditEntry {
            package_family_name: package_family_name.to_string(),
            capability: capability.to_string(),
            result,
        });
        result
    }

    pub fn grant_capability(
        &mut self,
        package_family_name: &str,
        capability: &str,
    ) -> Win32Result<()> {
        let pkg = self
            .packages
            .get_mut(package_family_name)
            .ok_or(ERROR_NOT_FOUND)?;
        pkg.capabilities.insert(capability.to_string());
        Ok(())
    }

    pub fn revoke_capability(
        &mut self,
        package_family_name: &str,
        capability: &str,
    ) -> Win32Result<()> {
        let pkg = self
            .packages
            .get_mut(package_family_name)
            .ok_or(ERROR_NOT_FOUND)?;
        pkg.capabilities.remove(capability);
        Ok(())
    }

    pub fn capability_audit_log(&self) -> &[CapabilityAuditEntry] {
        &self.audit_log
    }

    // -- ctfmon.exe TSF ITfThreadMgr & Language Bar / HKL switching --

    /// `ITfThreadMgr::Activate` for a GUI thread.
    pub fn tf_activate_thread_mgr(&mut self, thread_id: u32) -> u32 {
        let client_id = self.next_tf_client_id;
        self.next_tf_client_id = self.next_tf_client_id.saturating_add(1);
        self.tf_clients.insert(
            client_id,
            TfThreadClient {
                client_id,
                thread_id,
                active: true,
                focused_doc_id: None,
            },
        );
        client_id
    }

    /// `ITfThreadMgr::Deactivate`.
    pub fn tf_deactivate_thread_mgr(&mut self, client_id: u32) -> Win32Result<()> {
        let client = self
            .tf_clients
            .get_mut(&client_id)
            .ok_or(ERROR_INVALID_HANDLE)?;
        client.active = false;
        client.focused_doc_id = None;
        Ok(())
    }

    /// `ITfThreadMgr::CreateDocumentMgr` + `SetFocus`.
    pub fn tf_create_and_focus_document(&mut self, client_id: u32) -> Win32Result<u32> {
        let client = self
            .tf_clients
            .get_mut(&client_id)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if !client.active {
            return Err(ERROR_INVALID_STATE);
        }
        let doc_id = self.next_tf_doc_id;
        self.next_tf_doc_id = self.next_tf_doc_id.saturating_add(1);
        client.focused_doc_id = Some(doc_id);
        Ok(doc_id)
    }

    pub fn install_keyboard_layout(&mut self, layout: KeyboardLayoutInfo) {
        if !self.layouts.iter().any(|l| l.hkl == layout.hkl) {
            self.layouts.push(layout);
        }
    }

    /// Activates a keyboard layout by full 32-bit `HKL` (e.g. `0x0409_0409`)
    /// or 16-bit LANGID (e.g. `0x0409`).
    pub fn activate_keyboard_layout(&mut self, hkl_or_lang_id: u32) -> Win32Result<Hkl> {
        let idx = self
            .layouts
            .iter()
            .position(|l| l.hkl == hkl_or_lang_id || (l.lang_id as u32) == hkl_or_lang_id)
            .ok_or(ERROR_NOT_FOUND)?;
        self.active_layout_index = idx;
        // Cancel any in-flight IME composition if switching to a non-IME layout.
        if !self.layouts[idx].has_ime {
            self.active_composition = None;
        }
        Ok(self.layouts[idx].hkl)
    }

    /// Cycles to the next installed keyboard layout (Win+Space / Alt+Shift).
    pub fn cycle_keyboard_layout(&mut self) -> Hkl {
        if self.layouts.is_empty() {
            return HKL_EN_US;
        }
        self.active_layout_index = (self.active_layout_index + 1) % self.layouts.len();
        if !self.layouts[self.active_layout_index].has_ime {
            self.active_composition = None;
        }
        self.layouts[self.active_layout_index].hkl
    }

    pub fn active_layout(&self) -> &KeyboardLayoutInfo {
        &self.layouts[self.active_layout_index]
    }

    pub fn active_hkl(&self) -> Hkl {
        self.active_layout().hkl
    }

    pub fn active_lang_id(&self) -> u16 {
        self.active_layout().lang_id
    }

    pub fn installed_layouts(&self) -> &[KeyboardLayoutInfo] {
        &self.layouts
    }

    pub fn language_bar_visible(&self) -> bool {
        self.language_bar_visible
    }

    pub fn set_language_bar_visible(&mut self, visible: bool) {
        self.language_bar_visible = visible;
    }

    /// Starts an IME composition on a focused TSF document.
    pub fn ime_start_composition(
        &mut self,
        doc_id: u32,
        reading_text: &str,
        candidates: Vec<String>,
    ) -> Win32Result<()> {
        if !self.active_layout().has_ime {
            return Err(ERROR_INVALID_STATE);
        }
        self.active_composition = Some(ImeComposition {
            doc_id,
            reading_text: reading_text.to_string(),
            candidates,
            selected_index: 0,
        });
        Ok(())
    }

    /// Commits the selected candidate (or raw reading text) from the active IME composition.
    pub fn ime_commit_composition(&mut self) -> Win32Result<String> {
        let comp = self
            .active_composition
            .take()
            .ok_or(ERROR_INVALID_STATE)?;
        let committed = comp
            .candidates
            .get(comp.selected_index)
            .cloned()
            .unwrap_or(comp.reading_text);
        self.committed_texts.push(committed.clone());
        Ok(committed)
    }

    pub fn active_composition(&self) -> Option<&ImeComposition> {
        self.active_composition.as_ref()
    }

    pub fn committed_texts(&self) -> &[String] {
        &self.committed_texts
    }
}
