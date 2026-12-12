//! Shared Service Host (`svchost.exe -k <group>`).
//!
//! Manages Windows svchost group definitions, in-process service DLL tables,
//! shared heap and handle accounting, `ServiceMain` dispatch, `HandlerEx`
//! control delivery, and crash-isolation recovery (`SC_ACTION_RESTART`).

use std::collections::BTreeMap;

use super::{
    SERVICE_ACCEPT_PAUSE_CONTINUE, SERVICE_ACCEPT_SHUTDOWN, SERVICE_ACCEPT_STOP, ScmError,
    ServiceControl, ServiceControlsAccepted, ServiceState,
};

/// Win32 `SC_ACTION_TYPE` recovery action kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum RecoveryActionType {
    None = 0,
    Restart = 1,
    Reboot = 2,
    RunCommand = 3,
}

/// One step in a service's failure recovery policy (`SC_ACTION`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecoveryAction {
    pub action_type: RecoveryActionType,
    pub delay_ms: u32,
}

/// Service failure recovery policy (`SERVICE_FAILURE_ACTIONS`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailureActions {
    pub reset_period_secs: u32,
    pub actions: Vec<RecoveryAction>,
}

impl Default for FailureActions {
    fn default() -> Self {
        Self {
            reset_period_secs: 86_400,
            actions: vec![
                RecoveryAction {
                    action_type: RecoveryActionType::Restart,
                    delay_ms: 5_000,
                },
                RecoveryAction {
                    action_type: RecoveryActionType::Restart,
                    delay_ms: 15_000,
                },
                RecoveryAction {
                    action_type: RecoveryActionType::None,
                    delay_ms: 0,
                },
            ],
        }
    }
}

/// Record of a control code delivered via `HandlerEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlDeliveryRecord {
    pub tick: u64,
    pub control: ServiceControl,
    pub event_type: u32,
    pub result_code: u32,
}

/// Optional in-process callback trait implementing `ServiceMain` and `HandlerEx`
/// for a hosted service DLL.
pub trait HostedServiceHandler: std::fmt::Debug {
    fn service_main(&mut self, service_name: &str, args: &[String]) -> Result<(), ScmError>;
    fn handler_ex(&mut self, service_name: &str, control: ServiceControl, event_type: u32) -> u32;
}

/// An in-process service DLL hosted inside a `svchost.exe` instance.
#[derive(Debug, Clone)]
pub struct ServiceDllEntry {
    pub service_name: String,
    pub dll_path: String,
    pub service_main_export: String,
    pub state: ServiceState,
    pub controls_accepted: ServiceControlsAccepted,
    pub heap_bytes: u64,
    pub open_handles: u32,
    pub failure_actions: FailureActions,
    pub failure_count: u32,
    pub last_failure_tick: Option<u64>,
    pub restart_scheduled_at_tick: Option<u64>,
    pub last_exit_code: u32,
    pub start_count: u32,
    pub control_log: Vec<ControlDeliveryRecord>,
}

impl ServiceDllEntry {
    pub fn new(service_name: impl Into<String>, dll_path: impl Into<String>) -> Self {
        Self {
            service_name: service_name.into(),
            dll_path: dll_path.into(),
            service_main_export: "ServiceMain".into(),
            state: ServiceState::Stopped,
            controls_accepted: ServiceControlsAccepted::new(
                SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_PAUSE_CONTINUE | SERVICE_ACCEPT_SHUTDOWN,
            ),
            heap_bytes: 0,
            open_handles: 0,
            failure_actions: FailureActions::default(),
            failure_count: 0,
            last_failure_tick: None,
            restart_scheduled_at_tick: None,
            last_exit_code: 0,
            start_count: 0,
            control_log: Vec::new(),
        }
    }
}

/// Registry mapping `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Svchost`
/// group names to their member service names and default DLL paths.
#[derive(Debug, Clone, Default)]
pub struct SvchostGroupRegistry {
    groups: BTreeMap<String, Vec<String>>,
    dll_paths: BTreeMap<String, String>,
}

