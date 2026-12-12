//! Windows Service Control Manager (`services.exe`), Shared Service Host
//! (`svchost.exe`), Session 0 initialization daemon (`wininit.exe`), and
//! Local Session Manager (`lsm.exe`).
//!
//! Pure Rust implementation with zero external crate dependencies, portable
//! across `x86_64` and `wasm32-unknown-unknown`.

pub mod lsm;
pub mod scm;
pub mod svchost;
pub mod wininit;

use std::fmt;

pub use lsm::{
    LocalSessionManager, SessionNotificationScope, SessionNotificationSubscriber, SessionProtocol,
    TerminalSession, WtsSessionChangeEvent, WtsSessionNotification,
};
pub use scm::{
    BootWavePlan, ChangeServiceConfigParams, CreateServiceParams, EnumServiceStateFilter,
    EnumServiceStatusProcess, SC_MANAGER_ALL_ACCESS, SC_MANAGER_CONNECT,
    SC_MANAGER_CREATE_SERVICE, SC_MANAGER_ENUMERATE_SERVICE, SC_MANAGER_LOCK,
    SC_MANAGER_MODIFY_BOOT_CONFIG, SC_MANAGER_QUERY_LOCK_STATUS, SERVICE_ALL_ACCESS,
    SERVICE_CHANGE_CONFIG, SERVICE_DELETE, SERVICE_ENUMERATE_DEPENDENTS, SERVICE_INTERROGATE,
    SERVICE_PAUSE_CONTINUE, SERVICE_QUERY_CONFIG, SERVICE_QUERY_STATUS, SERVICE_START,
    SERVICE_STOP, SERVICE_USER_DEFINED_CONTROL, ScmHandle, ServiceConfig, ServiceControlManager,
    ServiceErrorControl, ServiceHandle, ServiceRecord, ServiceStatusProcess,
};
pub use svchost::{
    ControlDeliveryRecord, FailureActions, HostedServiceHandler, RecoveryAction,
    RecoveryActionType, ServiceDllEntry, SvchostGroupRegistry, SvchostManager, SvchostProcess,
};
pub use wininit::{
    BootVerificationState, CriticalDaemonKind, DaemonProcess, LastKnownGoodConfig,
    Session0Desktop, ShutdownPhase, ShutdownReport, ShutdownRequest, WininitDaemon,
};

/// Win32 `SERVICE_ACCEPT_*` control acceptance bitmask flags.
pub const SERVICE_ACCEPT_STOP: u32 = 0x0000_0001;
pub const SERVICE_ACCEPT_PAUSE_CONTINUE: u32 = 0x0000_0002;
pub const SERVICE_ACCEPT_SHUTDOWN: u32 = 0x0000_0004;
pub const SERVICE_ACCEPT_PARAMCHANGE: u32 = 0x0000_0008;
pub const SERVICE_ACCEPT_NETBINDCHANGE: u32 = 0x0000_0010;
pub const SERVICE_ACCEPT_HARDWAREPROFILECHANGE: u32 = 0x0000_0020;
pub const SERVICE_ACCEPT_POWEREVENT: u32 = 0x0000_0040;
pub const SERVICE_ACCEPT_SESSIONCHANGE: u32 = 0x0000_0080;
pub const SERVICE_ACCEPT_PRESHUTDOWN: u32 = 0x0000_0100;

/// Win32 `SERVICE_*` type bitmask flags.
pub const SERVICE_KERNEL_DRIVER: u32 = 0x0000_0001;
pub const SERVICE_FILE_SYSTEM_DRIVER: u32 = 0x0000_0002;
pub const SERVICE_WIN32_OWN_PROCESS: u32 = 0x0000_0010;
pub const SERVICE_WIN32_SHARE_PROCESS: u32 = 0x0000_0020;
pub const SERVICE_INTERACTIVE_PROCESS: u32 = 0x0000_0100;
pub const SERVICE_WIN32: u32 = SERVICE_WIN32_OWN_PROCESS | SERVICE_WIN32_SHARE_PROCESS;
pub const SERVICE_DRIVER: u32 = SERVICE_KERNEL_DRIVER | SERVICE_FILE_SYSTEM_DRIVER;

