//! `svchost.exe` - Generic Host Process for Win32 Services.
//!
//! Models Windows service host grouping (`netsvcs`, `LocalService`,
//! `NetworkService`, `DcomLaunch`, `RPCSS`, `LocalSystemNetworkRestricted`)
//! with per-service SCM lifecycle transitions and heartbeat tracking.

use std::collections::BTreeMap;

/// Standard Windows `svchost.exe -k <Group>` host groups.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SvchostGroup {
    Netsvcs,
    LocalService,
    NetworkService,
    DcomLaunch,
    Rpcss,
    LocalSystemNetworkRestricted,
}

impl SvchostGroup {
    pub fn group_name(self) -> &'static str {
        match self {
            Self::Netsvcs => "netsvcs",
            Self::LocalService => "LocalService",
            Self::NetworkService => "NetworkService",
            Self::DcomLaunch => "DcomLaunch",
            Self::Rpcss => "RPCSS",
            Self::LocalSystemNetworkRestricted => "LocalSystemNetworkRestricted",
        }
    }

    pub fn security_account(self) -> &'static str {
        match self {
            Self::Netsvcs | Self::DcomLaunch | Self::LocalSystemNetworkRestricted => {
                "NT AUTHORITY\\SYSTEM"
            }
            Self::LocalService => "NT AUTHORITY\\LocalService",
            Self::NetworkService | Self::Rpcss => "NT AUTHORITY\\NetworkService",
        }
    }
}

/// Win32 `SERVICE_STATUS.dwCurrentState` values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceState {
    Stopped,
    StartPending,
    StopPending,
    Running,
    ContinuePending,
    PausePending,
    Paused,
}

/// Control flags accepted by a hosted Win32 service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServiceControlsAccepted {
    pub stop: bool,
    pub pause_continue: bool,
    pub shutdown: bool,
    pub param_change: bool,
}

impl Default for ServiceControlsAccepted {
    fn default() -> Self {
        Self {
            stop: true,
            pause_continue: true,
            shutdown: true,
            param_change: false,
        }
    }
}

/// Error returned by `svchost.exe` service control operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SvchostError {
    ServiceAlreadyExists(String),
    ServiceNotFound(String),
    InvalidTransition {
        service: String,
        from: ServiceState,
        action: &'static str,
    },
    ControlNotAccepted {
        service: String,
        control: &'static str,
    },
    GroupNotFound(SvchostGroup),
}

/// Metadata and live SCM state for one DLL-hosted service inside `svchost.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostedService {
    pub name: String,
    pub display_name: String,
    pub service_dll: String,
    pub state: ServiceState,
    pub controls: ServiceControlsAccepted,
    pub checkpoint: u32,
    pub wait_hint_ms: u32,
    pub last_heartbeat_tick: u64,
    pub start_count: u32,
}

impl HostedService {
    pub fn new(
        name: impl Into<String>,
        display_name: impl Into<String>,
        service_dll: impl Into<String>,
    ) -> Self {
        Self {
            name: name.into(),
            display_name: display_name.into(),
            service_dll: service_dll.into(),
            state: ServiceState::Stopped,
            controls: ServiceControlsAccepted::default(),
            checkpoint: 0,
            wait_hint_ms: 2000,
            last_heartbeat_tick: 0,
            start_count: 0,
        }
    }
}

/// Single `svchost.exe` process instance hosting one `SvchostGroup`.
#[derive(Debug, Clone)]
pub struct SvchostProcess {
    pub pid: u32,
    pub group: SvchostGroup,
    pub services: BTreeMap<String, HostedService>,
    pub current_tick: u64,
    pub scm_heartbeat_timeout_ticks: u64,
}

impl SvchostProcess {
    pub fn new(pid: u32, group: SvchostGroup) -> Self {
        Self {
            pid,
            group,
            services: BTreeMap::new(),
            current_tick: 0,
            scm_heartbeat_timeout_ticks: 30,
        }
    }

    pub fn register_service(&mut self, service: HostedService) -> Result<(), SvchostError> {
        if self.services.contains_key(&service.name) {
            return Err(SvchostError::ServiceAlreadyExists(service.name));
        }
        self.services.insert(service.name.clone(), service);
        Ok(())
    }

