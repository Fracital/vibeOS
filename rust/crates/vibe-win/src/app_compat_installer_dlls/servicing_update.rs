//! `appraiser.dll`, `dismapi.dll`, `wuapi.dll`, and `wuauserv.dll` implementation.
//!
//! Covers Windows Upgrade/Compatibility Appraiser, DISM API session and
//! feature/package management, Windows Update Agent COM interfaces
//! (`IUpdateSession`, `IUpdateSearcher`, `IUpdateDownloader`, `IUpdateInstaller`),
//! and the Windows Update Service (`wuauserv.dll`) state machine with deferral
//! and pause policies.

use std::collections::{BTreeMap, VecDeque};

// Common HRESULT / DISM / WU error codes.
pub const S_OK: i32 = 0;
pub const E_INVALIDARG: i32 = 0x8007_0057u32 as i32;
pub const E_FAIL: i32 = 0x8000_4005u32 as i32;
pub const DISMAPI_E_DISMAPI_NOT_INITIALIZED: i32 = 0xC004_0001u32 as i32;
pub const DISMAPI_E_OPEN_SESSION_HANDLES: i32 = 0xC004_0003u32 as i32;
pub const DISMAPI_E_INVALID_SESSION_HANDLE: i32 = 0xC004_0004u32 as i32;
pub const DISMAPI_E_UNKNOWN_FEATURE: i32 = 0x800F_080Cu32 as i32;
pub const DISMAPI_E_UNKNOWN_PACKAGE: i32 = 0x800F_0805u32 as i32;
pub const ERROR_SUCCESS_REBOOT_REQUIRED_HR: i32 = 0x0000_0BC2;
pub const WU_E_NOT_INITIALIZED: i32 = 0x8024_0004u32 as i32;
pub const WU_E_INVALID_CRITERIA: i32 = 0x8024_0032u32 as i32;

// ============================================================================
// appraiser.dll: Windows Upgrade / Compatibility Appraiser
// ============================================================================

/// Hardware profile evaluated by `appraiser.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareProfile {
    pub cpu_cores: u32,
    pub cpu_mhz: u32,
    pub is_64bit: bool,
    pub ram_mb: u64,
    pub disk_free_gb: u64,
    pub tpm_major_version: u8,
    pub secure_boot_enabled: bool,
    pub uefi_boot: bool,
    pub wddm_major: u8,
}

impl Default for HardwareProfile {
    fn default() -> Self {
        Self {
            cpu_cores: 4,
            cpu_mhz: 2400,
            is_64bit: true,
            ram_mb: 8192,
            disk_free_gb: 128,
            tpm_major_version: 2,
            secure_boot_enabled: true,
            uefi_boot: true,
            wddm_major: 2,
        }
    }
}

/// Compatibility severity assigned to an installed application or driver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompatSeverity {
    Compatible,
    Warning,
    SoftBlock,
    HardBlock,
}

/// Registered application evaluated during an appraiser compatibility scan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppCompatEntry {
    pub app_name: String,
    pub version: String,
    pub severity: CompatSeverity,
    pub reason: String,
}

/// Result of an individual hardware requirement check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareCheckResult {
    pub check_name: String,
    pub passed: bool,
    pub detail: String,
}

/// Telemetry marker emitted by `appraiser.dll` (mirrors AppraiserData registry values).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelemetryMarker {
    pub key: String,
    pub value: String,
}

/// Full report produced by `AppraiserState::run_compatibility_scan`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppraiserScanReport {
    pub upgrade_eligible: bool,
    pub hardware_checks: Vec<HardwareCheckResult>,
    pub blocking_apps: Vec<AppCompatEntry>,
    pub warning_apps: Vec<AppCompatEntry>,
    pub telemetry_markers: Vec<TelemetryMarker>,
}

/// `appraiser.dll` state holding hardware profile, installed app database, and
/// generated compatibility telemetry markers.
#[derive(Debug, Clone)]
pub struct AppraiserState {
    pub hardware: HardwareProfile,
    installed_apps: Vec<AppCompatEntry>,
    last_markers: BTreeMap<String, String>,
}

