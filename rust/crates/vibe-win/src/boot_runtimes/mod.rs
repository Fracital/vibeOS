//! Core Windows boot and OS operation runtimes: `rpcrt4.dll` (+ `rpcss.exe`),
//! `userenv.dll`, `wtsapi32.dll`, `powrprof.dll`, `cfgmgr32.dll`,
//! `propsys.dll`, and `urlmon.dll`.

#![forbid(unsafe_code)]

pub mod cfgmgr_propsys_urlmon;
pub mod rpc_userenv_wts_power;

pub use cfgmgr_propsys_urlmon::{
    CfgMgr32Host, DevInst, DevPropKey, DevPropValue, InternetSecurityManager, PropSysHost,
    PropValue, PropertyKey, PropertyStore, PropertyStoreId, UrlMonHost, UrlMoniker, UrlMonikerId,
    UrlZone, CM_GETIDLIST_FILTER_CLASS, CM_GETIDLIST_FILTER_ENUMERATOR, CM_GETIDLIST_FILTER_NONE,
    CM_GETIDLIST_FILTER_PRESENT, CM_LOCATE_DEVNODE_CANCELREMOVE, CM_LOCATE_DEVNODE_NORMAL,
    CM_LOCATE_DEVNODE_PHANTOM, CR_BUFFER_SMALL, CR_INVALID_DEVICE_ID, CR_INVALID_DEVNODE,
    CR_INVALID_FLAG, CR_INVALID_POINTER, CR_NO_SUCH_DEVNODE, CR_NO_SUCH_VALUE, CR_OUT_OF_MEMORY,
    CR_SUCCESS, DEVPKEY_DEVICE_CLASS, DEVPKEY_DEVICE_CLASS_GUID, DEVPKEY_DEVICE_COMPATIBLE_IDS,
    DEVPKEY_DEVICE_DEVICE_DESC, DEVPKEY_DEVICE_DRIVER, DEVPKEY_DEVICE_FRIENDLY_NAME,
    DEVPKEY_DEVICE_HARDWARE_IDS, DEVPKEY_DEVICE_INSTANCE_ID, DEVPKEY_DEVICE_LOCATION_INFO,
    DEVPKEY_DEVICE_MANUFACTURER, DEVPKEY_DEVICE_SERVICE, DN_DISABLEABLE, DN_DRIVER_LOADED,
    DN_ENUM_LOADED, DN_HAS_PROBLEM, DN_NT_DRIVER, DN_NT_ENUMERATOR, DN_ROOT_ENUMERATED,
    DN_STARTED, E_INVALIDARG, FMFD_DEFAULT, FMFD_ENABLEMIMESNIFFING, FMFD_IGNOREMIMETEXTPLAIN,
    FMFD_RESPECTTEXTPLAIN, FMFD_RETURNUPDATEDIMGMIMES, FMFD_URLASFILENAME, GUID_DEVCLASS_DISPLAY,
    GUID_DEVCLASS_HDC, GUID_DEVCLASS_HIDCLASS, GUID_DEVCLASS_KEYBOARD, GUID_DEVCLASS_MOUSE,
    GUID_DEVCLASS_SYSTEM, INET_E_INVALID_URL, MK_E_SYNTAX, PKEY_APP_USER_MODEL_ID,
    PKEY_APP_USER_MODEL_RELAUNCH_COMMAND, PKEY_APP_USER_MODEL_RELAUNCH_DISPLAY_NAME, PKEY_AUTHOR,
    PKEY_DATE_CREATED, PKEY_DATE_MODIFIED, PKEY_ITEM_NAME_DISPLAY, PKEY_ITEM_PATH_DISPLAY,
    PKEY_ITEM_TYPE, PKEY_ITEM_TYPE_TEXT, PKEY_KIND, PKEY_SIZE, PKEY_TITLE, STG_E_ACCESSDENIED,
    S_OK, TYPE_E_ELEMENTNOTFOUND, URLACTION_COOKIES, URLACTION_DOWNLOAD_SIGNED_ACTIVEX,
    URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX, URLACTION_SCRIPT_RUN, URLACTION_SHELL_EXECUTE_HIGHRISK,
    URLPOLICY_ALLOW, URLPOLICY_DISALLOW, URLPOLICY_QUERY, URL_MK_LEGACY, URL_MK_NO_CANONICALIZE,
    URL_MK_UNIFORM,
};
pub use rpc_userenv_wts_power::{
    from_utf16_nul, to_utf16_nul, EnvBlockHandle, Guid, NdrCallResult, NtPowerInfoOutput,
    PowerInformationLevel, PowrProfHost, ProcessorPowerInformation, ProfileHandle, ProfileInfoW,
    RpcBindingHandle, RpcCallContext, RpcEndpoint, RpcInterface, RpcProcHandler,
    RpcProtocolSequence, RpcRt4Host, RpcStringBinding, RpcSyntaxId, SuspendRecord,
    SystemBatteryState, SystemPowerCapabilities, SystemPowerInformation, UserEnvHost, UserToken,
    WtsApiHost, WtsConnectStateClass, WtsInfoClass, WtsNotification, WtsProcessInfoW,
    WtsSessionInfoValue, WtsSessionInfoW, DEFAULT_USER_TOKEN, ERROR_ALREADY_EXISTS,
    ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_DATA, ERROR_INVALID_HANDLE,
    ERROR_INVALID_PARAMETER, ERROR_NOT_FOUND, ERROR_NOT_SUPPORTED, ERROR_NO_SUCH_USER,
    ERROR_SUCCESS, GUID_MAX_POWER_SAVINGS, GUID_MIN_POWER_SAVINGS,
    GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX, GUID_PROCTHROTTLEMIN,
    GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT, GUID_TYPICAL_POWER_SAVINGS,
    GUID_VIDEO_POWERDOWN_TIMEOUT, GUID_VIDEO_SUBGROUP, IID_RPC_EPMAPPER, NOTIFY_FOR_ALL_SESSIONS,
    NOTIFY_FOR_THIS_SESSION, PI_APPLYPOLICY, PI_NOUI, RPC_IF_ALLOW_CALLBACKS_WITH_NO_AUTH,
    RPC_IF_ALLOW_LOCAL_ONLY, RPC_IF_ALLOW_SECURE_ONLY, RPC_IF_ALLOW_UNKNOWN_AUTHORITY,
    RPC_IF_AUTOLISTEN, RPC_IF_OLE, RPC_S_ALREADY_REGISTERED, RPC_S_CALL_FAILED,
    RPC_S_DUPLICATE_ENDPOINT, RPC_S_INVALID_BINDING, RPC_S_INVALID_ENDPOINT_FORMAT,
    RPC_S_INVALID_RPC_PROTSEQ, RPC_S_INVALID_STRING_BINDING, RPC_S_INVALID_STRING_UUID,
    RPC_S_OK, RPC_S_PROCNUM_OUT_OF_RANGE, RPC_S_PROTSEQ_NOT_SUPPORTED, RPC_S_SERVER_UNAVAILABLE,
    RPC_S_UNKNOWN_IF, RPC_S_UUID_LOCAL_ONLY, RPC_S_WRONG_KIND_OF_BINDING, SYSTEM_USER_TOKEN,
    WM_WTSSESSION_CHANGE, WTS_CONSOLE_CONNECT, WTS_CONSOLE_DISCONNECT, WTS_CURRENT_SERVER_HANDLE,
    WTS_CURRENT_SESSION, WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
    WTS_SESSION_LOGOFF, WTS_SESSION_LOGON, WTS_SESSION_UNLOCK,
};

use std::collections::BTreeMap;
use std::fmt;

/// Win32 service status constants (`winsvc.h`).
pub const SERVICE_STOPPED: u32 = 1;
pub const SERVICE_START_PENDING: u32 = 2;
pub const SERVICE_STOP_PENDING: u32 = 3;
pub const SERVICE_RUNNING: u32 = 4;

/// Session Manager (`smss.exe`) ALPC/RPC interface UUID.
pub const IID_SMSS_API: Guid = Guid::new(
    0x52c4_0120,
    0x3a11,
    0x4b08,
    [0x91, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01],
);

/// Client/Server Runtime (`csrss.exe`) Win32 subsystem interface UUID.
pub const IID_CSRSS_API: Guid = Guid::new(
    0x52c4_0121,
    0x3a11,
    0x4b08,
    [0x91, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02],
);

/// Winlogon (`winlogon.exe`) session control RPC interface UUID.
pub const IID_WINLOGON_API: Guid = Guid::new(
    0x201e_f99a,
    0x7fa0,
    0x444c,
    [0x93, 0x99, 0x19, 0xba, 0x84, 0xf1, 0x2a, 0x1a],
);

