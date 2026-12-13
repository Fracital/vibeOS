//! Zero-dependency safe Rust implementations of:
//! - `vssapi.dll`, `srclient.dll`, `wbengine.dll` (`VssBackupRestore`: VSS shadow copies, `SRSetRestorePointW`, Windows Backup Engine)
//! - `fveapi.dll`, `cscapi.dll`, `davclnt.dll`, `efsadu.dll`, `wevtfwd.dll` (`FveCscDavEfs`: BitLocker status, Offline Files cache, WebDAV URL <-> UNC conversion, EFS file encryption metadata, Event Forwarding)

use std::collections::BTreeMap;

/// Error type for backup, restore, encryption, offline files, WebDAV, and event forwarding DLLs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackupError {
    NotFound(String),
    InvalidState(String),
    InvalidUrl(String),
    InvalidUnc(String),
    AccessDenied(String),
    InvalidParameter(String),
}

// ============================================================================
// vssapi.dll + srclient.dll + wbengine.dll
// ============================================================================

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_DATA: u32 = 13;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VssSnapshotState {
    Preparing,
    Committed,
    Deleted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VssShadowCopy {
    pub snapshot_id: String,
    pub snapshot_set_id: String,
    pub volume_name: String,
    pub device_object: String,
    pub state: VssSnapshotState,
    pub pinned_files: BTreeMap<String, Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestorePointEventType {
    BeginSystemChange = 100,
    EndSystemChange = 101,
    BeginNestedSystemChange = 102,
    EndNestedSystemChange = 103,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestorePointType {
    ApplicationInstall = 0,
    ApplicationUninstall = 1,
    DeviceDriverInstall = 10,
    ModifySettings = 12,
    CancelledOperation = 13,
}

/// Rust counterpart of Win32 `RESTOREPOINTINFOW` (`srclient.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestorePointInfo {
    pub event_type: RestorePointEventType,
    pub restore_point_type: RestorePointType,
    pub sequence_number: u64,
    pub description: String,
}

/// Rust counterpart of Win32 `STATEMGRSTATUS` (`srclient.dll`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StateMgrStatus {
    pub n_status: u32,
    pub ll_sequence_number: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestorePointRecord {
    pub sequence_number: u64,
    pub restore_point_type: RestorePointType,
    pub description: String,
    pub completed: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WbBackupSet {
    pub backup_id: u64,
    pub target_path: String,
    pub volume_name: String,
    pub snapshot_id: String,
    pub total_bytes: u64,
    pub files: BTreeMap<String, Vec<u8>>,
}

/// Unified host for `vssapi.dll`, `srclient.dll`, and `wbengine.dll`.
#[derive(Debug, Default)]
pub struct VssBackupRestore {
    next_set_seq: u64,
    next_snap_seq: u64,
    active_sets: BTreeMap<String, Vec<String>>,
    snapshots: BTreeMap<String, VssShadowCopy>,
    next_rp_seq: u64,
    restore_points: Vec<RestorePointRecord>,
    next_backup_id: u64,
    backups: Vec<WbBackupSet>,
}

impl VssBackupRestore {
    pub fn new() -> Self {
        Self {
            next_set_seq: 1,
            next_snap_seq: 1,
            active_sets: BTreeMap::new(),
            snapshots: BTreeMap::new(),
            next_rp_seq: 1,
            restore_points: Vec::new(),
            next_backup_id: 1,
            backups: Vec::new(),
        }
    }

    // --- vssapi.dll ---

    /// `IVssBackupComponents::StartSnapshotSet`.
    pub fn start_snapshot_set(&mut self) -> String {
        let id = format!(
            "{{a1b2c3d4-0001-4000-8000-{:012x}}}",
            self.next_set_seq
        );
        self.next_set_seq += 1;
        self.active_sets.insert(id.clone(), Vec::new());
        id
    }

    /// `IVssBackupComponents::AddToSnapshotSet`: stages a volume and its point-in-time files.
    pub fn add_to_snapshot_set(
        &mut self,
        set_id: &str,
        volume_name: &str,
        files: BTreeMap<String, Vec<u8>>,
    ) -> Result<String, BackupError> {
        let list = self
            .active_sets
            .get_mut(set_id)
            .ok_or_else(|| BackupError::NotFound(format!("snapshot set {set_id}")))?;
        let seq = self.next_snap_seq;
        self.next_snap_seq += 1;
        let snapshot_id = format!("{{b2c3d4e5-0002-4000-8000-{seq:012x}}}");
        let device_object = format!(r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy{seq}");
        let copy = VssShadowCopy {
            snapshot_id: snapshot_id.clone(),
            snapshot_set_id: set_id.to_string(),
            volume_name: volume_name.to_string(),
            device_object,
            state: VssSnapshotState::Preparing,
            pinned_files: files,
        };
        list.push(snapshot_id.clone());
        self.snapshots.insert(snapshot_id.clone(), copy);
        Ok(snapshot_id)
    }

    /// `IVssBackupComponents::DoSnapshotSet`: commits all shadow copies in the set.
    pub fn do_snapshot_set(&mut self, set_id: &str) -> Result<Vec<VssShadowCopy>, BackupError> {
        let ids = self
            .active_sets
            .get(set_id)
            .cloned()
            .ok_or_else(|| BackupError::NotFound(format!("snapshot set {set_id}")))?;
        if ids.is_empty() {
            return Err(BackupError::InvalidState(
                "snapshot set has no volumes".to_string(),
            ));
        }
        let mut committed = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(snap) = self.snapshots.get_mut(&id) {
                snap.state = VssSnapshotState::Committed;
                committed.push(snap.clone());
            }
        }
        Ok(committed)
    }

    /// `IVssBackupComponents::DeleteSnapshots`.
    pub fn delete_snapshot(&mut self, snapshot_id: &str) -> Result<(), BackupError> {
        let snap = self
            .snapshots
            .get_mut(snapshot_id)
            .ok_or_else(|| BackupError::NotFound(snapshot_id.to_string()))?;
        snap.state = VssSnapshotState::Deleted;
        snap.pinned_files.clear();
        Ok(())
    }

    pub fn get_snapshot(&self, snapshot_id: &str) -> Option<&VssShadowCopy> {
        self.snapshots
            .get(snapshot_id)
            .filter(|s| s.state != VssSnapshotState::Deleted)
    }

    pub fn list_active_snapshots(&self) -> Vec<&VssShadowCopy> {
        self.snapshots
            .values()
            .filter(|s| s.state == VssSnapshotState::Committed)
            .collect()
    }

    // --- srclient.dll ---

    /// `SRSetRestorePointW`: creates or finalizes a Windows System Restore point.
    pub fn sr_set_restore_point_w(&mut self, info: &RestorePointInfo) -> StateMgrStatus {
        match info.event_type {
            RestorePointEventType::BeginSystemChange
            | RestorePointEventType::BeginNestedSystemChange => {
                let seq = self.next_rp_seq;
                self.next_rp_seq += 1;
                self.restore_points.push(RestorePointRecord {
                    sequence_number: seq,
                    restore_point_type: info.restore_point_type,
                    description: info.description.clone(),
                    completed: false,
                    cancelled: false,
                });
                StateMgrStatus {
                    n_status: ERROR_SUCCESS,
                    ll_sequence_number: seq,
                }
            }
            RestorePointEventType::EndSystemChange
            | RestorePointEventType::EndNestedSystemChange => {
                if let Some(rec) = self
                    .restore_points
                    .iter_mut()
                    .find(|r| r.sequence_number == info.sequence_number)
                {
                    if info.restore_point_type == RestorePointType::CancelledOperation {
                        rec.cancelled = true;
                        rec.completed = false;
                    } else {
                        rec.completed = true;
                    }
                    StateMgrStatus {
                        n_status: ERROR_SUCCESS,
                        ll_sequence_number: rec.sequence_number,
                    }
                } else {
                    StateMgrStatus {
                        n_status: ERROR_INVALID_DATA,
                        ll_sequence_number: 0,
                    }
                }
            }
        }
    }

    /// `SRRemoveRestorePoint`: deletes a restore point by sequence number.
    pub fn sr_remove_restore_point(&mut self, sequence_number: u64) -> u32 {
        let before = self.restore_points.len();
        self.restore_points
            .retain(|r| r.sequence_number != sequence_number);
        if self.restore_points.len() < before {
            ERROR_SUCCESS
        } else {
            ERROR_FILE_NOT_FOUND
        }
    }

    pub fn list_restore_points(&self) -> &[RestorePointRecord] {
        &self.restore_points
    }

    // --- wbengine.dll ---

    /// Executes a VSS-backed backup job and records a `WbBackupSet` (`wbengine.dll`).
    pub fn start_backup(
        &mut self,
        target_path: &str,
        volume_name: &str,
        files: BTreeMap<String, Vec<u8>>,
    ) -> Result<WbBackupSet, BackupError> {
        if target_path.is_empty() || volume_name.is_empty() {
            return Err(BackupError::InvalidParameter(
                "backup target and volume must be non-empty".to_string(),
            ));
        }
        let set_id = self.start_snapshot_set();
        let snap_id = self.add_to_snapshot_set(&set_id, volume_name, files)?;
        let committed = self.do_snapshot_set(&set_id)?;
        let snap = committed
            .into_iter()
            .find(|s| s.snapshot_id == snap_id)
            .ok_or_else(|| BackupError::InvalidState("missing committed snapshot".to_string()))?;
        let total_bytes: u64 = snap.pinned_files.values().map(|v| v.len() as u64).sum();
        let backup_id = self.next_backup_id;
        self.next_backup_id += 1;
        let record = WbBackupSet {
            backup_id,
            target_path: target_path.to_string(),
            volume_name: volume_name.to_string(),
            snapshot_id: snap_id,
            total_bytes,
            files: snap.pinned_files,
        };
        self.backups.push(record.clone());
        Ok(record)
    }

    /// Restores the archived file map from a previously completed backup set (`wbengine.dll`).
    pub fn restore_backup(&self, backup_id: u64) -> Result<BTreeMap<String, Vec<u8>>, BackupError> {
        self.backups
            .iter()
            .find(|b| b.backup_id == backup_id)
            .map(|b| b.files.clone())
            .ok_or_else(|| BackupError::NotFound(format!("backup {backup_id}")))
    }

    pub fn list_backups(&self) -> &[WbBackupSet] {
        &self.backups
    }
}

// ============================================================================
// fveapi.dll + cscapi.dll + davclnt.dll + efsadu.dll + wevtfwd.dll
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FveConversionStatus {
    FullyDecrypted = 0,
    FullyEncrypted = 1,
    EncryptionInProgress = 2,
    DecryptionInProgress = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FveEncryptionMethod {
    None = 0,
    Aes128 = 3,
    Aes256 = 4,
    XtsAes128 = 6,
    XtsAes256 = 7,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FveStatus {
    pub volume: String,
    pub conversion_status: FveConversionStatus,
    pub encryption_method: FveEncryptionMethod,
    pub encryption_percentage: u8,
    pub is_locked: bool,
    pub recovery_password_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CscCacheEntry {
    pub unc_path: String,
    pub pinned: bool,
    pub modified_offline: bool,
    pub data: Vec<u8>,
    pub sync_generation: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EfsCertificate {
    pub thumbprint: String,
    pub user_sid: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EfsFileRecord {
    pub path: String,
    pub encrypted: bool,
    pub users: Vec<EfsCertificate>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventForwardSubscription {
    pub name: String,
    pub collector_uri: String,
    pub channel: String,
    pub query_xpath: String,
    pub enabled: bool,
    pub forwarded_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForwardedEvent {
    pub subscription_name: String,
    pub channel: String,
    pub event_id: u32,
    pub provider: String,
    pub message: String,
}

/// Unified host for `fveapi.dll`, `cscapi.dll`, `davclnt.dll`, `efsadu.dll`, and `wevtfwd.dll`.
#[derive(Debug, Default)]
pub struct FveCscDavEfs {
    // fveapi.dll
    bitlocker: BTreeMap<String, FveStatus>,
    // cscapi.dll
    csc_enabled: bool,
    csc_active: bool,
    csc_sync_gen: u64,
    csc_cache: BTreeMap<String, CscCacheEntry>,
    // davclnt.dll
    dav_connections: BTreeMap<String, Option<String>>,
    // efsadu.dll
    efs_files: BTreeMap<String, EfsFileRecord>,
    // wevtfwd.dll
    subscriptions: BTreeMap<String, EventForwardSubscription>,
    forwarded_events: Vec<ForwardedEvent>,
}

impl FveCscDavEfs {
    pub fn new() -> Self {
        Self::default()
    }

    // --- fveapi.dll (BitLocker) ---

    /// `FveGetStatusW`: queries BitLocker conversion status for a volume.
    pub fn fve_get_status(&self, volume: &str) -> FveStatus {
        let key = volume.to_ascii_uppercase();
        self.bitlocker.get(&key).cloned().unwrap_or(FveStatus {
            volume: volume.to_string(),
            conversion_status: FveConversionStatus::FullyDecrypted,
            encryption_method: FveEncryptionMethod::None,
            encryption_percentage: 0,
            is_locked: false,
            recovery_password_id: None,
        })
    }

    pub fn fve_enable_encryption(
        &mut self,
        volume: &str,
        method: FveEncryptionMethod,
        recovery_password_id: &str,
    ) -> FveStatus {
        let status = FveStatus {
            volume: volume.to_string(),
            conversion_status: FveConversionStatus::FullyEncrypted,
            encryption_method: method,
            encryption_percentage: 100,
            is_locked: false,
            recovery_password_id: Some(recovery_password_id.to_string()),
        };
        self.bitlocker
            .insert(volume.to_ascii_uppercase(), status.clone());
        status
    }

    pub fn fve_lock_volume(&mut self, volume: &str) -> Result<(), BackupError> {
        let key = volume.to_ascii_uppercase();
        let st = self
            .bitlocker
            .get_mut(&key)
            .ok_or_else(|| BackupError::InvalidState("volume is not BitLocker encrypted".to_string()))?;
        if st.conversion_status != FveConversionStatus::FullyEncrypted {
            return Err(BackupError::InvalidState(
                "cannot lock unencrypted volume".to_string(),
            ));
        }
        st.is_locked = true;
        Ok(())
    }

    pub fn fve_unlock_volume(&mut self, volume: &str, recovery_password_id: &str) -> Result<(), BackupError> {
        let key = volume.to_ascii_uppercase();
        let st = self
            .bitlocker
            .get_mut(&key)
            .ok_or_else(|| BackupError::NotFound(volume.to_string()))?;
        if st.recovery_password_id.as_deref() != Some(recovery_password_id) {
            return Err(BackupError::AccessDenied(
                "BitLocker recovery password ID mismatch".to_string(),
            ));
        }
        st.is_locked = false;
        Ok(())
    }

    pub fn fve_disable_encryption(&mut self, volume: &str) -> FveStatus {
        self.bitlocker.remove(&volume.to_ascii_uppercase());
        self.fve_get_status(volume)
    }

    // --- cscapi.dll (Offline Files) ---

    /// `OfflineFilesEnable`.
    pub fn offline_files_enable(&mut self, enable: bool) -> bool {
        self.csc_enabled = enable;
        self.csc_active = enable;
        self.csc_enabled
    }

    /// `OfflineFilesQueryStatus`: returns `(active, enabled)`.
    pub fn offline_files_query_status(&self) -> (bool, bool) {
        (self.csc_active, self.csc_enabled)
    }

    pub fn csc_pin_file(&mut self, unc_path: &str, data: Vec<u8>) -> Result<(), BackupError> {
        if !self.csc_enabled {
            return Err(BackupError::InvalidState(
                "Offline Files (CSC) is disabled".to_string(),
            ));
        }
        let key = unc_path.to_ascii_lowercase();
        self.csc_cache.insert(
            key,
            CscCacheEntry {
                unc_path: unc_path.to_string(),
                pinned: true,
                modified_offline: false,
                data,
                sync_generation: self.csc_sync_gen,
            },
        );
        Ok(())
    }

    pub fn csc_read_cached(&self, unc_path: &str) -> Option<&[u8]> {
        self.csc_cache
            .get(&unc_path.to_ascii_lowercase())
            .map(|e| e.data.as_slice())
    }

    pub fn csc_write_offline(&mut self, unc_path: &str, data: Vec<u8>) -> Result<(), BackupError> {
        let key = unc_path.to_ascii_lowercase();
        let entry = self
            .csc_cache
            .get_mut(&key)
            .ok_or_else(|| BackupError::NotFound(unc_path.to_string()))?;
        entry.data = data;
        entry.modified_offline = true;
        Ok(())
    }

    pub fn csc_sync_all(&mut self) -> Vec<String> {
        self.csc_sync_gen += 1;
        let gen_id = self.csc_sync_gen;
        let mut synced = Vec::new();
        for entry in self.csc_cache.values_mut() {
            if entry.modified_offline {
                entry.modified_offline = false;
                entry.sync_generation = gen_id;
                synced.push(entry.unc_path.clone());
            }
        }
        synced
    }

    // --- davclnt.dll (WebDAV Mini-Redirector) ---

    /// `DavGetUNCFromHTTPPath`: converts `http(s)://host[:port]/path` to `\\host[@SSL][@port]\DavWWWRoot[\path]`.
    pub fn dav_get_unc_from_http_path(&self, http_url: &str) -> Result<String, BackupError> {
        let (is_ssl, rest) = if let Some(r) = http_url
            .strip_prefix("https://")
            .or_else(|| http_url.strip_prefix("HTTPS://"))
        {
            (true, r)
        } else if let Some(r) = http_url
            .strip_prefix("http://")
            .or_else(|| http_url.strip_prefix("HTTP://"))
        {
            (false, r)
        } else {
            return Err(BackupError::InvalidUrl(format!(
                "URL must start with http:// or https://: {http_url}"
            )));
        };

        let (authority, path_part) = match rest.find('/') {
            Some(idx) => (&rest[..idx], &rest[idx + 1..]),
            None => (rest, ""),
        };
        if authority.is_empty() {
            return Err(BackupError::InvalidUrl("missing host in WebDAV URL".to_string()));
        }

        let (host, port_opt) = match authority.rsplit_once(':') {
            Some((h, p)) if !h.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => {
                (h, Some(p))
            }
            _ => (authority, None),
        };

        let mut server = String::from(host);
        if is_ssl {
            server.push_str("@SSL");
            if let Some(port) = port_opt
                && port != "443"
            {
                server.push('@');
                server.push_str(port);
            }
        } else if let Some(port) = port_opt
            && port != "80"
        {
            server.push('@');
            server.push_str(port);
        }

        let trimmed = path_part.trim_matches('/');
        if trimmed.is_empty() {
            Ok(format!(r"\\{server}\DavWWWRoot"))
        } else {
            let win_path = trimmed.replace('/', "\\");
            Ok(format!(r"\\{server}\DavWWWRoot\{win_path}"))
        }
    }

    /// `DavGetHTTPFromUNCPath`: converts `\\host[@SSL][@port]\DavWWWRoot[\path]` back to an HTTP(S) URL.
    pub fn dav_get_http_from_unc_path(&self, unc_path: &str) -> Result<String, BackupError> {
        let rest = unc_path
            .strip_prefix(r"\\")
            .ok_or_else(|| BackupError::InvalidUnc("UNC path must start with \\\\".to_string()))?;
        let mut parts = rest.splitn(3, '\\');
        let server_spec = parts
            .next()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| BackupError::InvalidUnc("missing server component".to_string()))?;
        let share = parts
            .next()
            .ok_or_else(|| BackupError::InvalidUnc("missing DavWWWRoot share".to_string()))?;
        if !share.eq_ignore_ascii_case("DavWWWRoot") {
            return Err(BackupError::InvalidUnc(format!(
                "expected DavWWWRoot share, got {share}"
            )));
        }
        let subpath = parts.next().unwrap_or("");

        let mut tokens = server_spec.split('@');
        let host = tokens
            .next()
            .filter(|h| !h.is_empty())
            .ok_or_else(|| BackupError::InvalidUnc("missing host".to_string()))?;
        let mut is_ssl = false;
        let mut port: Option<&str> = None;
        for tok in tokens {
            if tok.eq_ignore_ascii_case("SSL") {
                is_ssl = true;
            } else if !tok.is_empty() && tok.chars().all(|c| c.is_ascii_digit()) {
                port = Some(tok);
            } else {
                return Err(BackupError::InvalidUnc(format!(
                    "unrecognized WebDAV server qualifier: @{tok}"
                )));
            }
        }

        let scheme = if is_ssl { "https" } else { "http" };
        let authority = match port {
            Some(p) => format!("{host}:{p}"),
            None => host.to_string(),
        };
        if subpath.is_empty() {
            Ok(format!("{scheme}://{authority}/"))
        } else {
            let web_path = subpath.replace('\\', "/");
            Ok(format!("{scheme}://{authority}/{web_path}"))
        }
    }

    /// `DavAddConnection`: registers a WebDAV connection and returns its mapped UNC path.
    pub fn dav_add_connection(
        &mut self,
        http_url: &str,
        local_drive: Option<&str>,
    ) -> Result<String, BackupError> {
        let unc = self.dav_get_unc_from_http_path(http_url)?;
        self.dav_connections
            .insert(unc.clone(), local_drive.map(ToString::to_string));
        Ok(unc)
    }

    /// `DavDeleteConnection`: removes an active WebDAV connection by UNC path.
    pub fn dav_delete_connection(&mut self, unc_path: &str) -> Result<(), BackupError> {
        self.dav_connections
            .remove(unc_path)
            .map(|_| ())
            .ok_or_else(|| BackupError::NotFound(unc_path.to_string()))
    }

    pub fn dav_list_connections(&self) -> Vec<(String, Option<String>)> {
        self.dav_connections
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    }

    // --- efsadu.dll (Encrypting File System Utility) ---

    pub fn efs_encrypt_file(&mut self, path: &str, owner: EfsCertificate) {
        let key = path.to_ascii_lowercase();
        self.efs_files.insert(
            key,
            EfsFileRecord {
                path: path.to_string(),
                encrypted: true,
                users: vec![owner],
            },
        );
    }

    pub fn efs_add_user(&mut self, path: &str, cert: EfsCertificate) -> Result<(), BackupError> {
        let rec = self
            .efs_files
            .get_mut(&path.to_ascii_lowercase())
            .ok_or_else(|| BackupError::NotFound(path.to_string()))?;
        if !rec.users.iter().any(|u| u.thumbprint == cert.thumbprint) {
            rec.users.push(cert);
        }
        Ok(())
    }

    pub fn efs_remove_user(&mut self, path: &str, thumbprint: &str) -> Result<(), BackupError> {
        let rec = self
            .efs_files
            .get_mut(&path.to_ascii_lowercase())
            .ok_or_else(|| BackupError::NotFound(path.to_string()))?;
        if rec.users.len() <= 1 {
            return Err(BackupError::InvalidState(
                "cannot remove the last EFS authorized user".to_string(),
            ));
        }
        let before = rec.users.len();
        rec.users.retain(|u| u.thumbprint != thumbprint);
        if rec.users.len() == before {
            return Err(BackupError::NotFound(thumbprint.to_string()));
        }
        Ok(())
    }

    pub fn efs_query_users(&self, path: &str) -> Vec<&EfsCertificate> {
        self.efs_files
            .get(&path.to_ascii_lowercase())
            .filter(|r| r.encrypted)
            .map(|r| r.users.iter().collect())
            .unwrap_or_default()
    }

    pub fn efs_decrypt_file(&mut self, path: &str) -> Result<(), BackupError> {
        let rec = self
            .efs_files
            .get_mut(&path.to_ascii_lowercase())
            .ok_or_else(|| BackupError::NotFound(path.to_string()))?;
        rec.encrypted = false;
        Ok(())
    }

    // --- wevtfwd.dll (Windows Event Forwarding) ---

    pub fn wevt_create_subscription(
        &mut self,
        name: &str,
        collector_uri: &str,
        channel: &str,
        query_xpath: &str,
    ) {
        self.subscriptions.insert(
            name.to_string(),
            EventForwardSubscription {
                name: name.to_string(),
                collector_uri: collector_uri.to_string(),
                channel: channel.to_string(),
                query_xpath: query_xpath.to_string(),
                enabled: true,
                forwarded_count: 0,
            },
        );
    }

    pub fn wevt_forward_event(
        &mut self,
        channel: &str,
        event_id: u32,
        provider: &str,
        message: &str,
    ) -> usize {
        let mut delivered = 0usize;
        for sub in self.subscriptions.values_mut() {
            if sub.enabled && sub.channel.eq_ignore_ascii_case(channel) {
                sub.forwarded_count += 1;
                delivered += 1;
                self.forwarded_events.push(ForwardedEvent {
                    subscription_name: sub.name.clone(),
                    channel: channel.to_string(),
                    event_id,
                    provider: provider.to_string(),
                    message: message.to_string(),
                });
            }
        }
        delivered
    }

    pub fn wevt_disable_subscription(&mut self, name: &str) -> bool {
        if let Some(sub) = self.subscriptions.get_mut(name) {
            sub.enabled = false;
            true
        } else {
            false
        }
    }

    pub fn wevt_forwarded_events(&self) -> &[ForwardedEvent] {
        &self.forwarded_events
    }
}