impl SvchostGroupRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates the standard Windows svchost group registry with the 7 core groups.
    pub fn with_default_groups() -> Self {
        let mut reg = Self::new();
        reg.register_group(
            "netsvcs",
            &[
                ("LanmanWorkstation", r"%SystemRoot%\System32\wkssvc.dll"),
                ("Schedule", r"%SystemRoot%\System32\schedsvc.dll"),
                ("TermService", r"%SystemRoot%\System32\termsrv.dll"),
                ("Themes", r"%SystemRoot%\System32\themeservice.dll"),
                ("Winmgmt", r"%SystemRoot%\System32\wbem\wmisvc.dll"),
            ],
        );
        reg.register_group(
            "LocalService",
            &[
                ("EventLog", r"%SystemRoot%\System32\wevtsvc.dll"),
                ("W32Time", r"%SystemRoot%\System32\w32time.dll"),
            ],
        );
        reg.register_group(
            "LocalServiceNetworkRestricted",
            &[
                ("AudioSrv", r"%SystemRoot%\System32\audiosrv.dll"),
                ("Dhcp", r"%SystemRoot%\System32\dhcpcore.dll"),
            ],
        );
        reg.register_group(
            "NetworkService",
            &[("Dnscache", r"%SystemRoot%\System32\dnsrslvr.dll")],
        );
        reg.register_group(
            "DcomLaunch",
            &[
                ("DcomLaunch", r"%SystemRoot%\System32\rpcss.dll"),
                ("PlugPlay", r"%SystemRoot%\System32\umpnpmgr.dll"),
            ],
        );
        reg.register_group(
            "RPCSS",
            &[("RpcSs", r"%SystemRoot%\System32\rpcss.dll")],
        );
        reg.register_group(
            "LocalSystemNetworkRestricted",
            &[
                ("Netman", r"%SystemRoot%\System32\netman.dll"),
                ("PcaSvc", r"%SystemRoot%\System32\pcasvc.dll"),
                ("SysMain", r"%SystemRoot%\System32\sysmain.dll"),
            ],
        );
        reg
    }

    pub fn register_group(&mut self, group_name: &str, members: &[(&str, &str)]) {
        let key = group_name.to_ascii_lowercase();
        let entry = self.groups.entry(key).or_default();
        for (svc, dll) in members {
            if !entry.iter().any(|existing| existing.eq_ignore_ascii_case(svc)) {
                entry.push((*svc).to_string());
            }
            self.dll_paths
                .insert(svc.to_ascii_lowercase(), (*dll).to_string());
        }
    }

    pub fn group_members(&self, group_name: &str) -> Option<&[String]> {
        self.groups
            .get(&group_name.to_ascii_lowercase())
            .map(Vec::as_slice)
    }

    pub fn dll_for_service(&self, service_name: &str) -> Option<&str> {
        self.dll_paths
            .get(&service_name.to_ascii_lowercase())
            .map(String::as_str)
    }

    pub fn group_names(&self) -> Vec<&str> {
        self.groups.keys().map(String::as_str).collect()
    }
}

/// One running `svchost.exe -k <group>` host process.
#[derive(Debug)]
pub struct SvchostProcess {
    pub pid: u32,
    pub group_name: String,
    pub session_id: u32,
    pub shared_heap_bytes: u64,
    pub shared_heap_limit_bytes: u64,
    pub total_open_handles: u32,
    pub alive: bool,
    pub crash_isolation_enabled: bool,
    services: BTreeMap<String, ServiceDllEntry>,
    handlers: BTreeMap<String, Box<dyn HostedServiceHandler>>,
}

impl SvchostProcess {
    pub fn new(pid: u32, group_name: impl Into<String>, session_id: u32) -> Self {
        Self {
            pid,
            group_name: group_name.into(),
            session_id,
            shared_heap_bytes: 0,
            shared_heap_limit_bytes: 256 * 1024 * 1024,
            total_open_handles: 0,
            alive: true,
            crash_isolation_enabled: true,
            services: BTreeMap::new(),
            handlers: BTreeMap::new(),
        }
    }

    /// Loads a service DLL entry into the host's in-process table.
    pub fn load_service_dll(
        &mut self,
        service_name: impl Into<String>,
        dll_path: impl Into<String>,
    ) -> &mut ServiceDllEntry {
        let name = service_name.into();
        let key = name.to_ascii_lowercase();
        self.services
            .entry(key)
            .or_insert_with(|| ServiceDllEntry::new(name, dll_path))
    }

