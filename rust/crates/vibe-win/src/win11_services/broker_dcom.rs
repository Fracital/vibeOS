//! Windows 11 `BrokerInfrastructure` (`bisrv.dll`) and `DcomLaunch` / `rpcss.dll`
//! DCOM OXID Resolver (`IObjectExporter`).
//!
//! Provides zero-dependency in-memory background task registration and
//! session/trigger activation alongside DCOM OXID resolution, ping set
//! management, and local CLSID-to-endpoint activation.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;

// ============================================================================
// BrokerInfrastructure (bisrv.dll)
// ============================================================================

/// Trigger kind that causes `BrokerInfrastructure` to activate a background task.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum BackgroundTrigger {
    SystemEvent(String),
    TimeTrigger { interval_minutes: u32, one_shot: bool },
    SessionConnected,
    SessionDisconnected,
    NetworkStateChange,
    ToastNotificationAction(String),
    ApplicationTrigger(String),
}

/// Lifecycle state of a brokered background task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BackgroundTaskState {
    Registered,
    Activated,
    Running,
    Completed,
    Cancelled,
}

/// Registered background task descriptor in `BrokerInfrastructure`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundTaskRecord {
    pub task_id: u64,
    pub task_guid: String,
    pub name: String,
    pub package_family_name: String,
    pub entry_point: String,
    pub session_id: u32,
    pub trigger: BackgroundTrigger,
    pub state: BackgroundTaskState,
    pub activation_count: u64,
    pub last_activated_tick: Option<u64>,
}

/// Activation record emitted whenever `BrokerInfrastructure` launches a task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerActivationEvent {
    pub task_id: u64,
    pub task_guid: String,
    pub session_id: u32,
    pub reason: String,
    pub tick: u64,
}

/// Errors returned by `BrokerInfrastructure` (`bisrv.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrokerError {
    ServiceStopped,
    TaskNotFound(u64),
    InvalidParameter(String),
    SessionMismatch { expected: u32, actual: u32 },
}

impl fmt::Display for BrokerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ServiceStopped => write!(f, "BrokerInfrastructure is not running"),
            Self::TaskNotFound(id) => write!(f, "background task not found: {id}"),
            Self::InvalidParameter(msg) => write!(f, "invalid broker parameter: {msg}"),
            Self::SessionMismatch { expected, actual } => {
                write!(f, "session mismatch: expected {expected}, got {actual}")
            }
        }
    }
}

impl std::error::Error for BrokerError {}

/// Background Task Infrastructure Service (`BrokerInfrastructure` / `bisrv.dll`).
#[derive(Debug, Clone)]
pub struct BrokerInfrastructure {
    running: bool,
    tick: u64,
    next_task_id: u64,
    tasks: BTreeMap<u64, BackgroundTaskRecord>,
    activation_log: Vec<BrokerActivationEvent>,
}

impl Default for BrokerInfrastructure {
    fn default() -> Self {
        Self::new()
    }
}

