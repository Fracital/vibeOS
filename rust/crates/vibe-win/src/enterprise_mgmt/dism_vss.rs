//! DISM / Component-Based Servicing (`dism.exe`/`cbs`) and Volume Shadow Copy COM (`vssapi.dll`).
//!
//! Zero external crate dependencies, portable across `x86_64` and `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// Default Microsoft Software Shadow Copy Provider GUID.
pub const VSS_MS_SOFTWARE_PROVIDER_ID: &str = "{b5946137-7b9f-4925-af80-51abd60b20d5}";

/// HRESULT constants for VSS COM errors.
pub const VSS_E_BAD_STATE: u32 = 0x8004_2301;
pub const VSS_E_OBJECT_NOT_FOUND: u32 = 0x8004_2308;
pub const VSS_E_VOLUME_NOT_SUPPORTED: u32 = 0x8004_230C;
pub const E_INVALIDARG: u32 = 0x8007_0057;

// ============================================================================
// DISM / CBS Component-Based Servicing
// ============================================================================

/// State of a Windows optional feature (`DISM_PACKAGE_FEATURE_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FeatureState {
    NotPresent,
    UninstallPending,
    Staged,
    Removed,
    Installed,
    InstallPending,
    Superseded,
    PartiallyInstalled,
}

impl FeatureState {
    pub fn is_enabled(self) -> bool {
        matches!(self, Self::Installed | Self::InstallPending)
    }
}

/// A Windows optional feature managed by [`DismCbsEngine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OptionalFeature {
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub state: FeatureState,
    pub parents: Vec<String>,
    pub restart_required: bool,
}

/// State of a CBS package (`DISM_PACKAGE_FEATURE_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CbsPackageState {
    Installed,
    Staged,
    Superseded,
    Absent,
}

/// A Component-Based Servicing (CBS) package entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CbsPackage {
    pub identity: String,
    pub release_type: String,
    pub state: CbsPackageState,
    pub install_time: String,
    pub version: String,
}

/// A Windows Resource Protection (WRP) tracked system file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtectedFileRecord {
    pub path: String,
    pub expected_hash: u64,
    pub current_hash: u64,
}

/// A single integrity violation reported by [`DismCbsEngine::sfc_scannow`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SfcViolation {
    pub path: String,
    pub expected_hash: u64,
    pub found_hash: u64,
    pub repaired: bool,
}

/// Summary returned by [`DismCbsEngine::sfc_scannow`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SfcScanReport {
    pub files_scanned: usize,
    pub violations: Vec<SfcViolation>,
    pub repaired_count: usize,
    pub integrity_clean: bool,
    pub summary_message: String,
}

/// Summary returned by [`DismCbsEngine::enable_feature`] and [`DismCbsEngine::disable_feature`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeatureChangeResult {
    pub feature: String,
    pub new_state: FeatureState,
    pub affected_features: Vec<String>,
    pub restart_required: bool,
}

/// Errors returned by [`DismCbsEngine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DismError {
    FeatureNotFound(String),
    MissingParentFeature {
        feature: String,
        parent: String,
    },
    DependentFeaturesEnabled {
        feature: String,
        dependents: Vec<String>,
    },
    CyclicDependency(String),
}

impl fmt::Display for DismError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::FeatureNotFound(name) => write!(f, "DISM feature not found: {name}"),
            Self::MissingParentFeature { feature, parent } => {
                write!(
                    f,
                    "cannot enable feature '{feature}' because parent feature '{parent}' is disabled"
                )
            }
            Self::DependentFeaturesEnabled {
                feature,
                dependents,
            } => write!(
                f,
                "cannot disable feature '{feature}' while dependent features are enabled: {}",
                dependents.join(", ")
            ),
            Self::CyclicDependency(name) => {
                write!(f, "cyclic parent dependency detected at feature '{name}'")
            }
        }
    }
}

impl std::error::Error for DismError {}