/// Errors returned by SCM, svchost, wininit, and LSM operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScmError {
    AccessDenied,
    InvalidHandle,
    InvalidParameter(String),
    ServiceDoesNotExist(String),
    ServiceAlreadyExists(String),
    ServiceAlreadyRunning(String),
    ServiceNotActive(String),
    ServiceCannotAcceptControl(String),
    ServiceMarkedForDelete(String),
    ServiceDisabled(String),
    DependentServicesRunning(Vec<String>),
    CircularDependency(Vec<String>),
    DependencyNotFound(String),
    InvalidStateTransition {
        from: ServiceState,
        to: ServiceState,
    },
    DatabaseLocked,
    GroupNotFound(String),
    SessionNotFound(u32),
    InvalidSessionState {
        session_id: u32,
        state: SessionState,
    },
    ShutdownInProgress,
    NoShutdownInProgress,
    Timeout(String),
    HostCrashed {
        group: String,
        service: String,
    },
}

impl ScmError {
    /// Maps the error to its Win32 `ERROR_*` status code.
    pub fn to_win32_error(&self) -> u32 {
        match self {
            Self::AccessDenied => 5,
            Self::InvalidHandle => 6,
            Self::InvalidParameter(_) => 87,
            Self::DependentServicesRunning(_) => 1051,
            Self::InvalidStateTransition { .. } => 1052,
            Self::DatabaseLocked => 1055,
            Self::ServiceAlreadyRunning(_) => 1056,
            Self::ServiceDisabled(_) => 1058,
            Self::CircularDependency(_) => 1059,
            Self::ServiceDoesNotExist(_) | Self::GroupNotFound(_) => 1060,
            Self::ServiceCannotAcceptControl(_) => 1061,
            Self::ServiceNotActive(_) => 1062,
            Self::HostCrashed { .. } => 1067,
            Self::ServiceMarkedForDelete(_) => 1072,
            Self::ServiceAlreadyExists(_) => 1073,
            Self::DependencyNotFound(_) => 1075,
            Self::ShutdownInProgress => 1115,
            Self::NoShutdownInProgress => 1116,
            Self::Timeout(_) => 1460,
            Self::SessionNotFound(_) => 7022,
            Self::InvalidSessionState { .. } => 7023,
        }
    }
}

impl fmt::Display for ScmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AccessDenied => write!(f, "access denied"),
            Self::InvalidHandle => write!(f, "invalid handle"),
            Self::InvalidParameter(msg) => write!(f, "invalid parameter: {msg}"),
            Self::ServiceDoesNotExist(name) => write!(f, "service does not exist: {name}"),
            Self::ServiceAlreadyExists(name) => write!(f, "service already exists: {name}"),
            Self::ServiceAlreadyRunning(name) => write!(f, "service already running: {name}"),
            Self::ServiceNotActive(name) => write!(f, "service is not active: {name}"),
            Self::ServiceCannotAcceptControl(name) => {
                write!(f, "service cannot accept control: {name}")
            }
            Self::ServiceMarkedForDelete(name) => write!(f, "service marked for delete: {name}"),
            Self::ServiceDisabled(name) => write!(f, "service is disabled: {name}"),
            Self::DependentServicesRunning(deps) => {
                write!(f, "dependent services are running: {}", deps.join(", "))
            }
            Self::CircularDependency(cycle) => {
                write!(f, "circular service dependency: {}", cycle.join(" -> "))
            }
            Self::DependencyNotFound(name) => write!(f, "dependency service not found: {name}"),
            Self::InvalidStateTransition { from, to } => {
                write!(f, "invalid service state transition: {from:?} -> {to:?}")
            }
            Self::DatabaseLocked => write!(f, "service database is locked"),
            Self::GroupNotFound(group) => write!(f, "svchost group not found: {group}"),
            Self::SessionNotFound(id) => write!(f, "terminal session not found: {id}"),
            Self::InvalidSessionState { session_id, state } => {
                write!(f, "invalid state {state:?} for session {session_id}")
            }
            Self::ShutdownInProgress => write!(f, "system shutdown is already in progress"),
            Self::NoShutdownInProgress => write!(f, "no system shutdown is in progress"),
            Self::Timeout(msg) => write!(f, "operation timed out: {msg}"),
            Self::HostCrashed { group, service } => {
                write!(f, "service {service} crashed in svchost group {group}")
            }
        }
    }
}