impl Default for AppraiserState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppraiserState {
    pub fn new() -> Self {
        Self {
            hardware: HardwareProfile::default(),
            installed_apps: Vec::new(),
            last_markers: BTreeMap::new(),
        }
    }

    pub fn set_hardware_profile(&mut self, profile: HardwareProfile) {
        self.hardware = profile;
    }

    pub fn register_app(&mut self, entry: AppCompatEntry) {
        self.installed_apps.push(entry);
    }

    /// Runs hardware and application compatibility checks and populates telemetry markers.
    pub fn run_compatibility_scan(&mut self) -> AppraiserScanReport {
        let hw = &self.hardware;
        let hardware_checks = vec![
            HardwareCheckResult {
                check_name: "CPU".to_string(),
                passed: hw.is_64bit && hw.cpu_cores >= 2 && hw.cpu_mhz >= 1000,
                detail: format!("{} cores @ {} MHz (64-bit: {})", hw.cpu_cores, hw.cpu_mhz, hw.is_64bit),
            },
            HardwareCheckResult {
                check_name: "Memory".to_string(),
                passed: hw.ram_mb >= 4096,
                detail: format!("{} MB RAM", hw.ram_mb),
            },
            HardwareCheckResult {
                check_name: "Storage".to_string(),
                passed: hw.disk_free_gb >= 64,
                detail: format!("{} GB free", hw.disk_free_gb),
            },
            HardwareCheckResult {
                check_name: "TPM".to_string(),
                passed: hw.tpm_major_version >= 2,
                detail: format!("TPM {}.0", hw.tpm_major_version),
            },
            HardwareCheckResult {
                check_name: "SecureBoot".to_string(),
                passed: hw.uefi_boot && hw.secure_boot_enabled,
                detail: format!("UEFI={}, SecureBoot={}", hw.uefi_boot, hw.secure_boot_enabled),
            },
            HardwareCheckResult {
                check_name: "Graphics".to_string(),
                passed: hw.wddm_major >= 2,
                detail: format!("WDDM {}.0", hw.wddm_major),
            },
        ];

        let mut blocking_apps = Vec::new();
        let mut warning_apps = Vec::new();
        for app in &self.installed_apps {
            match app.severity {
                CompatSeverity::HardBlock => blocking_apps.push(app.clone()),
                CompatSeverity::SoftBlock | CompatSeverity::Warning => {
                    warning_apps.push(app.clone())
                }
                CompatSeverity::Compatible => {}
            }
        }

        let failed_hw: Vec<&str> = hardware_checks
            .iter()
            .filter(|c| !c.passed)
            .map(|c| c.check_name.as_str())
            .collect();

        let upgrade_eligible = failed_hw.is_empty() && blocking_apps.is_empty();

        let mut red_reasons: Vec<String> = failed_hw.iter().map(|s| (*s).to_string()).collect();
        if !blocking_apps.is_empty() {
            red_reasons.push("BlockingApplication".to_string());
        }

        let g_status = if upgrade_eligible { "2" } else { "0" };
        let upg_ex = if upgrade_eligible { "Green" } else { "Red" };
        let red_reason = if red_reasons.is_empty() {
            "None".to_string()
        } else {
            red_reasons.join(",")
        };

        let markers = vec![
            TelemetryMarker {
                key: "GStatus".to_string(),
                value: g_status.to_string(),
            },
            TelemetryMarker {
                key: "UpgEx".to_string(),
                value: upg_ex.to_string(),
            },
            TelemetryMarker {
                key: "RedReason".to_string(),
                value: red_reason,
            },
            TelemetryMarker {
                key: "DT_ANY_FMC_BlockingApplication".to_string(),
                value: if blocking_apps.is_empty() {
                    "FALSE".to_string()
                } else {
                    "TRUE".to_string()
                },
            },
        ];

        self.last_markers.clear();
        for m in &markers {
            self.last_markers.insert(m.key.clone(), m.value.clone());
        }

        AppraiserScanReport {
            upgrade_eligible,
            hardware_checks,
            blocking_apps,
            warning_apps,
            telemetry_markers: markers,
        }
    }

