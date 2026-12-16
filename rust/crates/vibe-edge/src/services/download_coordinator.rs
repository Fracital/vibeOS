//! Faithful 1:1 port of `LegacyEdge/Services/DownloadCoordinator.cs` (lines 1-1029).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::models::{DownloadItem, LegacyDownloadState, StorageFileRef};
use crate::services::BrowserDataStore;
use crate::util::{Clock, Guid, extract_uri_scheme};

/// Mirrors `Windows.Networking.BackgroundTransfer.BackgroundTransferStatus` (L955-L970).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BackgroundTransferStatus {
    Idle,
    Running,
    PausedByApplication,
    PausedCostedNetwork,
    PausedNoNetwork,
    Completed,
    Canceled,
    Error,
    PausedRecoverableWebErrorStatus,
    PausedSystemPolicy,
}

/// Mirrors `Windows.Web.WebErrorStatus` cases mapped in `FriendlyWebError` (L1000-L1027).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WebErrorStatus {
    Unknown,
    HostNameNotResolved,
    ServerUnreachable,
    CannotConnect,
    Timeout,
    RequestTimeout,
    GatewayTimeout,
    Disconnected,
    ConnectionAborted,
    ConnectionReset,
    Unauthorized,
    ProxyAuthenticationRequired,
    Forbidden,
    NotFound,
    ServiceUnavailable,
    BadGateway,
    CertificateCommonNameIsIncorrect,
    CertificateExpired,
    CertificateContainsErrors,
    CertificateRevoked,
    CertificateIsInvalid,
    OperationCanceled,
}

/// Progress snapshot reported by an active `DownloadOperationHandle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadProgress {
    pub bytes_received: u64,
    pub total_bytes_to_receive: u64,
    pub status: BackgroundTransferStatus,
    pub current_web_error: Option<WebErrorStatus>,
}

/// Detached runtime handle for an active background download transfer
/// (mirrors `Windows.Networking.BackgroundTransfer.DownloadOperation`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadOperationHandle {
    pub guid: Guid,
    pub requested_uri: String,
    pub result_file: Option<StorageFileRef>,
    pub progress: DownloadProgress,
}

/// Event payload published whenever download snapshots change
/// (mirrors `DownloadSnapshotsChangedEventArgs`, L15-L27).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadSnapshotsChangedEvent {
    pub snapshots: Vec<DownloadItem>,
    pub changed_id: Option<String>,
}