/// Deterministic 64-bit FNV-1a hash used by `sfc_scannow` for zero-dependency integrity checks.
pub fn fnv1a_64(data: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in data {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// Windows DISM and Component-Based Servicing (`dism.exe` / `cbs`) engine.
#[derive(Debug, Clone)]
pub struct DismCbsEngine {
    features: BTreeMap<String, OptionalFeature>,
    packages: Vec<CbsPackage>,
    protected_files: BTreeMap<String, ProtectedFileRecord>,
}

impl Default for DismCbsEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl DismCbsEngine {
    /// Creates a new DISM/CBS engine populated with standard Windows optional features,
    /// CBS packages, and WRP protected system files.
    pub fn new() -> Self {
        let mut engine = Self {
            features: BTreeMap::new(),
            packages: Vec::new(),
            protected_files: BTreeMap::new(),
        };

        let initial_features = [
            OptionalFeature {
                name: "NetFx3".to_string(),
                display_name: ".NET Framework 3.5 (includes .NET 2.0 and 3.0)".to_string(),
                description: "Legacy .NET Framework 2.0/3.0/3.5 runtime components.".to_string(),
                state: FeatureState::Staged,
                parents: Vec::new(),
                restart_required: false,
            },
            OptionalFeature {
                name: "NetFx4-AdvSrvs".to_string(),
                display_name: ".NET Framework 4.8 Advanced Services".to_string(),
                description: "Core .NET Framework 4.8 runtime and WCF/ASP.NET services.".to_string(),
                state: FeatureState::Installed,
                parents: Vec::new(),
                restart_required: false,
            },
            OptionalFeature {
                name: "NetFx4Extended-ASPNET45".to_string(),
                display_name: "ASP.NET 4.8".to_string(),
                description: "ASP.NET 4.8 web application hosting extensions.".to_string(),
                state: FeatureState::Staged,
                parents: vec!["NetFx4-AdvSrvs".to_string()],
                restart_required: false,
            },
            OptionalFeature {
                name: "VirtualMachinePlatform".to_string(),
                display_name: "Virtual Machine Platform".to_string(),
                description: "Enables platform support for lightweight virtual machines."
                    .to_string(),
                state: FeatureState::Staged,
                parents: Vec::new(),
                restart_required: true,
            },
            OptionalFeature {
                name: "Microsoft-Windows-Subsystem-Linux".to_string(),
                display_name: "Windows Subsystem for Linux".to_string(),
                description: "Provides services and environments for running Linux binaries."
                    .to_string(),
                state: FeatureState::Staged,
                parents: vec!["VirtualMachinePlatform".to_string()],
                restart_required: true,
            },
            OptionalFeature {
                name: "Containers".to_string(),
                display_name: "Containers".to_string(),
                description: "Provides services and tools to create and manage Windows containers."
                    .to_string(),
                state: FeatureState::Staged,
                parents: Vec::new(),
                restart_required: true,
            },
            OptionalFeature {
                name: "Containers-DisposableClientVM".to_string(),
                display_name: "Windows Sandbox".to_string(),
                description: "Lightweight isolated desktop environment.".to_string(),
                state: FeatureState::Staged,
                parents: vec![
                    "Containers".to_string(),
                    "VirtualMachinePlatform".to_string(),
                ],
                restart_required: true,
            },
        ];

        for feat in initial_features {
            engine.add_feature(feat);
        }

        engine.packages = vec![
            CbsPackage {
                identity: "Microsoft-Windows-Foundation-Package~31bf3856ad364e35~amd64~~10.0.22621.1"
                    .to_string(),
                release_type: "Foundation".to_string(),
                state: CbsPackageState::Installed,
                install_time: "2024-01-01T00:00:00Z".to_string(),
                version: "10.0.22621.1".to_string(),
            },
            CbsPackage {
                identity: "Microsoft-Windows-NetFx4-US-OC-Package~31bf3856ad364e35~amd64~~10.0.22621.1"
                    .to_string(),
                release_type: "Feature Pack".to_string(),
                state: CbsPackageState::Installed,
                install_time: "2024-01-01T00:00:00Z".to_string(),
                version: "10.0.22621.1".to_string(),
            },
            CbsPackage {
                identity: "Package_for_RollupFix~31bf3856ad364e35~amd64~~22621.3007.1.6"
                    .to_string(),
                release_type: "Security Update".to_string(),
                state: CbsPackageState::Installed,
                install_time: "2024-01-10T00:00:00Z".to_string(),
                version: "10.0.22621.3007".to_string(),
            },
            CbsPackage {
                identity: "Microsoft-Windows-Client-LanguagePack-Package~31bf3856ad364e35~amd64~en-US~10.0.22621.1"
                    .to_string(),
                release_type: "Language Pack".to_string(),
                state: CbsPackageState::Installed,
                install_time: "2024-01-01T00:00:00Z".to_string(),
                version: "10.0.22621.1".to_string(),
            },
        ];

        let wrp_files = [
            (r"C:\Windows\System32\ntdll.dll", b"vibeOS:ntdll:22621".as_slice()),
            (r"C:\Windows\System32\kernel32.dll", b"vibeOS:kernel32:22621".as_slice()),
            (r"C:\Windows\System32\user32.dll", b"vibeOS:user32:22621".as_slice()),
            (r"C:\Windows\System32\gdi32.dll", b"vibeOS:gdi32:22621".as_slice()),
            (r"C:\Windows\System32\advapi32.dll", b"vibeOS:advapi32:22621".as_slice()),
            (r"C:\Windows\System32\gpapi.dll", b"vibeOS:gpapi:22621".as_slice()),
            (r"C:\Windows\System32\wuapi.dll", b"vibeOS:wuapi:22621".as_slice()),
            (r"C:\Windows\System32\vssapi.dll", b"vibeOS:vssapi:22621".as_slice()),
        ];

        for (path, seed) in wrp_files {
            engine.register_protected_file(path, seed);
        }

        engine
    }

    pub fn add_feature(&mut self, feature: OptionalFeature) {
        self.features
            .insert(feature.name.to_ascii_lowercase(), feature);
    }

    pub fn get_features(&self) -> Vec<&OptionalFeature> {
        self.features.values().collect()
    }

    pub fn get_feature(&self, name: &str) -> Option<&OptionalFeature> {
        self.features.get(&name.to_ascii_lowercase())
    }

    /// Enables an optional feature. When `enable_parents` is true, recursively enables
    /// all required parent features in dependency order before enabling `name`.
    pub fn enable_feature(
        &mut self,
        name: &str,
        enable_parents: bool,
    ) -> Result<FeatureChangeResult, DismError> {
        let key = name.to_ascii_lowercase();
        if !self.features.contains_key(&key) {
            return Err(DismError::FeatureNotFound(name.to_string()));
        }

        let mut order: Vec<String> = Vec::new();
        let mut visiting: BTreeSet<String> = BTreeSet::new();
        let mut visited: BTreeSet<String> = BTreeSet::new();
        self.collect_parent_order(&key, &mut visiting, &mut visited, &mut order)?;

        let mut affected = Vec::new();
        let mut restart_required = false;

        // Every element in `order` except the last is a parent dependency.
        let target_idx = order.len().saturating_sub(1);
        for (idx, feat_key) in order.iter().enumerate() {
            let is_parent = idx < target_idx;
            let feat = self
                .features
                .get(feat_key)
                .ok_or_else(|| DismError::FeatureNotFound(feat_key.clone()))?;
            if feat.state.is_enabled() {
                continue;
            }
            if is_parent && !enable_parents {
                let target_name = self.features[&key].name.clone();
                return Err(DismError::MissingParentFeature {
                    feature: target_name,
                    parent: feat.name.clone(),
                });
            }
        }

        for feat_key in order {
            if let Some(feat) = self.features.get_mut(&feat_key)
                && !feat.state.is_enabled()
            {
                feat.state = FeatureState::Installed;
                restart_required |= feat.restart_required;
                affected.push(feat.name.clone());
            }
        }

        let canonical_name = self.features[&key].name.clone();
        Ok(FeatureChangeResult {
            feature: canonical_name,
            new_state: FeatureState::Installed,
            affected_features: affected,
            restart_required,
        })
    }

    fn collect_parent_order(
        &self,
        key: &str,
        visiting: &mut BTreeSet<String>,
        visited: &mut BTreeSet<String>,
        order: &mut Vec<String>,
    ) -> Result<(), DismError> {
        if visited.contains(key) {
            return Ok(());
        }
        if !visiting.insert(key.to_string()) {
            return Err(DismError::CyclicDependency(key.to_string()));
        }

        let feat = self
            .features
            .get(key)
            .ok_or_else(|| DismError::FeatureNotFound(key.to_string()))?;

        for parent in &feat.parents {
            let parent_key = parent.to_ascii_lowercase();
            if !self.features.contains_key(&parent_key) {
                return Err(DismError::FeatureNotFound(parent.clone()));
            }
            self.collect_parent_order(&parent_key, visiting, visited, order)?;
        }

        visiting.remove(key);
        visited.insert(key.to_string());
        order.push(key.to_string());
        Ok(())
    }

    /// Disables an optional feature. When `disable_dependents` is false, fails if any
    /// currently installed feature lists `name` as a parent dependency.
    pub fn disable_feature(
        &mut self,
        name: &str,
        disable_dependents: bool,
    ) -> Result<FeatureChangeResult, DismError> {
        let key = name.to_ascii_lowercase();
        let canonical_name = self
            .features
            .get(&key)
            .ok_or_else(|| DismError::FeatureNotFound(name.to_string()))?
            .name
            .clone();

        let enabled_dependents = self.collect_enabled_dependents(&key);
        if !enabled_dependents.is_empty() && !disable_dependents {
            return Err(DismError::DependentFeaturesEnabled {
                feature: canonical_name,
                dependents: enabled_dependents,
            });
        }

        let mut affected = Vec::new();
        let mut restart_required = false;

        for dep_name in enabled_dependents {
            let dep_key = dep_name.to_ascii_lowercase();
            if let Some(dep) = self.features.get_mut(&dep_key)
                && dep.state.is_enabled()
            {
                dep.state = FeatureState::Staged;
                restart_required |= dep.restart_required;
                affected.push(dep.name.clone());
            }
        }

        if let Some(feat) = self.features.get_mut(&key)
            && feat.state.is_enabled()
        {
            feat.state = FeatureState::Staged;
            restart_required |= feat.restart_required;
            affected.push(feat.name.clone());
        }

        Ok(FeatureChangeResult {
            feature: canonical_name,
            new_state: FeatureState::Staged,
            affected_features: affected,
            restart_required,
        })
    }

    fn collect_enabled_dependents(&self, root_key: &str) -> Vec<String> {
        let mut result = Vec::new();
        let mut queue = vec![root_key.to_string()];
        let mut seen = BTreeSet::new();
        seen.insert(root_key.to_string());

        while let Some(current) = queue.pop() {
            for (k, feat) in &self.features {
                if !feat.state.is_enabled() || seen.contains(k) {
                    continue;
                }
                if feat
                    .parents
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(&current))
                {
                    seen.insert(k.clone());
                    result.push(feat.name.clone());
                    queue.push(k.clone());
                }
            }
        }

        result
    }

    /// Returns the inventory of CBS packages (`dism /Online /Get-Packages`).
    pub fn get_packages(&self) -> &[CbsPackage] {
        &self.packages
    }

    /// Adds a CBS package record to the inventory.
    pub fn add_package(&mut self, package: CbsPackage) {
        self.packages.push(package);
    }

    /// Registers a WRP protected file with its pristine content bytes.
    pub fn register_protected_file(&mut self, path: &str, pristine_bytes: &[u8]) {
        let hash = fnv1a_64(pristine_bytes);
        self.protected_files.insert(
            path.to_ascii_lowercase(),
            ProtectedFileRecord {
                path: path.to_string(),
                expected_hash: hash,
                current_hash: hash,
            },
        );
    }

    /// Updates the observed on-disk bytes of a WRP tracked file (for testing or live verification).
    pub fn update_protected_file_bytes(&mut self, path: &str, observed_bytes: &[u8]) -> bool {
        if let Some(rec) = self.protected_files.get_mut(&path.to_ascii_lowercase()) {
            rec.current_hash = fnv1a_64(observed_bytes);
            true
        } else {
            false
        }
    }

    /// Runs System File Checker (`sfc /scannow`) over all WRP protected files.
    ///
    /// When `repair` is true, any corrupted files are restored from the CBS component store.
    pub fn sfc_scannow(&mut self, repair: bool) -> SfcScanReport {
        let files_scanned = self.protected_files.len();
        let mut violations = Vec::new();
        let mut repaired_count = 0usize;

        for rec in self.protected_files.values_mut() {
            if rec.current_hash != rec.expected_hash {
                let found_hash = rec.current_hash;
                let repaired = if repair {
                    rec.current_hash = rec.expected_hash;
                    repaired_count += 1;
                    true
                } else {
                    false
                };
                violations.push(SfcViolation {
                    path: rec.path.clone(),
                    expected_hash: rec.expected_hash,
                    found_hash,
                    repaired,
                });
            }
        }

        let integrity_clean = violations.is_empty() || repaired_count == violations.len();
        let summary_message = if violations.is_empty() {
            "Windows Resource Protection did not find any integrity violations.".to_string()
        } else if repaired_count == violations.len() {
            "Windows Resource Protection found corrupt files and successfully repaired them."
                .to_string()
        } else {
            "Windows Resource Protection found corrupt files but was unable to fix some of them."
                .to_string()
        };

        SfcScanReport {
            files_scanned,
            violations,
            repaired_count,
            integrity_clean,
            summary_message,
        }
    }
}

// ============================================================================
// Volume Shadow Copy Service COM (vssapi.dll / IVssBackupComponents)
// ============================================================================

/// Lifecycle state of [`VssBackupComponents`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VssBackupState {
    Uninitialized,
    Initialized,
    MetadataGathered,
    SnapshotSetStarted,
    SnapshotsAdded,
    SnapshotSetReady,
}