    /// Registers an optional in-process handler for `ServiceMain` and `HandlerEx`.
    pub fn register_handler(
        &mut self,
        service_name: &str,
        handler: Box<dyn HostedServiceHandler>,
    ) {
        self.handlers
            .insert(service_name.to_ascii_lowercase(), handler);
    }

    /// Unloads a stopped service DLL from the host table and reclaims its resources.
    pub fn unload_service_dll(&mut self, service_name: &str) -> Result<(), ScmError> {
        let key = service_name.to_ascii_lowercase();
        let entry = self
            .services
            .get(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        if entry.state.is_active() {
            return Err(ScmError::ServiceAlreadyRunning(entry.service_name.clone()));
        }
        if let Some(removed) = self.services.remove(&key) {
            self.shared_heap_bytes = self.shared_heap_bytes.saturating_sub(removed.heap_bytes);
            self.total_open_handles = self.total_open_handles.saturating_sub(removed.open_handles);
        }
        self.handlers.remove(&key);
        Ok(())
    }

    pub fn service(&self, service_name: &str) -> Option<&ServiceDllEntry> {
        self.services.get(&service_name.to_ascii_lowercase())
    }

    pub fn service_mut(&mut self, service_name: &str) -> Option<&mut ServiceDllEntry> {
        self.services.get_mut(&service_name.to_ascii_lowercase())
    }

    pub fn services(&self) -> impl Iterator<Item = &ServiceDllEntry> {
        self.services.values()
    }

    /// Dispatches `ServiceMain` for a hosted service DLL.
    pub fn dispatch_service_main(
        &mut self,
        service_name: &str,
        args: &[String],
        _tick: u64,
    ) -> Result<(), ScmError> {
        if !self.alive {
            return Err(ScmError::HostCrashed {
                group: self.group_name.clone(),
                service: service_name.to_string(),
            });
        }
        let key = service_name.to_ascii_lowercase();
        let canonical = {
            let entry = self
                .services
                .get_mut(&key)
                .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
            if entry.state == ServiceState::Running {
                return Err(ScmError::ServiceAlreadyRunning(entry.service_name.clone()));
            }
            entry.state = ServiceState::StartPending;
            entry.restart_scheduled_at_tick = None;
            entry.service_name.clone()
        };

        if let Some(handler) = self.handlers.get_mut(&key) {
            if let Err(err) = handler.service_main(&canonical, args) {
                if let Some(entry) = self.services.get_mut(&key) {
                    entry.state = ServiceState::Stopped;
                    entry.last_exit_code = err.to_win32_error();
                }
                return Err(err);
            }
        }

        if let Some(entry) = self.services.get_mut(&key) {
            entry.state = ServiceState::Running;
            entry.start_count += 1;
            entry.last_exit_code = 0;
        }
        Ok(())
    }

    /// Delivers a `HandlerEx` control code to a hosted service DLL.
    pub fn deliver_control_ex(
        &mut self,
        service_name: &str,
        control: ServiceControl,
        event_type: u32,
        tick: u64,
    ) -> Result<u32, ScmError> {
        let key = service_name.to_ascii_lowercase();
        let (canonical, state, accepted) = {
            let entry = self
                .services
                .get(&key)
                .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
            (
                entry.service_name.clone(),
                entry.state,
                entry.controls_accepted,
            )
        };

        if state == ServiceState::Stopped {
            return Err(ScmError::ServiceNotActive(canonical));
        }

        let result_code = if let Some(handler) = self.handlers.get_mut(&key) {
            handler.handler_ex(&canonical, control, event_type)
        } else {
            // Default built-in HandlerEx transitions for standard controls.
            match control {
                ServiceControl::Stop | ServiceControl::Shutdown | ServiceControl::PreShutdown => {
                    if !accepted.accepts(control) {
                        return Err(ScmError::ServiceCannotAcceptControl(canonical));
                    }
                    if let Some(entry) = self.services.get_mut(&key) {
                        entry.state = ServiceState::Stopped;
                    }
                    0
                }
                ServiceControl::Pause => {
                    if !accepted.accepts(control) {
                        return Err(ScmError::ServiceCannotAcceptControl(canonical));
                    }
                    if let Some(entry) = self.services.get_mut(&key) {
                        entry.state = ServiceState::Paused;
                    }
                    0
                }
                ServiceControl::Continue => {
                    if !accepted.accepts(control) {
                        return Err(ScmError::ServiceCannotAcceptControl(canonical));
                    }
                    if let Some(entry) = self.services.get_mut(&key) {
                        entry.state = ServiceState::Running;
                    }
                    0
                }
                _ => 0,
            }
        };

        if let Some(entry) = self.services.get_mut(&key) {
            entry.control_log.push(ControlDeliveryRecord {
                tick,
                control,
                event_type,
                result_code,
            });
        }
        Ok(result_code)
    }

    /// Accounts heap memory allocated by a hosted service against the shared
    /// host heap limit.
    pub fn allocate_heap(&mut self, service_name: &str, bytes: u64) -> Result<u64, ScmError> {
        if self.shared_heap_bytes.saturating_add(bytes) > self.shared_heap_limit_bytes {
            return Err(ScmError::InvalidParameter(format!(
                "svchost {} exceeded shared heap limit of {} bytes",
                self.group_name, self.shared_heap_limit_bytes
            )));
        }
        let key = service_name.to_ascii_lowercase();
        let entry = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        entry.heap_bytes = entry.heap_bytes.saturating_add(bytes);
        self.shared_heap_bytes = self.shared_heap_bytes.saturating_add(bytes);
        Ok(entry.heap_bytes)
    }

    /// Releases heap memory accounted to a hosted service.
    pub fn free_heap(&mut self, service_name: &str, bytes: u64) -> Result<u64, ScmError> {
        let key = service_name.to_ascii_lowercase();
        let entry = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        let freed = bytes.min(entry.heap_bytes);
        entry.heap_bytes -= freed;
        self.shared_heap_bytes = self.shared_heap_bytes.saturating_sub(freed);
        Ok(entry.heap_bytes)
    }

    /// Accounts an open kernel/service handle owned by a hosted service.
    pub fn open_handle(&mut self, service_name: &str) -> Result<u32, ScmError> {
        let key = service_name.to_ascii_lowercase();
        let entry = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        entry.open_handles = entry.open_handles.saturating_add(1);
        self.total_open_handles = self.total_open_handles.saturating_add(1);
        Ok(entry.open_handles)
    }

    /// Releases a handle owned by a hosted service.
    pub fn close_handle(&mut self, service_name: &str) -> Result<u32, ScmError> {
        let key = service_name.to_ascii_lowercase();
        let entry = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        if entry.open_handles > 0 {
            entry.open_handles -= 1;
            self.total_open_handles = self.total_open_handles.saturating_sub(1);
        }
        Ok(entry.open_handles)
    }

    /// Reports a crash in `service_name`, reclaiming its heap/handles and
    /// evaluating its `FailureActions` recovery policy (`SC_ACTION_RESTART`).
    ///
    /// When `crash_isolation_enabled` is true, sibling services in the same
    /// svchost keep running; otherwise the entire host process terminates.
    pub fn report_service_crash(
        &mut self,
        service_name: &str,
        exit_code: u32,
        tick: u64,
    ) -> Result<RecoveryAction, ScmError> {
        let key = service_name.to_ascii_lowercase();
        let (reclaimed_heap, reclaimed_handles, action) = {
            let entry = self
                .services
                .get_mut(&key)
                .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;

            // Reset failure counter if reset_period_secs has elapsed since last failure.
            if let Some(prev_tick) = entry.last_failure_tick {
                let reset_ms = u64::from(entry.failure_actions.reset_period_secs) * 1000;
                if tick.saturating_sub(prev_tick) >= reset_ms {
                    entry.failure_count = 0;
                }
            }

            let idx = (entry.failure_count as usize)
                .min(entry.failure_actions.actions.len().saturating_sub(1));
            let action = entry
                .failure_actions
                .actions
                .get(idx)
                .copied()
                .unwrap_or(RecoveryAction {
                    action_type: RecoveryActionType::None,
                    delay_ms: 0,
                });

            entry.failure_count = entry.failure_count.saturating_add(1);
            entry.last_failure_tick = Some(tick);
            entry.last_exit_code = exit_code;
            entry.state = ServiceState::Stopped;

            if action.action_type == RecoveryActionType::Restart {
                entry.restart_scheduled_at_tick =
                    Some(tick.saturating_add(u64::from(action.delay_ms)));
            }

            let heap = entry.heap_bytes;
            let handles = entry.open_handles;
            entry.heap_bytes = 0;
            entry.open_handles = 0;
            (heap, handles, action)
        };

        self.shared_heap_bytes = self.shared_heap_bytes.saturating_sub(reclaimed_heap);
        self.total_open_handles = self.total_open_handles.saturating_sub(reclaimed_handles);

        if !self.crash_isolation_enabled {
            self.alive = false;
            for entry in self.services.values_mut() {
                entry.state = ServiceState::Stopped;
                entry.heap_bytes = 0;
                entry.open_handles = 0;
            }
            self.shared_heap_bytes = 0;
            self.total_open_handles = 0;
        }

        Ok(action)
    }

    /// Restarts any isolated services whose `SC_ACTION_RESTART` delay has
    /// elapsed at `current_tick`, returning the restarted service names.
    pub fn tick_restarts(&mut self, current_tick: u64) -> Vec<String> {
        if !self.alive {
            return Vec::new();
        }
        let due: Vec<String> = self
            .services
            .values()
            .filter(|e| {
                e.state == ServiceState::Stopped
                    && e.restart_scheduled_at_tick
                        .is_some_and(|t| t <= current_tick)
            })
            .map(|e| e.service_name.clone())
            .collect();

        let mut restarted = Vec::new();
        for name in due {
            if self.dispatch_service_main(&name, &[], current_tick).is_ok() {
                restarted.push(name);
            }
        }
        restarted
    }
}

/// Manages all active `svchost.exe -k <group>` processes and the group registry.
#[derive(Debug)]
pub struct SvchostManager {
    registry: SvchostGroupRegistry,
    processes: BTreeMap<String, SvchostProcess>,
    next_pid: u32,
}

impl Default for SvchostManager {
    fn default() -> Self {
        Self::with_default_groups()
    }
}

impl SvchostManager {
    pub fn new(registry: SvchostGroupRegistry) -> Self {
        Self {
            registry,
            processes: BTreeMap::new(),
            next_pid: 1000,
        }
    }