impl std::error::Error for ScmError {}

/// Win32 service lifecycle state (`SERVICE_*` constants).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum ServiceState {
    Stopped = 1,
    StartPending = 2,
    StopPending = 3,
    Running = 4,
    ContinuePending = 5,
    PausePending = 6,
    Paused = 7,
}

impl ServiceState {
    pub fn from_u32(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::Stopped),
            2 => Some(Self::StartPending),
            3 => Some(Self::StopPending),
            4 => Some(Self::Running),
            5 => Some(Self::ContinuePending),
            6 => Some(Self::PausePending),
            7 => Some(Self::Paused),
            _ => None,
        }
    }

    pub fn as_u32(self) -> u32 {
        self as u32
    }

    pub fn is_pending(self) -> bool {
        matches!(
            self,
            Self::StartPending | Self::StopPending | Self::ContinuePending | Self::PausePending
        )
    }

    pub fn is_active(self) -> bool {
        self != Self::Stopped
    }

    /// Validates whether a direct transition from `self` to `next` is legal in
    /// the Windows SCM state machine.
    pub fn can_transition_to(self, next: Self) -> bool {
        if self == next {
            return true;
        }
        matches!(
            (self, next),
            (Self::Stopped, Self::StartPending)
                | (Self::StartPending, Self::Running)
                | (Self::StartPending, Self::StopPending)
                | (Self::StartPending, Self::Stopped)
                | (Self::Running, Self::PausePending)
                | (Self::Running, Self::StopPending)
                | (Self::Running, Self::Stopped)
                | (Self::PausePending, Self::Paused)
                | (Self::PausePending, Self::StopPending)
                | (Self::PausePending, Self::Stopped)
                | (Self::Paused, Self::ContinuePending)
                | (Self::Paused, Self::StopPending)
                | (Self::Paused, Self::Stopped)
                | (Self::ContinuePending, Self::Running)
                | (Self::ContinuePending, Self::StopPending)
                | (Self::ContinuePending, Self::Stopped)
                | (Self::StopPending, Self::Stopped)
        )
    }
}

/// Win32 service start mode (`SERVICE_*_START`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum ServiceStartType {
    BootStart = 0,
    SystemStart = 1,
    AutoStart = 2,
    DemandStart = 3,
    Disabled = 4,
    AutoStartDelayed = 5,
}

impl ServiceStartType {
    pub fn from_u32(value: u32) -> Option<Self> {
        match value {
            0 => Some(Self::BootStart),
            1 => Some(Self::SystemStart),
            2 => Some(Self::AutoStart),
            3 => Some(Self::DemandStart),
            4 => Some(Self::Disabled),
            5 => Some(Self::AutoStartDelayed),
            _ => None,
        }
    }

    pub fn as_u32(self) -> u32 {
        self as u32
    }

    pub fn is_boot_or_auto(self) -> bool {
        matches!(
            self,
            Self::BootStart | Self::SystemStart | Self::AutoStart | Self::AutoStartDelayed
        )
    }
}

/// Win32 service type bitmask (`SERVICE_WIN32_OWN_PROCESS`, `SERVICE_WIN32_SHARE_PROCESS`, etc.).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ServiceType(pub u32);

impl ServiceType {
    pub const KERNEL_DRIVER: Self = Self(SERVICE_KERNEL_DRIVER);
    pub const FILE_SYSTEM_DRIVER: Self = Self(SERVICE_FILE_SYSTEM_DRIVER);
    pub const WIN32_OWN_PROCESS: Self = Self(SERVICE_WIN32_OWN_PROCESS);
    pub const WIN32_SHARE_PROCESS: Self = Self(SERVICE_WIN32_SHARE_PROCESS);
    pub const INTERACTIVE_PROCESS: Self = Self(SERVICE_INTERACTIVE_PROCESS);

    pub const fn new(bits: u32) -> Self {
        Self(bits)
    }

    pub const fn bits(self) -> u32 {
        self.0
    }

    pub const fn with_interactive(self) -> Self {
        Self(self.0 | SERVICE_INTERACTIVE_PROCESS)
    }

    pub const fn matches_mask(self, mask: u32) -> bool {
        (self.0 & mask) != 0
    }