/// VSS snapshot status (`VSS_SNAPSHOT_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VssSnapshotState {
    Unknown,
    Preparing,
    Prepared,
    Precommitted,
    Committed,
    Created,
    Aborted,
    Deleted,
}

/// VSS backup type (`VSS_BACKUP_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VssBackupType {
    Full,
    Incremental,
    Differential,
    Copy,
    Log,
}

/// VSS writer state (`VSS_WRITER_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VssWriterState {
    Stable,
    WaitingForFreeze,
    WaitingForThaw,
    WaitingForBackupComplete,
}

/// Writer metadata returned by [`VssBackupComponents::gather_writer_metadata`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VssWriterMetadata {
    pub writer_id: String,
    pub instance_id: String,
    pub writer_name: String,
    pub state: VssWriterState,
    pub components: Vec<String>,
}

/// Snapshot properties returned by [`VssBackupComponents::get_snapshot_properties`]
/// (`VSS_SNAPSHOT_PROP`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VssSnapshotProperties {
    pub snapshot_id: String,
    pub snapshot_set_id: String,
    pub snapshots_count: u32,
    pub snapshot_device_object: String,
    pub original_volume_name: String,
    pub originating_machine: String,
    pub service_machine: String,
    pub exposed_name: Option<String>,
    pub provider_id: String,
    pub creation_timestamp: u64,
    pub status: VssSnapshotState,
}