impl BrokerInfrastructure {
    pub fn new() -> Self {
        Self {
            running: false,
            tick: 1,
            next_task_id: 1,
            tasks: BTreeMap::new(),
            activation_log: Vec::new(),
        }
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// Equivalent to `BiRegisterBackgroundTask` in `bisrv.dll`.
    pub fn bi_register_background_task(
        &mut self,
        name: impl Into<String>,
        package_family_name: impl Into<String>,
        entry_point: impl Into<String>,
        session_id: u32,
        trigger: BackgroundTrigger,
    ) -> Result<u64, BrokerError> {
        if !self.running {
            return Err(BrokerError::ServiceStopped);
        }
        let name = name.into();
        let entry_point = entry_point.into();
        if name.trim().is_empty() || entry_point.trim().is_empty() {
            return Err(BrokerError::InvalidParameter(
                "task name and entry_point must be non-empty".to_string(),
            ));
        }

        let task_id = self.next_task_id;
        self.next_task_id += 1;
        let task_guid = format!("{{B1000000-0000-4000-8000-{task_id:012X}}}");

        let rec = BackgroundTaskRecord {
            task_id,
            task_guid,
            name,
            package_family_name: package_family_name.into(),
            entry_point,
            session_id,
            trigger,
            state: BackgroundTaskState::Registered,
            activation_count: 0,
            last_activated_tick: None,
        };
        self.tasks.insert(task_id, rec);
        Ok(task_id)
    }

    /// Unregisters a background task by ID.
    pub fn bi_unregister_background_task(&mut self, task_id: u64) -> Result<(), BrokerError> {
        if !self.running {
            return Err(BrokerError::ServiceStopped);
        }
        self.tasks
            .remove(&task_id)
            .map(|_| ())
            .ok_or(BrokerError::TaskNotFound(task_id))
    }

    /// Equivalent to `BiActivateTask` in `bisrv.dll`.
    pub fn bi_activate_task(
        &mut self,
        task_id: u64,
        session_id: u32,
        reason: impl Into<String>,
    ) -> Result<BrokerActivationEvent, BrokerError> {
        if !self.running {
            return Err(BrokerError::ServiceStopped);
        }
        let task = self
            .tasks
            .get_mut(&task_id)
            .ok_or(BrokerError::TaskNotFound(task_id))?;

        // Session 0 tasks can be activated from any session; user-session tasks must match.
        if task.session_id != 0 && task.session_id != session_id {
            return Err(BrokerError::SessionMismatch {
                expected: task.session_id,
                actual: session_id,
            });
        }

        let now = self.tick;
        self.tick += 1;
        task.state = BackgroundTaskState::Running;
        task.activation_count += 1;
        task.last_activated_tick = Some(now);

        let ev = BrokerActivationEvent {
            task_id,
            task_guid: task.task_guid.clone(),
            session_id,
            reason: reason.into(),
            tick: now,
        };
        self.activation_log.push(ev.clone());
        Ok(ev)
    }

    /// Activates every task registered for `session_id` (or session 0) matching `trigger`.
    pub fn bi_activate_by_trigger(
        &mut self,
        session_id: u32,
        trigger: &BackgroundTrigger,
    ) -> Vec<BrokerActivationEvent> {
        if !self.running {
            return Vec::new();
        }
        let matching_ids: Vec<u64> = self
            .tasks
            .values()
            .filter(|t| {
                (t.session_id == 0 || t.session_id == session_id) && &t.trigger == trigger
            })
            .map(|t| t.task_id)
            .collect();

        let reason = format!("trigger:{trigger:?}");
        let mut events = Vec::with_capacity(matching_ids.len());
        for id in matching_ids {
            if let Ok(ev) = self.bi_activate_task(id, session_id, reason.clone()) {
                events.push(ev);
            }
        }
        events
    }

    /// Notifies the broker of a terminal session connect/disconnect transition.
    pub fn bi_notify_session_change(
        &mut self,
        session_id: u32,
        connected: bool,
    ) -> Vec<BrokerActivationEvent> {
        let trigger = if connected {
            BackgroundTrigger::SessionConnected
        } else {
            BackgroundTrigger::SessionDisconnected
        };
        self.bi_activate_by_trigger(session_id, &trigger)
    }

    /// Marks an active task as completed.
    pub fn bi_complete_task(&mut self, task_id: u64) -> Result<(), BrokerError> {
        if !self.running {
            return Err(BrokerError::ServiceStopped);
        }
        let task = self
            .tasks
            .get_mut(&task_id)
            .ok_or(BrokerError::TaskNotFound(task_id))?;
        task.state = BackgroundTaskState::Completed;
        Ok(())
    }

    /// Cancels a registered or running task.
    pub fn bi_cancel_task(&mut self, task_id: u64) -> Result<(), BrokerError> {
        if !self.running {
            return Err(BrokerError::ServiceStopped);
        }
        let task = self
            .tasks
            .get_mut(&task_id)
            .ok_or(BrokerError::TaskNotFound(task_id))?;
        task.state = BackgroundTaskState::Cancelled;
        Ok(())
    }

    pub fn bi_query_task(&self, task_id: u64) -> Option<&BackgroundTaskRecord> {
        self.tasks.get(&task_id)
    }

    pub fn bi_list_session_tasks(&self, session_id: u32) -> Vec<&BackgroundTaskRecord> {
        self.tasks
            .values()
            .filter(|t| t.session_id == session_id)
            .collect()
    }

    pub fn task_count(&self) -> usize {
        self.tasks.len()
    }

    pub fn activation_log(&self) -> &[BrokerActivationEvent] {
        &self.activation_log
    }
}

// ============================================================================
// DcomLaunch / rpcss.dll (IObjectExporter OXID Resolver)
// ============================================================================

/// RPC protocol tower IDs used in DCOM `STRINGBINDING`.
pub const TOWER_ID_NCACN_IP_TCP: u16 = 0x0007;
pub const TOWER_ID_NCALRPC: u16 = 0x0010;

/// Standard DCOM authentication service constants.
pub const RPC_C_AUTHN_NONE: u16 = 0;
pub const RPC_C_AUTHN_WINNT: u16 = 10;
pub const RPC_C_AUTHN_DEFAULT: u16 = 0xFFFF;

/// COM protocol version negotiated by `ResolveOxid2` and `ServerAlive2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ComVersion {
    pub major: u16,
    pub minor: u16,
}