    pub fn with_default_groups() -> Self {
        Self::new(SvchostGroupRegistry::with_default_groups())
    }

    pub fn registry(&self) -> &SvchostGroupRegistry {
        &self.registry
    }

    pub fn registry_mut(&mut self) -> &mut SvchostGroupRegistry {
        &mut self.registry
    }

    /// Spawns (or returns the existing PID of) `svchost.exe -k <group_name>`.
    pub fn spawn_group(&mut self, group_name: &str) -> Result<u32, ScmError> {
        let key = group_name.to_ascii_lowercase();
        let members = self
            .registry
            .group_members(group_name)
            .ok_or_else(|| ScmError::GroupNotFound(group_name.to_string()))?
            .to_vec();

        if let Some(existing) = self.processes.get(&key) {
            if existing.alive {
                return Ok(existing.pid);
            }
        }

        let pid = self.next_pid;
        self.next_pid += 4;
        let mut proc = SvchostProcess::new(pid, group_name, 0);
        for svc in members {
            let dll = self
                .registry
                .dll_for_service(&svc)
                .unwrap_or(r"%SystemRoot%\System32\svchost.dll")
                .to_string();
            proc.load_service_dll(svc, dll);
        }
        self.processes.insert(key, proc);
        Ok(pid)
    }

    pub fn process(&self, group_name: &str) -> Option<&SvchostProcess> {
        self.processes.get(&group_name.to_ascii_lowercase())
    }

