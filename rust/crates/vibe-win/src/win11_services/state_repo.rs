//! Windows 11 `StateRepository` and `AppXSvc` (AppX Deployment Service).
//!
//! Replaces the slow SQLite `StateRepository-Machine.srd` database that stalls
//! Windows 11 boot with an in-memory relational package store pre-seeded with
//! built-in Windows 11 inbox packages and indexed lookups by `PackageFamilyName`,
//! `PackageFullName`, `AppUserModelId` (AUMID), file extension, and protocol.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;

/// Target CPU architecture of an AppX / MSIX package.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PackageArchitecture {
    X86,
    X64,
    Arm64,
    Neutral,
}

impl PackageArchitecture {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::X86 => "x86",
            Self::X64 => "x64",
            Self::Arm64 => "arm64",
            Self::Neutral => "neutral",
        }
    }
}

impl fmt::Display for PackageArchitecture {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Four-part Windows package version (`major.minor.build.revision`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PackageVersion {
    pub major: u16,
    pub minor: u16,
    pub build: u16,
    pub revision: u16,
}

impl PackageVersion {
    pub const fn new(major: u16, minor: u16, build: u16, revision: u16) -> Self {
        Self {
            major,
            minor,
            build,
            revision,
        }
    }
}

impl fmt::Display for PackageVersion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}.{}.{}.{}",
            self.major, self.minor, self.build, self.revision
        )
    }
}

/// Lifecycle state of a package in `StateRepository`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PackageInstallState {
    Staged,
    Registered,
    Disabled,
    Removed,
}

/// Origin classification of a package.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PackageKind {
    Inbox,
    Framework,
    Store,
    Sideloaded,
    Resource,
}

/// Application entry declared inside an AppX package manifest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppEntry {
    pub aumid: String,
    pub app_id: String,
    pub display_name: String,
    pub executable: String,
    pub entry_point: String,
    pub file_type_associations: Vec<String>,
    pub protocol_associations: Vec<String>,
}

/// Relational row representing one package in `StateRepository`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageRecord {
    pub package_id: u64,
    pub name: String,
    pub publisher: String,
    pub publisher_id: String,
    pub version: PackageVersion,
    pub architecture: PackageArchitecture,
    pub resource_id: String,
    pub package_family_name: String,
    pub package_full_name: String,
    pub install_location: String,
    pub kind: PackageKind,
    pub state: PackageInstallState,
    pub is_framework: bool,
    pub dependencies: Vec<String>,
    pub apps: Vec<AppEntry>,
    pub registered_users: BTreeSet<String>,
}

/// Input manifest used to stage or register a package through `AppXSvc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageManifest {
    pub name: String,
    pub publisher: String,
    pub publisher_id: String,
    pub version: PackageVersion,
    pub architecture: PackageArchitecture,
    pub resource_id: String,
    pub install_location: String,
    pub kind: PackageKind,
    pub is_framework: bool,
    pub dependencies: Vec<String>,
    pub apps: Vec<AppManifestEntry>,
}

/// Application entry inside a [`PackageManifest`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppManifestEntry {
    pub app_id: String,
    pub display_name: String,
    pub executable: String,
    pub entry_point: String,
    pub file_type_associations: Vec<String>,
    pub protocol_associations: Vec<String>,
}

impl PackageManifest {
    /// Computes the canonical `PackageFamilyName`: `<Name>_<PublisherId>`.
    pub fn family_name(&self) -> String {
        format!("{}_{}", self.name, self.publisher_id)
    }

    /// Computes the canonical `PackageFullName`:
    /// `<Name>_<Version>_<Arch>_<ResourceId>_<PublisherId>`.
    pub fn full_name(&self) -> String {
        format!(
            "{}_{}_{}_{}_{}",
            self.name, self.version, self.architecture, self.resource_id, self.publisher_id
        )
    }
}

/// Errors returned by `StateRepository` and `AppXSvc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StateRepositoryError {
    PackageAlreadyExists(String),
    PackageNotFound(String),
    InvalidManifest(String),
    ServiceStopped,
    PackageInUse(String),
}