impl Default for ComVersion {
    fn default() -> Self {
        Self { major: 5, minor: 7 }
    }
}

/// DCOM `STRINGBINDING` entry inside a `DUALSTRINGARRAY`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StringBinding {
    pub tower_id: u16,
    pub network_addr: String,
}

/// DCOM `SECURITYBINDING` entry inside a `DUALSTRINGARRAY`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityBinding {
    pub authn_svc: u16,
    pub authz_svc: u16,
    pub principal_name: String,
}

/// DCOM `DUALSTRINGARRAY` carrying string and security bindings.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DualStringArray {
    pub string_bindings: Vec<StringBinding>,
    pub security_bindings: Vec<SecurityBinding>,
}

/// Object Exporter Identifier (OXID) record hosted by `rpcss.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OxidRecord {
    pub oxid: u64,
    pub ipid_rem_unknown: String,
    pub authn_hint: u32,
    pub com_version: ComVersion,
    pub bindings: DualStringArray,
    pub server_pid: u32,
}

/// Ping set tracked by `SimplePing` and `ComplexPing`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PingSet {
    pub set_id: u64,
    pub oids: BTreeSet<u64>,
    pub sequence_num: u16,
    pub last_ping_tick: u64,
}

/// Result of `IObjectExporter::ResolveOxid2`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolveOxid2Result {
    pub bindings: DualStringArray,
    pub ipid_rem_unknown: String,
    pub authn_hint: u32,
    pub com_version: ComVersion,
}

/// Result of `IObjectExporter::ServerAlive2`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerAlive2Result {
    pub com_version: ComVersion,
    pub bindings: DualStringArray,
    pub reserved: u32,
}

/// Local CLSID-to-endpoint activation table entry for `DcomLaunch`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClsidActivationEntry {
    pub clsid: String,
    pub app_id: Option<String>,
    pub server_name: String,
    pub endpoint: String,
    pub oxid: u64,
    pub local_server_path: String,
    pub running_pid: Option<u32>,
}

/// Result of activating a local COM server via `DcomLaunch`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DcomActivationResult {
    pub clsid: String,
    pub oxid: u64,
    pub ipid: String,
    pub endpoint: String,
    pub pid: u32,
    pub launched_new_server: bool,
}