/// Result returned by [`VssBackupComponents::delete_snapshots`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VssDeleteResult {
    pub deleted_snapshots: u32,
    pub non_deleted_snapshot_id: Option<String>,
}

/// Errors returned by [`VssBackupComponents`] (`vssapi.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VssError {
    BadState(&'static str),
    ObjectNotFound(String),
    VolumeNotSupported(String),
    InvalidArgument(String),
    EmptySnapshotSet,
}

impl VssError {
    pub fn hresult(&self) -> u32 {
        match self {
            Self::BadState(_) | Self::EmptySnapshotSet => VSS_E_BAD_STATE,
            Self::ObjectNotFound(_) => VSS_E_OBJECT_NOT_FOUND,
            Self::VolumeNotSupported(_) => VSS_E_VOLUME_NOT_SUPPORTED,
            Self::InvalidArgument(_) => E_INVALIDARG,
        }
    }
}

impl fmt::Display for VssError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadState(msg) => write!(f, "VSS_E_BAD_STATE: {msg}"),
            Self::ObjectNotFound(id) => write!(f, "VSS_E_OBJECT_NOT_FOUND: {id}"),
            Self::VolumeNotSupported(vol) => write!(f, "VSS_E_VOLUME_NOT_SUPPORTED: {vol}"),
            Self::InvalidArgument(msg) => write!(f, "E_INVALIDARG: {msg}"),
            Self::EmptySnapshotSet => {
                write!(f, "VSS_E_BAD_STATE: no volumes added to snapshot set")
            }
        }
    }
}