    pub fn start_service(&mut self, name: &str) -> Result<ServiceState, SvchostError> {
        let now = self.current_tick;
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| SvchostError::ServiceNotFound(name.to_string()))?;
        match svc.state {
            ServiceState::Stopped => {
                svc.state = ServiceState::StartPending;
                svc.checkpoint = 1;
                svc.state = ServiceState::Running;
                svc.checkpoint = 0;
                svc.start_count += 1;
                svc.last_heartbeat_tick = now;
                Ok(svc.state)
            }
            other => Err(SvchostError::InvalidTransition {
                service: name.to_string(),
                from: other,
                action: "Start",
            }),
        }
    }

    pub fn stop_service(&mut self, name: &str) -> Result<ServiceState, SvchostError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| SvchostError::ServiceNotFound(name.to_string()))?;
        if !svc.controls.stop {
            return Err(SvchostError::ControlNotAccepted {
                service: name.to_string(),
                control: "Stop",
            });
        }
        match svc.state {
            ServiceState::Running | ServiceState::Paused => {
                svc.state = ServiceState::StopPending;
                svc.checkpoint = 1;
                svc.state = ServiceState::Stopped;
                svc.checkpoint = 0;
                Ok(svc.state)
            }
            other => Err(SvchostError::InvalidTransition {
                service: name.to_string(),
                from: other,
                action: "Stop",
            }),
        }
    }

    pub fn pause_service(&mut self, name: &str) -> Result<ServiceState, SvchostError> {
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| SvchostError::ServiceNotFound(name.to_string()))?;
        if !svc.controls.pause_continue {
            return Err(SvchostError::ControlNotAccepted {
                service: name.to_string(),
                control: "Pause",
            });
        }
        match svc.state {
            ServiceState::Running => {
                svc.state = ServiceState::PausePending;
                svc.checkpoint = 1;
                svc.state = ServiceState::Paused;
                svc.checkpoint = 0;
                Ok(svc.state)
            }
            other => Err(SvchostError::InvalidTransition {
                service: name.to_string(),
                from: other,
                action: "Pause",
            }),
        }
    }

    pub fn continue_service(&mut self, name: &str) -> Result<ServiceState, SvchostError> {
        let now = self.current_tick;
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| SvchostError::ServiceNotFound(name.to_string()))?;
        if !svc.controls.pause_continue {
            return Err(SvchostError::ControlNotAccepted {
                service: name.to_string(),
                control: "Continue",
            });
        }
        match svc.state {
            ServiceState::Paused => {
                svc.state = ServiceState::ContinuePending;
                svc.checkpoint = 1;
                svc.state = ServiceState::Running;
                svc.checkpoint = 0;
                svc.last_heartbeat_tick = now;
                Ok(svc.state)
            }
            other => Err(SvchostError::InvalidTransition {
                service: name.to_string(),
                from: other,
                action: "Continue",
            }),
        }
    }

    /// Sends an SCM heartbeat for a running service.
    pub fn scm_heartbeat(&mut self, name: &str) -> Result<u64, SvchostError> {
        let now = self.current_tick;
        let svc = self
            .services
            .get_mut(name)
            .ok_or_else(|| SvchostError::ServiceNotFound(name.to_string()))?;
        if svc.state != ServiceState::Running {
            return Err(SvchostError::InvalidTransition {
                service: name.to_string(),
                from: svc.state,
                action: "Heartbeat",
            });
        }
        svc.last_heartbeat_tick = now;
        Ok(now)
    }

    pub fn advance_tick(&mut self, ticks: u64) {
        self.current_tick = self.current_tick.saturating_add(ticks);
    }

    /// Returns names of running services whose SCM heartbeat exceeded the timeout.
    pub fn stale_services(&self) -> Vec<String> {
        self.services
            .values()
            .filter(|s| {
                s.state == ServiceState::Running
                    && self.current_tick.saturating_sub(s.last_heartbeat_tick)
                        > self.scm_heartbeat_timeout_ticks
            })
            .map(|s| s.name.clone())
            .collect()
    }
}

/// Manages all `svchost.exe` host groups in the system.
#[derive(Debug, Clone)]
pub struct SvchostManager {
    pub hosts: BTreeMap<SvchostGroup, SvchostProcess>,
    next_pid: u32,
}

impl Default for SvchostManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SvchostManager {
    pub fn new() -> Self {
        Self {
            hosts: BTreeMap::new(),
            next_pid: 800,
        }
    }

    /// Creates a `SvchostManager` pre-populated with the six standard Windows groups.
    pub fn with_default_groups() -> Self {
        let mut mgr = Self::new();
        for group in [
            SvchostGroup::DcomLaunch,
            SvchostGroup::Rpcss,
            SvchostGroup::Netsvcs,
            SvchostGroup::LocalService,
            SvchostGroup::NetworkService,
            SvchostGroup::LocalSystemNetworkRestricted,
        ] {
            mgr.ensure_group(group);
        }
        mgr
    }

    pub fn ensure_group(&mut self, group: SvchostGroup) -> &mut SvchostProcess {
        let next_pid = &mut self.next_pid;
        self.hosts.entry(group).or_insert_with(|| {
            let pid = *next_pid;
            *next_pid += 4;
            SvchostProcess::new(pid, group)
        })
    }

    pub fn host(&self, group: SvchostGroup) -> Result<&SvchostProcess, SvchostError> {
        self.hosts
            .get(&group)
            .ok_or(SvchostError::GroupNotFound(group))
    }

    pub fn host_mut(&mut self, group: SvchostGroup) -> Result<&mut SvchostProcess, SvchostError> {
        self.hosts
            .get_mut(&group)
            .ok_or(SvchostError::GroupNotFound(group))
    }
}