/// Errors returned by `DcomLaunch` / `rpcss.dll` OXID resolver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DcomError {
    ServiceStopped,
    InvalidOxid(u64),
    InvalidPingSet(u64),
    ClassNotRegistered(String),
    ProtocolSequenceNotSupported(Vec<u16>),
}

impl DcomError {
    /// Returns the corresponding Win32 / COM HRESULT or RPC status code.
    pub fn to_hresult(&self) -> u32 {
        match self {
            Self::ServiceStopped => 0x8007_0426,               // ERROR_SERVICE_NOT_ACTIVE
            Self::InvalidOxid(_) => 0x0000_0776,               // OR_INVALID_OXID
            Self::InvalidPingSet(_) => 0x0000_0777,            // OR_INVALID_SET
            Self::ClassNotRegistered(_) => 0x8004_0154,        // REGDB_E_CLASSNOTREG
            Self::ProtocolSequenceNotSupported(_) => 0x0000_06A7, // RPC_S_PROTSEQ_NOT_SUPPORTED
        }
    }
}

impl fmt::Display for DcomError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ServiceStopped => write!(f, "DcomLaunch / RpcSs is not running"),
            Self::InvalidOxid(oxid) => write!(f, "invalid OXID: 0x{oxid:016X}"),
            Self::InvalidPingSet(set_id) => write!(f, "invalid ping set: 0x{set_id:016X}"),
            Self::ClassNotRegistered(clsid) => write!(f, "CLSID not registered: {clsid}"),
            Self::ProtocolSequenceNotSupported(seqs) => {
                write!(f, "no matching RPC protocol sequence in {seqs:?}")
            }
        }
    }
}

impl std::error::Error for DcomError {}

fn normalize_clsid(clsid: &str) -> String {
    let trimmed = clsid.trim().to_ascii_uppercase();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        trimmed
    } else {
        format!("{{{trimmed}}}")
    }
}

/// Combined `DcomLaunch` and `rpcss.dll` (`IObjectExporter`) OXID Resolver.
#[derive(Debug, Clone)]
pub struct DcomOxidResolver {
    running: bool,
    tick: u64,
    next_oxid: u64,
    next_set_id: u64,
    next_pid: u32,
    oxids: BTreeMap<u64, OxidRecord>,
    ping_sets: BTreeMap<u64, PingSet>,
    clsids: HashMap<String, ClsidActivationEntry>,
    resolver_bindings: DualStringArray,
}

impl Default for DcomOxidResolver {
    fn default() -> Self {
        Self::with_win11_defaults()
    }
}

impl DcomOxidResolver {
    /// Creates an empty `DcomOxidResolver` with standard local `ncalrpc` bindings.
    pub fn empty() -> Self {
        Self {
            running: false,
            tick: 1,
            next_oxid: 0x1000_0000_0000_0001,
            next_set_id: 0x2000_0000_0000_0001,
            next_pid: 1200,
            oxids: BTreeMap::new(),
            ping_sets: BTreeMap::new(),
            clsids: HashMap::new(),
            resolver_bindings: DualStringArray {
                string_bindings: vec![
                    StringBinding {
                        tower_id: TOWER_ID_NCALRPC,
                        network_addr: "ncalrpc:[epmapper]".to_string(),
                    },
                    StringBinding {
                        tower_id: TOWER_ID_NCACN_IP_TCP,
                        network_addr: "127.0.0.1[135]".to_string(),
                    },
                ],
                security_bindings: vec![SecurityBinding {
                    authn_svc: RPC_C_AUTHN_WINNT,
                    authz_svc: 0xFFFF,
                    principal_name: String::new(),
                }],
            },
        }
    }