impl std::error::Error for VssError {}

#[derive(Debug, Clone)]
struct PendingSnapshot {
    snapshot_id: String,
    volume_name: String,
    provider_id: String,
}

/// Alias matching the `vssapi.dll` COM client role.
pub type VssComClient = VssBackupComponents;

/// Volume Shadow Copy Service COM interface (`IVssBackupComponents` in `vssapi.dll`).
#[derive(Debug, Clone)]
pub struct VssBackupComponents {
    state: VssBackupState,
    machine_name: String,
    backup_type: VssBackupType,
    select_components: bool,
    backup_bootable_state: bool,
    xml_metadata: Option<String>,
    writers: Vec<VssWriterMetadata>,
    active_set_id: Option<String>,
    pending_snapshots: Vec<PendingSnapshot>,
    snapshots: BTreeMap<String, VssSnapshotProperties>,
    next_guid_seq: u64,
    next_shadow_copy_num: u64,
    logical_clock: u64,
}

impl Default for VssBackupComponents {
    fn default() -> Self {
        Self::new()
    }
}

impl VssBackupComponents {
    /// Creates a new uninitialized `IVssBackupComponents` instance (`CreateVssBackupComponents`).
    pub fn new() -> Self {
        Self {
            state: VssBackupState::Uninitialized,
            machine_name: "VIBEOS-VM".to_string(),
            backup_type: VssBackupType::Full,
            select_components: false,
            backup_bootable_state: true,
            xml_metadata: None,
            writers: default_vss_writers(),
            active_set_id: None,
            pending_snapshots: Vec::new(),
            snapshots: BTreeMap::new(),
            next_guid_seq: 1,
            next_shadow_copy_num: 1,
            logical_clock: 1_704_067_200,
        }
    }