/// Service Control Manager (`services.exe`) `svcctl` RPC interface UUID
/// (`367abb81-9844-35f1-ad32-98f038001003`).
pub const IID_SVCCTL: Guid = Guid::new(
    0x367a_bb81,
    0x9844,
    0x35f1,
    [0xad, 0x32, 0x98, 0xf0, 0x38, 0x00, 0x10, 0x03],
);

/// Hidden Winlogon SAS window handle registered for WTS session notifications.
pub const WINLOGON_NOTIFY_HWND: u64 = 0x0001_0001;

/// Canonical Windows NT user-mode boot stages in strict dependency order:
/// `smss -> csrss -> winlogon -> services -> explorer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum NtBootStage {
    Smss = 0,
    Csrss = 1,
    Winlogon = 2,
    Services = 3,
    Explorer = 4,
}

impl NtBootStage {
    pub const ALL: [NtBootStage; 5] = [
        Self::Smss,
        Self::Csrss,
        Self::Winlogon,
        Self::Services,
        Self::Explorer,
    ];

    pub const fn image_name(self) -> &'static str {
        match self {
            Self::Smss => "smss.exe",
            Self::Csrss => "csrss.exe",
            Self::Winlogon => "winlogon.exe",
            Self::Services => "services.exe",
            Self::Explorer => "explorer.exe",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Smss => "Session Manager Subsystem",
            Self::Csrss => "Client/Server Runtime Subsystem",
            Self::Winlogon => "Windows Logon Process",
            Self::Services => "Service Control Manager",
            Self::Explorer => "Windows Explorer Shell",
        }
    }

    pub const fn dependency(self) -> Option<NtBootStage> {
        match self {
            Self::Smss => None,
            Self::Csrss => Some(Self::Smss),
            Self::Winlogon => Some(Self::Csrss),
            Self::Services => Some(Self::Winlogon),
            Self::Explorer => Some(Self::Services),
        }
    }

    pub const fn dependent(self) -> Option<NtBootStage> {
        match self {
            Self::Smss => Some(Self::Csrss),
            Self::Csrss => Some(Self::Winlogon),
            Self::Winlogon => Some(Self::Services),
            Self::Services => Some(Self::Explorer),
            Self::Explorer => None,
        }
    }

    pub const fn session_id(self) -> u32 {
        match self {
            Self::Smss | Self::Csrss | Self::Services => 0,
            Self::Winlogon | Self::Explorer => 1,
        }
    }

    pub const fn pid(self) -> u32 {
        match self {
            Self::Smss => 312,
            Self::Csrss => 396,
            Self::Winlogon => 612,
            Self::Services => 520,
            Self::Explorer => 1420,
        }
    }

    pub const fn parent_pid(self) -> u32 {
        match self {
            Self::Smss => 4,
            Self::Csrss => 312,
            Self::Winlogon => 312,
            Self::Services => 612,
            Self::Explorer => 612,
        }
    }
}

/// Lifecycle state of an NT boot stage or SCM-managed Windows service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootServiceState {
    Stopped,
    StartPending,
    StopPending,
    Running,
    Failed,
}

impl BootServiceState {
    pub const fn win32_state(self) -> u32 {
        match self {
            Self::Stopped | Self::Failed => SERVICE_STOPPED,
            Self::StartPending => SERVICE_START_PENDING,
            Self::StopPending => SERVICE_STOP_PENDING,
            Self::Running => SERVICE_RUNNING,
        }
    }
}

/// Runtime metadata recorded for each NT boot stage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootStageRecord {
    pub stage: NtBootStage,
    pub image_name: String,
    pub session_id: u32,
    pub pid: u32,
    pub parent_pid: u32,
    pub state: BootServiceState,
    pub start_order: Option<u32>,
    pub rpc_endpoints: Vec<String>,
}

/// A Windows service managed by `services.exe` (Service Control Manager).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedWinService {
    pub name: String,
    pub display_name: String,
    pub dependencies: Vec<String>,
    pub state: BootServiceState,
    pub start_order: Option<u32>,
    pub pid: u32,
}

/// Errors returned when enforcing NT boot ordering or service dependencies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NtBootError {
    DependencyNotRunning {
        stage: NtBootStage,
        required: NtBootStage,
    },
    DependentStillRunning {
        stage: NtBootStage,
        dependent: NtBootStage,
    },
    AlreadyRunning(NtBootStage),
    AlreadyStopped(NtBootStage),
    ServiceNotFound(String),
    ServiceAlreadyExists(String),
    ServiceDependencyNotRunning {
        service: String,
        required: String,
    },
    ServiceDependentStillRunning {
        service: String,
        dependent: String,
    },
    SubsystemError {
        stage: NtBootStage,
        detail: String,
        code: u32,
    },
}

impl fmt::Display for NtBootError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DependencyNotRunning { stage, required } => write!(
                f,
                "cannot start {} before {} is running",
                stage.image_name(),
                required.image_name()
            ),
            Self::DependentStillRunning { stage, dependent } => write!(
                f,
                "cannot stop {} while {} is still running",
                stage.image_name(),
                dependent.image_name()
            ),
            Self::AlreadyRunning(stage) => write!(f, "{} is already running", stage.image_name()),
            Self::AlreadyStopped(stage) => write!(f, "{} is already stopped", stage.image_name()),
            Self::ServiceNotFound(name) => write!(f, "Windows service not found: {name}"),
            Self::ServiceAlreadyExists(name) => {
                write!(f, "Windows service already registered: {name}")
            }
            Self::ServiceDependencyNotRunning { service, required } => {
                write!(f, "cannot start service {service} before {required} is running")
            }
            Self::ServiceDependentStillRunning { service, dependent } => write!(
                f,
                "cannot stop service {service} while dependent service {dependent} is running"
            ),
            Self::SubsystemError {
                stage,
                detail,
                code,
            } => write!(
                f,
                "{} failed during boot ({detail}, error 0x{code:08x})",
                stage.image_name()
            ),
        }
    }
}

impl std::error::Error for NtBootError {}

/// Tracks NT user-mode boot progression, SCM services, and session resources.
#[derive(Debug, Clone)]
pub struct NtBootSequence {
    stages: BTreeMap<NtBootStage, BootStageRecord>,
    start_history: Vec<NtBootStage>,
    shutdown_history: Vec<NtBootStage>,
    services: BTreeMap<String, ManagedWinService>,
    service_start_order: Vec<String>,
    next_stage_order: u32,
    next_service_order: u32,
    user_token: UserToken,
    loaded_profile: Option<ProfileHandle>,
    user_env_block: Option<EnvBlockHandle>,
    shell_property_store: Option<PropertyStoreId>,
    desktop_path: Option<String>,
    winlogon_notify_registered: bool,
}

impl Default for NtBootSequence {
    fn default() -> Self {
        Self::new()
    }
}

impl NtBootSequence {
    pub fn new() -> Self {
        let mut stages = BTreeMap::new();
        for stage in NtBootStage::ALL {
            stages.insert(
                stage,
                BootStageRecord {
                    stage,
                    image_name: stage.image_name().into(),
                    session_id: stage.session_id(),
                    pid: stage.pid(),
                    parent_pid: stage.parent_pid(),
                    state: BootServiceState::Stopped,
                    start_order: None,
                    rpc_endpoints: Vec::new(),
                },
            );
        }

        let mut services = BTreeMap::new();
        let default_services: [(&str, &str, &[&str], u32); 6] = [
            ("RpcSs", "Remote Procedure Call (RPC)", &[], 688),
            ("PlugPlay", "Plug and Play", &["RpcSs"], 688),
            ("Power", "Power", &["RpcSs"], 688),
            ("TermService", "Remote Desktop Services", &["RpcSs"], 724),
            ("ProfSvc", "User Profile Service", &["RpcSs"], 740),
            ("EventLog", "Windows Event Log", &["RpcSs"], 756),
        ];
        for (name, display_name, deps, pid) in default_services {
            services.insert(
                name.to_string(),
                ManagedWinService {
                    name: name.to_string(),
                    display_name: display_name.to_string(),
                    dependencies: deps.iter().map(|d| (*d).to_string()).collect(),
                    state: BootServiceState::Stopped,
                    start_order: None,
                    pid,
                },
            );
        }

        Self {
            stages,
            start_history: Vec::new(),
            shutdown_history: Vec::new(),
            services,
            service_start_order: Vec::new(),
            next_stage_order: 1,
            next_service_order: 1,
            user_token: DEFAULT_USER_TOKEN,
            loaded_profile: None,
            user_env_block: None,
            shell_property_store: None,
            desktop_path: None,
            winlogon_notify_registered: false,
        }
    }