    /// Creates a `DcomOxidResolver` pre-seeded with critical Windows 11 local COM servers.
    pub fn with_win11_defaults() -> Self {
        let mut resolver = Self::empty();
        let defaults = [
            (
                "{C2F03A33-21F5-47FA-B4BB-156362A2F239}",
                "ImmersiveShell",
                "ncalrpc:[OLE-ImmersiveShell]",
                r"C:\Windows\explorer.exe",
            ),
            (
                "{45BA127D-10A8-46EA-8AB7-56EA9078943C}",
                "ApplicationActivationManager",
                "ncalrpc:[OLE-AppActivation]",
                r"C:\Windows\System32\RuntimeBroker.exe",
            ),
            (
                "{DCB00C01-570F-4A9B-8D69-199FDBA5723B}",
                "NetworkListManager",
                "ncalrpc:[OLE-NetProfm]",
                r"C:\Windows\System32\svchost.exe -k LocalService",
            ),
            (
                "{1D626470-6C9C-4E12-B1AA-8A3F4B4B0001}",
                "StateRepositoryService",
                "ncalrpc:[OLE-StateRepository]",
                r"C:\Windows\System32\svchost.exe -k appmodel",
            ),
            (
                "{D63B10C5-BB46-4990-A94F-E40B9D520160}",
                "RuntimeBroker",
                "ncalrpc:[OLE-RuntimeBroker]",
                r"C:\Windows\System32\RuntimeBroker.exe",
            ),
        ];

        for (clsid, name, endpoint, path) in defaults {
            let oxid = resolver.register_oxid_internal(endpoint, 0);
            resolver.register_clsid(ClsidActivationEntry {
                clsid: clsid.to_string(),
                app_id: Some(clsid.to_string()),
                server_name: name.to_string(),
                endpoint: endpoint.to_string(),
                oxid,
                local_server_path: path.to_string(),
                running_pid: None,
            });
        }
        resolver
    }