/// Pluggable download transport (backed by Stomp / Wisp in production, or in-memory in tests).
pub trait DownloadTransport: Send + Sync {
    fn get_current_downloads(&self) -> Result<Vec<DownloadOperationHandle>, WebErrorStatus>;
    fn create_download(
        &self,
        source_url: &str,
        destination: &StorageFileRef,
    ) -> Result<DownloadOperationHandle, WebErrorStatus>;
    fn pause(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus>;
    fn resume(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus>;
    fn cancel(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus>;
    fn get_operation(&self, operation_guid: Guid) -> Option<DownloadOperationHandle>;
}

/// Pluggable future-access-list registry (mirrors `StorageApplicationPermissions.FutureAccessList`).
pub trait FutureAccessRegistry: Send + Sync {
    fn add_or_replace(&self, token: &str, file: StorageFileRef, metadata: &str)
    -> Result<(), String>;
    fn contains_item(&self, token: &str) -> bool;
    fn get_file(&self, token: &str) -> Option<StorageFileRef>;
    fn remove(&self, token: &str);
    fn delete_file(&self, token: &str) -> Result<(), String>;
    fn tokens(&self) -> Vec<String>;
}

/// Default in-memory `FutureAccessRegistry`.
#[derive(Debug, Default)]
pub struct InMemoryFutureAccessRegistry {
    entries: Mutex<BTreeMap<String, StorageFileRef>>,
}

impl InMemoryFutureAccessRegistry {
    pub fn new() -> Self {
        Self::default()
    }
}

impl FutureAccessRegistry for InMemoryFutureAccessRegistry {
    fn add_or_replace(
        &self,
        token: &str,
        file: StorageFileRef,
        _metadata: &str,
    ) -> Result<(), String> {
        let mut guard = self.entries.lock().map_err(|_| "fal lock poisoned")?;
        guard.insert(token.to_string(), file);
        Ok(())
    }

    fn contains_item(&self, token: &str) -> bool {
        self.entries
            .lock()
            .map(|g| g.contains_key(token))
            .unwrap_or(false)
    }

    fn get_file(&self, token: &str) -> Option<StorageFileRef> {
        self.entries.lock().ok()?.get(token).cloned()
    }

    fn remove(&self, token: &str) {
        if let Ok(mut guard) = self.entries.lock() {
            guard.remove(token);
        }
    }

    fn delete_file(&self, token: &str) -> Result<(), String> {
        let mut guard = self.entries.lock().map_err(|_| "fal lock poisoned")?;
        guard.remove(token);
        Ok(())
    }

    fn tokens(&self) -> Vec<String> {
        self.entries
            .lock()
            .map(|g| g.keys().cloned().collect())
            .unwrap_or_default()
    }
}

/// Default in-memory `DownloadTransport` for deterministic unit, differential, and WASM testing.
#[derive(Debug, Default)]
pub struct InMemoryDownloadTransport {
    operations: Mutex<HashMap<Guid, DownloadOperationHandle>>,
    init_error: Mutex<Option<WebErrorStatus>>,
}

impl InMemoryDownloadTransport {
    pub fn new() -> Self {
        Self::default()
    }

    /// Injects an error to be returned by `get_current_downloads`.
    pub fn set_init_error(&self, err: Option<WebErrorStatus>) {
        if let Ok(mut g) = self.init_error.lock() {
            *g = err;
        }
    }

    /// Directly inserts an existing operation (for testing startup reconciliation).
    pub fn insert_operation(&self, op: DownloadOperationHandle) {
        if let Ok(mut g) = self.operations.lock() {
            g.insert(op.guid, op);
        }
    }

    /// Updates progress on an active operation and returns the updated handle.
    pub fn set_progress(
        &self,
        guid: Guid,
        bytes_received: u64,
        total_bytes: u64,
        status: BackgroundTransferStatus,
        web_error: Option<WebErrorStatus>,
    ) -> Option<DownloadOperationHandle> {
        let mut g = self.operations.lock().ok()?;
        let op = g.get_mut(&guid)?;
        op.progress = DownloadProgress {
            bytes_received,
            total_bytes_to_receive: total_bytes,
            status,
            current_web_error: web_error,
        };
        Some(op.clone())
    }
}

impl DownloadTransport for InMemoryDownloadTransport {
    fn get_current_downloads(&self) -> Result<Vec<DownloadOperationHandle>, WebErrorStatus> {
        if let Ok(g) = self.init_error.lock()
            && let Some(err) = *g
        {
            return Err(err);
        }
        Ok(self
            .operations
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default())
    }

    fn create_download(
        &self,
        source_url: &str,
        destination: &StorageFileRef,
    ) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let handle = DownloadOperationHandle {
            guid: Guid::new_v4(),
            requested_uri: source_url.to_string(),
            result_file: Some(destination.clone()),
            progress: DownloadProgress {
                bytes_received: 0,
                total_bytes_to_receive: 0,
                status: BackgroundTransferStatus::Running,
                current_web_error: None,
            },
        };
        if let Ok(mut g) = self.operations.lock() {
            g.insert(handle.guid, handle.clone());
        }
        Ok(handle)
    }

    fn pause(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let mut g = self
            .operations
            .lock()
            .map_err(|_| WebErrorStatus::Unknown)?;
        let op = g.get_mut(&operation_guid).ok_or(WebErrorStatus::NotFound)?;
        op.progress.status = BackgroundTransferStatus::PausedByApplication;
        Ok(op.clone())
    }

    fn resume(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let mut g = self
            .operations
            .lock()
            .map_err(|_| WebErrorStatus::Unknown)?;
        let op = g.get_mut(&operation_guid).ok_or(WebErrorStatus::NotFound)?;
        op.progress.status = BackgroundTransferStatus::Running;
        Ok(op.clone())
    }

    fn cancel(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let mut g = self
            .operations
            .lock()
            .map_err(|_| WebErrorStatus::Unknown)?;
        let op = g.get_mut(&operation_guid).ok_or(WebErrorStatus::NotFound)?;
        op.progress.status = BackgroundTransferStatus::Canceled;
        Ok(op.clone())
    }

    fn get_operation(&self, operation_guid: Guid) -> Option<DownloadOperationHandle> {
        self.operations.lock().ok()?.get(&operation_guid).cloned()
    }
}

#[derive(Debug, Clone)]
struct RuntimeTransfer {
    item_id: String,
    operation: DownloadOperationHandle,
    user_cancel_requested: bool,
}

type SnapshotListener = Box<dyn Fn(&DownloadSnapshotsChangedEvent) + Send + Sync>;

struct CoordinatorState {
    records: HashMap<String, DownloadItem>,
    runtime_by_operation: HashMap<Guid, RuntimeTransfer>,
    observed_operation_ids: HashSet<Guid>,
    mutating_item_ids: HashSet<String>,
    initialized: bool,
    pending_creations: usize,
    last_initialization_error: Option<String>,
    last_progress_persisted_secs: i64,
    next_unique_suffix: u32,
}

/// Complete 1:1 port of `LegacyEdge.Services.DownloadCoordinator` (L29-L1028).
pub struct DownloadCoordinator {
    store: Arc<BrowserDataStore>,
    transport: Arc<dyn DownloadTransport>,
    fal: Arc<dyn FutureAccessRegistry>,
    clock: Arc<dyn Clock>,
    state: Mutex<CoordinatorState>,
    listeners: Mutex<Vec<SnapshotListener>>,
}

impl DownloadCoordinator {
    pub const MANAGED_TOKEN_PREFIX: &'static str = "LegacyEdge.Download.";
    pub const MAXIMUM_MANAGED_TRANSFERS: usize = 190;
    pub const PROGRESS_PERSISTENCE_INTERVAL_SECS: i64 = 1;

    /// Creates a new coordinator loading existing persisted records from `store` (L72-L80).
    pub fn new(
        store: Arc<BrowserDataStore>,
        transport: Arc<dyn DownloadTransport>,
        fal: Arc<dyn FutureAccessRegistry>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        let mut records = HashMap::new();
        for loaded in store.load_download_records() {
            let mut item = loaded.clone_snapshot();
            if Guid::try_parse(&item.id).is_none() {
                item.id = Guid::new_v4().to_hyphenated();
            }
            records.insert(item.id.clone(), item);
        }
        Self {
            store,
            transport,
            fal,
            clock,
            state: Mutex::new(CoordinatorState {
                records,
                runtime_by_operation: HashMap::new(),
                observed_operation_ids: HashSet::new(),
                mutating_item_ids: HashSet::new(),
                initialized: false,
                pending_creations: 0,
                last_initialization_error: None,
                last_progress_persisted_secs: i64::MIN,
                next_unique_suffix: 0,
            }),
            listeners: Mutex::new(Vec::new()),
        }
    }

    /// Registers a listener for `SnapshotsChanged` events (L84).
    pub fn on_snapshots_changed<F>(&self, listener: F)
    where
        F: Fn(&DownloadSnapshotsChangedEvent) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.listeners.lock() {
            guard.push(Box::new(listener));
        }
    }

    /// Mirrors `public bool IsInitialized` (L86-L89).
    pub fn is_initialized(&self) -> bool {
        self.state.lock().map(|g| g.initialized).unwrap_or(false)
    }

    /// Mirrors `public string LastInitializationError` (L91-L94).
    pub fn last_initialization_error(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.last_initialization_error.clone())
    }

