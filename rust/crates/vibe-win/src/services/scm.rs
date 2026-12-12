//! `services.exe` Service Control Manager (SCM).
//!
//! Manages the Windows service database, handle access checks, service
//! lifecycle state machine, `ServiceGroupOrder` + `DependOnService` Kahn
//! topological parallel boot wave planning, and reverse-dependency shutdown
//! ordering.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use super::{
    SERVICE_ACCEPT_PAUSE_CONTINUE, SERVICE_ACCEPT_SHUTDOWN, SERVICE_ACCEPT_STOP,
    SERVICE_WIN32_OWN_PROCESS, SERVICE_WIN32_SHARE_PROCESS, ScmError, ServiceControl,
    ServiceControlsAccepted, ServiceStartType, ServiceState, ServiceType,
};

/// Win32 SCM access rights (`SC_MANAGER_*`).
pub const SC_MANAGER_CONNECT: u32 = 0x0001;
pub const SC_MANAGER_CREATE_SERVICE: u32 = 0x0002;
pub const SC_MANAGER_ENUMERATE_SERVICE: u32 = 0x0004;
pub const SC_MANAGER_LOCK: u32 = 0x0008;
pub const SC_MANAGER_QUERY_LOCK_STATUS: u32 = 0x0010;
pub const SC_MANAGER_MODIFY_BOOT_CONFIG: u32 = 0x0020;
pub const SC_MANAGER_ALL_ACCESS: u32 = 0x000F_003F;

/// Win32 Service object access rights (`SERVICE_*`).
pub const SERVICE_QUERY_CONFIG: u32 = 0x0001;
pub const SERVICE_CHANGE_CONFIG: u32 = 0x0002;
pub const SERVICE_QUERY_STATUS: u32 = 0x0004;
pub const SERVICE_ENUMERATE_DEPENDENTS: u32 = 0x0008;
pub const SERVICE_START: u32 = 0x0010;
pub const SERVICE_STOP: u32 = 0x0020;
pub const SERVICE_PAUSE_CONTINUE: u32 = 0x0040;
pub const SERVICE_INTERROGATE: u32 = 0x0080;
pub const SERVICE_USER_DEFINED_CONTROL: u32 = 0x0100;
pub const SERVICE_DELETE: u32 = 0x0001_0000;
pub const SERVICE_ALL_ACCESS: u32 = 0x000F_01FF;

/// Opaque handle returned by `OpenSCManager`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ScmHandle(pub u64);

/// Opaque handle returned by `OpenService` or `CreateService`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ServiceHandle(pub u64);

/// Win32 `SERVICE_ERROR_*` error severity during boot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum ServiceErrorControl {
    Ignore = 0,
    Normal = 1,
    Severe = 2,
    Critical = 3,
}

/// Win32 `SERVICE_STATUS_PROCESS` structure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceStatusProcess {
    pub service_type: ServiceType,
    pub current_state: ServiceState,
    pub controls_accepted: ServiceControlsAccepted,
    pub win32_exit_code: u32,
    pub service_specific_exit_code: u32,
    pub check_point: u32,
    pub wait_hint_ms: u32,
    pub process_id: u32,
    pub service_flags: u32,
}

impl ServiceStatusProcess {
    pub fn stopped(service_type: ServiceType) -> Self {
        Self {
            service_type,
            current_state: ServiceState::Stopped,
            controls_accepted: ServiceControlsAccepted::NONE,
            win32_exit_code: 0,
            service_specific_exit_code: 0,
            check_point: 0,
            wait_hint_ms: 0,
            process_id: 0,
            service_flags: 0,
        }
    }
}

/// Win32 `QUERY_SERVICE_CONFIG` record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceConfig {
    pub service_name: String,
    pub display_name: String,
    pub description: String,
    pub service_type: ServiceType,
    pub start_type: ServiceStartType,
    pub error_control: ServiceErrorControl,
    pub binary_path_name: String,
    pub load_order_group: Option<String>,
    pub tag_id: u32,
    pub dependencies: Vec<String>,
    pub service_start_name: String,
    pub service_dll: Option<String>,
    pub svchost_group: Option<String>,
}

/// Parameters for `CreateService`.
#[derive(Debug, Clone)]
pub struct CreateServiceParams {
    pub service_name: String,
    pub display_name: String,
    pub description: String,
    pub service_type: ServiceType,
    pub start_type: ServiceStartType,
    pub error_control: ServiceErrorControl,
    pub binary_path_name: String,
    pub load_order_group: Option<String>,
    pub dependencies: Vec<String>,
    pub service_start_name: Option<String>,
    pub service_dll: Option<String>,
    pub svchost_group: Option<String>,
}

/// Patch parameters for `ChangeServiceConfig` (`None` leaves the field unchanged).
#[derive(Debug, Clone, Default)]
pub struct ChangeServiceConfigParams {
    pub display_name: Option<String>,
    pub description: Option<String>,
    pub service_type: Option<ServiceType>,
    pub start_type: Option<ServiceStartType>,
    pub error_control: Option<ServiceErrorControl>,
    pub binary_path_name: Option<String>,
    pub load_order_group: Option<Option<String>>,
    pub dependencies: Option<Vec<String>>,
    pub service_start_name: Option<String>,
    pub service_dll: Option<Option<String>>,
    pub svchost_group: Option<Option<String>>,
}

/// Filter for `EnumServicesStatusEx` (`SERVICE_ACTIVE`, `SERVICE_INACTIVE`, `SERVICE_STATE_ALL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnumServiceStateFilter {
    Active,
    Inactive,
    All,
}

/// Entry returned by `EnumServicesStatusEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnumServiceStatusProcess {
    pub service_name: String,
    pub display_name: String,
    pub status: ServiceStatusProcess,
}

/// Internal service database record.
#[derive(Debug, Clone)]
pub struct ServiceRecord {
    pub config: ServiceConfig,
    pub status: ServiceStatusProcess,
    pub marked_for_delete: bool,
    pub start_args: Vec<String>,
    pub start_count: u32,
}