    pub fn stage_state(&self, stage: NtBootStage) -> BootServiceState {
        self.stages
            .get(&stage)
            .map_or(BootServiceState::Stopped, |rec| rec.state)
    }

    pub fn stage_record(&self, stage: NtBootStage) -> Option<&BootStageRecord> {
        self.stages.get(&stage)
    }

    pub fn start_history(&self) -> &[NtBootStage] {
        &self.start_history
    }

    pub fn shutdown_history(&self) -> &[NtBootStage] {
        &self.shutdown_history
    }

    pub fn is_boot_complete(&self) -> bool {
        NtBootStage::ALL
            .iter()
            .all(|stage| self.stage_state(*stage) == BootServiceState::Running)
    }

    pub fn service(&self, name: &str) -> Option<&ManagedWinService> {
        self.services.get(name)
    }

    pub fn service_start_order(&self) -> &[String] {
        &self.service_start_order
    }

    pub fn loaded_profile(&self) -> Option<ProfileHandle> {
        self.loaded_profile
    }

    pub fn user_env_block(&self) -> Option<EnvBlockHandle> {
        self.user_env_block
    }

    pub fn shell_property_store(&self) -> Option<PropertyStoreId> {
        self.shell_property_store
    }

    pub fn desktop_path(&self) -> Option<&str> {
        self.desktop_path.as_deref()
    }
}

/// Unified host aggregating all 7 core Windows boot and OS operation runtime DLLs
/// together with ordered NT user-mode service boot orchestration.
#[derive(Debug, Clone)]
pub struct BootRuntimesHost {
    pub rpc: RpcRt4Host,
    pub userenv: UserEnvHost,
    pub wts: WtsApiHost,
    pub power: PowrProfHost,
    pub cfgmgr: CfgMgr32Host,
    pub propsys: PropSysHost,
    pub urlmon: UrlMonHost,
    boot: NtBootSequence,
}

impl Default for BootRuntimesHost {
    fn default() -> Self {
        Self::new()
    }
}

impl BootRuntimesHost {
    pub fn new() -> Self {
        Self {
            rpc: RpcRt4Host::new(),
            userenv: UserEnvHost::new(),
            wts: WtsApiHost::new(),
            power: PowrProfHost::new(),
            cfgmgr: CfgMgr32Host::new(),
            propsys: PropSysHost::new(),
            urlmon: UrlMonHost::new(),
            boot: NtBootSequence::new(),
        }
    }

    /// Creates a host and executes the complete NT user-mode boot sequence:
    /// `smss -> csrss -> winlogon -> services -> explorer`.
    pub fn booted() -> Result<Self, NtBootError> {
        let mut host = Self::new();
        host.boot_all()?;
        Ok(host)
    }

    pub fn boot_sequence(&self) -> &NtBootSequence {
        &self.boot
    }

    fn ensure_rpc_endpoint(
        &mut self,
        stage: NtBootStage,
        protseq: &str,
        endpoint: &str,
    ) -> Result<String, NtBootError> {
        let status = self
            .rpc
            .rpc_server_use_protseq_ep_w(protseq, 64, endpoint, None);
        if status != RPC_S_OK && status != RPC_S_DUPLICATE_ENDPOINT {
            return Err(NtBootError::SubsystemError {
                stage,
                detail: format!("RpcServerUseProtseqEpW({protseq}, {endpoint})"),
                code: status,
            });
        }
        Ok(format!("{protseq}:[{endpoint}]"))
    }

    fn ensure_rpc_interface(
        &mut self,
        stage: NtBootStage,
        iid: Guid,
        major: u16,
        minor: u16,
        flags: u32,
    ) -> Result<(), NtBootError> {
        let status = self.rpc.rpc_server_register_if_ex(
            RpcSyntaxId::new(iid, major, minor),
            flags,
            64,
            0x4000,
        );
        if status != RPC_S_OK && status != RPC_S_ALREADY_REGISTERED {
            return Err(NtBootError::SubsystemError {
                stage,
                detail: format!("RpcServerRegisterIfEx({})", iid.to_string_lower()),
                code: status,
            });
        }
        Ok(())
    }

    fn ensure_wts_process(&mut self, session_id: u32, pid: u32, name: &str, user_sid: &str) {
        let exists = self
            .wts
            .wts_enumerate_processes_w()
            .iter()
            .any(|p| p.process_id == pid && p.process_name.eq_ignore_ascii_case(name));
        if !exists {
            self.wts.add_process(WtsProcessInfoW {
                session_id,
                process_id: pid,
                process_name: name.into(),
                user_sid: user_sid.into(),
            });
        }
    }

    fn verify_devnode_started(
        &self,
        stage: NtBootStage,
        device_id: Option<&str>,
    ) -> Result<(), NtBootError> {
        let dev = self
            .cfgmgr
            .cm_locate_devnode_w(device_id, CM_LOCATE_DEVNODE_NORMAL)
            .map_err(|code| NtBootError::SubsystemError {
                stage,
                detail: format!("CM_Locate_DevNodeW({})", device_id.unwrap_or("ROOT")),
                code,
            })?;
        let (status, problem) =
            self.cfgmgr
                .cm_get_devnode_status(dev)
                .map_err(|code| NtBootError::SubsystemError {
                    stage,
                    detail: format!("CM_Get_DevNode_Status({})", device_id.unwrap_or("ROOT")),
                    code,
                })?;
        if (status & DN_STARTED) == 0 || problem != 0 {
            return Err(NtBootError::SubsystemError {
                stage,
                detail: format!(
                    "device {} not started (status=0x{status:x}, problem={problem})",
                    device_id.unwrap_or("ROOT")
                ),
                code: CR_NO_SUCH_DEVNODE,
            });
        }
        Ok(())
    }

    /// Starts a single NT boot stage, enforcing strict prerequisite ordering
    /// (`smss -> csrss -> winlogon -> services -> explorer`).
    pub fn boot_stage(&mut self, stage: NtBootStage) -> Result<&BootStageRecord, NtBootError> {
        if self.boot.stage_state(stage) == BootServiceState::Running {
            return Err(NtBootError::AlreadyRunning(stage));
        }
        if let Some(required) = stage.dependency()
            && self.boot.stage_state(required) != BootServiceState::Running
        {
            return Err(NtBootError::DependencyNotRunning { stage, required });
        }

        if let Some(rec) = self.boot.stages.get_mut(&stage) {
            rec.state = BootServiceState::StartPending;
        }

        let result = match stage {
            NtBootStage::Smss => self.init_smss_stage(),
            NtBootStage::Csrss => self.init_csrss_stage(),
            NtBootStage::Winlogon => self.init_winlogon_stage(),
            NtBootStage::Services => self.init_services_stage(),
            NtBootStage::Explorer => self.init_explorer_stage(),
        };

        match result {
            Ok(endpoints) => {
                let order = self.boot.next_stage_order;
                self.boot.next_stage_order += 1;
                self.boot.start_history.push(stage);
                let rec = self.boot.stages.get_mut(&stage).expect("stage exists");
                rec.state = BootServiceState::Running;
                rec.start_order = Some(order);
                rec.rpc_endpoints = endpoints;
                Ok(rec)
            }
            Err(err) => {
                if let Some(rec) = self.boot.stages.get_mut(&stage) {
                    rec.state = BootServiceState::Failed;
                }
                Err(err)
            }
        }
    }

    fn init_smss_stage(&mut self) -> Result<Vec<String>, NtBootError> {
        // Verify root PnP tree and ACPI HAL are initialized before user-mode sessions start.
        self.verify_devnode_started(NtBootStage::Smss, None)?;
        self.verify_devnode_started(NtBootStage::Smss, Some(r"ROOT\ACPI_HAL\0000"))?;

        // Verify system power policy is readable.
        let caps = self.power.get_pwr_capabilities();
        if !caps.ac_on_line && !caps.system_s5 {
            return Err(NtBootError::SubsystemError {
                stage: NtBootStage::Smss,
                detail: "no ACPI power capability reported by PowrProf".into(),
                code: ERROR_INVALID_DATA,
            });
        }

        // Register Session Manager ALPC/RPC port and interface.
        let ep = self.ensure_rpc_endpoint(NtBootStage::Smss, "ncalrpc", "smapiport")?;
        self.ensure_rpc_interface(
            NtBootStage::Smss,
            IID_SMSS_API,
            1,
            0,
            RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_LOCAL_ONLY,
        )?;
        self.ensure_wts_process(0, NtBootStage::Smss.pid(), "smss.exe", "S-1-5-18");
        Ok(vec![ep])
    }