    pub fn telemetry_marker(&self, key: &str) -> Option<&str> {
        self.last_markers.get(key).map(|s| s.as_str())
    }
}

// ============================================================================
// dismapi.dll: Deployment Image Servicing and Management API
// ============================================================================

/// DISM logging verbosity level passed to `DismInitialize`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DismLogLevel {
    Errors = 0,
    ErrorsWarnings = 1,
    ErrorsWarningsInfo = 2,
}

/// Optional Windows feature state (`DismPackageFeatureState`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DismFeatureState {
    NotPresent = 0,
    UninstallPending = 1,
    Staged = 2,
    Removed = 3,
    Installed = 4,
    InstallPending = 5,
    Superseded = 6,
    PartiallyInstalled = 7,
}

/// Optional feature entry returned by `DismGetFeatures`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DismFeatureInfo {
    pub feature_name: String,
    pub display_name: String,
    pub state: DismFeatureState,
    pub restart_required: bool,
}

/// Servicing package entry returned by `DismGetPackages`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DismPackageInfo {
    pub package_name: String,
    pub release_type: String,
    pub state: DismFeatureState,
    pub install_time: String,
}

/// Open DISM image session (`DismSession`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DismSession {
    pub handle: u32,
    pub image_path: String,
    pub windows_directory: Option<String>,
    pub system_drive: Option<String>,
}

/// `dismapi.dll` state tracking initialization, sessions, features, and packages.
#[derive(Debug, Clone)]
pub struct DismApiState {
    initialized: bool,
    log_level: DismLogLevel,
    log_file_path: Option<String>,
    next_session_handle: u32,
    sessions: BTreeMap<u32, DismSession>,
    features: BTreeMap<String, DismFeatureInfo>,
    packages: Vec<DismPackageInfo>,
}

impl Default for DismApiState {
    fn default() -> Self {
        Self::new()
    }
}

impl DismApiState {
    pub fn new() -> Self {
        let mut features = BTreeMap::new();
        let seed_features = [
            ("NetFx3", ".NET Framework 3.5", DismFeatureState::Staged, false),
            ("NetFx4-AdvSrvs", ".NET Framework 4.8 Advanced Services", DismFeatureState::Installed, false),
            ("Microsoft-Windows-Subsystem-Linux", "Windows Subsystem for Linux", DismFeatureState::Staged, true),
            ("VirtualMachinePlatform", "Virtual Machine Platform", DismFeatureState::Staged, true),
            ("IIS-WebServerRole", "Internet Information Services", DismFeatureState::Staged, false),
            ("TelnetClient", "Telnet Client", DismFeatureState::Staged, false),
        ];
        for (name, display, state, restart) in seed_features {
            features.insert(
                name.to_string(),
                DismFeatureInfo {
                    feature_name: name.to_string(),
                    display_name: display.to_string(),
                    state,
                    restart_required: restart,
                },
            );
        }

        let packages = vec![
            DismPackageInfo {
                package_name: "Microsoft-Windows-Foundation-Package~31bf3856ad364e35~amd64~~10.0.19041.1".to_string(),
                release_type: "Foundation".to_string(),
                state: DismFeatureState::Installed,
                install_time: "2026-01-01T00:00:00Z".to_string(),
            },
            DismPackageInfo {
                package_name: "Package_for_ServicingStack~31bf3856ad364e35~amd64~~19041.3990.1.0".to_string(),
                release_type: "Update".to_string(),
                state: DismFeatureState::Installed,
                install_time: "2026-06-15T12:00:00Z".to_string(),
            },
            DismPackageInfo {
                package_name: "Package_for_RollupFix~31bf3856ad364e35~amd64~~19041.4522.1.15".to_string(),
                release_type: "Security Update".to_string(),
                state: DismFeatureState::Installed,
                install_time: "2026-10-01T08:30:00Z".to_string(),
            },
        ];

        Self {
            initialized: false,
            log_level: DismLogLevel::ErrorsWarnings,
            log_file_path: None,
            next_session_handle: 0x5000,
            sessions: BTreeMap::new(),
            features,
            packages,
        }
    }