    pub fn process_mut(&mut self, group_name: &str) -> Option<&mut SvchostProcess> {
        self.processes.get_mut(&group_name.to_ascii_lowercase())
    }

    /// Ensures `svchost.exe -k <group>` is running and dispatches `ServiceMain`
    /// for `service_name`.
    pub fn start_service_in_group(
        &mut self,
        group_name: &str,
        service_name: &str,
        args: &[String],
        tick: u64,
    ) -> Result<u32, ScmError> {
        let pid = self.spawn_group(group_name)?;
        let key = group_name.to_ascii_lowercase();
        let proc = self
            .processes
            .get_mut(&key)
            .ok_or_else(|| ScmError::GroupNotFound(group_name.to_string()))?;
        if proc.service(service_name).is_none() {
            let dll = self
                .registry
                .dll_for_service(service_name)
                .unwrap_or(r"%SystemRoot%\System32\svchost.dll")
                .to_string();
            proc.load_service_dll(service_name, dll);
        }
        proc.dispatch_service_main(service_name, args, tick)?;
        Ok(pid)
    }

    /// Routes a `HandlerEx` control code to the host process owning `service_name`.
    pub fn send_control(
        &mut self,
        service_name: &str,
        control: ServiceControl,
        event_type: u32,
        tick: u64,
    ) -> Result<u32, ScmError> {
        for proc in self.processes.values_mut() {
            if proc.service(service_name).is_some() {
                return proc.deliver_control_ex(service_name, control, event_type, tick);
            }
        }
        Err(ScmError::ServiceDoesNotExist(service_name.to_string()))
    }

