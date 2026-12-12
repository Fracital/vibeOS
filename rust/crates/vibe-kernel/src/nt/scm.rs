//! Windows NT Service Control Manager (`services.exe`) state machine:
//! service registration, dependency-ordered startup, state transitions, and registry sync.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::registry::{NtRegistry, RegValue};

pub const SERVICE_STOPPED: u32 = 0x0000_0001;
pub const SERVICE_START_PENDING: u32 = 0x0000_0002;
pub const SERVICE_STOP_PENDING: u32 = 0x0000_0003;
pub const SERVICE_RUNNING: u32 = 0x0000_0004;
pub const SERVICE_CONTINUE_PENDING: u32 = 0x0000_0005;
pub const SERVICE_PAUSE_PENDING: u32 = 0x0000_0006;
pub const SERVICE_PAUSED: u32 = 0x0000_0007;

pub const SERVICE_KERNEL_DRIVER: u32 = 0x0000_0001;
pub const SERVICE_FILE_SYSTEM_DRIVER: u32 = 0x0000_0002;
pub const SERVICE_WIN32_OWN_PROCESS: u32 = 0x0000_0010;
pub const SERVICE_WIN32_SHARE_PROCESS: u32 = 0x0000_0020;
pub const SERVICE_WIN32: u32 = 0x0000_0030;
pub const SERVICE_INTERACTIVE_PROCESS: u32 = 0x0000_0100;

pub const SERVICE_BOOT_START: u32 = 0x0000_0000;
pub const SERVICE_SYSTEM_START: u32 = 0x0000_0001;
pub const SERVICE_AUTO_START: u32 = 0x0000_0002;
pub const SERVICE_DEMAND_START: u32 = 0x0000_0003;
pub const SERVICE_DISABLED: u32 = 0x0000_0004;

pub const SERVICE_ERROR_IGNORE: u32 = 0x0000_0000;
pub const SERVICE_ERROR_NORMAL: u32 = 0x0000_0001;
pub const SERVICE_ERROR_SEVERE: u32 = 0x0000_0002;
pub const SERVICE_ERROR_CRITICAL: u32 = 0x0000_0003;

pub const SERVICE_CONTROL_STOP: u32 = 0x0000_0001;
pub const SERVICE_CONTROL_PAUSE: u32 = 0x0000_0002;
pub const SERVICE_CONTROL_CONTINUE: u32 = 0x0000_0003;
pub const SERVICE_CONTROL_INTERROGATE: u32 = 0x0000_0004;
pub const SERVICE_CONTROL_SHUTDOWN: u32 = 0x0000_0005;

pub const SERVICE_ACCEPT_STOP: u32 = 0x0000_0001;
pub const SERVICE_ACCEPT_PAUSE_CONTINUE: u32 = 0x0000_0002;
pub const SERVICE_ACCEPT_SHUTDOWN: u32 = 0x0000_0004;

pub const SC_MANAGER_ALL_ACCESS: u32 = 0x000f_003f;
pub const SERVICE_ALL_ACCESS: u32 = 0x000f_01ff;

pub const SCM_ERROR_SUCCESS: u32 = 0;
pub const SCM_ERROR_ACCESS_DENIED: u32 = 5;
pub const SCM_ERROR_INVALID_HANDLE: u32 = 6;
pub const SCM_ERROR_INVALID_PARAMETER: u32 = 87;
pub const SCM_ERROR_DEPENDENT_SERVICES_RUNNING: u32 = 1051;
pub const SCM_ERROR_INVALID_SERVICE_CONTROL: u32 = 1052;
pub const SCM_ERROR_SERVICE_ALREADY_RUNNING: u32 = 1056;
pub const SCM_ERROR_SERVICE_DISABLED: u32 = 1058;
pub const SCM_ERROR_CIRCULAR_DEPENDENCY: u32 = 1059;
pub const SCM_ERROR_SERVICE_DOES_NOT_EXIST: u32 = 1060;
pub const SCM_ERROR_SERVICE_CANNOT_ACCEPT_CTRL: u32 = 1061;
pub const SCM_ERROR_SERVICE_NOT_ACTIVE: u32 = 1062;
pub const SCM_ERROR_SERVICE_DEPENDENCY_FAIL: u32 = 1068;
pub const SCM_ERROR_SERVICE_MARKED_FOR_DELETE: u32 = 1072;
pub const SCM_ERROR_SERVICE_EXISTS: u32 = 1073;