    pub fn start(&mut self) {
        self.running = true;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    fn register_oxid_internal(&mut self, endpoint: &str, server_pid: u32) -> u64 {
        let oxid = self.next_oxid;
        self.next_oxid += 1;
        let ipid = format!("{{00000131-0000-0000-C000-{oxid:012X}}}");
        let record = OxidRecord {
            oxid,
            ipid_rem_unknown: ipid,
            authn_hint: u32::from(RPC_C_AUTHN_WINNT),
            com_version: ComVersion::default(),
            bindings: DualStringArray {
                string_bindings: vec![StringBinding {
                    tower_id: TOWER_ID_NCALRPC,
                    network_addr: endpoint.to_string(),
                }],
                security_bindings: vec![SecurityBinding {
                    authn_svc: RPC_C_AUTHN_WINNT,
                    authz_svc: 0xFFFF,
                    principal_name: String::new(),
                }],
            },
            server_pid,
        };
        self.oxids.insert(oxid, record);
        oxid
    }

    /// Registers a new OXID in `rpcss` and returns its allocated OXID value.
    pub fn register_oxid(&mut self, endpoint: &str, server_pid: u32) -> Result<u64, DcomError> {
        if !self.running {
            return Err(DcomError::ServiceStopped);
        }
        Ok(self.register_oxid_internal(endpoint, server_pid))
    }

    /// `IObjectExporter::ResolveOxid2`: resolves an OXID to its RPC bindings and `IRemUnknown2` IPID.
    pub fn resolve_oxid2(
        &self,
        oxid: u64,
        requested_protseqs: &[u16],
    ) -> Result<ResolveOxid2Result, DcomError> {
        if !self.running {
            return Err(DcomError::ServiceStopped);
        }
        let rec = self
            .oxids
            .get(&oxid)
            .ok_or(DcomError::InvalidOxid(oxid))?;

        let filtered_bindings = if requested_protseqs.is_empty() {
            rec.bindings.string_bindings.clone()
        } else {
            let matching: Vec<StringBinding> = rec
                .bindings
                .string_bindings
                .iter()
                .filter(|b| requested_protseqs.contains(&b.tower_id))
                .cloned()
                .collect();
            if matching.is_empty() {
                return Err(DcomError::ProtocolSequenceNotSupported(
                    requested_protseqs.to_vec(),
                ));
            }
            matching
        };

        Ok(ResolveOxid2Result {
            bindings: DualStringArray {
                string_bindings: filtered_bindings,
                security_bindings: rec.bindings.security_bindings.clone(),
            },
            ipid_rem_unknown: rec.ipid_rem_unknown.clone(),
            authn_hint: rec.authn_hint,
            com_version: rec.com_version,
        })
    }

    /// `IObjectExporter::SimplePing`: refreshes the liveness lease of an existing ping set.
    pub fn simple_ping(&mut self, set_id: u64) -> Result<(), DcomError> {
        if !self.running {
            return Err(DcomError::ServiceStopped);
        }
        let now = self.tick;
        self.tick += 1;
        let set = self
            .ping_sets
            .get_mut(&set_id)
            .ok_or(DcomError::InvalidPingSet(set_id))?;
        set.last_ping_tick = now;
        Ok(())
    }

    /// `IObjectExporter::ComplexPing`: creates or modifies a ping set of OIDs.
    ///
    /// Pass `set_id == 0` to allocate a new ping set. Returns `(allocated_or_existing_set_id, ping_backoff_factor)`.
    pub fn complex_ping(
        &mut self,
        set_id: u64,
        sequence_num: u16,
        add_oids: &[u64],
        del_oids: &[u64],
    ) -> Result<(u64, u16), DcomError> {
        if !self.running {
            return Err(DcomError::ServiceStopped);
        }
        let now = self.tick;
        self.tick += 1;

        let effective_id = if set_id == 0 {
            let id = self.next_set_id;
            self.next_set_id += 1;
            self.ping_sets.insert(
                id,
                PingSet {
                    set_id: id,
                    oids: BTreeSet::new(),
                    sequence_num,
                    last_ping_tick: now,
                },
            );
            id
        } else {
            if !self.ping_sets.contains_key(&set_id) {
                return Err(DcomError::InvalidPingSet(set_id));
            }
            set_id
        };

        let set = self.ping_sets.get_mut(&effective_id).unwrap();
        set.sequence_num = sequence_num;
        set.last_ping_tick = now;
        for &oid in add_oids {
            set.oids.insert(oid);
        }
        for &oid in del_oids {
            set.oids.remove(&oid);
        }
        Ok((effective_id, 0))
    }

    /// `IObjectExporter::ServerAlive2`: returns COM protocol version and OXID resolver bindings.
    pub fn server_alive2(&self) -> Result<ServerAlive2Result, DcomError> {
        if !self.running {
            return Err(DcomError::ServiceStopped);
        }
        Ok(ServerAlive2Result {
            com_version: ComVersion::default(),
            bindings: self.resolver_bindings.clone(),
            reserved: 0,
        })
    }

    /// Inserts or updates a local CLSID -> endpoint binding entry.
    pub fn register_clsid(&mut self, mut entry: ClsidActivationEntry) {
        entry.clsid = normalize_clsid(&entry.clsid);
        self.clsids.insert(entry.clsid.clone(), entry);
    }

    /// Looks up a registered CLSID entry.
    pub fn lookup_clsid(&self, clsid: &str) -> Option<&ClsidActivationEntry> {
        self.clsids.get(&normalize_clsid(clsid))
    }

    /// `DcomActivation`: resolves a local CLSID to its endpoint and launches its host PID on demand.
    pub fn activate_clsid(&mut self, clsid: &str) -> Result<DcomActivationResult, DcomError> {
        if !self.running {
            return Err(DcomError::ServiceStopped);
        }
        let norm = normalize_clsid(clsid);
        let entry = self
            .clsids
            .get_mut(&norm)
            .ok_or_else(|| DcomError::ClassNotRegistered(norm.clone()))?;

        let (pid, launched_new_server) = match entry.running_pid {
            Some(pid) => (pid, false),
            None => {
                let pid = self.next_pid;
                self.next_pid += 4;
                entry.running_pid = Some(pid);
                (pid, true)
            }
        };

        let oxid = entry.oxid;
        let endpoint = entry.endpoint.clone();
        if let Some(oxid_rec) = self.oxids.get_mut(&oxid) {
            oxid_rec.server_pid = pid;
        }
        let ipid = self
            .oxids
            .get(&oxid)
            .map(|o| o.ipid_rem_unknown.clone())
            .unwrap_or_else(|| format!("{{00000131-0000-0000-C000-{oxid:012X}}}"));

        Ok(DcomActivationResult {
            clsid: norm,
            oxid,
            ipid,
            endpoint,
            pid,
            launched_new_server,
        })
    }

    pub fn ping_set(&self, set_id: u64) -> Option<&PingSet> {
        self.ping_sets.get(&set_id)
    }

    pub fn clsid_count(&self) -> usize {
        self.clsids.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broker_register_and_trigger_activation() {
        let mut bi = BrokerInfrastructure::new();
        bi.start();

        let t1 = bi
            .bi_register_background_task(
                "StartMenuTileSync",
                "Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy",
                "StartMenu.TileSyncTask",
                1,
                BackgroundTrigger::SessionConnected,
            )
            .unwrap();
        let t2 = bi
            .bi_register_background_task(
                "NetMonitor",
                "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy",
                "Shell.NetTask",
                0,
                BackgroundTrigger::NetworkStateChange,
            )
            .unwrap();

        let events = bi.bi_notify_session_change(1, true);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].task_id, t1);
        assert_eq!(
            bi.bi_query_task(t1).unwrap().state,
            BackgroundTaskState::Running
        );

        let net_ev = bi
            .bi_activate_task(t2, 1, "network-up")
            .expect("session 0 task activates from session 1");
        assert_eq!(net_ev.task_id, t2);
        bi.bi_complete_task(t2).unwrap();
        assert_eq!(
            bi.bi_query_task(t2).unwrap().state,
            BackgroundTaskState::Completed
        );
    }