    /// Reports a service crash to its owning svchost process.
    pub fn handle_service_crash(
        &mut self,
        service_name: &str,
        exit_code: u32,
        tick: u64,
    ) -> Result<RecoveryAction, ScmError> {
        for proc in self.processes.values_mut() {
            if proc.service(service_name).is_some() {
                return proc.report_service_crash(service_name, exit_code, tick);
            }
        }
        Err(ScmError::ServiceDoesNotExist(service_name.to_string()))
    }

    /// Advances scheduled crash restarts across all svchost instances.
    pub fn tick(&mut self, current_tick: u64) -> Vec<String> {
        let mut restarted = Vec::new();
        for proc in self.processes.values_mut() {
            restarted.extend(proc.tick_restarts(current_tick));
        }
        restarted
    }

    pub fn aggregate_heap_bytes(&self) -> u64 {
        self.processes.values().map(|p| p.shared_heap_bytes).sum()
    }

    pub fn aggregate_open_handles(&self) -> u32 {
        self.processes.values().map(|p| p.total_open_handles).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_registry_contains_all_seven_core_groups() {
        let reg = SvchostGroupRegistry::with_default_groups();
        for group in [
            "netsvcs",
            "LocalService",
            "LocalServiceNetworkRestricted",
            "NetworkService",
            "DcomLaunch",
            "RPCSS",
            "LocalSystemNetworkRestricted",
        ] {
            assert!(
                reg.group_members(group).is_some(),
                "missing svchost group {group}"
            );
        }
    }

    #[test]
    fn custom_handler_and_non_isolated_crash() {
        #[derive(Debug)]
        struct TestHandler {
            seen_controls: Vec<u32>,
        }
        impl HostedServiceHandler for TestHandler {
            fn service_main(&mut self, _service_name: &str, _args: &[String]) -> Result<(), ScmError> {
                Ok(())
            }
            fn handler_ex(&mut self, _service_name: &str, control: ServiceControl, _event_type: u32) -> u32 {
                self.seen_controls.push(control.as_u32());
                0
            }
        }

        let mut proc = SvchostProcess::new(1200, "DcomLaunch", 0);
        proc.load_service_dll("DcomLaunch", r"%SystemRoot%\System32\rpcss.dll");
        proc.load_service_dll("PlugPlay", r"%SystemRoot%\System32\umpnpmgr.dll");
        proc.register_handler(
            "DcomLaunch",
            Box::new(TestHandler {
                seen_controls: Vec::new(),
            }),
        );

        proc.dispatch_service_main("DcomLaunch", &[], 10).unwrap();
        proc.dispatch_service_main("PlugPlay", &[], 12).unwrap();
        assert_eq!(
            proc.deliver_control_ex("DcomLaunch", ServiceControl::Interrogate, 0, 20)
                .unwrap(),
            0
        );

        proc.crash_isolation_enabled = false;
        let _ = proc.report_service_crash("DcomLaunch", 0xC000_0005, 30).unwrap();
        assert!(!proc.alive);
        assert_eq!(proc.service("PlugPlay").unwrap().state, ServiceState::Stopped);
    }
}