/// Result of Kahn topological parallel boot wave planning.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootWavePlan {
    /// Parallel boot waves in execution order. Services in the same wave have
    /// no unsatisfied dependencies on each other.
    pub waves: Vec<Vec<String>>,
    /// Any circular dependency groups that were broken deterministically.
    pub cycle_warnings: Vec<Vec<String>>,
    /// Services skipped because their start type is `Disabled`.
    pub skipped_disabled: Vec<String>,
    /// `(service_name, missing_dependency)` pairs referenced by `DependOnService`.
    pub missing_dependencies: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
struct ScmHandleEntry {
    access: u32,
    #[allow(dead_code)]
    machine_name: String,
    #[allow(dead_code)]
    database_name: String,
}

#[derive(Debug, Clone)]
struct ServiceHandleEntry {
    access: u32,
    service_key: String,
}

/// Full `services.exe` Service Control Manager.
#[derive(Debug, Clone)]
pub struct ServiceControlManager {
    services: BTreeMap<String, ServiceRecord>,
    group_order: Vec<String>,
    scm_handles: BTreeMap<ScmHandle, ScmHandleEntry>,
    service_handles: BTreeMap<ServiceHandle, ServiceHandleEntry>,
    next_handle_id: u64,
    next_tag_id: u32,
    next_pid: u32,
    database_lock_owner: Option<ScmHandle>,
}

impl Default for ServiceControlManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ServiceControlManager {
    /// Creates an empty SCM with default `ServiceGroupOrder` tiers.
    pub fn new() -> Self {
        Self {
            services: BTreeMap::new(),
            group_order: default_service_group_order(),
            scm_handles: BTreeMap::new(),
            service_handles: BTreeMap::new(),
            next_handle_id: 1,
            next_tag_id: 1,
            next_pid: 600,
            database_lock_owner: None,
        }
    }

    /// Creates an SCM pre-populated with the Windows core service catalog.
    pub fn with_default_catalog() -> Self {
        let mut scm = Self::new();
        scm.seed_windows_core_services();
        scm
    }

    /// Seeds the 15 built-in Windows core services.
    pub fn seed_windows_core_services(&mut self) {
        let seeds = default_core_service_seeds();
        for params in seeds {
            let key = normalize_name(&params.service_name);
            if self.services.contains_key(&key) {
                continue;
            }
            let tag_id = self.next_tag_id;
            self.next_tag_id += 1;
            let service_type = params.service_type;
            let config = ServiceConfig {
                service_name: params.service_name,
                display_name: params.display_name,
                description: params.description,
                service_type,
                start_type: params.start_type,
                error_control: params.error_control,
                binary_path_name: params.binary_path_name,
                load_order_group: params.load_order_group,
                tag_id,
                dependencies: params.dependencies,
                service_start_name: params
                    .service_start_name
                    .unwrap_or_else(|| "LocalSystem".into()),
                service_dll: params.service_dll,
                svchost_group: params.svchost_group,
            };
            self.services.insert(
                key,
                ServiceRecord {
                    config,
                    status: ServiceStatusProcess::stopped(service_type),
                    marked_for_delete: false,
                    start_args: Vec::new(),
                    start_count: 0,
                },
            );
        }
    }

    /// Returns the configured `ServiceGroupOrder` list.
    pub fn service_group_order(&self) -> &[String] {
        &self.group_order
    }

    /// Replaces the `ServiceGroupOrder` list used during boot wave planning.
    pub fn set_service_group_order(&mut self, groups: Vec<String>) {
        self.group_order = groups;
    }

    /// `OpenSCManagerW`
    pub fn open_sc_manager(
        &mut self,
        machine_name: Option<&str>,
        database_name: Option<&str>,
        desired_access: u32,
    ) -> Result<ScmHandle, ScmError> {
        let handle = ScmHandle(self.next_handle_id);
        self.next_handle_id += 1;
        let access = if desired_access == 0 {
            SC_MANAGER_CONNECT
        } else {
            desired_access
        };
        self.scm_handles.insert(
            handle,
            ScmHandleEntry {
                access,
                machine_name: machine_name.unwrap_or(".").to_string(),
                database_name: database_name.unwrap_or("ServicesActive").to_string(),
            },
        );
        Ok(handle)
    }

    /// Closes an SCM database handle (`CloseServiceHandle`).
    pub fn close_scm_handle(&mut self, handle: ScmHandle) -> Result<(), ScmError> {
        if self.database_lock_owner == Some(handle) {
            self.database_lock_owner = None;
        }
        self.scm_handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(ScmError::InvalidHandle)
    }

    /// `LockServiceDatabase`
    pub fn lock_service_database(&mut self, scm: ScmHandle) -> Result<(), ScmError> {
        self.require_scm_access(scm, SC_MANAGER_LOCK)?;
        if self.database_lock_owner.is_some() {
            return Err(ScmError::DatabaseLocked);
        }
        self.database_lock_owner = Some(scm);
        Ok(())
    }

    /// `UnlockServiceDatabase`
    pub fn unlock_service_database(&mut self, scm: ScmHandle) -> Result<(), ScmError> {
        if self.database_lock_owner != Some(scm) {
            return Err(ScmError::InvalidHandle);
        }
        self.database_lock_owner = None;
        Ok(())
    }

    pub fn is_database_locked(&self) -> bool {
        self.database_lock_owner.is_some()
    }