    /// Mirrors `public IReadOnlyList<DownloadItem> GetSnapshots()` (L96-L99).
    pub fn get_snapshots(&self) -> Vec<DownloadItem> {
        self.state
            .lock()
            .map(|g| Self::create_snapshots_locked(&g))
            .unwrap_or_default()
    }

    /// Mirrors `public DownloadItem GetSnapshot(string id)` (L101-L106).
    pub fn get_snapshot(&self, id: &str) -> Option<DownloadItem> {
        if id.trim().is_empty() {
            return None;
        }
        self.state
            .lock()
            .ok()?
            .records
            .get(id)
            .map(DownloadItem::clone_snapshot)
    }

    /// Mirrors `public async Task InitializeAsync()` (L108-L144).
    pub fn initialize(&self) {
        if self.is_initialized() {
            return;
        }
        match self.reconcile_core() {
            Ok(()) => {
                if let Ok(mut g) = self.state.lock() {
                    g.initialized = true;
                    g.last_initialization_error = None;
                }
                self.cleanup_orphaned_managed_tokens();
                self.persist_now();
                self.publish_snapshots(None);
            }
            Err(err) => {
                if let Ok(mut g) = self.state.lock() {
                    g.initialized = false;
                    g.last_initialization_error = Some(Self::friendly_web_error(err).to_string());
                }
                self.publish_snapshots(None);
            }
        }
    }

    /// Mirrors `public async Task RefreshAsync()` (L146-L172).
    pub fn refresh(&self) {
        self.initialize();
        if !self.is_initialized() {
            return;
        }
        match self.reconcile_core() {
            Ok(()) => {
                if let Ok(mut g) = self.state.lock() {
                    g.last_initialization_error = None;
                }
                self.cleanup_orphaned_managed_tokens();
                self.persist_now();
                self.publish_snapshots(None);
            }
            Err(err) => {
                if let Ok(mut g) = self.state.lock() {
                    g.last_initialization_error = Some(Self::friendly_web_error(err).to_string());
                }
                self.publish_snapshots(None);
            }
        }
    }

    /// Mirrors `CreateDefaultDestinationAsync(string desiredFileName)` (L174-L179).
    pub fn create_default_destination(&self, desired_file_name: &str) -> StorageFileRef {
        let base = if desired_file_name.trim().is_empty() {
            "download"
        } else {
            desired_file_name.trim()
        };
        let suffix = self
            .state
            .lock()
            .map(|mut g| {
                g.next_unique_suffix += 1;
                g.next_unique_suffix
            })
            .unwrap_or(1);
        let name = if suffix == 1 {
            base.to_string()
        } else if let Some((stem, ext)) = base.rsplit_once('.') {
            format!("{stem} ({suffix}).{ext}")
        } else {
            format!("{base} ({suffix})")
        };
        StorageFileRef {
            path: format!("Downloads/{name}"),
            name,
            content_type: "application/octet-stream".to_string(),
        }
    }

    /// Mirrors `EnqueueAsync(Uri source, StorageFile destination)` (L181-L236).
    pub fn enqueue(
        &self,
        source_url: &str,
        destination: StorageFileRef,
    ) -> Result<DownloadItem, String> {
        Self::validate_source(source_url)?;
        self.ensure_initialized()?;

        let mut item = DownloadItem {
            id: Guid::new_v4().to_hyphenated(),
            title: destination.name.clone(),
            source_url: source_url.to_string(),
            file_token: String::new(),
            file_path: destination.path.clone(),
            operation_id: String::new(),
            added: self.clock.now_unix_seconds(),
            completed_at: None,
            state: LegacyDownloadState::Queued,
            bytes_received: 0,
            total_bytes: 0,
            error_message: None,
        };
        let item_id = item.id.clone();

        {
            let mut g = self.state.lock().map_err(|_| "coordinator lock poisoned")?;
            let active_count = g.records.values().filter(|r| r.is_active()).count();
            if active_count + g.pending_creations >= Self::MAXIMUM_MANAGED_TRANSFERS {
                return Err("Too many downloads are already active.".to_string());
            }
            g.pending_creations += 1;
        }

        match self.transport.create_download(source_url, &destination) {
            Ok(operation) => {
                {
                    let mut g = self.state.lock().map_err(|_| "coordinator lock poisoned")?;
                    item.operation_id = operation.guid.to_hyphenated();
                    item.state = Self::map_state(operation.progress.status);
                    g.records.insert(item_id.clone(), item);
                    Self::create_runtime_locked(&mut g, &item_id, operation);
                    if g.pending_creations > 0 {
                        g.pending_creations -= 1;
                    }
                }
                self.register_file_access(&item_id, &destination);
                self.persist_now();
                self.publish_snapshots(Some(item_id.clone()));
                Ok(self.get_snapshot(&item_id).unwrap_or_default())
            }
            Err(err) => {
                {
                    let mut g = self.state.lock().map_err(|_| "coordinator lock poisoned")?;
                    if g.pending_creations > 0 && !g.records.contains_key(&item_id) {
                        g.pending_creations -= 1;
                    }
                    g.records.entry(item_id.clone()).or_insert(item);
                }
                self.register_file_access(&item_id, &destination);
                self.mark_failed(&item_id, Self::friendly_web_error(err));
                Ok(self.get_snapshot(&item_id).unwrap_or_default())
            }
        }
    }