impl fmt::Display for StateRepositoryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PackageAlreadyExists(name) => write!(f, "package already exists: {name}"),
            Self::PackageNotFound(name) => write!(f, "package not found: {name}"),
            Self::InvalidManifest(msg) => write!(f, "invalid package manifest: {msg}"),
            Self::ServiceStopped => write!(f, "AppXSvc is not running"),
            Self::PackageInUse(name) => write!(f, "package is in use by another package: {name}"),
        }
    }
}

impl std::error::Error for StateRepositoryError {}

fn normalize_ext(ext: &str) -> String {
    let trimmed = ext.trim().to_ascii_lowercase();
    if trimmed.starts_with('.') {
        trimmed
    } else {
        format!(".{trimmed}")
    }
}

fn normalize_protocol(proto: &str) -> String {
    proto
        .trim()
        .trim_end_matches(':')
        .to_ascii_lowercase()
}

/// In-memory relational `StateRepository` replacing `StateRepository-Machine.srd`.
#[derive(Debug, Clone)]
pub struct StateRepository {
    next_package_id: u64,
    packages: BTreeMap<u64, PackageRecord>,
    by_full_name: HashMap<String, u64>,
    by_family_name: HashMap<String, Vec<u64>>,
    by_aumid: HashMap<String, (u64, usize)>,
    by_file_ext: HashMap<String, Vec<String>>,
    by_protocol: HashMap<String, Vec<String>>,
    user_packages: HashMap<String, BTreeSet<u64>>,
}

impl Default for StateRepository {
    fn default() -> Self {
        Self::with_win11_inbox_packages()
    }
}

impl StateRepository {
    /// Creates an empty `StateRepository` with no pre-seeded packages.
    pub fn empty() -> Self {
        Self {
            next_package_id: 1,
            packages: BTreeMap::new(),
            by_full_name: HashMap::new(),
            by_family_name: HashMap::new(),
            by_aumid: HashMap::new(),
            by_file_ext: HashMap::new(),
            by_protocol: HashMap::new(),
            user_packages: HashMap::new(),
        }
    }

    /// Creates a `StateRepository` pre-seeded with built-in Windows 11 inbox packages.
    pub fn with_win11_inbox_packages() -> Self {
        let mut repo = Self::empty();
        for manifest in built_in_win11_manifests() {
            let id = repo
                .insert_manifest(manifest, PackageInstallState::Registered)
                .expect("built-in Win11 manifest must be valid");
            repo.register_user_for_package_id(id, "S-1-5-18");
        }
        repo
    }

    /// Inserts a manifest into the repository with the requested initial state.
    pub fn insert_manifest(
        &mut self,
        manifest: PackageManifest,
        state: PackageInstallState,
    ) -> Result<u64, StateRepositoryError> {
        if manifest.name.trim().is_empty() || manifest.publisher_id.trim().is_empty() {
            return Err(StateRepositoryError::InvalidManifest(
                "name and publisher_id must be non-empty".to_string(),
            ));
        }
        let family_name = manifest.family_name();
        let full_name = manifest.full_name();
        let full_key = full_name.to_ascii_lowercase();
        if self.by_full_name.contains_key(&full_key) {
            return Err(StateRepositoryError::PackageAlreadyExists(full_name));
        }

        let package_id = self.next_package_id;
        self.next_package_id += 1;

        let mut apps = Vec::with_capacity(manifest.apps.len());
        for app in manifest.apps {
            let aumid = format!("{family_name}!{}", app.app_id);
            let file_type_associations: Vec<String> = app
                .file_type_associations
                .into_iter()
                .map(|e| normalize_ext(&e))
                .collect();
            let protocol_associations: Vec<String> = app
                .protocol_associations
                .into_iter()
                .map(|p| normalize_protocol(&p))
                .collect();
            apps.push(AppEntry {
                aumid,
                app_id: app.app_id,
                display_name: app.display_name,
                executable: app.executable,
                entry_point: app.entry_point,
                file_type_associations,
                protocol_associations,
            });
        }

        let record = PackageRecord {
            package_id,
            name: manifest.name,
            publisher: manifest.publisher,
            publisher_id: manifest.publisher_id,
            version: manifest.version,
            architecture: manifest.architecture,
            resource_id: manifest.resource_id,
            package_family_name: family_name,
            package_full_name: full_name,
            install_location: manifest.install_location,
            kind: manifest.kind,
            state,
            is_framework: manifest.is_framework,
            dependencies: manifest.dependencies,
            apps,
            registered_users: BTreeSet::new(),
        };

        self.index_package(&record);
        self.packages.insert(package_id, record);
        Ok(package_id)
    }