    #[test]
    fn dcom_oxid_resolver_and_clsid_activation() {
        let mut dcom = DcomOxidResolver::with_win11_defaults();
        dcom.start();

        let alive = dcom.server_alive2().unwrap();
        assert_eq!(alive.com_version, ComVersion { major: 5, minor: 7 });
        assert!(!alive.bindings.string_bindings.is_empty());

        let act1 = dcom
            .activate_clsid("{C2F03A33-21F5-47FA-B4BB-156362A2F239}")
            .unwrap();
        assert!(act1.launched_new_server);
        assert_eq!(act1.endpoint, "ncalrpc:[OLE-ImmersiveShell]");

        let act2 = dcom
            .activate_clsid("c2f03a33-21f5-47fa-b4bb-156362a2f239")
            .unwrap();
        assert!(!act2.launched_new_server);
        assert_eq!(act2.pid, act1.pid);

        let resolved = dcom
            .resolve_oxid2(act1.oxid, &[TOWER_ID_NCALRPC])
            .unwrap();
        assert_eq!(
            resolved.bindings.string_bindings[0].network_addr,
            "ncalrpc:[OLE-ImmersiveShell]"
        );

        let (set_id, backoff) = dcom.complex_ping(0, 1, &[101, 102], &[]).unwrap();
        assert_eq!(backoff, 0);
        assert_eq!(dcom.ping_set(set_id).unwrap().oids.len(), 2);

        dcom.simple_ping(set_id).unwrap();
        dcom.complex_ping(set_id, 2, &[103], &[101]).unwrap();
        let oids = &dcom.ping_set(set_id).unwrap().oids;
        assert!(!oids.contains(&101));
        assert!(oids.contains(&102));
        assert!(oids.contains(&103));
    }
}