    /// `DismInitialize`: initializes the DISM API for the process.
    pub fn dism_initialize(&mut self, log_level: DismLogLevel, log_file_path: Option<&str>) -> i32 {
        self.initialized = true;
        self.log_level = log_level;
        self.log_file_path = log_file_path.map(|s| s.to_string());
        S_OK
    }

    /// `DismOpenSession`: opens a servicing session for an online (`DISM_ONLINE_IMAGE`)
    /// or offline image path.
    pub fn dism_open_session(
        &mut self,
        image_path: &str,
        windows_directory: Option<&str>,
        system_drive: Option<&str>,
    ) -> Result<u32, i32> {
        if !self.initialized {
            return Err(DISMAPI_E_DISMAPI_NOT_INITIALIZED);
        }
        if image_path.trim().is_empty() {
            return Err(E_INVALIDARG);
        }
        let handle = self.next_session_handle;
        self.next_session_handle += 1;
        self.sessions.insert(
            handle,
            DismSession {
                handle,
                image_path: image_path.to_string(),
                windows_directory: windows_directory.map(|s| s.to_string()),
                system_drive: system_drive.map(|s| s.to_string()),
            },
        );
        Ok(handle)
    }

    /// `DismGetFeatures`: enumerates all features for an open DISM session.
    pub fn dism_get_features(&self, session: u32) -> Result<Vec<DismFeatureInfo>, i32> {
        if !self.initialized {
            return Err(DISMAPI_E_DISMAPI_NOT_INITIALIZED);
        }
        if !self.sessions.contains_key(&session) {
            return Err(DISMAPI_E_INVALID_SESSION_HANDLE);
        }
        Ok(self.features.values().cloned().collect())
    }

    /// `DismEnableFeature`: enables a named Windows optional feature.
    pub fn dism_enable_feature(
        &mut self,
        session: u32,
        feature_name: &str,
        _enable_all: bool,
    ) -> i32 {
        if !self.initialized {
            return DISMAPI_E_DISMAPI_NOT_INITIALIZED;
        }
        if !self.sessions.contains_key(&session) {
            return DISMAPI_E_INVALID_SESSION_HANDLE;
        }
        let Some(feat) = self.features.get_mut(feature_name) else {
            return DISMAPI_E_UNKNOWN_FEATURE;
        };
        if feat.restart_required {
            feat.state = DismFeatureState::InstallPending;
            ERROR_SUCCESS_REBOOT_REQUIRED_HR
        } else {
            feat.state = DismFeatureState::Installed;
            S_OK
        }
    }

    /// `DismDisableFeature`: disables a named Windows optional feature.
    pub fn dism_disable_feature(&mut self, session: u32, feature_name: &str) -> i32 {
        if !self.initialized {
            return DISMAPI_E_DISMAPI_NOT_INITIALIZED;
        }
        if !self.sessions.contains_key(&session) {
            return DISMAPI_E_INVALID_SESSION_HANDLE;
        }
        let Some(feat) = self.features.get_mut(feature_name) else {
            return DISMAPI_E_UNKNOWN_FEATURE;
        };
        feat.state = DismFeatureState::Staged;
        S_OK
    }

    /// `DismGetPackages`: enumerates servicing packages installed in the image.
    pub fn dism_get_packages(&self, session: u32) -> Result<Vec<DismPackageInfo>, i32> {
        if !self.initialized {
            return Err(DISMAPI_E_DISMAPI_NOT_INITIALIZED);
        }
        if !self.sessions.contains_key(&session) {
            return Err(DISMAPI_E_INVALID_SESSION_HANDLE);
        }
        Ok(self.packages.clone())
    }