    fn index_package(&mut self, record: &PackageRecord) {
        let id = record.package_id;
        self.by_full_name
            .insert(record.package_full_name.to_ascii_lowercase(), id);
        self.by_family_name
            .entry(record.package_family_name.to_ascii_lowercase())
            .or_default()
            .push(id);

        for (app_idx, app) in record.apps.iter().enumerate() {
            let aumid_key = app.aumid.to_ascii_lowercase();
            self.by_aumid.insert(aumid_key, (id, app_idx));

            for ext in &app.file_type_associations {
                let list = self.by_file_ext.entry(ext.clone()).or_default();
                if !list.iter().any(|existing| existing.eq_ignore_ascii_case(&app.aumid)) {
                    list.push(app.aumid.clone());
                }
            }
            for proto in &app.protocol_associations {
                let list = self.by_protocol.entry(proto.clone()).or_default();
                if !list.iter().any(|existing| existing.eq_ignore_ascii_case(&app.aumid)) {
                    list.push(app.aumid.clone());
                }
            }
        }
    }

    fn deindex_package(&mut self, record: &PackageRecord) {
        let id = record.package_id;
        self.by_full_name
            .remove(&record.package_full_name.to_ascii_lowercase());
        let fam_key = record.package_family_name.to_ascii_lowercase();
        if let Some(ids) = self.by_family_name.get_mut(&fam_key) {
            ids.retain(|&x| x != id);
            if ids.is_empty() {
                self.by_family_name.remove(&fam_key);
            }
        }
        for app in &record.apps {
            self.by_aumid.remove(&app.aumid.to_ascii_lowercase());
            for ext in &app.file_type_associations {
                if let Some(list) = self.by_file_ext.get_mut(ext) {
                    list.retain(|a| !a.eq_ignore_ascii_case(&app.aumid));
                    if list.is_empty() {
                        self.by_file_ext.remove(ext);
                    }
                }
            }
            for proto in &app.protocol_associations {
                if let Some(list) = self.by_protocol.get_mut(proto) {
                    list.retain(|a| !a.eq_ignore_ascii_case(&app.aumid));
                    if list.is_empty() {
                        self.by_protocol.remove(proto);
                    }
                }
            }
        }
        for sid in &record.registered_users {
            if let Some(set) = self.user_packages.get_mut(sid) {
                set.remove(&id);
            }
        }
    }

    /// Registers a user SID on a package by its internal `package_id`.
    pub fn register_user_for_package_id(&mut self, package_id: u64, user_sid: &str) -> bool {
        if let Some(pkg) = self.packages.get_mut(&package_id) {
            pkg.registered_users.insert(user_sid.to_string());
            self.user_packages
                .entry(user_sid.to_string())
                .or_default()
                .insert(package_id);
            true
        } else {
            false
        }
    }

    /// Removes a package by `PackageFullName`.
    pub fn remove_by_full_name(
        &mut self,
        full_name: &str,
    ) -> Result<PackageRecord, StateRepositoryError> {
        let key = full_name.to_ascii_lowercase();
        let id = *self
            .by_full_name
            .get(&key)
            .ok_or_else(|| StateRepositoryError::PackageNotFound(full_name.to_string()))?;

        // Prevent removing a framework package if another registered package depends on it.
        if let Some(target) = self.packages.get(&id) {
            let fam = target.package_family_name.to_ascii_lowercase();
            for other in self.packages.values() {
                if other.package_id != id
                    && other
                        .dependencies
                        .iter()
                        .any(|d| d.to_ascii_lowercase() == fam)
                {
                    return Err(StateRepositoryError::PackageInUse(
                        target.package_full_name.clone(),
                    ));
                }
            }
        }

        let record = self
            .packages
            .remove(&id)
            .ok_or_else(|| StateRepositoryError::PackageNotFound(full_name.to_string()))?;
        self.deindex_package(&record);
        Ok(record)
    }