    pub const fn is_driver(self) -> bool {
        (self.0 & SERVICE_DRIVER) != 0
    }

    pub const fn is_win32(self) -> bool {
        (self.0 & SERVICE_WIN32) != 0
    }

    pub const fn is_shared_process(self) -> bool {
        (self.0 & SERVICE_WIN32_SHARE_PROCESS) != 0
    }
}

/// Bitmask of control codes a service currently accepts (`dwControlsAccepted`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct ServiceControlsAccepted(pub u32);

impl ServiceControlsAccepted {
    pub const NONE: Self = Self(0);
    pub const STOP_SHUTDOWN: Self = Self(SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN);
    pub const STOP_PAUSE_SHUTDOWN: Self =
        Self(SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_PAUSE_CONTINUE | SERVICE_ACCEPT_SHUTDOWN);

    pub const fn new(bits: u32) -> Self {
        Self(bits)
    }

    pub const fn bits(self) -> u32 {
        self.0
    }

    pub const fn contains(self, flag: u32) -> bool {
        (self.0 & flag) == flag
    }

    pub fn accepts(self, control: ServiceControl) -> bool {
        match control {
            ServiceControl::Stop => self.contains(SERVICE_ACCEPT_STOP),
            ServiceControl::Pause | ServiceControl::Continue => {
                self.contains(SERVICE_ACCEPT_PAUSE_CONTINUE)
            }
            ServiceControl::Shutdown => self.contains(SERVICE_ACCEPT_SHUTDOWN),
            ServiceControl::Interrogate => true,
            ServiceControl::ParamChange => self.contains(SERVICE_ACCEPT_PARAMCHANGE),
            ServiceControl::NetBindAdd
            | ServiceControl::NetBindRemove
            | ServiceControl::NetBindEnable
            | ServiceControl::NetBindDisable => self.contains(SERVICE_ACCEPT_NETBINDCHANGE),
            ServiceControl::DeviceEvent => true,
            ServiceControl::HardwareProfileChange => {
                self.contains(SERVICE_ACCEPT_HARDWAREPROFILECHANGE)
            }
            ServiceControl::PowerEvent => self.contains(SERVICE_ACCEPT_POWEREVENT),
            ServiceControl::SessionChange => self.contains(SERVICE_ACCEPT_SESSIONCHANGE),
            ServiceControl::PreShutdown => self.contains(SERVICE_ACCEPT_PRESHUTDOWN),
            ServiceControl::UserDefined(code) => (128..=255).contains(&code),
        }
    }
}

/// Win32 `SERVICE_CONTROL_*` control codes delivered to `HandlerEx`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ServiceControl {
    Stop,
    Pause,
    Continue,
    Interrogate,
    Shutdown,
    ParamChange,
    NetBindAdd,
    NetBindRemove,
    NetBindEnable,
    NetBindDisable,
    DeviceEvent,
    HardwareProfileChange,
    PowerEvent,
    SessionChange,
    PreShutdown,
    UserDefined(u32),
}

impl ServiceControl {
    pub fn as_u32(self) -> u32 {
        match self {
            Self::Stop => 1,
            Self::Pause => 2,
            Self::Continue => 3,
            Self::Interrogate => 4,
            Self::Shutdown => 5,
            Self::ParamChange => 6,
            Self::NetBindAdd => 7,
            Self::NetBindRemove => 8,
            Self::NetBindEnable => 9,
            Self::NetBindDisable => 10,
            Self::DeviceEvent => 11,
            Self::HardwareProfileChange => 12,
            Self::PowerEvent => 13,
            Self::SessionChange => 14,
            Self::PreShutdown => 15,
            Self::UserDefined(code) => code,
        }
    }

    pub fn from_u32(code: u32) -> Option<Self> {
        match code {
            1 => Some(Self::Stop),
            2 => Some(Self::Pause),
            3 => Some(Self::Continue),
            4 => Some(Self::Interrogate),
            5 => Some(Self::Shutdown),
            6 => Some(Self::ParamChange),
            7 => Some(Self::NetBindAdd),
            8 => Some(Self::NetBindRemove),
            9 => Some(Self::NetBindEnable),
            10 => Some(Self::NetBindDisable),
            11 => Some(Self::DeviceEvent),
            12 => Some(Self::HardwareProfileChange),
            13 => Some(Self::PowerEvent),
            14 => Some(Self::SessionChange),
            15 => Some(Self::PreShutdown),
            128..=255 => Some(Self::UserDefined(code)),
            _ => None,
        }
    }
}