    /// `DismCloseSession`: closes an open DISM session handle.
    pub fn dism_close_session(&mut self, session: u32) -> i32 {
        if !self.initialized {
            return DISMAPI_E_DISMAPI_NOT_INITIALIZED;
        }
        if self.sessions.remove(&session).is_some() {
            S_OK
        } else {
            DISMAPI_E_INVALID_SESSION_HANDLE
        }
    }

    /// `DismShutdown`: shuts down the DISM API; fails if sessions are still open.
    pub fn dism_shutdown(&mut self) -> i32 {
        if !self.initialized {
            return DISMAPI_E_DISMAPI_NOT_INITIALIZED;
        }
        if !self.sessions.is_empty() {
            return DISMAPI_E_OPEN_SESSION_HANDLES;
        }
        self.initialized = false;
        S_OK
    }

    pub fn is_initialized(&self) -> bool {
        self.initialized
    }

    pub fn log_level(&self) -> DismLogLevel {
        self.log_level
    }
}

// ============================================================================
// wuapi.dll: Windows Update Agent COM interfaces
// ============================================================================

/// `OperationResultCode` returned by WUA search, download, and install operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationResultCode {
    NotStarted = 0,
    InProgress = 1,
    Succeeded = 2,
    SucceededWithErrors = 3,
    Failed = 4,
    Aborted = 5,
}

/// Update type category (`Type='Software'` vs `Type='Driver'`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateKind {
    Software,
    Driver,
}

/// Single update entry managed by `wuapi.dll` (`IUpdate`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateRecord {
    pub update_id: String,
    pub kb_article: String,
    pub title: String,
    pub kind: UpdateKind,
    pub size_bytes: u64,
    pub is_installed: bool,
    pub is_downloaded: bool,
    pub is_hidden: bool,
    pub reboot_required: bool,
}

/// `IUpdateSession` handle returned by `WuApiState::create_update_session`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateSession {
    pub session_id: u32,
    pub client_application_id: String,
}

/// `ISearchResult` returned by `IUpdateSearcher::Search`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    pub result_code: OperationResultCode,
    pub updates: Vec<UpdateRecord>,
}

/// `IDownloadResult` returned by `IUpdateDownloader::Download`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadResult {
    pub result_code: OperationResultCode,
    pub hresult: i32,
    pub downloaded_ids: Vec<String>,
}

/// `IInstallationResult` returned by `IUpdateInstaller::Install`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallationResult {
    pub result_code: OperationResultCode,
    pub hresult: i32,
    pub reboot_required: bool,
    pub installed_ids: Vec<String>,
}

/// `wuapi.dll` COM state hosting `IUpdateSession`, `IUpdateSearcher`,
/// `IUpdateDownloader`, and `IUpdateInstaller`.
#[derive(Debug, Clone)]
pub struct WuApiState {
    next_session_id: u32,
    sessions: BTreeMap<u32, UpdateSession>,
    catalog: Vec<UpdateRecord>,
}

impl Default for WuApiState {
    fn default() -> Self {
        Self::new()
    }
}

impl WuApiState {
    pub fn new() -> Self {
        let catalog = vec![
            UpdateRecord {
                update_id: "11111111-2222-3333-4444-555555555501".to_string(),
                kb_article: "KB5040427".to_string(),
                title: "2026-10 Cumulative Update for Windows 10 Version 22H2 (x64)".to_string(),
                kind: UpdateKind::Software,
                size_bytes: 412_000_000,
                is_installed: false,
                is_downloaded: false,
                is_hidden: false,
                reboot_required: true,
            },
            UpdateRecord {
                update_id: "11111111-2222-3333-4444-555555555502".to_string(),
                kb_article: "KB2267602".to_string(),
                title: "Security Intelligence Update for Microsoft Defender Antivirus".to_string(),
                kind: UpdateKind::Software,
                size_bytes: 18_500_000,
                is_installed: false,
                is_downloaded: false,
                is_hidden: false,
                reboot_required: false,
            },
            UpdateRecord {
                update_id: "11111111-2222-3333-4444-555555555503".to_string(),
                kb_article: "KB5001234".to_string(),
                title: "vibeOS Virtual Display Adapter Driver 2.1".to_string(),
                kind: UpdateKind::Driver,
                size_bytes: 4_200_000,
                is_installed: true,
                is_downloaded: true,
                is_hidden: false,
                reboot_required: false,
            },
        ];

        Self {
            next_session_id: 1,
            sessions: BTreeMap::new(),
            catalog,
        }
    }