    /// Updates a package's install state by `PackageFullName`.
    pub fn set_state(
        &mut self,
        full_name: &str,
        state: PackageInstallState,
    ) -> Result<(), StateRepositoryError> {
        let key = full_name.to_ascii_lowercase();
        let id = *self
            .by_full_name
            .get(&key)
            .ok_or_else(|| StateRepositoryError::PackageNotFound(full_name.to_string()))?;
        if let Some(pkg) = self.packages.get_mut(&id) {
            pkg.state = state;
            Ok(())
        } else {
            Err(StateRepositoryError::PackageNotFound(full_name.to_string()))
        }
    }

    /// Fast indexed lookup by `PackageFullName` (case-insensitive).
    pub fn query_by_full_name(&self, full_name: &str) -> Option<&PackageRecord> {
        let id = self.by_full_name.get(&full_name.to_ascii_lowercase())?;
        self.packages.get(id)
    }

    /// Fast indexed lookup by `PackageFamilyName` (case-insensitive).
    pub fn query_by_family_name(&self, family_name: &str) -> Vec<&PackageRecord> {
        match self.by_family_name.get(&family_name.to_ascii_lowercase()) {
            Some(ids) => ids.iter().filter_map(|id| self.packages.get(id)).collect(),
            None => Vec::new(),
        }
    }

    /// Fast indexed lookup by `AppUserModelId` (AUMID, case-insensitive).
    pub fn query_by_aumid(&self, aumid: &str) -> Option<(&PackageRecord, &AppEntry)> {
        let &(pkg_id, app_idx) = self.by_aumid.get(&aumid.to_ascii_lowercase())?;
        let pkg = self.packages.get(&pkg_id)?;
        let app = pkg.apps.get(app_idx)?;
        Some((pkg, app))
    }

    /// Fast indexed lookup of all apps handling a file extension (for example `".txt"` or `"txt"`).
    pub fn query_by_file_extension(&self, ext: &str) -> Vec<(&PackageRecord, &AppEntry)> {
        let norm = normalize_ext(ext);
        match self.by_file_ext.get(&norm) {
            Some(aumids) => aumids
                .iter()
                .filter_map(|aumid| self.query_by_aumid(aumid))
                .collect(),
            None => Vec::new(),
        }
    }

    /// Fast indexed lookup of all apps handling a URI protocol scheme (for example `"wt"` or `"calculator"`).
    pub fn query_by_protocol(&self, protocol: &str) -> Vec<(&PackageRecord, &AppEntry)> {
        let norm = normalize_protocol(protocol);
        match self.by_protocol.get(&norm) {
            Some(aumids) => aumids
                .iter()
                .filter_map(|aumid| self.query_by_aumid(aumid))
                .collect(),
            None => Vec::new(),
        }
    }

    /// Returns all packages registered for a given user SID.
    pub fn query_packages_for_user(&self, user_sid: &str) -> Vec<&PackageRecord> {
        match self.user_packages.get(user_sid) {
            Some(ids) => ids.iter().filter_map(|id| self.packages.get(id)).collect(),
            None => Vec::new(),
        }
    }

    /// Total number of packages currently stored.
    pub fn package_count(&self) -> usize {
        self.packages.len()
    }

    /// Lists all packages in deterministic `package_id` order.
    pub fn list_all_packages(&self) -> Vec<&PackageRecord> {
        self.packages.values().collect()
    }
}

/// Type of AppX deployment operation recorded by `AppXSvc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppXOperationKind {
    Stage,
    Register,
    Add,
    Remove,
}

/// Audit record emitted for each `AppXSvc` deployment call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppXDeploymentRecord {
    pub operation_id: u64,
    pub kind: AppXOperationKind,
    pub package_full_name: String,
    pub user_sid: Option<String>,
}

/// AppX Deployment Service (`AppXSvc`): instant in-memory stage, register, and remove.
#[derive(Debug, Clone)]
pub struct AppXSvc {
    running: bool,
    next_op_id: u64,
    history: Vec<AppXDeploymentRecord>,
}

impl Default for AppXSvc {
    fn default() -> Self {
        Self::new()
    }
}