pub type ScHandle = u32;

/// Canonical NT `HKLM\SYSTEM\CurrentControlSet\Control\ServiceGroupOrder\List`.
pub const SERVICE_GROUP_ORDER: &[&str] = &[
	"System Reserved",
	"Boot Bus Extender",
	"System Bus Extender",
	"SCSI miniport",
	"Primary Disk",
	"File System",
	"Event Log",
	"COM Infrastructure",
	"UIGroup",
	"LocalValidation",
	"PlugPlay",
	"PNP_TDI",
	"TDI",
	"NetBIOSGroup",
	"ShellSvcGroup",
	"SchedulerGroup",
	"NetworkProvider",
	"AudioGroup",
	"RemoteValidation",
	"NetDDEGroup",
	"Parallel arbitrator",
	"Extended Base",
	"Network",
	"Security",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceConfig {
	pub service_name: String,
	pub display_name: String,
	pub description: Option<String>,
	pub service_type: u32,
	pub start_type: u32,
	pub error_control: u32,
	pub binary_path_name: String,
	pub load_order_group: Option<String>,
	pub dependencies: Vec<String>,
	pub controls_accepted: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServiceStatusProcess {
	pub service_type: u32,
	pub current_state: u32,
	pub controls_accepted: u32,
	pub win32_exit_code: u32,
	pub service_specific_exit_code: u32,
	pub check_point: u32,
	pub wait_hint: u32,
	pub process_id: u32,
	pub service_flags: u32,
}

#[derive(Debug, Clone)]
pub struct ServiceRecord {
	pub config: ServiceConfig,
	pub status: ServiceStatusProcess,
	pub marked_for_delete: bool,
	pub state_history: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScmBootReport {
	pub started: Vec<String>,
	pub failed: Vec<(String, u32)>,
	pub skipped: Vec<String>,
}

#[derive(Debug, Clone)]
enum ScmHandleKind {
	Manager,
	Service(String),
}

#[derive(Debug, Clone)]
struct ScmHandleEntry {
	kind: ScmHandleKind,
	#[allow(dead_code)]
	desired_access: u32,
}

pub struct ServiceControlManager {
	next_handle: ScHandle,
	next_pid: u32,
	handles: BTreeMap<ScHandle, ScmHandleEntry>,
	services: BTreeMap<String, ServiceRecord>,
}

impl Default for ServiceControlManager {
	fn default() -> Self {
		Self::new()
	}
}

impl ServiceControlManager {
	pub fn new() -> Self {
		Self {
			next_handle: 0x1000,
			next_pid: 600,
			handles: BTreeMap::new(),
			services: BTreeMap::new(),
		}
	}

	fn alloc_handle(&mut self, kind: ScmHandleKind, desired_access: u32) -> ScHandle {
		let h = self.next_handle;
		self.next_handle = self.next_handle.wrapping_add(4);
		self.handles.insert(h, ScmHandleEntry { kind, desired_access });
		h
	}

	pub fn open_sc_manager(&mut self, desired_access: u32) -> ScHandle {
		self.alloc_handle(ScmHandleKind::Manager, desired_access)
	}

	pub fn create_service(&mut self, scm_handle: ScHandle, config: ServiceConfig) -> Result<ScHandle, u32> {
		match self.handles.get(&scm_handle) {
			Some(ScmHandleEntry { kind: ScmHandleKind::Manager, .. }) => {}
			_ => return Err(SCM_ERROR_INVALID_HANDLE),
		}
		let name = config.service_name.trim();
		if name.is_empty() {
			return Err(SCM_ERROR_INVALID_PARAMETER);
		}
		let key = name.to_ascii_lowercase();
		if let Some(existing) = self.services.get(&key) {
			if existing.marked_for_delete {
				return Err(SCM_ERROR_SERVICE_MARKED_FOR_DELETE);
			}
			return Err(SCM_ERROR_SERVICE_EXISTS);
		}
		let status = ServiceStatusProcess {
			service_type: config.service_type,
			current_state: SERVICE_STOPPED,
			controls_accepted: 0,
			win32_exit_code: 0,
			service_specific_exit_code: 0,
			check_point: 0,
			wait_hint: 0,
			process_id: 0,
			service_flags: 0,
		};
		self.services.insert(
			key.clone(),
			ServiceRecord {
				config,
				status,
				marked_for_delete: false,
				state_history: vec![SERVICE_STOPPED],
			},
		);
		Ok(self.alloc_handle(ScmHandleKind::Service(key), SERVICE_ALL_ACCESS))
	}

	pub fn open_service(
		&mut self,
		scm_handle: ScHandle,
		service_name: &str,
		desired_access: u32,
	) -> Result<ScHandle, u32> {
		match self.handles.get(&scm_handle) {
			Some(ScmHandleEntry { kind: ScmHandleKind::Manager, .. }) => {}
			_ => return Err(SCM_ERROR_INVALID_HANDLE),
		}
		let key = service_name.trim().to_ascii_lowercase();
		if !self.services.contains_key(&key) {
			return Err(SCM_ERROR_SERVICE_DOES_NOT_EXIST);
		}
		Ok(self.alloc_handle(ScmHandleKind::Service(key), desired_access))
	}

	pub fn close_service_handle(&mut self, handle: ScHandle) -> u32 {
		let Some(entry) = self.handles.remove(&handle) else {
			return SCM_ERROR_INVALID_HANDLE;
		};
		if let ScmHandleKind::Service(key) = entry.kind {
			self.maybe_purge_deleted(&key);
		}
		SCM_ERROR_SUCCESS
	}

	fn service_key_for_handle(&self, handle: ScHandle) -> Result<String, u32> {
		match self.handles.get(&handle) {
			Some(ScmHandleEntry {
				kind: ScmHandleKind::Service(key),
				..
			}) => Ok(key.clone()),
			_ => Err(SCM_ERROR_INVALID_HANDLE),
		}
	}

	fn has_open_handles(&self, key: &str) -> bool {
		self.handles.values().any(|h| matches!(&h.kind, ScmHandleKind::Service(k) if k == key))
	}

	fn maybe_purge_deleted(&mut self, key: &str) {
		let can_purge = self
			.services
			.get(key)
			.is_some_and(|r| r.marked_for_delete && r.status.current_state == SERVICE_STOPPED)
			&& !self.has_open_handles(key);
		if can_purge {
			self.services.remove(key);
		}
	}

	pub fn delete_service(&mut self, service_handle: ScHandle) -> u32 {
		let key = match self.service_key_for_handle(service_handle) {
			Ok(k) => k,
			Err(e) => return e,
		};
		let Some(rec) = self.services.get_mut(&key) else {
			return SCM_ERROR_SERVICE_DOES_NOT_EXIST;
		};
		if rec.marked_for_delete {
			return SCM_ERROR_SERVICE_MARKED_FOR_DELETE;
		}
		rec.marked_for_delete = true;
		SCM_ERROR_SUCCESS
	}

	pub fn query_service_status(&self, service_handle: ScHandle) -> Result<ServiceStatusProcess, u32> {
		let key = self.service_key_for_handle(service_handle)?;
		self.services
			.get(&key)
			.map(|r| r.status)
			.ok_or(SCM_ERROR_SERVICE_DOES_NOT_EXIST)
	}

	pub fn query_service_config(&self, service_handle: ScHandle) -> Result<ServiceConfig, u32> {
		let key = self.service_key_for_handle(service_handle)?;
		self.services
			.get(&key)
			.map(|r| r.config.clone())
			.ok_or(SCM_ERROR_SERVICE_DOES_NOT_EXIST)
	}

	pub fn get_record(&self, service_name: &str) -> Option<&ServiceRecord> {
		self.services.get(&service_name.trim().to_ascii_lowercase())
	}

	pub fn start_service(&mut self, service_handle: ScHandle) -> u32 {
		let key = match self.service_key_for_handle(service_handle) {
			Ok(k) => k,
			Err(e) => return e,
		};
		let mut visiting = BTreeSet::new();
		self.start_service_by_key(&key, &mut visiting)
	}

	fn start_service_by_key(&mut self, key: &str, visiting: &mut BTreeSet<String>) -> u32 {
		let (state, start_type, marked, deps) = match self.services.get(key) {
			Some(r) => (
				r.status.current_state,
				r.config.start_type,
				r.marked_for_delete,
				r.config.dependencies.clone(),
			),
			None => return SCM_ERROR_SERVICE_DOES_NOT_EXIST,
		};
		if marked {
			return SCM_ERROR_SERVICE_MARKED_FOR_DELETE;
		}
		if state == SERVICE_RUNNING {
			return SCM_ERROR_SERVICE_ALREADY_RUNNING;
		}
		if start_type == SERVICE_DISABLED {
			return SCM_ERROR_SERVICE_DISABLED;
		}
		if !visiting.insert(key.to_string()) {
			return SCM_ERROR_CIRCULAR_DEPENDENCY;
		}

		for dep in deps {
			let dep_key = dep.trim().to_ascii_lowercase();
			if dep_key.is_empty() {
				continue;
			}
			if visiting.contains(&dep_key) {
				visiting.remove(key);
				return SCM_ERROR_CIRCULAR_DEPENDENCY;
			}
			let dep_state = self.services.get(&dep_key).map(|r| r.status.current_state);
			match dep_state {
				None => {
					visiting.remove(key);
					return SCM_ERROR_SERVICE_DEPENDENCY_FAIL;
				}
				Some(SERVICE_RUNNING) => {}
				Some(_) => {
					let err = self.start_service_by_key(&dep_key, visiting);
					if err != SCM_ERROR_SUCCESS && err != SCM_ERROR_SERVICE_ALREADY_RUNNING {
						visiting.remove(key);
						return if err == SCM_ERROR_CIRCULAR_DEPENDENCY {
							SCM_ERROR_CIRCULAR_DEPENDENCY
						} else {
							SCM_ERROR_SERVICE_DEPENDENCY_FAIL
						};
					}
				}
			}
		}

		visiting.remove(key);

		let pid = self.next_pid;
		self.next_pid += 4;
		if let Some(rec) = self.services.get_mut(key) {
			rec.status.current_state = SERVICE_START_PENDING;
			rec.state_history.push(SERVICE_START_PENDING);
			rec.status.current_state = SERVICE_RUNNING;
			rec.status.process_id = pid;
			rec.status.controls_accepted = rec.config.controls_accepted;
			rec.state_history.push(SERVICE_RUNNING);
		}
		SCM_ERROR_SUCCESS
	}

	pub fn control_service(
		&mut self,
		service_handle: ScHandle,
		control: u32,
	) -> Result<ServiceStatusProcess, u32> {
		let key = self.service_key_for_handle(service_handle)?;
		let (state, accepted) = match self.services.get(&key) {
			Some(r) => (r.status.current_state, r.status.controls_accepted),
			None => return Err(SCM_ERROR_SERVICE_DOES_NOT_EXIST),
		};

		match control {
			SERVICE_CONTROL_INTERROGATE => {
				if state == SERVICE_STOPPED {
					return Err(SCM_ERROR_SERVICE_NOT_ACTIVE);
				}
				Ok(self.services[&key].status)
			}
			SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
				if state == SERVICE_STOPPED {
					return Err(SCM_ERROR_SERVICE_NOT_ACTIVE);
				}
				let req_mask = if control == SERVICE_CONTROL_STOP {
					SERVICE_ACCEPT_STOP
				} else {
					SERVICE_ACCEPT_SHUTDOWN
				};
				if (accepted & req_mask) == 0 {
					return Err(SCM_ERROR_SERVICE_CANNOT_ACCEPT_CTRL);
				}
				// Check whether any active service depends on this service
				let has_active_dependent = self.services.iter().any(|(other_key, rec)| {
					other_key != &key
						&& rec.status.current_state != SERVICE_STOPPED
						&& rec
							.config
							.dependencies
							.iter()
							.any(|d| d.eq_ignore_ascii_case(&key))
				});
				if has_active_dependent {
					return Err(SCM_ERROR_DEPENDENT_SERVICES_RUNNING);
				}
				let rec = self.services.get_mut(&key).unwrap();
				rec.status.current_state = SERVICE_STOP_PENDING;
				rec.state_history.push(SERVICE_STOP_PENDING);
				rec.status.current_state = SERVICE_STOPPED;
				rec.status.process_id = 0;
				rec.status.controls_accepted = 0;
				rec.state_history.push(SERVICE_STOPPED);
				let status = rec.status;
				self.maybe_purge_deleted(&key);
				Ok(status)
			}
			SERVICE_CONTROL_PAUSE => {
				if state != SERVICE_RUNNING {
					return Err(SCM_ERROR_SERVICE_NOT_ACTIVE);
				}
				if (accepted & SERVICE_ACCEPT_PAUSE_CONTINUE) == 0 {
					return Err(SCM_ERROR_SERVICE_CANNOT_ACCEPT_CTRL);
				}
				let rec = self.services.get_mut(&key).unwrap();
				rec.status.current_state = SERVICE_PAUSE_PENDING;
				rec.state_history.push(SERVICE_PAUSE_PENDING);
				rec.status.current_state = SERVICE_PAUSED;
				rec.state_history.push(SERVICE_PAUSED);
				Ok(rec.status)
			}
			SERVICE_CONTROL_CONTINUE => {
				if state != SERVICE_PAUSED {
					return Err(SCM_ERROR_SERVICE_CANNOT_ACCEPT_CTRL);
				}
				if (accepted & SERVICE_ACCEPT_PAUSE_CONTINUE) == 0 {
					return Err(SCM_ERROR_SERVICE_CANNOT_ACCEPT_CTRL);
				}
				let rec = self.services.get_mut(&key).unwrap();
				rec.status.current_state = SERVICE_CONTINUE_PENDING;
				rec.state_history.push(SERVICE_CONTINUE_PENDING);
				rec.status.current_state = SERVICE_RUNNING;
				rec.state_history.push(SERVICE_RUNNING);
				Ok(rec.status)
			}
			_ => Err(SCM_ERROR_INVALID_SERVICE_CONTROL),
		}
	}

	/// Boots all `SERVICE_AUTO_START` services sorted by `SERVICE_GROUP_ORDER`.
	pub fn boot_auto_start_services(&mut self) -> ScmBootReport {
		let mut ordered: Vec<(usize, String)> = self
			.services
			.iter()
			.map(|(k, rec)| {
				let rank = rec
					.config
					.load_order_group
					.as_deref()
					.and_then(|g| SERVICE_GROUP_ORDER.iter().position(|x| x.eq_ignore_ascii_case(g)))
					.unwrap_or(SERVICE_GROUP_ORDER.len());
				(rank, k.clone())
			})
			.collect();
		ordered.sort();

		let mut report = ScmBootReport {
			started: Vec::new(),
			failed: Vec::new(),
			skipped: Vec::new(),
		};

		for (_, key) in ordered {
			let (name, start_type, state) = match self.services.get(&key) {
				Some(r) => (r.config.service_name.clone(), r.config.start_type, r.status.current_state),
				None => continue,
			};
			if start_type != SERVICE_AUTO_START {
				report.skipped.push(name);
				continue;
			}
			if state == SERVICE_RUNNING {
				continue;
			}
			let mut visiting = BTreeSet::new();
			let err = self.start_service_by_key(&key, &mut visiting);
			if err == SCM_ERROR_SUCCESS || err == SCM_ERROR_SERVICE_ALREADY_RUNNING {
				report.started.push(name);
			} else {
				report.failed.push((name, err));
			}
		}

		report
	}

	/// Writes every registered service configuration to `HKLM\SYSTEM\CurrentControlSet\Services\<Name>`.
	pub fn sync_to_registry(&self, registry: &mut NtRegistry) {
		for rec in self.services.values() {
			let path = format!("HKLM\\SYSTEM\\CurrentControlSet\\Services\\{}", rec.config.service_name);
			registry.set_value(&path, "DisplayName", RegValue::Sz(rec.config.display_name.clone()));
			registry.set_value(&path, "ImagePath", RegValue::ExpandSz(rec.config.binary_path_name.clone()));
			registry.set_value(&path, "Type", RegValue::Dword(rec.config.service_type));
			registry.set_value(&path, "Start", RegValue::Dword(rec.config.start_type));
			registry.set_value(&path, "ErrorControl", RegValue::Dword(rec.config.error_control));
			if let Some(group) = &rec.config.load_order_group {
				registry.set_value(&path, "Group", RegValue::Sz(group.clone()));
			}
			if !rec.config.dependencies.is_empty() {
				registry.set_value(
					&path,
					"DependOnService",
					RegValue::MultiSz(rec.config.dependencies.clone()),
				);
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn make_svc(name: &str, group: Option<&str>, deps: &[&str], start_type: u32) -> ServiceConfig {
		ServiceConfig {
			service_name: name.to_string(),
			display_name: name.to_string(),
			description: None,
			service_type: SERVICE_WIN32_OWN_PROCESS,
			start_type,
			error_control: SERVICE_ERROR_NORMAL,
			binary_path_name: format!("C:\\Windows\\System32\\{name}.exe"),
			load_order_group: group.map(|g| g.to_string()),
			dependencies: deps.iter().map(|d| d.to_string()).collect(),
			controls_accepted: SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_PAUSE_CONTINUE,
		}
	}

	#[test]
	fn scm_dependency_start_pause_continue_stop_and_registry_sync() {
		let mut scm = ServiceControlManager::new();
		let h_mgr = scm.open_sc_manager(SC_MANAGER_ALL_ACCESS);

		let h_rpc = scm
			.create_service(
				h_mgr,
				make_svc("RpcSs", Some("COM Infrastructure"), &[], SERVICE_AUTO_START),
			)
			.unwrap();
		let h_app = scm
			.create_service(
				h_mgr,
				make_svc("AppSvc", Some("Network"), &["RpcSs"], SERVICE_DEMAND_START),
			)
			.unwrap();

		// Starting AppSvc automatically starts its dependency RpcSs first
		assert_eq!(scm.start_service(h_app), SCM_ERROR_SUCCESS);
		assert_eq!(scm.query_service_status(h_rpc).unwrap().current_state, SERVICE_RUNNING);
		assert_eq!(scm.query_service_status(h_app).unwrap().current_state, SERVICE_RUNNING);

		// Stopping RpcSs while AppSvc is running fails with ERROR_DEPENDENT_SERVICES_RUNNING
		assert_eq!(
			scm.control_service(h_rpc, SERVICE_CONTROL_STOP),
			Err(SCM_ERROR_DEPENDENT_SERVICES_RUNNING)
		);

		// Pause and continue AppSvc
		assert_eq!(
			scm.control_service(h_app, SERVICE_CONTROL_PAUSE).unwrap().current_state,
			SERVICE_PAUSED
		);
		assert_eq!(
			scm.control_service(h_app, SERVICE_CONTROL_CONTINUE).unwrap().current_state,
			SERVICE_RUNNING
		);

		// Stop AppSvc, then RpcSs can stop
		assert_eq!(
			scm.control_service(h_app, SERVICE_CONTROL_STOP).unwrap().current_state,
			SERVICE_STOPPED
		);
		assert_eq!(
			scm.control_service(h_rpc, SERVICE_CONTROL_STOP).unwrap().current_state,
			SERVICE_STOPPED
		);

		let mut reg = NtRegistry::new();
		scm.sync_to_registry(&mut reg);
		assert_eq!(
			reg.get_value("HKLM\\SYSTEM\\CurrentControlSet\\Services\\RpcSs", "Start")
				.and_then(|v| v.as_dword()),
			Some(SERVICE_AUTO_START)
		);
	}

	#[test]
	fn scm_detects_circular_dependencies_and_boots_in_group_order() {
		let mut scm = ServiceControlManager::new();
		let h_mgr = scm.open_sc_manager(SC_MANAGER_ALL_ACCESS);

		let h_a = scm
			.create_service(h_mgr, make_svc("CycleA", None, &["CycleB"], SERVICE_DEMAND_START))
			.unwrap();
		let _h_b = scm
			.create_service(h_mgr, make_svc("CycleB", None, &["CycleA"], SERVICE_DEMAND_START))
			.unwrap();
		assert_eq!(scm.start_service(h_a), SCM_ERROR_CIRCULAR_DEPENDENCY);

		let _ = scm.create_service(
			h_mgr,
			make_svc("NetSvc", Some("Network"), &[], SERVICE_AUTO_START),
		);
		let _ = scm.create_service(
			h_mgr,
			make_svc("EventLog", Some("Event Log"), &[], SERVICE_AUTO_START),
		);
		let report = scm.boot_auto_start_services();
		assert_eq!(report.started, vec!["EventLog".to_string(), "NetSvc".to_string()]);
		assert!(report.failed.is_empty());
	}
}