    pub fn add_update(&mut self, record: UpdateRecord) {
        self.catalog.push(record);
    }

    /// `IUpdateSession` creation (`CoCreateInstance(CLSID_UpdateSession)`).
    pub fn create_update_session(&mut self, client_application_id: &str) -> UpdateSession {
        let id = self.next_session_id;
        self.next_session_id += 1;
        let session = UpdateSession {
            session_id: id,
            client_application_id: client_application_id.to_string(),
        };
        self.sessions.insert(id, session.clone());
        session
    }

    /// `IUpdateSearcher::Search`: evaluates standard WUA query criteria such as
    /// `"IsInstalled=0 and Type='Software' and IsHidden=0"`.
    pub fn update_searcher_search(
        &self,
        session_id: u32,
        criteria: &str,
    ) -> Result<SearchResult, i32> {
        if !self.sessions.contains_key(&session_id) {
            return Err(WU_E_NOT_INITIALIZED);
        }
        let mut req_installed: Option<bool> = None;
        let mut req_hidden: Option<bool> = None;
        let mut req_kind: Option<UpdateKind> = None;

        for clause in criteria.split(" and ") {
            let trimmed = clause.trim();
            if trimmed.is_empty() {
                continue;
            }
            let lower = trimmed.to_ascii_lowercase();
            if lower == "isinstalled=0" {
                req_installed = Some(false);
            } else if lower == "isinstalled=1" {
                req_installed = Some(true);
            } else if lower == "ishidden=0" {
                req_hidden = Some(false);
            } else if lower == "ishidden=1" {
                req_hidden = Some(true);
            } else if lower == "type='software'" {
                req_kind = Some(UpdateKind::Software);
            } else if lower == "type='driver'" {
                req_kind = Some(UpdateKind::Driver);
            } else {
                return Err(WU_E_INVALID_CRITERIA);
            }
        }

        let updates = self
            .catalog
            .iter()
            .filter(|u| req_installed.map_or(true, |v| u.is_installed == v))
            .filter(|u| req_hidden.map_or(true, |v| u.is_hidden == v))
            .filter(|u| req_kind.map_or(true, |v| u.kind == v))
            .cloned()
            .collect();

        Ok(SearchResult {
            result_code: OperationResultCode::Succeeded,
            updates,
        })
    }

    /// `IUpdateDownloader::Download`: downloads the specified update IDs.
    pub fn update_downloader_download(
        &mut self,
        session_id: u32,
        update_ids: &[&str],
    ) -> Result<DownloadResult, i32> {
        if !self.sessions.contains_key(&session_id) {
            return Err(WU_E_NOT_INITIALIZED);
        }
        let mut downloaded_ids = Vec::new();
        for id in update_ids {
            if let Some(u) = self.catalog.iter_mut().find(|u| u.update_id == *id) {
                u.is_downloaded = true;
                downloaded_ids.push(u.update_id.clone());
            }
        }
        let result_code = if downloaded_ids.len() == update_ids.len() {
            OperationResultCode::Succeeded
        } else if !downloaded_ids.is_empty() {
            OperationResultCode::SucceededWithErrors
        } else {
            OperationResultCode::Failed
        };
        Ok(DownloadResult {
            result_code,
            hresult: if result_code == OperationResultCode::Failed {
                E_FAIL
            } else {
                S_OK
            },
            downloaded_ids,
        })
    }