impl AppXSvc {
    pub fn new() -> Self {
        Self {
            running: false,
            next_op_id: 1,
            history: Vec::new(),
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

    fn record_op(
        &mut self,
        kind: AppXOperationKind,
        package_full_name: String,
        user_sid: Option<String>,
    ) -> AppXDeploymentRecord {
        let rec = AppXDeploymentRecord {
            operation_id: self.next_op_id,
            kind,
            package_full_name,
            user_sid,
        };
        self.next_op_id += 1;
        self.history.push(rec.clone());
        rec
    }

    /// Stages a package in `StateRepository` without registering it for a user yet.
    pub fn stage_package(
        &mut self,
        repo: &mut StateRepository,
        manifest: PackageManifest,
    ) -> Result<AppXDeploymentRecord, StateRepositoryError> {
        if !self.running {
            return Err(StateRepositoryError::ServiceStopped);
        }
        let full_name = manifest.full_name();
        repo.insert_manifest(manifest, PackageInstallState::Staged)?;
        Ok(self.record_op(AppXOperationKind::Stage, full_name, None))
    }

    /// Registers an already-staged package for a user SID and marks it `Registered`.
    pub fn register_package(
        &mut self,
        repo: &mut StateRepository,
        package_full_name: &str,
        user_sid: &str,
    ) -> Result<AppXDeploymentRecord, StateRepositoryError> {
        if !self.running {
            return Err(StateRepositoryError::ServiceStopped);
        }
        let pkg_id = repo
            .query_by_full_name(package_full_name)
            .ok_or_else(|| StateRepositoryError::PackageNotFound(package_full_name.to_string()))?
            .package_id;
        repo.set_state(package_full_name, PackageInstallState::Registered)?;
        repo.register_user_for_package_id(pkg_id, user_sid);
        Ok(self.record_op(
            AppXOperationKind::Register,
            package_full_name.to_string(),
            Some(user_sid.to_string()),
        ))
    }

    /// Instant stage + register in a single call (equivalent to `Add-AppxPackage`).
    pub fn add_package(
        &mut self,
        repo: &mut StateRepository,
        manifest: PackageManifest,
        user_sid: &str,
    ) -> Result<AppXDeploymentRecord, StateRepositoryError> {
        if !self.running {
            return Err(StateRepositoryError::ServiceStopped);
        }
        let full_name = manifest.full_name();
        let pkg_id = repo.insert_manifest(manifest, PackageInstallState::Registered)?;
        repo.register_user_for_package_id(pkg_id, user_sid);
        Ok(self.record_op(
            AppXOperationKind::Add,
            full_name,
            Some(user_sid.to_string()),
        ))
    }

    /// Removes a package from `StateRepository` (equivalent to `Remove-AppxPackage`).
    pub fn remove_package(
        &mut self,
        repo: &mut StateRepository,
        package_full_name: &str,
    ) -> Result<AppXDeploymentRecord, StateRepositoryError> {
        if !self.running {
            return Err(StateRepositoryError::ServiceStopped);
        }
        let removed = repo.remove_by_full_name(package_full_name)?;
        Ok(self.record_op(
            AppXOperationKind::Remove,
            removed.package_full_name,
            None,
        ))
    }

    /// Returns the deployment operation history.
    pub fn deployment_history(&self) -> &[AppXDeploymentRecord] {
        &self.history
    }
}

fn built_in_win11_manifests() -> Vec<PackageManifest> {
    const SYSTEM_PUB: &str = "CN=Microsoft Windows, O=Microsoft Corporation, L=Redmond, S=Washington, C=US";
    const STORE_PUB: &str = "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US";
    const WIN_PUB_ID: &str = "cw5n1h2txyewy";
    const MS_PUB_ID: &str = "8wekyb3d8bbwe";

    vec![
        PackageManifest {
            name: "Microsoft.Windows.StartMenuExperienceHost".to_string(),
            publisher: SYSTEM_PUB.to_string(),
            publisher_id: WIN_PUB_ID.to_string(),
            version: PackageVersion::new(10, 0, 22621, 1),
            architecture: PackageArchitecture::Neutral,
            resource_id: String::new(),
            install_location: r"C:\Windows\SystemApps\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Start".to_string(),
                executable: "StartMenuExperienceHost.exe".to_string(),
                entry_point: "StartMenuExperienceHost.App".to_string(),
                file_type_associations: Vec::new(),
                protocol_associations: vec!["ms-start".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.Windows.ShellExperienceHost".to_string(),
            publisher: SYSTEM_PUB.to_string(),
            publisher_id: WIN_PUB_ID.to_string(),
            version: PackageVersion::new(10, 0, 22621, 1),
            architecture: PackageArchitecture::Neutral,
            resource_id: String::new(),
            install_location: r"C:\Windows\SystemApps\ShellExperienceHost_cw5n1h2txyewy".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Windows Shell Experience Host".to_string(),
                executable: "ShellExperienceHost.exe".to_string(),
                entry_point: "ShellExperienceHost.App".to_string(),
                file_type_associations: Vec::new(),
                protocol_associations: vec!["ms-actioncenter".to_string(), "ms-shell".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.Windows.Search".to_string(),
            publisher: SYSTEM_PUB.to_string(),
            publisher_id: WIN_PUB_ID.to_string(),
            version: PackageVersion::new(1, 14, 15, 0),
            architecture: PackageArchitecture::Neutral,
            resource_id: String::new(),
            install_location: r"C:\Windows\SystemApps\Microsoft.Windows.Search_cw5n1h2txyewy".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "CortanaUI".to_string(),
                display_name: "Windows Search".to_string(),
                executable: "SearchApp.exe".to_string(),
                entry_point: "Windows.Search.App".to_string(),
                file_type_associations: Vec::new(),
                protocol_associations: vec!["ms-search".to_string(), "search-ms".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.WindowsNotepad".to_string(),
            publisher: STORE_PUB.to_string(),
            publisher_id: MS_PUB_ID.to_string(),
            version: PackageVersion::new(11, 2402, 22, 0),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\Microsoft.WindowsNotepad_11.2402.22.0_x64__8wekyb3d8bbwe".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Notepad".to_string(),
                executable: r"Notepad\Notepad.exe".to_string(),
                entry_point: "Windows.FullTrustApplication".to_string(),
                file_type_associations: vec![
                    ".txt".to_string(),
                    ".log".to_string(),
                    ".ini".to_string(),
                    ".md".to_string(),
                ],
                protocol_associations: vec!["notepad".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.WindowsCalculator".to_string(),
            publisher: STORE_PUB.to_string(),
            publisher_id: MS_PUB_ID.to_string(),
            version: PackageVersion::new(11, 2401, 0, 0),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\Microsoft.WindowsCalculator_11.2401.0.0_x64__8wekyb3d8bbwe".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Calculator".to_string(),
                executable: "CalculatorApp.exe".to_string(),
                entry_point: "CalculatorApp.App".to_string(),
                file_type_associations: Vec::new(),
                protocol_associations: vec!["calculator".to_string(), "ms-calculator".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.WindowsTerminal".to_string(),
            publisher: STORE_PUB.to_string(),
            publisher_id: MS_PUB_ID.to_string(),
            version: PackageVersion::new(1, 19, 10573, 0),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.19.10573.0_x64__8wekyb3d8bbwe".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Windows Terminal".to_string(),
                executable: "WindowsTerminal.exe".to_string(),
                entry_point: "Windows.FullTrustApplication".to_string(),
                file_type_associations: Vec::new(),
                protocol_associations: vec!["wt".to_string(), "ms-terminal".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.Paint".to_string(),
            publisher: STORE_PUB.to_string(),
            publisher_id: MS_PUB_ID.to_string(),
            version: PackageVersion::new(11, 2402, 32, 0),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\Microsoft.Paint_11.2402.32.0_x64__8wekyb3d8bbwe".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Paint".to_string(),
                executable: r"PaintApp\mspaint.exe".to_string(),
                entry_point: "Windows.FullTrustApplication".to_string(),
                file_type_associations: vec![
                    ".bmp".to_string(),
                    ".png".to_string(),
                    ".jpg".to_string(),
                    ".jpeg".to_string(),
                ],
                protocol_associations: vec!["ms-paint".to_string()],
            }],
        },
        PackageManifest {
            name: "Microsoft.ScreenSketch".to_string(),
            publisher: STORE_PUB.to_string(),
            publisher_id: MS_PUB_ID.to_string(),
            version: PackageVersion::new(11, 2401, 37, 0),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\Microsoft.ScreenSketch_11.2401.37.0_x64__8wekyb3d8bbwe".to_string(),
            kind: PackageKind::Inbox,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Snipping Tool".to_string(),
                executable: r"SnippingTool\SnippingTool.exe".to_string(),
                entry_point: "Windows.FullTrustApplication".to_string(),
                file_type_associations: Vec::new(),
                protocol_associations: vec![
                    "ms-screensketch".to_string(),
                    "ms-screenclip".to_string(),
                ],
            }],
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inbox_packages_preseeded_and_indexed() {
        let repo = StateRepository::with_win11_inbox_packages();
        assert_eq!(repo.package_count(), 8);

        let start = repo.query_by_family_name("Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy");
        assert_eq!(start.len(), 1);
        assert_eq!(start[0].state, PackageInstallState::Registered);

        let (pkg, app) = repo
            .query_by_aumid("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App")
            .expect("notepad AUMID");
        assert_eq!(pkg.name, "Microsoft.WindowsNotepad");
        assert_eq!(app.display_name, "Notepad");

        let txt_handlers = repo.query_by_file_extension("TXT");
        assert_eq!(txt_handlers.len(), 1);
        assert_eq!(txt_handlers[0].0.name, "Microsoft.WindowsNotepad");

        let png_handlers = repo.query_by_file_extension(".png");
        assert_eq!(png_handlers.len(), 1);
        assert_eq!(png_handlers[0].0.name, "Microsoft.Paint");

        let wt_handlers = repo.query_by_protocol("wt:");
        assert_eq!(wt_handlers.len(), 1);
        assert_eq!(wt_handlers[0].0.name, "Microsoft.WindowsTerminal");

        let clip_handlers = repo.query_by_protocol("ms-screenclip");
        assert_eq!(clip_handlers.len(), 1);
        assert_eq!(clip_handlers[0].0.name, "Microsoft.ScreenSketch");
    }

    #[test]
    fn appxsvc_stage_register_and_remove_lifecycle() {
        let mut repo = StateRepository::with_win11_inbox_packages();
        let mut appx = AppXSvc::new();

        let manifest = PackageManifest {
            name: "VibeOS.DemoApp".to_string(),
            publisher: "CN=VibeOS".to_string(),
            publisher_id: "vibe123456789".to_string(),
            version: PackageVersion::new(1, 0, 0, 0),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\VibeOS.DemoApp".to_string(),
            kind: PackageKind::Sideloaded,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "Main".to_string(),
                display_name: "Vibe Demo".to_string(),
                executable: "Demo.exe".to_string(),
                entry_point: "Demo.App".to_string(),
                file_type_associations: vec![".vibe".to_string()],
                protocol_associations: vec!["vibe-demo".to_string()],
            }],
        };
        let full_name = manifest.full_name();

        assert_eq!(
            appx.stage_package(&mut repo, manifest.clone()),
            Err(StateRepositoryError::ServiceStopped)
        );

        appx.start();
        appx.stage_package(&mut repo, manifest).unwrap();
        assert_eq!(
            repo.query_by_full_name(&full_name).unwrap().state,
            PackageInstallState::Staged
        );

        appx.register_package(&mut repo, &full_name, "S-1-5-21-1001")
            .unwrap();
        assert_eq!(
            repo.query_by_full_name(&full_name).unwrap().state,
            PackageInstallState::Registered
        );
        assert_eq!(repo.query_packages_for_user("S-1-5-21-1001").len(), 1);
        assert_eq!(repo.query_by_file_extension(".vibe").len(), 1);

        appx.remove_package(&mut repo, &full_name).unwrap();
        assert!(repo.query_by_full_name(&full_name).is_none());
        assert!(repo.query_by_file_extension(".vibe").is_empty());
        assert!(repo.query_by_protocol("vibe-demo").is_empty());
        assert_eq!(appx.deployment_history().len(), 3);
    }
}