    pub fn state(&self) -> VssBackupState {
        self.state
    }

    fn alloc_guid(&mut self, tag: u16) -> String {
        let seq = self.next_guid_seq;
        self.next_guid_seq = self.next_guid_seq.saturating_add(1);
        format!("{{{:08x}-{:04x}-4000-8000-{:012x}}}", tag as u32, tag, seq)
    }

    /// `IVssBackupComponents::InitializeForBackup`.
    pub fn initialize_for_backup(&mut self, xml_metadata: Option<&str>) -> Result<(), VssError> {
        self.xml_metadata = xml_metadata.map(ToString::to_string);
        self.state = VssBackupState::Initialized;
        self.active_set_id = None;
        self.pending_snapshots.clear();
        Ok(())
    }

    /// `IVssBackupComponents::SetBackupState`.
    pub fn set_backup_state(
        &mut self,
        select_components: bool,
        backup_bootable_state: bool,
        backup_type: VssBackupType,
    ) -> Result<(), VssError> {
        if self.state == VssBackupState::Uninitialized {
            return Err(VssError::BadState("call initialize_for_backup first"));
        }
        self.select_components = select_components;
        self.backup_bootable_state = backup_bootable_state;
        self.backup_type = backup_type;
        Ok(())
    }

    /// `IVssBackupComponents::GatherWriterMetadata`.
    pub fn gather_writer_metadata(&mut self) -> Result<Vec<VssWriterMetadata>, VssError> {
        if self.state == VssBackupState::Uninitialized {
            return Err(VssError::BadState(
                "cannot gather writer metadata before initialize_for_backup",
            ));
        }
        self.state = VssBackupState::MetadataGathered;
        Ok(self.writers.clone())
    }