    /// `IUpdateInstaller::Install`: installs the specified downloaded update IDs.
    pub fn update_installer_install(
        &mut self,
        session_id: u32,
        update_ids: &[&str],
    ) -> Result<InstallationResult, i32> {
        if !self.sessions.contains_key(&session_id) {
            return Err(WU_E_NOT_INITIALIZED);
        }
        let mut installed_ids = Vec::new();
        let mut reboot_required = false;
        for id in update_ids {
            if let Some(u) = self
                .catalog
                .iter_mut()
                .find(|u| u.update_id == *id && u.is_downloaded)
            {
                u.is_installed = true;
                if u.reboot_required {
                    reboot_required = true;
                }
                installed_ids.push(u.update_id.clone());
            }
        }
        let result_code = if installed_ids.len() == update_ids.len() {
            OperationResultCode::Succeeded
        } else if !installed_ids.is_empty() {
            OperationResultCode::SucceededWithErrors
        } else {
            OperationResultCode::Failed
        };
        Ok(InstallationResult {
            result_code,
            hresult: if result_code == OperationResultCode::Failed {
                E_FAIL
            } else {
                S_OK
            },
            reboot_required,
            installed_ids,
        })
    }

    pub fn catalog(&self) -> &[UpdateRecord] {
        &self.catalog
    }
}

// ============================================================================
// wuauserv.dll: Windows Update Service state machine & defer/pause policy
// ============================================================================

/// High-level state machine phase of `wuauserv.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WuServicePhase {
    Stopped,
    Idle,
    Scanning,
    Downloading,
    Installing,
    PendingReboot,
    Paused,
}

/// Lifecycle state of an individual queued update item in `wuauserv.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WuItemState {
    QueuedForDownload,
    Downloaded,
    Installed,
    Deferred,
}

/// Queued item inside the Windows Update Service pipeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WuQueueItem {
    pub update_id: String,
    pub kb_article: String,
    pub is_feature_update: bool,
    pub age_days: u32,
    pub reboot_required: bool,
    pub state: WuItemState,
}

/// Deferral and pause policy enforced by `wuauserv.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WuDeferralPolicy {
    pub feature_update_deferral_days: u32,
    pub quality_update_deferral_days: u32,
    pub paused_until_epoch: Option<u64>,
    pub allow_metered_download: bool,
}

impl Default for WuDeferralPolicy {
    fn default() -> Self {
        Self {
            feature_update_deferral_days: 0,
            quality_update_deferral_days: 0,
            paused_until_epoch: None,
            allow_metered_download: false,
        }
    }
}

/// `wuauserv.dll` Windows Update Service state machine.
#[derive(Debug, Clone)]
pub struct WuauServState {
    phase: WuServicePhase,
    pub policy: WuDeferralPolicy,
    queue: VecDeque<WuQueueItem>,
    completed: Vec<WuQueueItem>,
    deferred: Vec<WuQueueItem>,
    pending_reboot: bool,
}

impl Default for WuauServState {
    fn default() -> Self {
        Self::new()
    }
}

impl WuauServState {
    pub fn new() -> Self {
        Self {
            phase: WuServicePhase::Stopped,
            policy: WuDeferralPolicy::default(),
            queue: VecDeque::new(),
            completed: Vec::new(),
            deferred: Vec::new(),
            pending_reboot: false,
        }
    }

    pub fn phase(&self) -> WuServicePhase {
        self.phase
    }

    /// Starts the Windows Update service (`Stopped -> Idle`).
    pub fn start_service(&mut self) -> WuServicePhase {
        if self.phase == WuServicePhase::Stopped {
            self.phase = WuServicePhase::Idle;
        }
        self.phase
    }

    /// Stops the Windows Update service.
    pub fn stop_service(&mut self) -> WuServicePhase {
        self.phase = WuServicePhase::Stopped;
        self.phase
    }

    /// Pauses updates until `until_epoch` (Unix timestamp seconds).
    pub fn pause_updates(&mut self, until_epoch: u64) {
        self.policy.paused_until_epoch = Some(until_epoch);
        if self.phase != WuServicePhase::Stopped {
            self.phase = WuServicePhase::Paused;
        }
    }