    /// Mirrors `Pause(string id)` (L245-L267).
    pub fn pause(&self, id: &str) -> bool {
        let op_guid = {
            let Ok(g) = self.state.lock() else {
                return false;
            };
            let Some(item) = g.records.get(id) else {
                return false;
            };
            if item.state != LegacyDownloadState::Running {
                return false;
            }
            match Self::find_runtime_for_item_locked(&g, id) {
                Some(rt) => rt.operation.guid,
                None => return false,
            }
        };

        match self.transport.pause(op_guid) {
            Ok(op) => {
                self.apply_operation_progress(id, &op, true);
                true
            }
            Err(_) => {
                if let Some(op) = self.transport.get_operation(op_guid) {
                    self.apply_operation_progress(id, &op, true);
                }
                false
            }
        }
    }

    /// Mirrors `Resume(string id)` (L271-L293).
    pub fn resume(&self, id: &str) -> bool {
        let op_guid = {
            let Ok(g) = self.state.lock() else {
                return false;
            };
            let Some(item) = g.records.get(id) else {
                return false;
            };
            if item.state != LegacyDownloadState::Paused {
                return false;
            }
            match Self::find_runtime_for_item_locked(&g, id) {
                Some(rt) => rt.operation.guid,
                None => return false,
            }
        };

        match self.transport.resume(op_guid) {
            Ok(op) => {
                self.apply_operation_progress(id, &op, true);
                true
            }
            Err(_) => {
                if let Some(op) = self.transport.get_operation(op_guid) {
                    self.apply_operation_progress(id, &op, true);
                }
                false
            }
        }
    }

    /// Mirrors `Cancel(string id)` (L297-L314).
    pub fn cancel(&self, id: &str) -> bool {
        let op_guid = {
            let Ok(mut g) = self.state.lock() else {
                return false;
            };
            let Some(item) = g.records.get(id) else {
                return false;
            };
            if !item.is_active() {
                return false;
            }
            let Some(op_guid) = Self::find_runtime_for_item_locked(&g, id).map(|r| r.operation.guid)
            else {
                return false;
            };
            if let Some(rt) = g.runtime_by_operation.get_mut(&op_guid) {
                rt.user_cancel_requested = true;
            }
            op_guid
        };

        match self.transport.cancel(op_guid) {
            Ok(_) => {
                self.finish_runtime(op_guid);
                self.mark_canceled(id);
                true
            }
            Err(_) => false,
        }
    }

    /// Mirrors `RetryAsync(string id, StorageFile replacementFile = null)` (L318-L418).
    pub fn retry(
        &self,
        id: &str,
        replacement_file: Option<StorageFileRef>,
    ) -> Result<Option<DownloadItem>, String> {
        self.ensure_initialized()?;
        if id.trim().is_empty() {
            return Ok(None);
        }

        let (snapshot, previous_state) = {
            let mut g = self.state.lock().map_err(|_| "coordinator lock poisoned")?;
            if g.mutating_item_ids.contains(id) {
                return Ok(None);
            }
            let Some(item) = g.records.get_mut(id) else {
                return Ok(None);
            };
            if !item.can_retry() {
                return Ok(None);
            }
            let snap = item.clone_snapshot();
            let prev = item.state;
            item.state = LegacyDownloadState::Queued;
            item.error_message = None;
            g.mutating_item_ids.insert(id.to_string());
            (snap, prev)
        };

        let result = (|| -> Result<Option<DownloadItem>, String> {
            self.persist_now();
            self.publish_snapshots(Some(id.to_string()));

            let destination = match replacement_file.or_else(|| self.resolve_file(id)) {
                Some(file) => file,
                None => {
                    self.restore_retry_state(id, previous_state, true);
                    return Ok(None);
                }
            };

            if Self::validate_source(&snapshot.source_url).is_err() {
                self.mark_failed(id, "The original download address is no longer valid.");
                return Ok(self.get_snapshot(id));
            }

            self.register_file_access(id, &destination);

            match self
                .transport
                .create_download(&snapshot.source_url, &destination)
            {
                Ok(operation) => {
                    {
                        let mut g = self.state.lock().map_err(|_| "coordinator lock poisoned")?;
                        if !g.mutating_item_ids.contains(id) {
                            return Ok(None);
                        }
                        if let Some(current) = g.records.get_mut(id) {
                            current.title = destination.name.clone();
                            current.file_path = destination.path.clone();
                            current.operation_id = operation.guid.to_hyphenated();
                            current.added = self.clock.now_unix_seconds();
                            current.completed_at = None;
                            current.bytes_received = 0;
                            current.total_bytes = 0;
                            current.error_message = None;
                            current.state = Self::map_state(operation.progress.status);
                        } else {
                            return Ok(None);
                        }
                        Self::create_runtime_locked(&mut g, id, operation);
                    }
                    self.persist_now();
                    self.publish_snapshots(Some(id.to_string()));
                    Ok(self.get_snapshot(id))
                }
                Err(err) => {
                    self.mark_failed(id, Self::friendly_web_error(err));
                    Ok(self.get_snapshot(id))
                }
            }
        })();

        if let Ok(mut g) = self.state.lock() {
            g.mutating_item_ids.remove(id);
        }
        result
    }