    /// `IVssBackupComponents::StartSnapshotSet`.
    pub fn start_snapshot_set(&mut self) -> Result<String, VssError> {
        match self.state {
            VssBackupState::Initialized
            | VssBackupState::MetadataGathered
            | VssBackupState::SnapshotSetReady => {}
            _ => {
                return Err(VssError::BadState(
                    "start_snapshot_set requires an initialized backup context with no pending set",
                ));
            }
        }

        let set_id = self.alloc_guid(0x5E70);
        self.active_set_id = Some(set_id.clone());
        self.pending_snapshots.clear();
        self.state = VssBackupState::SnapshotSetStarted;
        Ok(set_id)
    }

    /// `IVssBackupComponents::AddToSnapshotSet`.
    pub fn add_to_snapshot_set(
        &mut self,
        volume_name: &str,
        provider_id: Option<&str>,
    ) -> Result<String, VssError> {
        if !matches!(
            self.state,
            VssBackupState::SnapshotSetStarted | VssBackupState::SnapshotsAdded
        ) {
            return Err(VssError::BadState(
                "add_to_snapshot_set requires an active snapshot set from start_snapshot_set",
            ));
        }

        let trimmed = volume_name.trim();
        if trimmed.is_empty() {
            return Err(VssError::InvalidArgument(
                "volume_name must not be empty".to_string(),
            ));
        }
        if !is_supported_volume_path(trimmed) {
            return Err(VssError::VolumeNotSupported(trimmed.to_string()));
        }

        let snap_id = self.alloc_guid(0x5A90);
        let provider = provider_id
            .unwrap_or(VSS_MS_SOFTWARE_PROVIDER_ID)
            .to_string();
        self.pending_snapshots.push(PendingSnapshot {
            snapshot_id: snap_id.clone(),
            volume_name: trimmed.to_string(),
            provider_id: provider,
        });
        self.state = VssBackupState::SnapshotsAdded;
        Ok(snap_id)
    }

    /// `IVssBackupComponents::DoSnapshotSet`.
    ///
    /// Freezes writers, commits every volume added to the active snapshot set,
    /// and thaws writers back to `Stable`.
    pub fn do_snapshot_set(&mut self) -> Result<Vec<String>, VssError> {
        if self.state != VssBackupState::SnapshotsAdded {
            return Err(VssError::EmptySnapshotSet);
        }
        let set_id = self
            .active_set_id
            .clone()
            .ok_or(VssError::BadState("missing active snapshot set ID"))?;

        for writer in &mut self.writers {
            writer.state = VssWriterState::WaitingForFreeze;
        }

        let count = self.pending_snapshots.len() as u32;
        let pending = std::mem::take(&mut self.pending_snapshots);
        let mut created_ids = Vec::with_capacity(pending.len());

        for item in pending {
            let copy_num = self.next_shadow_copy_num;
            self.next_shadow_copy_num = self.next_shadow_copy_num.saturating_add(1);
            self.logical_clock = self.logical_clock.saturating_add(1);

            let props = VssSnapshotProperties {
                snapshot_id: item.snapshot_id.clone(),
                snapshot_set_id: set_id.clone(),
                snapshots_count: count,
                snapshot_device_object: format!(
                    r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy{copy_num}"
                ),
                original_volume_name: item.volume_name,
                originating_machine: self.machine_name.clone(),
                service_machine: self.machine_name.clone(),
                exposed_name: None,
                provider_id: item.provider_id,
                creation_timestamp: self.logical_clock,
                status: VssSnapshotState::Created,
            };

            self.snapshots
                .insert(item.snapshot_id.to_ascii_lowercase(), props);
            created_ids.push(item.snapshot_id);
        }

        for writer in &mut self.writers {
            writer.state = VssWriterState::Stable;
        }

        self.active_set_id = None;
        self.state = VssBackupState::SnapshotSetReady;
        Ok(created_ids)
    }