    /// `CreateServiceW`
    pub fn create_service(
        &mut self,
        scm: ScmHandle,
        params: CreateServiceParams,
    ) -> Result<ServiceHandle, ScmError> {
        self.require_scm_access(scm, SC_MANAGER_CREATE_SERVICE)?;
        if params.service_name.trim().is_empty() {
            return Err(ScmError::InvalidParameter(
                "service_name cannot be empty".into(),
            ));
        }
        if params.binary_path_name.trim().is_empty() {
            return Err(ScmError::InvalidParameter(
                "binary_path_name cannot be empty".into(),
            ));
        }

        let key = normalize_name(&params.service_name);
        if let Some(existing) = self.services.get(&key) {
            if existing.marked_for_delete {
                return Err(ScmError::ServiceMarkedForDelete(
                    existing.config.service_name.clone(),
                ));
            }
            return Err(ScmError::ServiceAlreadyExists(
                existing.config.service_name.clone(),
            ));
        }

        let tag_id = self.next_tag_id;
        self.next_tag_id += 1;
        let service_type = params.service_type;
        let display_name = if params.display_name.is_empty() {
            params.service_name.clone()
        } else {
            params.display_name
        };

        let config = ServiceConfig {
            service_name: params.service_name,
            display_name,
            description: params.description,
            service_type,
            start_type: params.start_type,
            error_control: params.error_control,
            binary_path_name: params.binary_path_name,
            load_order_group: params.load_order_group,
            tag_id,
            dependencies: params.dependencies,
            service_start_name: params
                .service_start_name
                .unwrap_or_else(|| "LocalSystem".into()),
            service_dll: params.service_dll,
            svchost_group: params.svchost_group,
        };

        self.services.insert(
            key.clone(),
            ServiceRecord {
                config,
                status: ServiceStatusProcess::stopped(service_type),
                marked_for_delete: false,
                start_args: Vec::new(),
                start_count: 0,
            },
        );

        let handle = ServiceHandle(self.next_handle_id);
        self.next_handle_id += 1;
        self.service_handles.insert(
            handle,
            ServiceHandleEntry {
                access: SERVICE_ALL_ACCESS,
                service_key: key,
            },
        );
        Ok(handle)
    }

    /// `OpenServiceW`
    pub fn open_service(
        &mut self,
        scm: ScmHandle,
        service_name: &str,
        desired_access: u32,
    ) -> Result<ServiceHandle, ScmError> {
        self.require_scm_access(scm, SC_MANAGER_CONNECT)?;
        let key = normalize_name(service_name);
        if !self.services.contains_key(&key) {
            return Err(ScmError::ServiceDoesNotExist(service_name.to_string()));
        }
        let handle = ServiceHandle(self.next_handle_id);
        self.next_handle_id += 1;
        self.service_handles.insert(
            handle,
            ServiceHandleEntry {
                access: if desired_access == 0 {
                    SERVICE_QUERY_STATUS
                } else {
                    desired_access
                },
                service_key: key,
            },
        );
        Ok(handle)
    }

    /// Closes a service handle (`CloseServiceHandle`) and purges the service
    /// record if it was marked for deletion, is stopped, and has no other open
    /// handles.
    pub fn close_service_handle(&mut self, handle: ServiceHandle) -> Result<(), ScmError> {
        let entry = self
            .service_handles
            .remove(&handle)
            .ok_or(ScmError::InvalidHandle)?;
        self.maybe_purge_deleted(&entry.service_key);
        Ok(())
    }