    /// Mirrors `RecordCompletedFile(StorageFile file, string source)` (L423-L443).
    pub fn record_completed_file(
        &self,
        file: StorageFileRef,
        source: Option<&str>,
    ) -> DownloadItem {
        let now = self.clock.now_unix_seconds();
        let item = DownloadItem {
            id: Guid::new_v4().to_hyphenated(),
            title: file.name.clone(),
            source_url: source.unwrap_or(&file.path).to_string(),
            file_token: String::new(),
            file_path: file.path.clone(),
            operation_id: String::new(),
            added: now,
            completed_at: Some(now),
            state: LegacyDownloadState::Completed,
            bytes_received: 0,
            total_bytes: 0,
            error_message: None,
        };
        let item_id = item.id.clone();
        if let Ok(mut g) = self.state.lock() {
            g.records.insert(item_id.clone(), item);
        }
        self.register_file_access(&item_id, &file);
        self.persist_now();
        self.publish_snapshots(Some(item_id.clone()));
        self.get_snapshot(&item_id).unwrap_or_default()
    }

    /// Mirrors `ResolveFileAsync(string id)` (L445-L484).
    pub fn resolve_file(&self, id: &str) -> Option<StorageFileRef> {
        if id.trim().is_empty() {
            return None;
        }
        let (token, runtime_file) = {
            let g = self.state.lock().ok()?;
            let item = g.records.get(id)?;
            let rt_file = Self::find_runtime_for_item_locked(&g, id)
                .and_then(|rt| rt.operation.result_file.clone());
            (item.file_token.clone(), rt_file)
        };

        if let Some(file) = runtime_file {
            self.register_file_access(id, &file);
            return Some(file);
        }

        if token.trim().is_empty() || !self.fal.contains_item(&token) {
            self.mark_missing_if_terminal(id);
            return None;
        }

        match self.fal.get_file(&token) {
            Some(file) => {
                if let Ok(mut g) = self.state.lock()
                    && let Some(current) = g.records.get_mut(id)
                {
                    current.file_path = file.path.clone();
                }
                Some(file)
            }
            None => {
                self.mark_missing_if_terminal(id);
                None
            }
        }
    }

    /// Mirrors `RemoveAsync(string id, bool deleteFile = false)` (L488-L526).
    pub fn remove(&self, id: &str, delete_file: bool) -> bool {
        if id.trim().is_empty() {
            return false;
        }
        let token = {
            let Ok(mut g) = self.state.lock() else {
                return false;
            };
            if g.mutating_item_ids.contains(id) {
                return false;
            }
            let Some(item) = g.records.get(id) else {
                return false;
            };
            if item.is_active() {
                return false;
            }
            let tok = item.file_token.clone();
            g.mutating_item_ids.insert(id.to_string());
            tok
        };

        let removed = (|| {
            if delete_file && !token.trim().is_empty() && self.fal.delete_file(&token).is_err() {
                return false;
            }
            {
                let Ok(mut g) = self.state.lock() else {
                    return false;
                };
                if g.records.get(id).is_none_or(DownloadItem::is_active) {
                    return false;
                }
                g.records.remove(id);
            }
            self.remove_file_access(&token);
            self.persist_now();
            self.publish_snapshots(Some(id.to_string()));
            true
        })();

        if let Ok(mut g) = self.state.lock() {
            g.mutating_item_ids.remove(id);
        }
        removed
    }

    /// Mirrors `ClearTerminalAsync()` (L531-L552).
    pub fn clear_terminal(&self) -> usize {
        let (count, tokens) = {
            let Ok(mut g) = self.state.lock() else {
                return 0;
            };
            let terminal_ids: Vec<(String, String)> = g
                .records
                .values()
                .filter(|item| item.is_terminal() && !g.mutating_item_ids.contains(&item.id))
                .map(|item| (item.id.clone(), item.file_token.clone()))
                .collect();
            let count = terminal_ids.len();
            let mut tokens = Vec::new();
            for (id, token) in terminal_ids {
                g.records.remove(&id);
                if !token.trim().is_empty() {
                    tokens.push(token);
                }
            }
            (count, tokens)
        };

        for token in tokens {
            self.remove_file_access(&token);
        }
        self.persist_now();
        self.publish_snapshots(None);
        count
    }

    /// Mirrors `FlushAsync()` (L554).
    pub fn flush(&self) {
        self.persist_now();
    }

    /// Delivers a live progress/completion update from the transport observer
    /// (mirrors `ObserveAsync` + `ApplyOperationProgress`, L648-L754).
    pub fn report_operation_update(&self, item_id: &str, operation: &DownloadOperationHandle) {
        self.apply_operation_progress(item_id, operation, false);
        match operation.progress.status {
            BackgroundTransferStatus::Completed => {
                self.complete(item_id, operation);
                self.finish_runtime(operation.guid);
            }
            BackgroundTransferStatus::Canceled => {
                self.mark_canceled(item_id);
                self.finish_runtime(operation.guid);
            }
            BackgroundTransferStatus::Error => {
                let msg = operation
                    .progress
                    .current_web_error
                    .map(Self::friendly_web_error)
                    .unwrap_or("The download failed.");
                self.mark_failed(item_id, msg);
                self.finish_runtime(operation.guid);
            }
            _ => {}
        }
    }