    /// `IVssBackupComponents::GetSnapshotProperties`.
    pub fn get_snapshot_properties(
        &self,
        snapshot_id: &str,
    ) -> Result<VssSnapshotProperties, VssError> {
        self.snapshots
            .get(&snapshot_id.to_ascii_lowercase())
            .cloned()
            .ok_or_else(|| VssError::ObjectNotFound(snapshot_id.to_string()))
    }

    /// Returns all currently live shadow copy snapshots.
    pub fn list_snapshots(&self) -> Vec<&VssSnapshotProperties> {
        self.snapshots.values().collect()
    }

    /// `IVssBackupComponents::DeleteSnapshots`.
    ///
    /// When `delete_set` is false, `source_object_id` is a single snapshot GUID.
    /// When `delete_set` is true, `source_object_id` is a snapshot set GUID and all
    /// snapshots belonging to that set are deleted.
    pub fn delete_snapshots(
        &mut self,
        source_object_id: &str,
        delete_set: bool,
    ) -> Result<VssDeleteResult, VssError> {
        if delete_set {
            let matching_keys: Vec<String> = self
                .snapshots
                .iter()
                .filter(|(_, props)| props.snapshot_set_id.eq_ignore_ascii_case(source_object_id))
                .map(|(k, _)| k.clone())
                .collect();
            if matching_keys.is_empty() {
                return Err(VssError::ObjectNotFound(source_object_id.to_string()));
            }
            for k in &matching_keys {
                self.snapshots.remove(k);
            }
            Ok(VssDeleteResult {
                deleted_snapshots: matching_keys.len() as u32,
                non_deleted_snapshot_id: None,
            })
        } else {
            let key = source_object_id.to_ascii_lowercase();
            if self.snapshots.remove(&key).is_some() {
                Ok(VssDeleteResult {
                    deleted_snapshots: 1,
                    non_deleted_snapshot_id: None,
                })
            } else {
                Err(VssError::ObjectNotFound(source_object_id.to_string()))
            }
        }
    }
}

fn is_supported_volume_path(vol: &str) -> bool {
    let bytes = vol.as_bytes();
    if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
        return true;
    }
    vol.starts_with(r"\\?\Volume{") && vol.ends_with(r"}\")
}

fn default_vss_writers() -> Vec<VssWriterMetadata> {
    vec![
        VssWriterMetadata {
            writer_id: "{e8132975-6f93-4464-a53e-1050253ae220}".to_string(),
            instance_id: "{00000001-0001-4000-8000-000000000001}".to_string(),
            writer_name: "System Writer".to_string(),
            state: VssWriterState::Stable,
            components: vec!["System Files".to_string()],
        },
        VssWriterMetadata {
            writer_id: "{afbab4a2-367d-4d15-a586-71dbb18f8485}".to_string(),
            instance_id: "{00000001-0001-4000-8000-000000000002}".to_string(),
            writer_name: "Registry Writer".to_string(),
            state: VssWriterState::Stable,
            components: vec!["Registry".to_string()],
        },
        VssWriterMetadata {
            writer_id: "{a6ad56c2-b509-4e6c-bb19-49d8f43532f0}".to_string(),
            instance_id: "{00000001-0001-4000-8000-000000000003}".to_string(),
            writer_name: "WMI Writer".to_string(),
            state: VssWriterState::Stable,
            components: vec!["WMI".to_string()],
        },
        VssWriterMetadata {
            writer_id: "{542da469-d3e1-473c-9f4f-7847f01fc64f}".to_string(),
            instance_id: "{00000001-0001-4000-8000-000000000004}".to_string(),
            writer_name: "COM+ REGDB Writer".to_string(),
            state: VssWriterState::Stable,
            components: vec!["COM+ REGDB".to_string()],
        },
    ]
}