    /// `DeleteService`
    pub fn delete_service(&mut self, handle: ServiceHandle) -> Result<(), ScmError> {
        let key = self.require_service_access(handle, SERVICE_DELETE)?;
        let rec = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(key.clone()))?;
        if rec.marked_for_delete {
            return Err(ScmError::ServiceMarkedForDelete(
                rec.config.service_name.clone(),
            ));
        }
        rec.marked_for_delete = true;
        Ok(())
    }

    /// `ChangeServiceConfigW`
    pub fn change_service_config(
        &mut self,
        handle: ServiceHandle,
        patch: ChangeServiceConfigParams,
    ) -> Result<(), ScmError> {
        let key = self.require_service_access(handle, SERVICE_CHANGE_CONFIG)?;
        let rec = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(key.clone()))?;
        if rec.marked_for_delete {
            return Err(ScmError::ServiceMarkedForDelete(
                rec.config.service_name.clone(),
            ));
        }
        if let Some(display_name) = patch.display_name {
            rec.config.display_name = display_name;
        }
        if let Some(description) = patch.description {
            rec.config.description = description;
        }
        if let Some(service_type) = patch.service_type {
            rec.config.service_type = service_type;
            rec.status.service_type = service_type;
        }
        if let Some(start_type) = patch.start_type {
            rec.config.start_type = start_type;
        }
        if let Some(error_control) = patch.error_control {
            rec.config.error_control = error_control;
        }
        if let Some(binary_path_name) = patch.binary_path_name {
            rec.config.binary_path_name = binary_path_name;
        }
        if let Some(load_order_group) = patch.load_order_group {
            rec.config.load_order_group = load_order_group;
        }
        if let Some(dependencies) = patch.dependencies {
            rec.config.dependencies = dependencies;
        }
        if let Some(service_start_name) = patch.service_start_name {
            rec.config.service_start_name = service_start_name;
        }
        if let Some(service_dll) = patch.service_dll {
            rec.config.service_dll = service_dll;
        }
        if let Some(svchost_group) = patch.svchost_group {
            rec.config.svchost_group = svchost_group;
        }
        Ok(())
    }

    /// `QueryServiceConfigW`
    pub fn query_service_config(&self, handle: ServiceHandle) -> Result<ServiceConfig, ScmError> {
        let key = self.require_service_access(handle, SERVICE_QUERY_CONFIG)?;
        self.services
            .get(&key)
            .map(|r| r.config.clone())
            .ok_or(ScmError::ServiceDoesNotExist(key))
    }

    /// `QueryServiceStatusEx`
    pub fn query_service_status_ex(
        &self,
        handle: ServiceHandle,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = self.require_service_access(handle, SERVICE_QUERY_STATUS)?;
        self.services
            .get(&key)
            .map(|r| r.status.clone())
            .ok_or(ScmError::ServiceDoesNotExist(key))
    }

    /// `EnumServicesStatusExW`
    pub fn enum_services_status_ex(
        &self,
        scm: ScmHandle,
        service_type_mask: u32,
        state_filter: EnumServiceStateFilter,
        group_name: Option<&str>,
    ) -> Result<Vec<EnumServiceStatusProcess>, ScmError> {
        self.require_scm_access(scm, SC_MANAGER_ENUMERATE_SERVICE)?;
        let mut results = Vec::new();
        for rec in self.services.values() {
            if service_type_mask != 0 && !rec.config.service_type.matches_mask(service_type_mask) {
                continue;
            }
            let state_ok = match state_filter {
                EnumServiceStateFilter::Active => rec.status.current_state.is_active(),
                EnumServiceStateFilter::Inactive => !rec.status.current_state.is_active(),
                EnumServiceStateFilter::All => true,
            };
            if !state_ok {
                continue;
            }
            if let Some(group) = group_name {
                let matches_group = rec
                    .config
                    .load_order_group
                    .as_deref()
                    .is_some_and(|g| g.eq_ignore_ascii_case(group));
                if !matches_group {
                    continue;
                }
            }
            results.push(EnumServiceStatusProcess {
                service_name: rec.config.service_name.clone(),
                display_name: rec.config.display_name.clone(),
                status: rec.status.clone(),
            });
        }
        Ok(results)
    }

    /// `EnumDependentServicesW`
    pub fn enum_dependent_services(
        &self,
        handle: ServiceHandle,
        state_filter: EnumServiceStateFilter,
    ) -> Result<Vec<EnumServiceStatusProcess>, ScmError> {
        let key = self.require_service_access(handle, SERVICE_ENUMERATE_DEPENDENTS)?;
        let target_name = self
            .services
            .get(&key)
            .map(|r| r.config.service_name.clone())
            .ok_or_else(|| ScmError::ServiceDoesNotExist(key.clone()))?;

        let mut results = Vec::new();
        for rec in self.services.values() {
            let depends_on_target = rec
                .config
                .dependencies
                .iter()
                .any(|d| d.eq_ignore_ascii_case(&target_name));
            if !depends_on_target {
                continue;
            }
            let state_ok = match state_filter {
                EnumServiceStateFilter::Active => rec.status.current_state.is_active(),
                EnumServiceStateFilter::Inactive => !rec.status.current_state.is_active(),
                EnumServiceStateFilter::All => true,
            };
            if state_ok {
                results.push(EnumServiceStatusProcess {
                    service_name: rec.config.service_name.clone(),
                    display_name: rec.config.display_name.clone(),
                    status: rec.status.clone(),
                });
            }
        }
        Ok(results)
    }

    /// `StartServiceW`: validates configuration and dependencies, transitioning
    /// `Stopped -> StartPending`.
    pub fn start_service(
        &mut self,
        handle: ServiceHandle,
        args: Vec<String>,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = self.require_service_access(handle, SERVICE_START)?;
        self.start_service_by_key(&key, args)
    }

    /// Starts a service by name (internal helper used by boot and tests).
    pub fn start_service_by_name(
        &mut self,
        name: &str,
        args: Vec<String>,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = normalize_name(name);
        self.start_service_by_key(&key, args)
    }

    fn start_service_by_key(
        &mut self,
        key: &str,
        args: Vec<String>,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let (canonical, start_type, state, marked_for_delete, deps) = {
            let rec = self
                .services
                .get(key)
                .ok_or_else(|| ScmError::ServiceDoesNotExist(key.to_string()))?;
            (
                rec.config.service_name.clone(),
                rec.config.start_type,
                rec.status.current_state,
                rec.marked_for_delete,
                rec.config.dependencies.clone(),
            )
        };

        if marked_for_delete {
            return Err(ScmError::ServiceMarkedForDelete(canonical));
        }
        if start_type == ServiceStartType::Disabled {
            return Err(ScmError::ServiceDisabled(canonical));
        }
        if state != ServiceState::Stopped {
            return Err(ScmError::ServiceAlreadyRunning(canonical));
        }

        // Verify all declared dependencies exist and are not disabled.
        for dep in &deps {
            let dep_key = normalize_name(dep);
            let dep_rec = self
                .services
                .get(&dep_key)
                .ok_or_else(|| ScmError::DependencyNotFound(dep.clone()))?;
            if dep_rec.config.start_type == ServiceStartType::Disabled {
                return Err(ScmError::ServiceDisabled(
                    dep_rec.config.service_name.clone(),
                ));
            }
        }

        let rec = self
            .services
            .get_mut(key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(canonical))?;
        rec.status.current_state = ServiceState::StartPending;
        rec.status.check_point = 0;
        rec.status.wait_hint_ms = 2000;
        rec.status.win32_exit_code = 0;
        rec.status.service_specific_exit_code = 0;
        rec.start_args = args;
        rec.start_count += 1;
        Ok(rec.status.clone())
    }

    /// Reports progress (`dwCheckPoint` and `dwWaitHint`) while in a pending state.
    pub fn report_progress(
        &mut self,
        service_name: &str,
        check_point: u32,
        wait_hint_ms: u32,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = normalize_name(service_name);
        let rec = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        if !rec.status.current_state.is_pending() {
            return Err(ScmError::InvalidStateTransition {
                from: rec.status.current_state,
                to: rec.status.current_state,
            });
        }
        rec.status.check_point = check_point;
        rec.status.wait_hint_ms = wait_hint_ms;
        Ok(rec.status.clone())
    }

    /// Transitions `StartPending -> Running` and assigns a process ID and
    /// accepted control mask.
    pub fn complete_start(
        &mut self,
        service_name: &str,
        pid: u32,
        controls_accepted: ServiceControlsAccepted,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = normalize_name(service_name);
        let rec = self
            .services
            .get_mut(&key)
            .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
        if !rec
            .status
            .current_state
            .can_transition_to(ServiceState::Running)
            || rec.status.current_state != ServiceState::StartPending
        {
            return Err(ScmError::InvalidStateTransition {
                from: rec.status.current_state,
                to: ServiceState::Running,
            });
        }
        rec.status.current_state = ServiceState::Running;
        rec.status.process_id = pid;
        rec.status.controls_accepted = controls_accepted;
        rec.status.check_point = 0;
        rec.status.wait_hint_ms = 0;
        Ok(rec.status.clone())
    }

    /// Transitions `PausePending -> Paused`.
    pub fn complete_pause(&mut self, service_name: &str) -> Result<ServiceStatusProcess, ScmError> {
        self.set_service_status(service_name, ServiceState::Paused, 0, 0, 0, 0)
    }

    /// Transitions `ContinuePending -> Running`.
    pub fn complete_continue(
        &mut self,
        service_name: &str,
    ) -> Result<ServiceStatusProcess, ScmError> {
        self.set_service_status(service_name, ServiceState::Running, 0, 0, 0, 0)
    }

    /// Transitions a stopping/running service to `Stopped`.
    pub fn complete_stop(
        &mut self,
        service_name: &str,
        win32_exit_code: u32,
    ) -> Result<ServiceStatusProcess, ScmError> {
        self.set_service_status(service_name, ServiceState::Stopped, win32_exit_code, 0, 0, 0)
    }

    /// `ControlService`: validates access rights, control acceptance flags,
    /// active dependent services (for `Stop`), and updates the state machine.
    pub fn control_service(
        &mut self,
        handle: ServiceHandle,
        control: ServiceControl,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let needed_access = match control {
            ServiceControl::Stop | ServiceControl::Shutdown | ServiceControl::PreShutdown => {
                SERVICE_STOP
            }
            ServiceControl::Pause | ServiceControl::Continue => SERVICE_PAUSE_CONTINUE,
            ServiceControl::Interrogate => SERVICE_INTERROGATE,
            ServiceControl::UserDefined(_) => SERVICE_USER_DEFINED_CONTROL,
            _ => SERVICE_INTERROGATE,
        };
        let key = self.require_service_access(handle, needed_access)?;
        self.control_service_by_key(&key, control)
    }

    /// Delivers a control code by service name (used by `wininit.exe` shutdown).
    pub fn control_service_by_name(
        &mut self,
        service_name: &str,
        control: ServiceControl,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = normalize_name(service_name);
        self.control_service_by_key(&key, control)
    }

    fn control_service_by_key(
        &mut self,
        key: &str,
        control: ServiceControl,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let (canonical, current_state, controls_accepted) = {
            let rec = self
                .services
                .get(key)
                .ok_or_else(|| ScmError::ServiceDoesNotExist(key.to_string()))?;
            (
                rec.config.service_name.clone(),
                rec.status.current_state,
                rec.status.controls_accepted,
            )
        };

        if current_state == ServiceState::Stopped {
            return Err(ScmError::ServiceNotActive(canonical));
        }

        if control == ServiceControl::Interrogate {
            return Ok(self.services[key].status.clone());
        }

        if !controls_accepted.accepts(control) {
            return Err(ScmError::ServiceCannotAcceptControl(canonical));
        }

        match control {
            ServiceControl::Stop => {
                let active_dependents: Vec<String> = self
                    .services
                    .values()
                    .filter(|r| {
                        r.status.current_state.is_active()
                            && r.config
                                .dependencies
                                .iter()
                                .any(|d| d.eq_ignore_ascii_case(&canonical))
                    })
                    .map(|r| r.config.service_name.clone())
                    .collect();
                if !active_dependents.is_empty() {
                    return Err(ScmError::DependentServicesRunning(active_dependents));
                }
                if !current_state.can_transition_to(ServiceState::StopPending) {
                    return Err(ScmError::InvalidStateTransition {
                        from: current_state,
                        to: ServiceState::StopPending,
                    });
                }
                let rec = self.services.get_mut(key).unwrap();
                rec.status.current_state = ServiceState::StopPending;
                rec.status.check_point = 1;
                rec.status.wait_hint_ms = 2000;
                Ok(rec.status.clone())
            }
            ServiceControl::Shutdown | ServiceControl::PreShutdown => {
                if !current_state.can_transition_to(ServiceState::StopPending) {
                    return Err(ScmError::InvalidStateTransition {
                        from: current_state,
                        to: ServiceState::StopPending,
                    });
                }
                let rec = self.services.get_mut(key).unwrap();
                rec.status.current_state = ServiceState::StopPending;
                rec.status.check_point = 1;
                rec.status.wait_hint_ms = 5000;
                Ok(rec.status.clone())
            }
            ServiceControl::Pause => {
                if current_state != ServiceState::Running {
                    return Err(ScmError::InvalidStateTransition {
                        from: current_state,
                        to: ServiceState::PausePending,
                    });
                }
                let rec = self.services.get_mut(key).unwrap();
                rec.status.current_state = ServiceState::PausePending;
                rec.status.check_point = 1;
                rec.status.wait_hint_ms = 1000;
                Ok(rec.status.clone())
            }
            ServiceControl::Continue => {
                if current_state != ServiceState::Paused {
                    return Err(ScmError::InvalidStateTransition {
                        from: current_state,
                        to: ServiceState::ContinuePending,
                    });
                }
                let rec = self.services.get_mut(key).unwrap();
                rec.status.current_state = ServiceState::ContinuePending;
                rec.status.check_point = 1;
                rec.status.wait_hint_ms = 1000;
                Ok(rec.status.clone())
            }
            _ => Ok(self.services[key].status.clone()),
        }
    }

    /// `SetServiceStatus`: updates the service state machine with validation.
    pub fn set_service_status(
        &mut self,
        service_name: &str,
        next_state: ServiceState,
        win32_exit_code: u32,
        service_specific_exit_code: u32,
        check_point: u32,
        wait_hint_ms: u32,
    ) -> Result<ServiceStatusProcess, ScmError> {
        let key = normalize_name(service_name);
        let status = {
            let rec = self
                .services
                .get_mut(&key)
                .ok_or_else(|| ScmError::ServiceDoesNotExist(service_name.to_string()))?;
            if !rec.status.current_state.can_transition_to(next_state) {
                return Err(ScmError::InvalidStateTransition {
                    from: rec.status.current_state,
                    to: next_state,
                });
            }
            rec.status.current_state = next_state;
            rec.status.win32_exit_code = win32_exit_code;
            rec.status.service_specific_exit_code = service_specific_exit_code;
            rec.status.check_point = check_point;
            rec.status.wait_hint_ms = wait_hint_ms;
            if next_state == ServiceState::Stopped {
                rec.status.process_id = 0;
                rec.status.controls_accepted = ServiceControlsAccepted::NONE;
                rec.status.check_point = 0;
                rec.status.wait_hint_ms = 0;
            }
            rec.status.clone()
        };
        if next_state == ServiceState::Stopped {
            self.maybe_purge_deleted(&key);
        }
        Ok(status)
    }

    /// Looks up a service record by name (case-insensitive).
    pub fn get_service(&self, name: &str) -> Option<&ServiceRecord> {
        self.services.get(&normalize_name(name))
    }

    /// Computes parallel boot waves using Kahn's topological sort over
    /// `DependOnService` edges combined with `ServiceGroupOrder` tier priority.
    /// Circular dependencies are detected and broken deterministically so boot
    /// never deadlocks.
    pub fn plan_boot_waves(&self) -> BootWavePlan {
        let mut skipped_disabled = Vec::new();
        let mut missing_dependencies = Vec::new();
        let mut normal_keys: BTreeSet<String> = BTreeSet::new();
        let mut delayed_keys: BTreeSet<String> = BTreeSet::new();

        for (key, rec) in &self.services {
            if rec.marked_for_delete {
                continue;
            }
            match rec.config.start_type {
                ServiceStartType::Disabled => {
                    skipped_disabled.push(rec.config.service_name.clone());
                }
                ServiceStartType::BootStart
                | ServiceStartType::SystemStart
                | ServiceStartType::AutoStart => {
                    normal_keys.insert(key.clone());
                }
                ServiceStartType::AutoStartDelayed => {
                    delayed_keys.insert(key.clone());
                }
                ServiceStartType::DemandStart => {}
            }
        }

        // Pull in any DemandStart dependencies referenced by auto-start services.
        let mut frontier: VecDeque<String> = normal_keys
            .iter()
            .chain(delayed_keys.iter())
            .cloned()
            .collect();
        while let Some(key) = frontier.pop_front() {
            if let Some(rec) = self.services.get(&key) {
                for dep in &rec.config.dependencies {
                    let dep_key = normalize_name(dep);
                    match self.services.get(&dep_key) {
                        Some(dep_rec)
                            if dep_rec.config.start_type != ServiceStartType::Disabled =>
                        {
                            if !normal_keys.contains(&dep_key) && !delayed_keys.contains(&dep_key) {
                                normal_keys.insert(dep_key.clone());
                                frontier.push_back(dep_key);
                            }
                        }
                        Some(_) => {}
                        None => {
                            missing_dependencies
                                .push((rec.config.service_name.clone(), dep.clone()));
                        }
                    }
                }
            }
        }

        let (mut waves, cycle_warnings) = self.kahn_waves(&normal_keys);
        if !delayed_keys.is_empty() {
            let (delayed_waves, delayed_cycles) = self.kahn_waves(&delayed_keys);
            waves.extend(delayed_waves);
            let mut all_cycles = cycle_warnings;
            all_cycles.extend(delayed_cycles);
            return BootWavePlan {
                waves,
                cycle_warnings: all_cycles,
                skipped_disabled,
                missing_dependencies,
            };
        }

        BootWavePlan {
            waves,
            cycle_warnings,
            skipped_disabled,
            missing_dependencies,
        }
    }

    fn kahn_waves(&self, nodes: &BTreeSet<String>) -> (Vec<Vec<String>>, Vec<Vec<String>>) {
        let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();
        let mut dependents: BTreeMap<String, Vec<String>> = BTreeMap::new();

        for key in nodes {
            in_degree.insert(key.clone(), 0);
            dependents.entry(key.clone()).or_default();
        }

        for key in nodes {
            if let Some(rec) = self.services.get(key) {
                let mut unique_deps: BTreeSet<String> = BTreeSet::new();
                for dep in &rec.config.dependencies {
                    let dep_key = normalize_name(dep);
                    if dep_key != *key && nodes.contains(&dep_key) && unique_deps.insert(dep_key) {}
                }
                for dep_key in unique_deps {
                    *in_degree.get_mut(key).unwrap() += 1;
                    dependents.get_mut(&dep_key).unwrap().push(key.clone());
                }
            }
        }

        let mut remaining: BTreeSet<String> = nodes.clone();
        let mut waves: Vec<Vec<String>> = Vec::new();
        let mut cycle_warnings: Vec<Vec<String>> = Vec::new();

        while !remaining.is_empty() {
            let mut ready: Vec<String> = remaining
                .iter()
                .filter(|k| in_degree.get(*k).copied().unwrap_or(0) == 0)
                .cloned()
                .collect();

            if ready.is_empty() {
                // Circular dependency detected: pick the remaining node with
                // earliest ServiceGroupOrder rank, then lowest in-degree, then
                // lexicographic name to break the cycle cleanly.
                let cycle_members: Vec<String> = remaining
                    .iter()
                    .map(|k| self.services[k].config.service_name.clone())
                    .collect();
                cycle_warnings.push(cycle_members);

                let breaker = remaining
                    .iter()
                    .min_by_key(|k| {
                        (
                            self.group_rank_for_key(k),
                            in_degree.get(*k).copied().unwrap_or(usize::MAX),
                            (*k).clone(),
                        )
                    })
                    .cloned()
                    .unwrap();
                ready.push(breaker);
            }

            // Group wave ordering: emit the earliest ServiceGroupOrder tier
            // among currently ready services, or all ready services in the
            // same tier in parallel.
            let min_tier = ready
                .iter()
                .map(|k| self.group_rank_for_key(k))
                .min()
                .unwrap_or(usize::MAX);
            let mut wave_keys: Vec<String> = ready
                .into_iter()
                .filter(|k| self.group_rank_for_key(k) == min_tier)
                .collect();
            wave_keys.sort();

            let mut wave_names = Vec::with_capacity(wave_keys.len());
            for key in &wave_keys {
                remaining.remove(key);
                wave_names.push(self.services[key].config.service_name.clone());
                if let Some(children) = dependents.get(key) {
                    for child in children {
                        if let Some(deg) = in_degree.get_mut(child) {
                            *deg = deg.saturating_sub(1);
                        }
                    }
                }
            }
            waves.push(wave_names);
        }

        (waves, cycle_warnings)
    }

    /// Computes reverse-dependency shutdown waves for all currently active
    /// services (dependents stop before their dependencies).
    pub fn plan_shutdown_order(&self) -> Vec<Vec<String>> {
        let active: BTreeSet<String> = self
            .services
            .iter()
            .filter(|(_, r)| r.status.current_state.is_active())
            .map(|(k, _)| k.clone())
            .collect();
        if active.is_empty() {
            return Vec::new();
        }
        let (mut waves, _) = self.kahn_waves(&active);
        waves.reverse();
        waves
    }

    /// Executes `plan_boot_waves`, starting every planned service to `Running`.
    pub fn boot_auto_start_services(&mut self) -> Result<BootWavePlan, ScmError> {
        let plan = self.plan_boot_waves();
        for wave in &plan.waves {
            for svc_name in wave {
                let key = normalize_name(svc_name);
                if self
                    .services
                    .get(&key)
                    .is_some_and(|r| r.status.current_state == ServiceState::Stopped)
                {
                    let pid = self.next_pid;
                    self.next_pid += 4;
                    self.start_service_by_key(&key, Vec::new())?;
                    self.complete_start(
                        svc_name,
                        pid,
                        ServiceControlsAccepted::new(
                            SERVICE_ACCEPT_STOP
                                | SERVICE_ACCEPT_PAUSE_CONTINUE
                                | SERVICE_ACCEPT_SHUTDOWN,
                        ),
                    )?;
                }
            }
        }
        Ok(plan)
    }

    fn group_rank_for_key(&self, key: &str) -> usize {
        let group = self
            .services
            .get(key)
            .and_then(|r| r.config.load_order_group.as_deref());
        match group {
            Some(g) => self
                .group_order
                .iter()
                .position(|entry| entry.eq_ignore_ascii_case(g))
                .unwrap_or(self.group_order.len()),
            None => self.group_order.len() + 1,
        }
    }

    fn require_scm_access(&self, handle: ScmHandle, required: u32) -> Result<(), ScmError> {
        let entry = self
            .scm_handles
            .get(&handle)
            .ok_or(ScmError::InvalidHandle)?;
        if (entry.access & required) != required {
            return Err(ScmError::AccessDenied);
        }
        Ok(())
    }

    fn require_service_access(
        &self,
        handle: ServiceHandle,
        required: u32,
    ) -> Result<String, ScmError> {
        let entry = self
            .service_handles
            .get(&handle)
            .ok_or(ScmError::InvalidHandle)?;
        if (entry.access & required) != required {
            return Err(ScmError::AccessDenied);
        }
        Ok(entry.service_key.clone())
    }

    fn maybe_purge_deleted(&mut self, key: &str) {
        let has_open_handles = self.service_handles.values().any(|h| h.service_key == key);
        if has_open_handles {
            return;
        }
        let should_remove = self
            .services
            .get(key)
            .is_some_and(|r| r.marked_for_delete && r.status.current_state == ServiceState::Stopped);
        if should_remove {
            self.services.remove(key);
        }
    }
}