    /// Mirrors `TokenFor(string itemId)` (L887-L891).
    pub fn token_for(item_id: &str) -> String {
        let guid = Guid::try_parse(item_id).unwrap_or_else(Guid::new_v4);
        format!("{}{}", Self::MANAGED_TOKEN_PREFIX, guid.to_simple())
    }

    /// Mirrors `MapState(BackgroundTransferStatus status)` (L955-L970).
    pub fn map_state(status: BackgroundTransferStatus) -> LegacyDownloadState {
        match status {
            BackgroundTransferStatus::Idle => LegacyDownloadState::Queued,
            BackgroundTransferStatus::Running => LegacyDownloadState::Running,
            BackgroundTransferStatus::PausedByApplication => LegacyDownloadState::Paused,
            BackgroundTransferStatus::PausedNoNetwork => LegacyDownloadState::WaitingForNetwork,
            BackgroundTransferStatus::PausedCostedNetwork => {
                LegacyDownloadState::WaitingForUnmeteredNetwork
            }
            BackgroundTransferStatus::PausedSystemPolicy => LegacyDownloadState::PausedBySystem,
            BackgroundTransferStatus::PausedRecoverableWebErrorStatus => {
                LegacyDownloadState::WaitingToRetry
            }
            BackgroundTransferStatus::Completed => LegacyDownloadState::Completed,
            BackgroundTransferStatus::Canceled => LegacyDownloadState::Canceled,
            BackgroundTransferStatus::Error => LegacyDownloadState::Failed,
        }
    }

    /// Mirrors `ValidateSource(Uri source)` (L984-L991).
    pub fn validate_source(source_url: &str) -> Result<(), String> {
        let Some(scheme) = extract_uri_scheme(source_url) else {
            return Err("Only HTTP, HTTPS, and FTP downloads are supported.".to_string());
        };
        if matches!(scheme.as_str(), "http" | "https" | "ftp") {
            Ok(())
        } else {
            Err("Only HTTP, HTTPS, and FTP downloads are supported.".to_string())
        }
    }