    /// Resumes updates immediately.
    pub fn resume_updates(&mut self) {
        self.policy.paused_until_epoch = None;
        if self.phase == WuServicePhase::Paused {
            self.phase = WuServicePhase::Idle;
        }
    }

    /// Checks whether updates are paused at `now_epoch`.
    pub fn is_paused_at(&self, now_epoch: u64) -> bool {
        self.policy
            .paused_until_epoch
            .map(|until| now_epoch < until)
            .unwrap_or(false)
    }

    /// Runs a scan against `wuapi`, applying deferral and pause policies, and
    /// queues eligible updates for download/install.
    pub fn trigger_scan(&mut self, wuapi: &WuApiState, now_epoch: u64) -> Result<usize, i32> {
        if self.phase == WuServicePhase::Stopped {
            return Err(WU_E_NOT_INITIALIZED);
        }
        if self.is_paused_at(now_epoch) {
            self.phase = WuServicePhase::Paused;
            return Ok(0);
        }
        self.phase = WuServicePhase::Scanning;
        self.deferred.clear();

        let mut queued = 0usize;
        for u in wuapi.catalog() {
            if u.is_installed || u.is_hidden {
                continue;
            }
            let is_feature = u.title.to_ascii_lowercase().contains("feature update");
            let item = WuQueueItem {
                update_id: u.update_id.clone(),
                kb_article: u.kb_article.clone(),
                is_feature_update: is_feature,
                age_days: 1,
                reboot_required: u.reboot_required,
                state: WuItemState::QueuedForDownload,
            };
            let deferral_limit = if is_feature {
                self.policy.feature_update_deferral_days
            } else {
                self.policy.quality_update_deferral_days
            };
            if item.age_days < deferral_limit {
                let mut def = item;
                def.state = WuItemState::Deferred;
                self.deferred.push(def);
            } else if !self.queue.iter().any(|q| q.update_id == item.update_id) {
                self.queue.push_back(item);
                queued += 1;
            }
        }

        self.phase = if self.queue.is_empty() {
            WuServicePhase::Idle
        } else {
            WuServicePhase::Downloading
        };
        Ok(queued)
    }

    /// Advances the service state machine by one step:
    /// `Downloading -> Installing -> PendingReboot / Idle`.
    pub fn step(&mut self, now_epoch: u64) -> WuServicePhase {
        if self.phase == WuServicePhase::Stopped {
            return WuServicePhase::Stopped;
        }
        if self.is_paused_at(now_epoch) {
            self.phase = WuServicePhase::Paused;
            return self.phase;
        }

        match self.phase {
            WuServicePhase::Downloading => {
                for item in &mut self.queue {
                    if item.state == WuItemState::QueuedForDownload {
                        item.state = WuItemState::Downloaded;
                    }
                }
                self.phase = if self.queue.is_empty() {
                    WuServicePhase::Idle
                } else {
                    WuServicePhase::Installing
                };
            }
            WuServicePhase::Installing => {
                while let Some(mut item) = self.queue.pop_front() {
                    item.state = WuItemState::Installed;
                    if item.reboot_required {
                        self.pending_reboot = true;
                    }
                    self.completed.push(item);
                }
                self.phase = if self.pending_reboot {
                    WuServicePhase::PendingReboot
                } else {
                    WuServicePhase::Idle
                };
            }
            WuServicePhase::Paused => {
                // Pause window expired at `now_epoch`.
                self.policy.paused_until_epoch = None;
                self.phase = WuServicePhase::Idle;
            }
            _ => {}
        }
        self.phase
    }

    /// Clears `PendingReboot` after a simulated system restart.
    pub fn complete_reboot(&mut self) {
        self.pending_reboot = false;
        if self.phase == WuServicePhase::PendingReboot {
            self.phase = WuServicePhase::Idle;
        }
    }

    pub fn queued_items(&self) -> &VecDeque<WuQueueItem> {
        &self.queue
    }

    pub fn completed_items(&self) -> &[WuQueueItem] {
        &self.completed
    }

    pub fn deferred_items(&self) -> &[WuQueueItem] {
        &self.deferred
    }
}