/// Terminal Services session state (`WTS_CONNECTSTATE_CLASS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum SessionState {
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

impl SessionState {
    pub fn as_u32(self) -> u32 {
        self as u32
    }

    pub fn from_u32(value: u32) -> Option<Self> {
        match value {
            0 => Some(Self::Active),
            1 => Some(Self::Connected),
            2 => Some(Self::ConnectQuery),
            3 => Some(Self::Shadow),
            4 => Some(Self::Disconnected),
            5 => Some(Self::Idle),
            6 => Some(Self::Listen),
            7 => Some(Self::Reset),
            8 => Some(Self::Down),
            9 => Some(Self::Init),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scm_full_crud_and_state_machine() {
        let mut scm = ServiceControlManager::new();
        let h_scm = scm
            .open_sc_manager(None, None, SC_MANAGER_ALL_ACCESS)
            .unwrap();

        let h_svc = scm
            .create_service(
                h_scm,
                CreateServiceParams {
                    service_name: "DemoSvc".into(),
                    display_name: "Demo Service".into(),
                    description: "Test service".into(),
                    service_type: ServiceType::WIN32_OWN_PROCESS,
                    start_type: ServiceStartType::DemandStart,
                    error_control: ServiceErrorControl::Normal,
                    binary_path_name: r"C:\Windows\System32\demo.exe".into(),
                    load_order_group: Some("UIGroup".into()),
                    dependencies: vec![],
                    service_start_name: Some("LocalSystem".into()),
                    service_dll: None,
                    svchost_group: None,
                },
            )
            .unwrap();

        let cfg = scm.query_service_config(h_svc).unwrap();
        assert_eq!(cfg.service_name, "DemoSvc");
        assert_eq!(cfg.start_type, ServiceStartType::DemandStart);

        scm.change_service_config(
            h_svc,
            ChangeServiceConfigParams {
                display_name: Some("Demo Service Updated".into()),
                start_type: Some(ServiceStartType::AutoStart),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            scm.query_service_config(h_svc).unwrap().display_name,
            "Demo Service Updated"
        );

        // Stopped -> StartPending -> Running -> PausePending -> Paused -> ContinuePending -> Running -> StopPending -> Stopped
        let st = scm.start_service(h_svc, vec!["--flag".into()]).unwrap();
        assert_eq!(st.current_state, ServiceState::StartPending);

        let st = scm.report_progress("DemoSvc", 1, 3000).unwrap();
        assert_eq!(st.check_point, 1);
        assert_eq!(st.wait_hint_ms, 3000);

        let st = scm
            .complete_start("DemoSvc", 4200, ServiceControlsAccepted::STOP_PAUSE_SHUTDOWN)
            .unwrap();
        assert_eq!(st.current_state, ServiceState::Running);
        assert_eq!(st.process_id, 4200);

        let st = scm.control_service(h_svc, ServiceControl::Pause).unwrap();
        assert_eq!(st.current_state, ServiceState::PausePending);
        let st = scm.complete_pause("DemoSvc").unwrap();
        assert_eq!(st.current_state, ServiceState::Paused);

        let st = scm
            .control_service(h_svc, ServiceControl::Continue)
            .unwrap();
        assert_eq!(st.current_state, ServiceState::ContinuePending);
        let st = scm.complete_continue("DemoSvc").unwrap();
        assert_eq!(st.current_state, ServiceState::Running);

        let st = scm.control_service(h_svc, ServiceControl::Stop).unwrap();
        assert_eq!(st.current_state, ServiceState::StopPending);
        let st = scm.complete_stop("DemoSvc", 0).unwrap();
        assert_eq!(st.current_state, ServiceState::Stopped);

        // Mark for delete and verify removal once handle closes.
        scm.delete_service(h_svc).unwrap();
        assert!(scm.query_service_status_ex(h_svc).is_ok());
        scm.close_service_handle(h_svc).unwrap();
        assert!(matches!(
            scm.open_service(h_scm, "DemoSvc", SERVICE_QUERY_STATUS),
            Err(ScmError::ServiceDoesNotExist(_))
        ));
        scm.close_scm_handle(h_scm).unwrap();
    }

    #[test]
    fn scm_default_catalog_and_topological_boot_waves() {
        let mut scm = ServiceControlManager::with_default_catalog();
        let h_scm = scm
            .open_sc_manager(None, None, SC_MANAGER_ENUMERATE_SERVICE)
            .unwrap();
        let all = scm
            .enum_services_status_ex(h_scm, SERVICE_WIN32, EnumServiceStateFilter::All, None)
            .unwrap();
        let names: Vec<&str> = all.iter().map(|s| s.service_name.as_str()).collect();
        for required in [
            "RpcSs",
            "DcomLaunch",
            "EventLog",
            "PlugPlay",
            "AudioSrv",
            "Themes",
            "Dhcp",
            "Dnscache",
            "LanmanWorkstation",
            "W32Time",
            "Spooler",
            "Winmgmt",
            "Schedule",
            "TermService",
            "SamSs",
        ] {
            assert!(names.contains(&required), "missing seed service {required}");
        }

        let plan = scm.plan_boot_waves();
        assert!(plan.cycle_warnings.is_empty());
        assert!(!plan.waves.is_empty());

        // Verify RpcSs starts strictly before services that depend on it (e.g. Winmgmt, AudioSrv, Spooler).
        let wave_of = |svc: &str| {
            plan.waves
                .iter()
                .position(|w| w.iter().any(|n| n.eq_ignore_ascii_case(svc)))
                .unwrap_or_else(|| panic!("{svc} missing from boot waves"))
        };
        assert!(wave_of("DcomLaunch") < wave_of("RpcSs"));
        assert!(wave_of("RpcSs") < wave_of("Winmgmt"));
        assert!(wave_of("RpcSs") < wave_of("AudioSrv"));
        assert!(wave_of("RpcSs") < wave_of("Spooler"));
        assert!(wave_of("EventLog") < wave_of("Schedule"));

        scm.boot_auto_start_services().unwrap();
        let active = scm
            .enum_services_status_ex(h_scm, SERVICE_WIN32, EnumServiceStateFilter::Active, None)
            .unwrap();
        assert!(active.len() >= 14);
    }

    #[test]
    fn scm_circular_dependency_resolves_gracefully() {
        let mut scm = ServiceControlManager::new();
        let h_scm = scm
            .open_sc_manager(None, None, SC_MANAGER_ALL_ACCESS)
            .unwrap();

        for (name, dep) in [("CycleA", "CycleB"), ("CycleB", "CycleA")] {
            let h = scm
                .create_service(
                    h_scm,
                    CreateServiceParams {
                        service_name: name.into(),
                        display_name: name.into(),
                        description: String::new(),
                        service_type: ServiceType::WIN32_OWN_PROCESS,
                        start_type: ServiceStartType::AutoStart,
                        error_control: ServiceErrorControl::Normal,
                        binary_path_name: format!(r"C:\Windows\System32\{name}.exe"),
                        load_order_group: None,
                        dependencies: vec![dep.into()],
                        service_start_name: None,
                        service_dll: None,
                        svchost_group: None,
                    },
                )
                .unwrap();
            scm.close_service_handle(h).unwrap();
        }

        let plan = scm.plan_boot_waves();
        assert!(!plan.cycle_warnings.is_empty());
        let flat: Vec<&str> = plan
            .waves
            .iter()
            .flat_map(|w| w.iter().map(|s| s.as_str()))
            .collect();
        assert!(flat.contains(&"CycleA"));
        assert!(flat.contains(&"CycleB"));
    }

    #[test]
    fn svchost_dispatch_accounting_and_crash_isolation() {
        let mut mgr = SvchostManager::with_default_groups();
        let pid = mgr.spawn_group("netsvcs").unwrap();
        assert!(pid >= 1000);

        mgr.start_service_in_group("netsvcs", "Themes", &[], 100)
            .unwrap();
        mgr.start_service_in_group("netsvcs", "Schedule", &[], 110)
            .unwrap();

        let proc = mgr.process_mut("netsvcs").unwrap();
        proc.allocate_heap("Themes", 64 * 1024).unwrap();
        proc.open_handle("Themes").unwrap();
        proc.allocate_heap("Schedule", 32 * 1024).unwrap();
        assert_eq!(proc.shared_heap_bytes, 96 * 1024);
        assert_eq!(proc.total_open_handles, 1);

        let rc = mgr
            .send_control("Themes", ServiceControl::ParamChange, 0, 120)
            .unwrap();
        assert_eq!(rc, 0);

        // Crash Themes; Schedule must remain Running (crash isolation), and Themes schedules SC_ACTION_RESTART.
        let action = mgr.handle_service_crash("Themes", 0xC000_0005, 200).unwrap();
        assert_eq!(action.action_type, RecoveryActionType::Restart);
        assert_eq!(
            mgr.process("netsvcs").unwrap().service("Schedule").unwrap().state,
            ServiceState::Running
        );
        assert_eq!(
            mgr.process("netsvcs").unwrap().service("Themes").unwrap().state,
            ServiceState::Stopped
        );

        // Advance past restart delay.
        let restarted = mgr.tick(200 + u64::from(action.delay_ms) + 1);
        assert_eq!(restarted, vec!["Themes".to_string()]);
        assert_eq!(
            mgr.process("netsvcs").unwrap().service("Themes").unwrap().state,
            ServiceState::Running
        );
    }

    #[test]
    fn wininit_and_lsm_full_lifecycle() {
        let mut wininit = WininitDaemon::new();
        let mut scm = ServiceControlManager::with_default_catalog();
        let mut lsm = LocalSessionManager::new();

        let desk = wininit.initialize_session0(10).unwrap();
        assert_eq!(desk.session_id, 0);
        assert!(desk.interactive_blocked);
        assert_eq!(wininit.running_daemons().len(), 4);

        scm.boot_auto_start_services().unwrap();
        wininit.mark_boot_ok("winlogon.exe", 50).unwrap();
        assert_eq!(
            wininit.last_known_good().boot_status,
            BootVerificationState::BootOk
        );

        // Subscribe to WTS_SESSION_CHANGE broadcasts.
        let sub_id = lsm.register_notification("TermService", SessionNotificationScope::AllSessions);

        let s1 = lsm.create_session(SessionProtocol::Console, None, 100);
        lsm.logon_session(s1, "WORKGROUP", "vida", 110).unwrap();
        assert_eq!(lsm.active_console_session_id(), Some(s1));

        // Fast User Switching to a second console session.
        let s2 = lsm.create_session(SessionProtocol::Console, None, 120);
        lsm.logon_session(s2, "WORKGROUP", "guest", 130).unwrap();
        lsm.connect_session(s2, SessionProtocol::Console, 140)
            .unwrap();
        assert_eq!(lsm.active_console_session_id(), Some(s2));
        assert_eq!(
            lsm.get_session(s1).unwrap().state,
            SessionState::Disconnected
        );

        let notes = lsm.drain_notifications(sub_id);
        assert!(notes
            .iter()
            .any(|n| n.event == WtsSessionChangeEvent::SessionLogon && n.session_id == s1));
        assert!(notes
            .iter()
            .any(|n| n.event == WtsSessionChangeEvent::ConsoleDisconnect && n.session_id == s1));
        assert!(notes
            .iter()
            .any(|n| n.event == WtsSessionChangeEvent::ConsoleConnect && n.session_id == s2));

        // Clean shutdown through wininit.
        let report = wininit
            .initiate_system_shutdown_ex(
                ShutdownRequest {
                    machine_name: None,
                    message: Some("Planned maintenance".into()),
                    timeout_ms: 30_000,
                    force_apps_closed: true,
                    reboot_after_shutdown: true,
                    reason_code: 0,
                    initiated_at_tick: 500,
                },
                &mut scm,
                Some(&mut lsm),
                250,
            )
            .unwrap();

        assert_eq!(report.phase, ShutdownPhase::Completed);
        assert!(report.reboot);
        assert!(report.timed_out_services.is_empty());
        assert!(report.stopped_services.len() >= 14);
        assert_eq!(report.stopped_daemons.len(), 4);
        assert!(lsm.get_session(s1).is_none());
        assert!(lsm.get_session(s2).is_none());
        // Session 0 persists until kernel halt.
        assert!(lsm.get_session(0).is_some());
    }
}