    /// Mirrors `FriendlyWebError(WebErrorStatus status)` (L1000-L1027).
    pub fn friendly_web_error(status: WebErrorStatus) -> &'static str {
        match status {
            WebErrorStatus::HostNameNotResolved => "The server couldn't be found.",
            WebErrorStatus::ServerUnreachable | WebErrorStatus::CannotConnect => {
                "Couldn't connect to the server."
            }
            WebErrorStatus::Timeout
            | WebErrorStatus::RequestTimeout
            | WebErrorStatus::GatewayTimeout => "The connection timed out.",
            WebErrorStatus::Disconnected
            | WebErrorStatus::ConnectionAborted
            | WebErrorStatus::ConnectionReset => "The network connection was interrupted.",
            WebErrorStatus::Unauthorized | WebErrorStatus::ProxyAuthenticationRequired => {
                "Sign-in is required to download this file."
            }
            WebErrorStatus::Forbidden => "The server denied access to this file.",
            WebErrorStatus::NotFound => "The file wasn't found on the server.",
            WebErrorStatus::ServiceUnavailable | WebErrorStatus::BadGateway => {
                "The server is temporarily unavailable."
            }
            WebErrorStatus::CertificateCommonNameIsIncorrect
            | WebErrorStatus::CertificateExpired
            | WebErrorStatus::CertificateContainsErrors
            | WebErrorStatus::CertificateRevoked
            | WebErrorStatus::CertificateIsInvalid => {
                "The server's security certificate isn't valid."
            }
            WebErrorStatus::OperationCanceled => "The download was canceled.",
            WebErrorStatus::Unknown => "The download failed.",
        }
    }

    // -------------------------------------------------------------------------
    // Internal reconciliation, persistence, and FAL management
    // -------------------------------------------------------------------------

    fn ensure_initialized(&self) -> Result<(), String> {
        self.initialize();
        if !self.is_initialized() {
            return Err(self
                .last_initialization_error()
                .unwrap_or_else(|| "Downloads could not be initialized.".to_string()));
        }
        Ok(())
    }

    fn reconcile_core(&self) -> Result<(), WebErrorStatus> {
        let operations = self.transport.get_current_downloads()?;
        let mut current_ids = HashSet::new();

        for operation in operations {
            current_ids.insert(operation.guid);
            let op_id_str = operation.guid.to_hyphenated();
            let result_file = operation.result_file.clone();
            let record_id = {
                let mut g = self.state.lock().map_err(|_| WebErrorStatus::Unknown)?;
                let existing_id = g
                    .records
                    .values()
                    .find(|item| item.operation_id.eq_ignore_ascii_case(&op_id_str))
                    .map(|item| item.id.clone());

                let id = if let Some(id) = existing_id {
                    id
                } else {
                    let rec = DownloadItem {
                        id: Guid::new_v4().to_hyphenated(),
                        title: result_file
                            .as_ref()
                            .map(|f| f.name.clone())
                            .unwrap_or_else(|| "download".to_string()),
                        source_url: operation.requested_uri.clone(),
                        file_token: String::new(),
                        file_path: result_file
                            .as_ref()
                            .map(|f| f.path.clone())
                            .unwrap_or_default(),
                        operation_id: op_id_str.clone(),
                        added: self.clock.now_unix_seconds(),
                        completed_at: None,
                        state: LegacyDownloadState::Queued,
                        bytes_received: 0,
                        total_bytes: 0,
                        error_message: None,
                    };
                    let id = rec.id.clone();
                    g.records.insert(id.clone(), rec);
                    id
                };

                if let Some(rec) = g.records.get_mut(&id) {
                    self.update_from_operation_locked(rec, &operation);
                }
                Self::create_runtime_locked(&mut g, &id, operation);
                id
            };

            if let Some(file) = result_file {
                self.register_file_access(&record_id, &file);
            }
        }

        if let Ok(mut g) = self.state.lock() {
            let active_ids: Vec<String> = g
                .records
                .values()
                .filter(|item| item.is_active())
                .map(|item| item.id.clone())
                .collect();
            for id in active_ids {
                let has_op = g
                    .records
                    .get(&id)
                    .and_then(|r| Guid::try_parse(&r.operation_id))
                    .is_some_and(|guid| current_ids.contains(&guid));
                let has_runtime = Self::find_runtime_for_item_locked(&g, &id).is_some();
                if !has_op
                    && !has_runtime
                    && let Some(rec) = g.records.get_mut(&id)
                {
                    rec.state = LegacyDownloadState::Failed;
                    rec.error_message = Some("The transfer is no longer available.".to_string());
                }
            }
        }

        self.persist_now();
        self.publish_snapshots(None);
        Ok(())
    }

    fn create_runtime_locked(
        g: &mut CoordinatorState,
        item_id: &str,
        operation: DownloadOperationHandle,
    ) {
        if g.observed_operation_ids.contains(&operation.guid) {
            return;
        }
        g.observed_operation_ids.insert(operation.guid);
        g.runtime_by_operation.insert(
            operation.guid,
            RuntimeTransfer {
                item_id: item_id.to_string(),
                operation,
                user_cancel_requested: false,
            },
        );
    }

    fn find_runtime_for_item_locked<'a>(
        g: &'a CoordinatorState,
        item_id: &str,
    ) -> Option<&'a RuntimeTransfer> {
        g.runtime_by_operation
            .values()
            .find(|rt| rt.item_id == item_id)
    }

    fn finish_runtime(&self, op_guid: Guid) {
        if let Ok(mut g) = self.state.lock() {
            g.runtime_by_operation.remove(&op_guid);
        }
    }

    fn apply_operation_progress(
        &self,
        item_id: &str,
        operation: &DownloadOperationHandle,
        force_persist: bool,
    ) {
        let state_changed = {
            let Ok(mut g) = self.state.lock() else {
                return;
            };
            let Some(item) = g.records.get_mut(item_id) else {
                return;
            };
            let previous = item.state;
            self.update_from_operation_locked(item, operation);
            previous != item.state
        };
        self.persist_if_due(force_persist || state_changed);
        self.publish_snapshots(Some(item_id.to_string()));
    }

    fn update_from_operation_locked(
        &self,
        item: &mut DownloadItem,
        operation: &DownloadOperationHandle,
    ) {
        let progress = operation.progress;
        item.operation_id = operation.guid.to_hyphenated();
        item.bytes_received = progress.bytes_received;
        item.total_bytes = progress.total_bytes_to_receive;
        item.state = Self::map_state(progress.status);

        if item.state == LegacyDownloadState::WaitingToRetry {
            item.error_message = progress
                .current_web_error
                .map(|e| Self::friendly_web_error(e).to_string());
        } else if matches!(
            item.state,
            LegacyDownloadState::Running | LegacyDownloadState::Queued
        ) {
            item.error_message = None;
        }

        if item.state == LegacyDownloadState::Completed && item.completed_at.is_none() {
            item.completed_at = Some(self.clock.now_unix_seconds());
        }
    }

    fn complete(&self, item_id: &str, operation: &DownloadOperationHandle) {
        if let Some(ref file) = operation.result_file {
            self.register_file_access(item_id, file);
        }
        if let Ok(mut g) = self.state.lock()
            && let Some(item) = g.records.get_mut(item_id)
        {
            item.state = LegacyDownloadState::Completed;
            item.error_message = None;
            item.completed_at = Some(self.clock.now_unix_seconds());
            item.bytes_received = operation.progress.bytes_received;
            item.total_bytes = operation.progress.total_bytes_to_receive;
            if let Some(ref file) = operation.result_file {
                item.title = file.name.clone();
                item.file_path = file.path.clone();
            }
        }
        self.persist_now();
        self.publish_snapshots(Some(item_id.to_string()));
    }

    fn mark_canceled(&self, item_id: &str) {
        if let Ok(mut g) = self.state.lock()
            && let Some(item) = g.records.get_mut(item_id)
        {
            item.state = LegacyDownloadState::Canceled;
            item.error_message = None;
        }
        self.persist_now();
        self.publish_snapshots(Some(item_id.to_string()));
    }

    fn mark_failed(&self, item_id: &str, message: &str) {
        if let Ok(mut g) = self.state.lock()
            && let Some(item) = g.records.get_mut(item_id)
        {
            item.state = LegacyDownloadState::Failed;
            item.error_message = Some(if message.trim().is_empty() {
                "The download failed.".to_string()
            } else {
                message.to_string()
            });
        }
        self.persist_now();
        self.publish_snapshots(Some(item_id.to_string()));
    }

    fn mark_missing_if_terminal(&self, item_id: &str) {
        if let Ok(mut g) = self.state.lock() {
            let Some(item) = g.records.get_mut(item_id) else {
                return;
            };
            if item.is_active() {
                return;
            }
            item.state = LegacyDownloadState::Missing;
            item.error_message = None;
        }
        self.persist_now();
        self.publish_snapshots(Some(item_id.to_string()));
    }

    fn restore_retry_state(
        &self,
        item_id: &str,
        previous_state: LegacyDownloadState,
        destination_missing: bool,
    ) {
        if let Ok(mut g) = self.state.lock() {
            if Self::find_runtime_for_item_locked(&g, item_id).is_some() {
                return;
            }
            let Some(item) = g.records.get_mut(item_id) else {
                return;
            };
            item.state = if destination_missing {
                LegacyDownloadState::Missing
            } else {
                previous_state
            };
            item.error_message = if destination_missing {
                Some("Choose a new location to retry this download.".to_string())
            } else {
                None
            };
        }
        self.persist_now();
        self.publish_snapshots(Some(item_id.to_string()));
    }

    fn register_file_access(&self, item_id: &str, file: &StorageFileRef) -> bool {
        if item_id.trim().is_empty() {
            return false;
        }
        let token = Self::token_for(item_id);
        if self
            .fal
            .add_or_replace(&token, file.clone(), &file.name)
            .is_err()
        {
            if let Ok(mut g) = self.state.lock()
                && let Some(item) = g.records.get_mut(item_id)
            {
                item.file_path = file.path.clone();
            }
            return false;
        }

        let previous_token = {
            let Ok(mut g) = self.state.lock() else {
                return false;
            };
            let Some(item) = g.records.get_mut(item_id) else {
                if self.fal.contains_item(&token) {
                    self.fal.remove(&token);
                }
                return false;
            };
            let prev = item.file_token.clone();
            item.file_token = token.clone();
            item.file_path = file.path.clone();
            item.title = file.name.clone();
            prev
        };

        if !previous_token.trim().is_empty()
            && previous_token != token
            && self.fal.contains_item(&previous_token)
        {
            self.fal.remove(&previous_token);
        }
        true
    }

    fn remove_file_access(&self, token: &str) {
        if token.trim().is_empty() {
            return;
        }
        if self.fal.contains_item(token) {
            self.fal.remove(token);
        }
    }

    fn cleanup_orphaned_managed_tokens(&self) {
        let retained: HashSet<String> = self
            .state
            .lock()
            .map(|g| {
                g.records
                    .values()
                    .map(|i| i.file_token.clone())
                    .filter(|t| !t.trim().is_empty())
                    .collect()
            })
            .unwrap_or_default();

        for token in self.fal.tokens() {
            if token.starts_with(Self::MANAGED_TOKEN_PREFIX) && !retained.contains(&token) {
                self.fal.remove(&token);
            }
        }
    }

    fn persist_if_due(&self, force: bool) {
        let now = self.clock.now_unix_seconds();
        if let Ok(mut g) = self.state.lock() {
            if !force
                && now.saturating_sub(g.last_progress_persisted_secs)
                    < Self::PROGRESS_PERSISTENCE_INTERVAL_SECS
            {
                return;
            }
            g.last_progress_persisted_secs = now;
        }
        self.persist_now();
    }

    fn persist_now(&self) {
        let (records, pruned_tokens) = {
            let Ok(mut g) = self.state.lock() else {
                return;
            };
            let pruned = Self::prune_terminal_records_locked(&mut g);
            let recs: Vec<DownloadItem> = g
                .records
                .values()
                .map(DownloadItem::clone_snapshot)
                .collect();
            g.last_progress_persisted_secs = self.clock.now_unix_seconds();
            (recs, pruned)
        };

        self.store.replace_download_records(&records);
        for token in pruned_tokens {
            self.remove_file_access(&token);
        }
    }

    fn prune_terminal_records_locked(g: &mut CoordinatorState) -> Vec<String> {
        let mut terminal: Vec<(String, i64, String)> = g
            .records
            .values()
            .filter(|item| {
                item.is_terminal()
                    && Self::find_runtime_for_item_locked(g, &item.id).is_none()
                    && !g.mutating_item_ids.contains(&item.id)
            })
            .map(|item| {
                (
                    item.id.clone(),
                    item.completed_at.unwrap_or(item.added),
                    item.file_token.clone(),
                )
            })
            .collect();
        terminal.sort_by_key(|a| std::cmp::Reverse(a.1));
        let mut pruned_tokens = Vec::new();
        for (id, _, token) in terminal.into_iter().skip(BrowserDataStore::DOWNLOADS_LIMIT) {
            g.records.remove(&id);
            if !token.trim().is_empty() {
                pruned_tokens.push(token);
            }
        }
        pruned_tokens
    }

    fn create_snapshots_locked(g: &CoordinatorState) -> Vec<DownloadItem> {
        let mut items: Vec<DownloadItem> = g
            .records
            .values()
            .map(DownloadItem::clone_snapshot)
            .collect();
        items.sort_by_key(|a| std::cmp::Reverse(a.added));
        items
    }

    fn publish_snapshots(&self, changed_id: Option<String>) {
        let snapshots = self.get_snapshots();
        let event = DownloadSnapshotsChangedEvent {
            snapshots,
            changed_id,
        };
        if let Ok(guard) = self.listeners.lock() {
            for listener in guard.iter() {
                listener(&event);
            }
        }
    }
}