    fn init_csrss_stage(&mut self) -> Result<Vec<String>, NtBootError> {
        // Verify display and HID input devices required by the Win32 subsystem.
        self.verify_devnode_started(NtBootStage::Csrss, Some(r"PCI\VEN_80EE&DEV_BEEF"))?;
        self.verify_devnode_started(NtBootStage::Csrss, Some(r"ACPI\PNP0303\0"))?;
        self.verify_devnode_started(NtBootStage::Csrss, Some(r"ACPI\PNP0F13\0"))?;

        // Register CSRSS subsystem port for Session 0 and Session 1.
        let ep = self.ensure_rpc_endpoint(NtBootStage::Csrss, "ncalrpc", "sbapiport")?;
        self.ensure_rpc_interface(
            NtBootStage::Csrss,
            IID_CSRSS_API,
            1,
            0,
            RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_LOCAL_ONLY,
        )?;
        self.ensure_wts_process(0, 396, "csrss.exe", "S-1-5-18");
        self.ensure_wts_process(1, 484, "csrss.exe", "S-1-5-18");
        Ok(vec![ep])
    }

    fn init_winlogon_stage(&mut self) -> Result<Vec<String>, NtBootError> {
        let ep = self.ensure_rpc_endpoint(NtBootStage::Winlogon, "ncalrpc", "winlogon")?;
        self.ensure_rpc_interface(
            NtBootStage::Winlogon,
            IID_WINLOGON_API,
            1,
            0,
            RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_LOCAL_ONLY,
        )?;
        self.ensure_wts_process(1, NtBootStage::Winlogon.pid(), "winlogon.exe", "S-1-5-18");

        // Verify interactive console session 1 exists and is active.
        let state = self
            .wts
            .wts_query_session_information_w(1, WtsInfoClass::ConnectState)
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Winlogon,
                detail: "WTSQuerySessionInformationW(ConnectState)".into(),
                code,
            })?;
        if state != WtsSessionInfoValue::ConnectState(WtsConnectStateClass::Active) {
            return Err(NtBootError::SubsystemError {
                stage: NtBootStage::Winlogon,
                detail: "console session 1 is not active".into(),
                code: ERROR_INVALID_DATA,
            });
        }

        let user_name = match self
            .wts
            .wts_query_session_information_w(1, WtsInfoClass::UserName)
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Winlogon,
                detail: "WTSQuerySessionInformationW(UserName)".into(),
                code,
            })? {
            WtsSessionInfoValue::Str(name) if !name.is_empty() => name,
            _ => {
                return Err(NtBootError::SubsystemError {
                    stage: NtBootStage::Winlogon,
                    detail: "empty interactive session user name".into(),
                    code: ERROR_NO_SUCH_USER,
                });
            }
        };

        if !self.boot.winlogon_notify_registered {
            self.wts
                .wts_register_session_notification(WINLOGON_NOTIFY_HWND, NOTIFY_FOR_ALL_SESSIONS)
                .map_err(|code| NtBootError::SubsystemError {
                    stage: NtBootStage::Winlogon,
                    detail: "WTSRegisterSessionNotification".into(),
                    code,
                })?;
            self.boot.winlogon_notify_registered = true;
        }

        // Load user profile hive and construct the interactive user environment block.
        let token = self.boot.user_token;
        let mut pinfo = ProfileInfoW::new(user_name);
        let h_prof = self
            .userenv
            .load_user_profile_w(token, &mut pinfo)
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Winlogon,
                detail: "LoadUserProfileW".into(),
                code,
            })?;
        let (env_handle, _) = self
            .userenv
            .create_environment_block(Some(token), None)
            .map_err(|code| {
                let _ = self.userenv.unload_user_profile(token, h_prof);
                NtBootError::SubsystemError {
                    stage: NtBootStage::Winlogon,
                    detail: "CreateEnvironmentBlock".into(),
                    code,
                }
            })?;

        self.boot.loaded_profile = Some(h_prof);
        self.boot.user_env_block = Some(env_handle);
        Ok(vec![ep])
    }

    fn init_services_stage(&mut self) -> Result<Vec<String>, NtBootError> {
        let ep_lpc = self.ensure_rpc_endpoint(NtBootStage::Services, "ncalrpc", "ntsvcs")?;
        let ep_np =
            self.ensure_rpc_endpoint(NtBootStage::Services, "ncacn_np", r"\pipe\svcctl")?;
        self.ensure_rpc_interface(
            NtBootStage::Services,
            IID_SVCCTL,
            2,
            0,
            RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_LOCAL_ONLY,
        )?;

        // Register live NDR handlers for OpenSCManagerW (proc 15) and QueryServiceStatus (proc 6).
        self.rpc.register_proc_handler(IID_SVCCTL, 15, |ctx, payload| {
            let mut out = Vec::with_capacity(5 + payload.len());
            out.extend_from_slice(&0x5C00_0001u32.to_le_bytes());
            out.push(if ctx.is_ndr64 { 64 } else { 32 });
            out.extend_from_slice(payload);
            Ok(out)
        });
        self.rpc.register_proc_handler(IID_SVCCTL, 6, |_ctx, _payload| {
            // Return SERVICE_RUNNING (4) as little-endian u32 status word.
            Ok(SERVICE_RUNNING.to_le_bytes().to_vec())
        });

        self.ensure_wts_process(0, NtBootStage::Services.pid(), "services.exe", "S-1-5-18");
        self.ensure_wts_process(0, 688, "svchost.exe", "S-1-5-18");

        // Start core Windows services in dependency order: RpcSs first, then dependents.
        let core_order = [
            "RpcSs",
            "PlugPlay",
            "Power",
            "TermService",
            "ProfSvc",
            "EventLog",
        ];
        for svc_name in core_order {
            if self
                .boot
                .services
                .get(svc_name)
                .is_some_and(|s| s.state != BootServiceState::Running)
            {
                self.start_service_internal(svc_name)?;
            }
        }

        Ok(vec![ep_lpc, ep_np])
    }

    fn init_explorer_stage(&mut self) -> Result<Vec<String>, NtBootError> {
        let token = self.boot.user_token;
        if !self.userenv.is_profile_loaded(token) {
            return Err(NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "user profile is not loaded".into(),
                code: ERROR_INVALID_HANDLE,
            });
        }

        let desktop_path = self
            .userenv
            .expand_environment_strings_for_user_w(Some(token), r"%USERPROFILE%\Desktop")
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "ExpandEnvironmentStringsForUserW".into(),
                code,
            })?;

        let zone = self
            .urlmon
            .co_internet_create_security_manager()
            .map_url_to_zone(&desktop_path)
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "IInternetSecurityManager::MapUrlToZone".into(),
                code,
            })?;
        if zone != UrlZone::LocalMachine {
            return Err(NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: format!("unexpected security zone for desktop path: {zone:?}"),
                code: ERROR_INVALID_DATA,
            });
        }

        let store_id = self.propsys.ps_create_memory_property_store();
        let store = self
            .propsys
            .store_mut(store_id)
            .ok_or_else(|| NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "PSCreateMemoryPropertyStore returned invalid handle".into(),
                code: ERROR_INVALID_HANDLE,
            })?;
        store
            .set_value(
                PKEY_ITEM_NAME_DISPLAY,
                PropValue::String("explorer.exe".into()),
            )
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "IPropertyStore::SetValue(ItemNameDisplay)".into(),
                code,
            })?;
        store
            .set_value(
                PKEY_ITEM_PATH_DISPLAY,
                PropValue::String(desktop_path.clone()),
            )
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "IPropertyStore::SetValue(ItemPathDisplay)".into(),
                code,
            })?;
        store
            .set_value(
                PKEY_APP_USER_MODEL_ID,
                PropValue::String("Microsoft.Windows.Explorer".into()),
            )
            .map_err(|code| NtBootError::SubsystemError {
                stage: NtBootStage::Explorer,
                detail: "IPropertyStore::SetValue(AppUserModelID)".into(),
                code,
            })?;
        store.commit().map_err(|code| NtBootError::SubsystemError {
            stage: NtBootStage::Explorer,
            detail: "IPropertyStore::Commit".into(),
            code,
        })?;

        let user_sid = self
            .userenv
            .user_sid(token)
            .unwrap_or("S-1-5-21-1000000000-1000000000-1000000000-1001")
            .to_string();
        self.ensure_wts_process(1, NtBootStage::Explorer.pid(), "explorer.exe", &user_sid);

        self.boot.shell_property_store = Some(store_id);
        self.boot.desktop_path = Some(desktop_path);
        Ok(Vec::new())
    }

    fn start_service_internal(&mut self, name: &str) -> Result<(), NtBootError> {
        let deps = {
            let svc = self
                .boot
                .services
                .get(name)
                .ok_or_else(|| NtBootError::ServiceNotFound(name.into()))?;
            if svc.state == BootServiceState::Running {
                return Ok(());
            }
            svc.dependencies.clone()
        };

        for req in &deps {
            let req_running = self
                .boot
                .services
                .get(req)
                .is_some_and(|s| s.state == BootServiceState::Running);
            if !req_running {
                return Err(NtBootError::ServiceDependencyNotRunning {
                    service: name.into(),
                    required: req.clone(),
                });
            }
        }

        // Perform subsystem readiness check for core NT services.
        match name {
            "RpcSs" => {
                if !self
                    .rpc
                    .endpoints()
                    .iter()
                    .any(|ep| ep.endpoint.eq_ignore_ascii_case("epmapper"))
                {
                    return Err(NtBootError::SubsystemError {
                        stage: NtBootStage::Services,
                        detail: "RpcSs missing epmapper endpoint".into(),
                        code: RPC_S_SERVER_UNAVAILABLE,
                    });
                }
            }
            "PlugPlay" => {
                self.verify_devnode_started(NtBootStage::Services, None)?;
            }
            "Power" => {
                let _ = self.power.power_get_active_scheme();
            }
            "TermService" => {
                if self.wts.wts_enumerate_sessions_w().is_empty() {
                    return Err(NtBootError::SubsystemError {
                        stage: NtBootStage::Services,
                        detail: "TermService found zero WTS sessions".into(),
                        code: ERROR_NOT_FOUND,
                    });
                }
            }
            "ProfSvc" => {
                if self.userenv.get_profiles_directory_w().is_empty() {
                    return Err(NtBootError::SubsystemError {
                        stage: NtBootStage::Services,
                        detail: "ProfSvc profiles directory not configured".into(),
                        code: ERROR_FILE_NOT_FOUND,
                    });
                }
            }
            _ => {}
        }

        let order = self.boot.next_service_order;
        self.boot.next_service_order += 1;
        if let Some(svc) = self.boot.services.get_mut(name) {
            svc.state = BootServiceState::Running;
            svc.start_order = Some(order);
        }
        self.boot.service_start_order.push(name.into());
        Ok(())
    }

    /// Starts every non-running NT boot stage in canonical order up to `target`.
    pub fn boot_to(&mut self, target: NtBootStage) -> Result<Vec<NtBootStage>, NtBootError> {
        let mut started = Vec::new();
        for stage in NtBootStage::ALL {
            if stage > target {
                break;
            }
            if self.boot.stage_state(stage) != BootServiceState::Running {
                self.boot_stage(stage)?;
                started.push(stage);
            }
        }
        Ok(started)
    }

    /// Executes the full NT user-mode boot chain:
    /// `smss -> csrss -> winlogon -> services -> explorer`.
    pub fn boot_all(&mut self) -> Result<Vec<NtBootStage>, NtBootError> {
        self.boot_to(NtBootStage::Explorer)
    }

    /// Registers an additional SCM-managed Windows service with explicit dependencies.
    pub fn register_win_service(
        &mut self,
        name: impl Into<String>,
        display_name: impl Into<String>,
        dependencies: Vec<String>,
        pid: u32,
    ) -> Result<(), NtBootError> {
        let name = name.into();
        if self.boot.services.contains_key(&name) {
            return Err(NtBootError::ServiceAlreadyExists(name));
        }
        self.boot.services.insert(
            name.clone(),
            ManagedWinService {
                name,
                display_name: display_name.into(),
                dependencies,
                state: BootServiceState::Stopped,
                start_order: None,
                pid,
            },
        );
        Ok(())
    }

    /// Starts a registered Windows service under `services.exe`, enforcing its dependencies.
    pub fn start_win_service(&mut self, name: &str) -> Result<&ManagedWinService, NtBootError> {
        if self.boot.stage_state(NtBootStage::Services) != BootServiceState::Running {
            return Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Explorer,
                required: NtBootStage::Services,
            });
        }
        self.start_service_internal(name)?;
        self.boot
            .services
            .get(name)
            .ok_or_else(|| NtBootError::ServiceNotFound(name.into()))
    }

    /// Stops a running Windows service if no other running service depends on it.
    pub fn stop_win_service(&mut self, name: &str) -> Result<(), NtBootError> {
        if !self.boot.services.contains_key(name) {
            return Err(NtBootError::ServiceNotFound(name.into()));
        }
        for other in self.boot.services.values() {
            if other.state == BootServiceState::Running
                && other.dependencies.iter().any(|d| d == name)
            {
                return Err(NtBootError::ServiceDependentStillRunning {
                    service: name.into(),
                    dependent: other.name.clone(),
                });
            }
        }
        if let Some(svc) = self.boot.services.get_mut(name) {
            svc.state = BootServiceState::Stopped;
            svc.start_order = None;
        }
        self.boot.service_start_order.retain(|s| s != name);
        Ok(())
    }

    /// Stops a single NT boot stage in reverse dependency order
    /// (`explorer -> services -> winlogon -> csrss -> smss`).
    pub fn stop_stage(&mut self, stage: NtBootStage) -> Result<(), NtBootError> {
        if self.boot.stage_state(stage) != BootServiceState::Running {
            return Err(NtBootError::AlreadyStopped(stage));
        }
        if let Some(dependent) = stage.dependent()
            && self.boot.stage_state(dependent) == BootServiceState::Running
        {
            return Err(NtBootError::DependentStillRunning { stage, dependent });
        }

        if let Some(rec) = self.boot.stages.get_mut(&stage) {
            rec.state = BootServiceState::StopPending;
        }

        match stage {
            NtBootStage::Explorer => {
                self.boot.shell_property_store = None;
                self.boot.desktop_path = None;
            }
            NtBootStage::Services => {
                // Stop managed services in reverse startup order.
                let rev: Vec<String> = self
                    .boot
                    .service_start_order
                    .iter()
                    .rev()
                    .cloned()
                    .collect();
                for svc_name in rev {
                    if let Some(svc) = self.boot.services.get_mut(&svc_name) {
                        svc.state = BootServiceState::Stopped;
                        svc.start_order = None;
                    }
                }
                self.boot.service_start_order.clear();
            }
            NtBootStage::Winlogon => {
                if let Some(env_h) = self.boot.user_env_block.take() {
                    let _ = self.userenv.destroy_environment_block(env_h);
                }
                if let Some(prof_h) = self.boot.loaded_profile.take() {
                    let _ = self
                        .userenv
                        .unload_user_profile(self.boot.user_token, prof_h);
                }
                if self.boot.winlogon_notify_registered {
                    let _ = self
                        .wts
                        .wts_unregister_session_notification(WINLOGON_NOTIFY_HWND);
                    self.boot.winlogon_notify_registered = false;
                }
            }
            NtBootStage::Csrss | NtBootStage::Smss => {}
        }

        if let Some(rec) = self.boot.stages.get_mut(&stage) {
            rec.state = BootServiceState::Stopped;
            rec.start_order = None;
        }
        self.boot.shutdown_history.push(stage);
        Ok(())
    }

    /// Shuts down all running NT boot stages in reverse dependency order:
    /// `explorer -> services -> winlogon -> csrss -> smss`.
    pub fn shutdown_all(&mut self) -> Result<Vec<NtBootStage>, NtBootError> {
        let mut stopped = Vec::new();
        for stage in NtBootStage::ALL.into_iter().rev() {
            if self.boot.stage_state(stage) == BootServiceState::Running {
                self.stop_stage(stage)?;
                stopped.push(stage);
            }
        }
        Ok(stopped)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn rpcrt4_endpoints_bindings_ndr_dispatch_and_uuids() {
        let mut rpc = RpcRt4Host::new();

        // Register endpoints across all 3 protocol sequences.
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncalrpc", 64, "ntsvcs", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncacn_np", 64, r"\pipe\svcctl", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncacn_ip_tcp", 64, "49152", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncalrpc", 64, "ntsvcs", None),
            RPC_S_DUPLICATE_ENDPOINT
        );

        let svcctl_uuid = Guid::parse("367abb81-9844-35f1-ad32-98f038001003").unwrap();
        assert_eq!(
            rpc.rpc_server_register_if_ex(
                RpcSyntaxId::new(svcctl_uuid, 2, 0),
                RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_LOCAL_ONLY,
                64,
                0x4000,
            ),
            RPC_S_OK
        );

        rpc.register_proc_handler(svcctl_uuid, 15, |ctx, payload| {
            let mut resp = Vec::new();
            resp.push(if ctx.is_ndr64 { 64 } else { 32 });
            resp.extend_from_slice(payload);
            Ok(resp)
        });

        let sb = RpcRt4Host::rpc_string_binding_compose_w(
            None,
            "ncalrpc",
            None,
            Some("ntsvcs"),
            None,
        )
        .unwrap();
        assert_eq!(sb, "ncalrpc:[ntsvcs]");
        let binding = rpc.rpc_binding_from_string_binding_w(&sb).unwrap();

        let res2 = rpc.ndr_client_call2(binding, svcctl_uuid, 15, b"OpenSCManagerW");
        assert_eq!(res2.status, RPC_S_OK);
        assert_eq!(res2.output_stub_data[0], 32);
        assert_eq!(&res2.output_stub_data[1..], b"OpenSCManagerW");

        let res3 = rpc.ndr_client_call3(binding, svcctl_uuid, 15, b"StartServiceW");
        assert_eq!(res3.status, RPC_S_OK);
        assert_eq!(res3.output_stub_data[0], 64);
        assert_eq!(&res3.output_stub_data[1..], b"StartServiceW");

        // Unknown proc number fails cleanly.
        let bad = rpc.ndr_client_call2(binding, svcctl_uuid, 99, b"");
        assert_eq!(bad.status, RPC_S_PROCNUM_OUT_OF_RANGE);

        assert_eq!(rpc.rpc_binding_free(binding), RPC_S_OK);
        assert_eq!(rpc.rpc_binding_free(binding), RPC_S_INVALID_BINDING);

        // UUID creation, sequential ordering, and string round-trip.
        let (st_v4, u4) = rpc.uuid_create();
        assert_eq!(st_v4, RPC_S_OK);
        assert_eq!((u4.data3 >> 12) & 0xF, 4);
        let u4_str = RpcRt4Host::uuid_to_string_w(&u4);
        assert_eq!(RpcRt4Host::uuid_from_string_w(&u4_str).unwrap(), u4);

        let (st_s1, s1) = rpc.uuid_create_sequential();
        let (st_s2, s2) = rpc.uuid_create_sequential();
        assert_eq!(st_s1, RPC_S_OK);
        assert_eq!(st_s2, RPC_S_OK);
        assert_eq!((s1.data3 >> 12) & 0xF, 1);
        assert_eq!(s2.data1, s1.data1 + 1);
    }

    #[test]
    fn userenv_profile_lifecycle_and_environment_expansion() {
        let mut userenv = UserEnvHost::new();

        assert_eq!(userenv.get_profiles_directory_w(), r"C:\Users");
        assert_eq!(
            userenv.get_user_profile_directory_w(DEFAULT_USER_TOKEN).unwrap(),
            r"C:\Users\User"
        );

        let mut pinfo = ProfileInfoW::new("User");
        let h_prof = userenv
            .load_user_profile_w(DEFAULT_USER_TOKEN, &mut pinfo)
            .unwrap();
        assert_ne!(h_prof, ProfileHandle(0));
        assert!(userenv.is_profile_loaded(DEFAULT_USER_TOKEN));

        let mut inherit = BTreeMap::new();
        inherit.insert("VIBEOS_BUILD".into(), "native-boot".into());
        let (env_h, utf16_block) = userenv
            .create_environment_block(Some(DEFAULT_USER_TOKEN), Some(&inherit))
            .unwrap();
        assert!(utf16_block.ends_with(&[0, 0]));
        let env_map = userenv.env_block_map(env_h).unwrap();
        assert_eq!(env_map.get("USERNAME").unwrap(), "User");
        assert_eq!(env_map.get("VIBEOS_BUILD").unwrap(), "native-boot");

        let expanded = userenv
            .expand_environment_strings_for_user_w(
                Some(DEFAULT_USER_TOKEN),
                r"%USERPROFILE%\Desktop\%UNKNOWN_VAR%",
            )
            .unwrap();
        assert_eq!(expanded, r"C:\Users\User\Desktop\%UNKNOWN_VAR%");

        userenv.destroy_environment_block(env_h).unwrap();
        assert_eq!(
            userenv.destroy_environment_block(env_h),
            Err(ERROR_INVALID_HANDLE)
        );

        userenv
            .unload_user_profile(DEFAULT_USER_TOKEN, h_prof)
            .unwrap();
        assert!(!userenv.is_profile_loaded(DEFAULT_USER_TOKEN));
    }

    #[test]
    fn wtsapi32_sessions_processes_notifications_and_logoff() {
        let mut wts = WtsApiHost::new();

        let sessions = wts.wts_enumerate_sessions_w();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, 0);
        assert_eq!(sessions[1].session_id, 1);

        let procs = wts.wts_enumerate_processes_w();
        assert!(procs.iter().any(|p| p.process_name == "explorer.exe" && p.session_id == 1));
        assert!(procs.iter().any(|p| p.process_name == "services.exe" && p.session_id == 0));

        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::UserName)
                .unwrap(),
            WtsSessionInfoValue::Str("User".into())
        );
        assert_eq!(
            wts.wts_query_session_information_w(1, WtsInfoClass::ConnectState)
                .unwrap(),
            WtsSessionInfoValue::ConnectState(WtsConnectStateClass::Active)
        );

        wts.wts_register_session_notification(0x1234, NOTIFY_FOR_ALL_SESSIONS)
            .unwrap();
        wts.wts_disconnect_session(1, true).unwrap();
        assert_eq!(
            wts.wts_query_session_information_w(1, WtsInfoClass::ConnectState)
                .unwrap(),
            WtsSessionInfoValue::ConnectState(WtsConnectStateClass::Disconnected)
        );

        let notes = wts.drain_notifications();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].hwnd, 0x1234);
        assert_eq!(notes[0].event_code, WTS_CONSOLE_DISCONNECT);

        wts.wts_logoff_session(1, true).unwrap();
        let notes2 = wts.drain_notifications();
        assert_eq!(notes2.len(), 1);
        assert_eq!(notes2[0].event_code, WTS_SESSION_LOGOFF);
        assert!(wts
            .wts_enumerate_processes_w()
            .iter()
            .all(|p| p.session_id != 1));

        wts.wts_unregister_session_notification(0x1234).unwrap();
    }

    #[test]
    fn powrprof_schemes_nt_power_info_and_suspend() {
        let mut power = PowrProfHost::new();

        assert_eq!(power.power_get_active_scheme(), GUID_TYPICAL_POWER_SAVINGS);
        assert_eq!(
            power
                .power_read_ac_value_index(None, GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT)
                .unwrap(),
            600
        );

        power.power_set_active_scheme(GUID_MIN_POWER_SAVINGS).unwrap();
        assert_eq!(power.active_scheme_name(), "High performance");
        assert_eq!(
            power
                .power_read_ac_value_index(None, GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT)
                .unwrap(),
            0
        );

        power.power_set_active_scheme(GUID_MAX_POWER_SAVINGS).unwrap();
        let NtPowerInfoOutput::ProcessorInfo(cpus) = power
            .call_nt_power_information(PowerInformationLevel::ProcessorInformation)
            .unwrap()
        else {
            panic!("expected ProcessorInfo");
        };
        assert_eq!(cpus.len(), 4);
        assert_eq!(cpus[0].mhz_limit, (3600 * 70) / 100);

        let caps = power.get_pwr_capabilities();
        assert!(caps.system_s3 && caps.system_s4 && caps.ac_on_line);

        let s3 = power.set_suspend_state(false, false, false).unwrap();
        assert_eq!(s3.acpi_state, 3);
        let s4 = power.set_suspend_state(true, false, true).unwrap();
        assert_eq!(s4.acpi_state, 4);
        assert_eq!(power.suspend_history().len(), 2);
    }

    #[test]
    fn cfgmgr32_pnp_device_tree_traversal_and_properties() {
        let cfg = CfgMgr32Host::new();

        let root = cfg.cm_locate_devnode_w(None, CM_LOCATE_DEVNODE_NORMAL).unwrap();
        assert_eq!(cfg.cm_get_device_id_w(root).unwrap(), r"HTREE\ROOT\0");

        let hal = cfg.cm_get_child(root).unwrap();
        assert_eq!(cfg.cm_get_device_id_w(hal).unwrap(), r"ROOT\ACPI_HAL\0000");
        assert_eq!(cfg.cm_get_parent(hal).unwrap(), root);

        // Walk all children under ACPI_HAL via CM_Get_Child + CM_Get_Sibling.
        let mut child_ids = Vec::new();
        let mut cur = cfg.cm_get_child(hal).unwrap();
        loop {
            child_ids.push(cfg.cm_get_device_id_w(cur).unwrap());
            match cfg.cm_get_sibling(cur) {
                Ok(next) => cur = next,
                Err(CR_NO_SUCH_DEVNODE) => break,
                Err(e) => panic!("unexpected sibling error: {e}"),
            }
        }
        assert_eq!(child_ids.len(), 6);
        assert!(child_ids.iter().any(|id| id.contains("VEN_80EE&DEV_BEEF")));
        assert!(child_ids.iter().any(|id| id.contains("VEN_80EE&DEV_CAFE")));
        assert!(child_ids.iter().any(|id| id.contains("VEN_8086&DEV_7111")));
        assert!(child_ids.iter().any(|id| id.contains("VID_0627&PID_0001")));
        assert!(child_ids.iter().any(|id| id.contains("PNP0303")));
        assert!(child_ids.iter().any(|id| id.contains("PNP0F13")));

        let pci_list = cfg
            .cm_get_device_id_list_w(Some("PCI"), CM_GETIDLIST_FILTER_ENUMERATOR)
            .unwrap();
        assert_eq!(pci_list.len(), 3);

        let svga = cfg
            .cm_locate_devnode_w(Some(r"PCI\VEN_80EE&DEV_BEEF"), CM_LOCATE_DEVNODE_NORMAL)
            .unwrap();
        let (status, problem) = cfg.cm_get_devnode_status(svga).unwrap();
        assert_ne!(status & DN_STARTED, 0);
        assert_eq!(problem, 0);
        assert_eq!(
            cfg.cm_get_devnode_property_w(svga, &DEVPKEY_DEVICE_SERVICE)
                .unwrap(),
            DevPropValue::String("VBoxWddm".into())
        );
    }

    #[test]
    fn propsys_canonical_keys_and_property_store() {
        let mut ps = PropSysHost::new();

        let k_name = ps
            .ps_get_property_key_from_name("System.ItemNameDisplay")
            .unwrap();
        let k_size = ps.ps_get_property_key_from_name("System.Size").unwrap();
        let k_mod = ps
            .ps_get_property_key_from_name("System.DateModified")
            .unwrap();
        let k_type = ps
            .ps_get_property_key_from_name("System.ItemTypeText")
            .unwrap();
        let k_aumid = ps
            .ps_get_property_key_from_name("System.AppUserModel.ID")
            .unwrap();
        assert_eq!(k_name, PKEY_ITEM_NAME_DISPLAY);
        assert_eq!(k_size, PKEY_SIZE);
        assert_eq!(k_mod, PKEY_DATE_MODIFIED);
        assert_eq!(k_type, PKEY_ITEM_TYPE_TEXT);
        assert_eq!(k_aumid, PKEY_APP_USER_MODEL_ID);
        assert_eq!(
            ps.ps_get_property_key_from_name("System.DoesNotExist"),
            Err(TYPE_E_ELEMENTNOTFOUND)
        );

        let store_id = ps.ps_create_memory_property_store();
        let store = ps.store_mut(store_id).unwrap();
        store
            .set_value(k_name, PropValue::String("explorer.exe".into()))
            .unwrap();
        store.set_value(k_size, PropValue::U64(4_821_504)).unwrap();
        store
            .set_value(k_aumid, PropValue::String("Microsoft.Windows.Explorer".into()))
            .unwrap();

        assert!(store.is_dirty());
        assert_eq!(store.get_count(), 3);
        assert_eq!(
            store.get_value(&k_name),
            PropValue::String("explorer.exe".into())
        );
        // Not committed yet.
        assert_eq!(store.get_committed_value(&k_name), PropValue::Empty);

        store.commit().unwrap();
        assert!(!store.is_dirty());
        assert_eq!(
            store.get_committed_value(&k_name),
            PropValue::String("explorer.exe".into())
        );

        let first_key = store.get_at(0).unwrap();
        assert_ne!(store.get_value(&first_key), PropValue::Empty);
    }

    #[test]
    fn urlmon_mime_sniffing_security_zones_ua_and_monikers() {
        let mut urlmon = UrlMonHost::new();

        // Magic-byte MIME sniffing across all 10 required formats.
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"\x89PNG\r\n\x1a\nxxxx"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/png"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"\xFF\xD8\xFF\xE0JFIF"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/jpeg"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"GIF89a\x01\x00"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/gif"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"BM\x36\x00\x00\x00"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/bmp"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"RIFF\x24\x00\x00\x00WEBP"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/webp"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"  <!DOCTYPE html><html>"), None, FMFD_DEFAULT)
                .unwrap(),
            "text/html"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"<?xml version=\"1.0\"?>"), None, FMFD_DEFAULT)
                .unwrap(),
            "text/xml"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"%PDF-1.7\n"), None, FMFD_DEFAULT)
                .unwrap(),
            "application/pdf"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"PK\x03\x04\x14\x00"), None, FMFD_DEFAULT)
                .unwrap(),
            "application/x-zip-compressed"
        );
        let mut pe_stub = vec![0u8; 72];
        pe_stub[0] = b'M';
        pe_stub[1] = b'Z';
        pe_stub[60..64].copy_from_slice(&64u32.to_le_bytes());
        pe_stub[64..68].copy_from_slice(b"PE\0\0");
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(&pe_stub), None, FMFD_DEFAULT)
                .unwrap(),
            "application/x-msdownload"
        );

        // Security Zones
        urlmon
            .security_manager_mut()
            .set_zone_mapping(UrlZone::Trusted, "*.vibeos.internal")
            .unwrap();
        urlmon
            .security_manager_mut()
            .set_zone_mapping(UrlZone::Restricted, "malware.example")
            .unwrap();
        let sec = urlmon.co_internet_create_security_manager();
        assert_eq!(
            sec.map_url_to_zone(r"C:\Windows\explorer.exe").unwrap(),
            UrlZone::LocalMachine
        );
        assert_eq!(
            sec.map_url_to_zone("http://intranet/portal").unwrap(),
            UrlZone::Intranet
        );
        assert_eq!(
            sec.map_url_to_zone("https://app.vibeos.internal/").unwrap(),
            UrlZone::Trusted
        );
        assert_eq!(
            sec.map_url_to_zone("https://example.com/").unwrap(),
            UrlZone::Internet
        );
        assert_eq!(
            sec.map_url_to_zone("http://malware.example/").unwrap(),
            UrlZone::Restricted
        );
        assert_eq!(
            sec.process_url_action("http://malware.example/", URLACTION_SCRIPT_RUN)
                .unwrap(),
            URLPOLICY_DISALLOW
        );

        // User-Agent & Monikers
        let ua = urlmon.obtain_user_agent_string(None);
        assert!(ua.contains("Trident/7.0"));

        let base = urlmon
            .create_url_moniker_ex(None, "https://vibeos.dev/apps/shell/index.html", URL_MK_UNIFORM)
            .unwrap();
        let rel = urlmon
            .create_url_moniker_ex(Some(base), "../assets/icon.png", URL_MK_UNIFORM)
            .unwrap();
        assert_eq!(
            urlmon.moniker(rel).unwrap().display_name,
            "https://vibeos.dev/apps/assets/icon.png"
        );
    }

    #[test]
    fn boot_runtimes_host_end_to_end_session_boot() {
        let mut host = BootRuntimesHost::new();

        // Verify all 7 subsystems cooperate during a simulated Windows user session boot.
        let mut pinfo = ProfileInfoW::new("User");
        let h_prof = host
            .userenv
            .load_user_profile_w(DEFAULT_USER_TOKEN, &mut pinfo)
            .unwrap();
        let desktop_path = host
            .userenv
            .expand_environment_strings_for_user_w(Some(DEFAULT_USER_TOKEN), r"%USERPROFILE%\Desktop")
            .unwrap();
        assert_eq!(desktop_path, r"C:\Users\User\Desktop");

        let active_user = host
            .wts
            .wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::UserName)
            .unwrap();
        assert_eq!(active_user, WtsSessionInfoValue::Str("User".into()));

        let store_id = host.propsys.ps_create_memory_property_store();
        let k_path = host
            .propsys
            .ps_get_property_key_from_name("System.ItemPathDisplay")
            .unwrap();
        host.propsys
            .store_mut(store_id)
            .unwrap()
            .set_value(k_path, PropValue::String(desktop_path.clone()))
            .unwrap();
        host.propsys.store_mut(store_id).unwrap().commit().unwrap();

        let zone = host
            .urlmon
            .co_internet_create_security_manager()
            .map_url_to_zone(&desktop_path)
            .unwrap();
        assert_eq!(zone, UrlZone::LocalMachine);

        let svga = host
            .cfgmgr
            .cm_locate_devnode_w(Some(r"PCI\VEN_80EE&DEV_BEEF\0"), CM_LOCATE_DEVNODE_NORMAL)
            .unwrap();
        assert_eq!(
            host.cfgmgr
                .cm_get_devnode_property_w(svga, &DEVPKEY_DEVICE_CLASS)
                .unwrap(),
            DevPropValue::String("Display".into())
        );

        assert_eq!(
            host.power.power_get_active_scheme(),
            GUID_TYPICAL_POWER_SAVINGS
        );
        assert!(host.rpc.endpoints().len() >= 3);

        host.userenv
            .unload_user_profile(DEFAULT_USER_TOKEN, h_prof)
            .unwrap();
    }

    #[test]
    fn nt_boot_enforces_strict_stage_ordering() {
        let mut host = BootRuntimesHost::new();

        // Out-of-order starts must be rejected with the exact missing dependency.
        assert_eq!(
            host.boot_stage(NtBootStage::Csrss),
            Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Csrss,
                required: NtBootStage::Smss,
            })
        );
        assert_eq!(
            host.boot_stage(NtBootStage::Winlogon),
            Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Winlogon,
                required: NtBootStage::Csrss,
            })
        );
        assert_eq!(
            host.boot_stage(NtBootStage::Services),
            Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Services,
                required: NtBootStage::Winlogon,
            })
        );
        assert_eq!(
            host.boot_stage(NtBootStage::Explorer),
            Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Explorer,
                required: NtBootStage::Services,
            })
        );

        // Start smss, then confirm duplicate start is rejected and winlogon still needs csrss.
        let smss = host.boot_stage(NtBootStage::Smss).unwrap();
        assert_eq!(smss.state, BootServiceState::Running);
        assert_eq!(smss.start_order, Some(1));
        assert_eq!(
            host.boot_stage(NtBootStage::Smss),
            Err(NtBootError::AlreadyRunning(NtBootStage::Smss))
        );
        assert_eq!(
            host.boot_stage(NtBootStage::Winlogon),
            Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Winlogon,
                required: NtBootStage::Csrss,
            })
        );
    }

    #[test]
    fn nt_boot_all_executes_smss_csrss_winlogon_services_explorer() {
        let host = BootRuntimesHost::booted().unwrap();
        let seq = host.boot_sequence();

        assert!(seq.is_boot_complete());
        assert_eq!(
            seq.start_history(),
            &[
                NtBootStage::Smss,
                NtBootStage::Csrss,
                NtBootStage::Winlogon,
                NtBootStage::Services,
                NtBootStage::Explorer,
            ]
        );

        for (idx, stage) in NtBootStage::ALL.iter().enumerate() {
            let rec = seq.stage_record(*stage).unwrap();
            assert_eq!(rec.state, BootServiceState::Running);
            assert_eq!(rec.state.win32_state(), SERVICE_RUNNING);
            assert_eq!(rec.start_order, Some((idx + 1) as u32));
        }

        // CSRSS instances for Session 0 and Session 1 plus svchost.exe must be present in WTS.
        let procs = host.wts.wts_enumerate_processes_w();
        assert!(procs.iter().any(|p| p.process_name == "csrss.exe" && p.session_id == 0));
        assert!(procs.iter().any(|p| p.process_name == "csrss.exe" && p.session_id == 1));
        assert!(procs.iter().any(|p| p.process_name == "svchost.exe" && p.session_id == 0));

        // Winlogon loaded the user profile and created the environment block.
        assert!(host.userenv.is_profile_loaded(DEFAULT_USER_TOKEN));
        assert!(seq.loaded_profile().is_some());
        let env_h = seq.user_env_block().unwrap();
        assert_eq!(
            host.userenv.env_block_map(env_h).unwrap().get("USERNAME").unwrap(),
            "User"
        );

        // SCM started RpcSs before all dependent core services.
        let svc_order = seq.service_start_order();
        assert_eq!(svc_order.first().map(String::as_str), Some("RpcSs"));
        for core in ["RpcSs", "PlugPlay", "Power", "TermService", "ProfSvc", "EventLog"] {
            let svc = seq.service(core).unwrap();
            assert_eq!(svc.state, BootServiceState::Running);
            assert!(svc.start_order.is_some());
        }

        // Explorer committed its shell property store and validated the desktop path.
        assert_eq!(seq.desktop_path(), Some(r"C:\Users\User\Desktop"));
        let store_id = seq.shell_property_store().unwrap();
        let store = host.propsys.store(store_id).unwrap();
        assert!(!store.is_dirty());
        assert_eq!(
            store.get_committed_value(&PKEY_APP_USER_MODEL_ID),
            PropValue::String("Microsoft.Windows.Explorer".into())
        );

        // Live RPC dispatch against services.exe (svcctl) works immediately after boot.
        let mut host = host;
        let sb = RpcRt4Host::rpc_string_binding_compose_w(
            None,
            "ncalrpc",
            None,
            Some("ntsvcs"),
            None,
        )
        .unwrap();
        let binding = host.rpc.rpc_binding_from_string_binding_w(&sb).unwrap();
        let open_res = host.rpc.ndr_client_call2(binding, IID_SVCCTL, 15, b"PlugPlay");
        assert_eq!(open_res.status, RPC_S_OK);
        assert_eq!(&open_res.output_stub_data[5..], b"PlugPlay");

        let query_res = host.rpc.ndr_client_call2(binding, IID_SVCCTL, 6, b"");
        assert_eq!(query_res.status, RPC_S_OK);
        assert_eq!(query_res.output_stub_data, SERVICE_RUNNING.to_le_bytes());
    }

    #[test]
    fn nt_boot_partial_resume_and_scm_service_dependencies() {
        let mut host = BootRuntimesHost::new();

        let first_half = host.boot_to(NtBootStage::Winlogon).unwrap();
        assert_eq!(
            first_half,
            vec![NtBootStage::Smss, NtBootStage::Csrss, NtBootStage::Winlogon]
        );
        assert!(!host.boot_sequence().is_boot_complete());

        // Starting a Win32 service before services.exe is running must fail.
        assert_eq!(
            host.start_win_service("RpcSs"),
            Err(NtBootError::DependencyNotRunning {
                stage: NtBootStage::Explorer,
                required: NtBootStage::Services,
            })
        );

        let second_half = host.boot_all().unwrap();
        assert_eq!(second_half, vec![NtBootStage::Services, NtBootStage::Explorer]);
        assert!(host.boot_sequence().is_boot_complete());

        // Register a two-tier custom service dependency chain under SCM.
        host.register_win_service("NetBase", "Network Base", vec!["RpcSs".into()], 910)
            .unwrap();
        host.register_win_service("NetApp", "Network App", vec!["NetBase".into()], 920)
            .unwrap();

        assert_eq!(
            host.start_win_service("NetApp"),
            Err(NtBootError::ServiceDependencyNotRunning {
                service: "NetApp".into(),
                required: "NetBase".into(),
            })
        );
        host.start_win_service("NetBase").unwrap();
        host.start_win_service("NetApp").unwrap();

        // Cannot stop NetBase while NetApp depends on it.
        assert_eq!(
            host.stop_win_service("NetBase"),
            Err(NtBootError::ServiceDependentStillRunning {
                service: "NetBase".into(),
                dependent: "NetApp".into(),
            })
        );
        host.stop_win_service("NetApp").unwrap();
        host.stop_win_service("NetBase").unwrap();
        assert_eq!(
            host.boot_sequence().service("NetBase").unwrap().state,
            BootServiceState::Stopped
        );
    }

    #[test]
    fn nt_boot_reverse_shutdown_and_clean_reboot() {
        let mut host = BootRuntimesHost::booted().unwrap();

        // Stopping a prerequisite while a dependent stage is running must fail.
        assert_eq!(
            host.stop_stage(NtBootStage::Services),
            Err(NtBootError::DependentStillRunning {
                stage: NtBootStage::Services,
                dependent: NtBootStage::Explorer,
            })
        );
        assert_eq!(
            host.stop_stage(NtBootStage::Smss),
            Err(NtBootError::DependentStillRunning {
                stage: NtBootStage::Smss,
                dependent: NtBootStage::Csrss,
            })
        );

        let stopped = host.shutdown_all().unwrap();
        assert_eq!(
            stopped,
            vec![
                NtBootStage::Explorer,
                NtBootStage::Services,
                NtBootStage::Winlogon,
                NtBootStage::Csrss,
                NtBootStage::Smss,
            ]
        );
        assert!(!host.boot_sequence().is_boot_complete());
        assert!(!host.userenv.is_profile_loaded(DEFAULT_USER_TOKEN));
        assert!(host.boot_sequence().user_env_block().is_none());
        assert!(host.boot_sequence().service_start_order().is_empty());

        // Rebooting the same host instance succeeds cleanly.
        let rebooted = host.boot_all().unwrap();
        assert_eq!(rebooted, NtBootStage::ALL.to_vec());
        assert!(host.boot_sequence().is_boot_complete());
        assert!(host.userenv.is_profile_loaded(DEFAULT_USER_TOKEN));
    }
}