fn normalize_name(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

fn default_service_group_order() -> Vec<String> {
    vec![
        "System Reserved".into(),
        "Event Log".into(),
        "COM Infrastructure".into(),
        "PlugPlay".into(),
        "TDI".into(),
        "NetBIOSGroup".into(),
        "NetworkProvider".into(),
        "AudioGroup".into(),
        "UIGroup".into(),
        "SpoolerGroup".into(),
        "RemoteValidation".into(),
        "SchedulerGroup".into(),
        "WMI".into(),
    ]
}

fn svchost_seed(
    name: &str,
    display: &str,
    description: &str,
    start_type: ServiceStartType,
    group: &str,
    deps: &[&str],
    account: &str,
    svchost_group: &str,
    dll: &str,
) -> CreateServiceParams {
    CreateServiceParams {
        service_name: name.into(),
        display_name: display.into(),
        description: description.into(),
        service_type: ServiceType(SERVICE_WIN32_SHARE_PROCESS),
        start_type,
        error_control: ServiceErrorControl::Normal,
        binary_path_name: format!(r"%SystemRoot%\System32\svchost.exe -k {svchost_group}"),
        load_order_group: Some(group.into()),
        dependencies: deps.iter().map(|s| (*s).to_string()).collect(),
        service_start_name: Some(account.into()),
        service_dll: Some(dll.into()),
        svchost_group: Some(svchost_group.into()),
    }
}

fn default_core_service_seeds() -> Vec<CreateServiceParams> {
    vec![
        svchost_seed(
            "DcomLaunch",
            "DCOM Server Process Launcher",
            "Launches COM and DCOM servers in response to object activation requests.",
            ServiceStartType::AutoStart,
            "COM Infrastructure",
            &[],
            "LocalSystem",
            "DcomLaunch",
            r"%SystemRoot%\System32\rpcss.dll",
        ),
        svchost_seed(
            "RpcSs",
            "Remote Procedure Call (RPC)",
            "Endpoint mapper and RPC subsystem host.",
            ServiceStartType::AutoStart,
            "COM Infrastructure",
            &["DcomLaunch"],
            "NT AUTHORITY\\NetworkService",
            "RPCSS",
            r"%SystemRoot%\System32\rpcss.dll",
        ),
        svchost_seed(
            "EventLog",
            "Windows Event Log",
            "Manages events and event logs for system and application diagnostics.",
            ServiceStartType::AutoStart,
            "Event Log",
            &[],
            "NT AUTHORITY\\LocalService",
            "LocalService",
            r"%SystemRoot%\System32\wevtsvc.dll",
        ),
        svchost_seed(
            "PlugPlay",
            "Plug and Play",
            "Enables recognition and adaptation to hardware changes.",
            ServiceStartType::AutoStart,
            "PlugPlay",
            &["DcomLaunch"],
            "LocalSystem",
            "DcomLaunch",
            r"%SystemRoot%\System32\umpnpmgr.dll",
        ),
        CreateServiceParams {
            service_name: "SamSs".into(),
            display_name: "Security Accounts Manager".into(),
            description: "Stores security information for local user accounts.".into(),
            service_type: ServiceType(SERVICE_WIN32_SHARE_PROCESS),
            start_type: ServiceStartType::AutoStart,
            error_control: ServiceErrorControl::Normal,
            binary_path_name: r"%SystemRoot%\System32\lsass.exe".into(),
            load_order_group: Some("System Reserved".into()),
            dependencies: vec!["RpcSs".into()],
            service_start_name: Some("LocalSystem".into()),
            service_dll: Some(r"%SystemRoot%\System32\samsrv.dll".into()),
            svchost_group: None,
        },
        svchost_seed(
            "Dhcp",
            "DHCP Client",
            "Registers and updates IP addresses and DNS records.",
            ServiceStartType::AutoStart,
            "TDI",
            &["EventLog"],
            "NT AUTHORITY\\LocalService",
            "LocalServiceNetworkRestricted",
            r"%SystemRoot%\System32\dhcpcore.dll",
        ),
        svchost_seed(
            "Dnscache",
            "DNS Client",
            "Caches Domain Name System (DNS) names and registers the computer name.",
            ServiceStartType::AutoStart,
            "TDI",
            &["Dhcp"],
            "NT AUTHORITY\\NetworkService",
            "NetworkService",
            r"%SystemRoot%\System32\dnsrslvr.dll",
        ),
        svchost_seed(
            "LanmanWorkstation",
            "Workstation",
            "Creates and maintains client network connections to remote SMB servers.",
            ServiceStartType::AutoStart,
            "NetworkProvider",
            &["Dnscache", "RpcSs"],
            "NT AUTHORITY\\NetworkService",
            "netsvcs",
            r"%SystemRoot%\System32\wkssvc.dll",
        ),
        svchost_seed(
            "AudioSrv",
            "Windows Audio",
            "Manages audio for Windows-based programs.",
            ServiceStartType::AutoStart,
            "AudioGroup",
            &["RpcSs", "PlugPlay"],
            "NT AUTHORITY\\LocalService",
            "LocalServiceNetworkRestricted",
            r"%SystemRoot%\System32\audiosrv.dll",
        ),
        svchost_seed(
            "Themes",
            "Themes",
            "Provides user experience theme management.",
            ServiceStartType::AutoStart,
            "UIGroup",
            &["RpcSs"],
            "LocalSystem",
            "netsvcs",
            r"%SystemRoot%\System32\themeservice.dll",
        ),
        svchost_seed(
            "W32Time",
            "Windows Time",
            "Maintains date and time synchronization on all clients and servers.",
            ServiceStartType::AutoStart,
            "NetworkProvider",
            &["EventLog", "Dhcp"],
            "NT AUTHORITY\\LocalService",
            "LocalService",
            r"%SystemRoot%\System32\w32time.dll",
        ),
        CreateServiceParams {
            service_name: "Spooler".into(),
            display_name: "Print Spooler".into(),
            description: "Spools print jobs and handles interaction with the printer.".into(),
            service_type: ServiceType(SERVICE_WIN32_OWN_PROCESS),
            start_type: ServiceStartType::AutoStart,
            error_control: ServiceErrorControl::Normal,
            binary_path_name: r"%SystemRoot%\System32\spoolsv.exe".into(),
            load_order_group: Some("SpoolerGroup".into()),
            dependencies: vec!["RpcSs".into()],
            service_start_name: Some("LocalSystem".into()),
            service_dll: None,
            svchost_group: None,
        },
        svchost_seed(
            "Winmgmt",
            "Windows Management Instrumentation",
            "Provides a common interface and object model to access management information.",
            ServiceStartType::AutoStart,
            "WMI",
            &["RpcSs", "EventLog"],
            "LocalSystem",
            "netsvcs",
            r"%SystemRoot%\System32\wbem\wmisvc.dll",
        ),
        svchost_seed(
            "Schedule",
            "Task Scheduler",
            "Enables configuration and scheduling of automated tasks.",
            ServiceStartType::AutoStart,
            "SchedulerGroup",
            &["RpcSs", "EventLog"],
            "LocalSystem",
            "netsvcs",
            r"%SystemRoot%\System32\schedsvc.dll",
        ),
        svchost_seed(
            "TermService",
            "Remote Desktop Services",
            "Allows users to connect interactively to a remote computer.",
            ServiceStartType::AutoStart,
            "RemoteValidation",
            &["RpcSs"],
            "NT AUTHORITY\\NetworkService",
            "netsvcs",
            r"%SystemRoot%\System32\termsrv.dll",
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_blocked_by_active_dependent() {
        let mut scm = ServiceControlManager::with_default_catalog();
        scm.boot_auto_start_services().unwrap();

        let h_scm = scm
            .open_sc_manager(None, None, SC_MANAGER_ALL_ACCESS)
            .unwrap();
        let h_rpc = scm
            .open_service(h_scm, "RpcSs", SERVICE_STOP | SERVICE_ENUMERATE_DEPENDENTS)
            .unwrap();

        let deps = scm
            .enum_dependent_services(h_rpc, EnumServiceStateFilter::Active)
            .unwrap();
        assert!(!deps.is_empty());

        let err = scm.control_service(h_rpc, ServiceControl::Stop).unwrap_err();
        assert!(matches!(err, ScmError::DependentServicesRunning(_)));
        assert_eq!(err.to_win32_error(), 1051);
    }

    #[test]
    fn access_rights_and_database_lock() {
        let mut scm = ServiceControlManager::with_default_catalog();
        let h_ro = scm
            .open_sc_manager(None, None, SC_MANAGER_CONNECT)
            .unwrap();
        assert_eq!(
            scm.lock_service_database(h_ro),
            Err(ScmError::AccessDenied)
        );

        let h_rw = scm
            .open_sc_manager(None, None, SC_MANAGER_ALL_ACCESS)
            .unwrap();
        scm.lock_service_database(h_rw).unwrap();
        assert!(scm.is_database_locked());
        assert_eq!(
            scm.lock_service_database(h_rw),
            Err(ScmError::DatabaseLocked)
        );
        scm.unlock_service_database(h_rw).unwrap();
        assert!(!scm.is_database_locked());
    }
}
