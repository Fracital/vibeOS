//! Authentic Windows File, Folder, and Drive Properties Sheet
//! (`SHObjectProperties`) across Windows 3.1 through Windows 11.

use super::edition::{
    format_windows_size, size_on_disk, DialogButton, DialogButtonId, DialogLifecycle,
    WindowsEdition,
};

/// Kind of shell object being inspected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShellObjectKind {
    File,
    Executable,
    Shortcut,
    Folder,
    Drive(DriveKind),
}

/// Drive media category for drive property sheets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DriveKind {
    FixedLocal,
    Removable,
    OpticalCdRom,
    Network,
}

/// Identifiers for property sheet tabs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PropertiesTabId {
    General,
    Sharing,
    Security,
    PreviousVersions,
    Details,
    Compatibility,
    Tools,
    Hardware,
    Quota,
    Customize,
}

impl PropertiesTabId {
    /// Display caption of the tab for the given Windows edition.
    pub const fn title(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::General => "General",
            Self::Sharing => "Sharing",
            Self::Security => "Security",
            Self::PreviousVersions => "Previous Versions",
            Self::Details => {
                if edition.supports_uac() {
                    "Details"
                } else {
                    "Summary"
                }
            }
            Self::Compatibility => "Compatibility",
            Self::Tools => "Tools",
            Self::Hardware => "Hardware",
            Self::Quota => "Quota",
            Self::Customize => "Customize",
        }
    }
}

/// File attribute flags shown on the `General` tab and `Advanced Attributes` subdialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileAttributes {
    pub read_only: bool,
    pub hidden: bool,
    pub archive: bool,
    pub index_contents: bool,
    pub compress_contents: bool,
    pub encrypt_contents: bool,
}

impl Default for FileAttributes {
    fn default() -> Self {
        Self {
            read_only: false,
            hidden: false,
            archive: true,
            index_contents: true,
            compress_contents: false,
            encrypt_contents: false,
        }
    }
}

/// General tab data for files, folders, and drives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeneralTabState {
    pub icon_id: String,
    pub name: String,
    pub type_of_file: String,
    pub opens_with: Option<String>,
    pub location: String,
    pub size_bytes: u64,
    pub cluster_size: u64,
    pub created: String,
    pub modified: String,
    pub accessed: String,
    pub attributes: FileAttributes,
    /// Folder-only counts (`Contains: X Files, Y Folders`).
    pub contains_files: Option<u64>,
    pub contains_folders: Option<u64>,
    /// Drive-only storage metadata.
    pub file_system: Option<String>,
    pub used_space_bytes: Option<u64>,
    pub free_space_bytes: Option<u64>,
}

impl GeneralTabState {
    /// Formatted `Size:` string matching Windows Properties.
    pub fn formatted_size(&self) -> String {
        format_windows_size(self.size_bytes)
    }

    /// Formatted `Size on disk:` string rounded to cluster size.
    pub fn formatted_size_on_disk(&self) -> String {
        format_windows_size(size_on_disk(self.size_bytes, self.cluster_size))
    }

    /// Total drive capacity when inspecting a drive.
    pub fn drive_capacity_bytes(&self) -> Option<u64> {
        match (self.used_space_bytes, self.free_space_bytes) {
            (Some(u), Some(f)) => Some(u.saturating_add(f)),
            _ => None,
        }
    }

    /// Folder `Contains:` summary string.
    pub fn formatted_contains(&self) -> Option<String> {
        match (self.contains_files, self.contains_folders) {
            (Some(files), Some(folders)) => Some(format!("{} Files, {} Folders", files, folders)),
            _ => None,
        }
    }
}

/// Standard NTFS permission rows shown on the `Security` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NtfsPermission {
    FullControl,
    Modify,
    ReadAndExecute,
    ListFolderContents,
    Read,
    Write,
    SpecialPermissions,
}

impl NtfsPermission {
    pub const FILE_PERMISSIONS: [Self; 6] = [
        Self::FullControl,
        Self::Modify,
        Self::ReadAndExecute,
        Self::Read,
        Self::Write,
        Self::SpecialPermissions,
    ];

    pub const FOLDER_PERMISSIONS: [Self; 7] = [
        Self::FullControl,
        Self::Modify,
        Self::ReadAndExecute,
        Self::ListFolderContents,
        Self::Read,
        Self::Write,
        Self::SpecialPermissions,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::FullControl => "Full control",
            Self::Modify => "Modify",
            Self::ReadAndExecute => "Read & execute",
            Self::ListFolderContents => "List folder contents",
            Self::Read => "Read",
            Self::Write => "Write",
            Self::SpecialPermissions => "Special permissions",
        }
    }
}

/// Allow / Deny state for a single permission row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PermissionToggle {
    pub allow: bool,
    pub deny: bool,
}

/// An NT security principal and its ACL checklist on the `Security` tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityPrincipalAcl {
    pub display_name: String,
    pub sid: String,
    pub full_control: PermissionToggle,
    pub modify: PermissionToggle,
    pub read_and_execute: PermissionToggle,
    pub list_folder_contents: PermissionToggle,
    pub read: PermissionToggle,
    pub write: PermissionToggle,
    pub special_permissions: PermissionToggle,
}

impl SecurityPrincipalAcl {
    /// Construct a principal with full control allowed (SYSTEM / Administrators).
    pub fn full_control_allowed(display_name: impl Into<String>, sid: impl Into<String>) -> Self {
        let on = PermissionToggle {
            allow: true,
            deny: false,
        };
        Self {
            display_name: display_name.into(),
            sid: sid.into(),
            full_control: on,
            modify: on,
            read_and_execute: on,
            list_folder_contents: on,
            read: on,
            write: on,
            special_permissions: PermissionToggle::default(),
        }
    }

    /// Construct a principal with Read & execute + Read allowed (Users).
    pub fn read_execute_allowed(display_name: impl Into<String>, sid: impl Into<String>) -> Self {
        let on = PermissionToggle {
            allow: true,
            deny: false,
        };
        Self {
            display_name: display_name.into(),
            sid: sid.into(),
            full_control: PermissionToggle::default(),
            modify: PermissionToggle::default(),
            read_and_execute: on,
            list_folder_contents: on,
            read: on,
            write: PermissionToggle::default(),
            special_permissions: PermissionToggle::default(),
        }
    }

    /// Read a permission row.
    pub const fn get(&self, perm: NtfsPermission) -> PermissionToggle {
        match perm {
            NtfsPermission::FullControl => self.full_control,
            NtfsPermission::Modify => self.modify,
            NtfsPermission::ReadAndExecute => self.read_and_execute,
            NtfsPermission::ListFolderContents => self.list_folder_contents,
            NtfsPermission::Read => self.read,
            NtfsPermission::Write => self.write,
            NtfsPermission::SpecialPermissions => self.special_permissions,
        }
    }

    /// Evaluate whether the permission is effectively allowed (Windows rule: Deny overrides Allow).
    pub const fn is_effectively_allowed(&self, perm: NtfsPermission) -> bool {
        let t = self.get(perm);
        t.allow && !t.deny
    }

    /// Set the `Allow` checkbox with authentic Windows cascading semantics.
    pub fn set_allow(&mut self, perm: NtfsPermission, checked: bool) {
        match perm {
            NtfsPermission::FullControl => {
                if checked {
                    for p in [
                        NtfsPermission::FullControl,
                        NtfsPermission::Modify,
                        NtfsPermission::ReadAndExecute,
                        NtfsPermission::ListFolderContents,
                        NtfsPermission::Read,
                        NtfsPermission::Write,
                    ] {
                        let slot = self.slot_mut(p);
                        slot.allow = true;
                        slot.deny = false;
                    }
                } else {
                    self.full_control.allow = false;
                }
            }
            NtfsPermission::Modify => {
                if checked {
                    for p in [
                        NtfsPermission::Modify,
                        NtfsPermission::ReadAndExecute,
                        NtfsPermission::ListFolderContents,
                        NtfsPermission::Read,
                        NtfsPermission::Write,
                    ] {
                        let slot = self.slot_mut(p);
                        slot.allow = true;
                        slot.deny = false;
                    }
                } else {
                    self.modify.allow = false;
                    self.full_control.allow = false;
                }
            }
            NtfsPermission::ReadAndExecute => {
                if checked {
                    self.read_and_execute.allow = true;
                    self.read_and_execute.deny = false;
                    self.read.allow = true;
                    self.read.deny = false;
                } else {
                    self.read_and_execute.allow = false;
                    self.modify.allow = false;
                    self.full_control.allow = false;
                }
            }
            other => {
                let slot = self.slot_mut(other);
                slot.allow = checked;
                if checked {
                    slot.deny = false;
                } else {
                    self.full_control.allow = false;
                }
            }
        }
    }

    /// Set the `Deny` checkbox with authentic Windows mutual exclusion against `Allow`.
    pub fn set_deny(&mut self, perm: NtfsPermission, checked: bool) {
        match perm {
            NtfsPermission::FullControl => {
                if checked {
                    for p in [
                        NtfsPermission::FullControl,
                        NtfsPermission::Modify,
                        NtfsPermission::ReadAndExecute,
                        NtfsPermission::ListFolderContents,
                        NtfsPermission::Read,
                        NtfsPermission::Write,
                    ] {
                        let slot = self.slot_mut(p);
                        slot.deny = true;
                        slot.allow = false;
                    }
                } else {
                    self.full_control.deny = false;
                }
            }
            other => {
                let slot = self.slot_mut(other);
                slot.deny = checked;
                if checked {
                    slot.allow = false;
                    self.full_control.allow = false;
                }
            }
        }
    }

    fn slot_mut(&mut self, perm: NtfsPermission) -> &mut PermissionToggle {
        match perm {
            NtfsPermission::FullControl => &mut self.full_control,
            NtfsPermission::Modify => &mut self.modify,
            NtfsPermission::ReadAndExecute => &mut self.read_and_execute,
            NtfsPermission::ListFolderContents => &mut self.list_folder_contents,
            NtfsPermission::Read => &mut self.read,
            NtfsPermission::Write => &mut self.write,
            NtfsPermission::SpecialPermissions => &mut self.special_permissions,
        }
    }
}

/// Security tab state containing the list of principals and selected row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityTabState {
    pub object_name: String,
    pub principals: Vec<SecurityPrincipalAcl>,
    pub selected_principal: usize,
}

impl SecurityTabState {
    /// Build authentic Windows default NTFS ACLs for the given edition.
    pub fn default_for(edition: WindowsEdition, object_name: impl Into<String>) -> Self {
        let mut principals = vec![
            SecurityPrincipalAcl::full_control_allowed("SYSTEM", "S-1-5-18"),
            SecurityPrincipalAcl::full_control_allowed(
                "Administrators (VIBEOS\\Administrators)",
                "S-1-5-32-544",
            ),
            SecurityPrincipalAcl::read_execute_allowed("Users (VIBEOS\\Users)", "S-1-5-32-545"),
            SecurityPrincipalAcl::read_execute_allowed("Authenticated Users", "S-1-5-11"),
        ];
        if edition.supports_uac() {
            principals.push(SecurityPrincipalAcl::full_control_allowed(
                "TrustedInstaller",
                "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
            ));
        }
        Self {
            object_name: object_name.into(),
            principals,
            selected_principal: 0,
        }
    }

    /// Return the currently selected principal ACL.
    pub fn current_principal(&self) -> Option<&SecurityPrincipalAcl> {
        self.principals.get(self.selected_principal)
    }

    /// Mutable access to the currently selected principal ACL.
    pub fn current_principal_mut(&mut self) -> Option<&mut SecurityPrincipalAcl> {
        self.principals.get_mut(self.selected_principal)
    }
}

/// Single key-value property row on the `Details` tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailPropertyRow {
    pub category: String,
    pub property: String,
    pub value: String,
}

/// `Details` tab state (version and metadata properties).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailsTabState {
    pub rows: Vec<DetailPropertyRow>,
}

/// Snapshot entry on the `Previous Versions` tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviousVersionEntry {
    pub name: String,
    pub date_modified: String,
    pub source_label: String,
}

/// `Previous Versions` tab state.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PreviousVersionsTabState {
    pub versions: Vec<PreviousVersionEntry>,
    pub selected_index: Option<usize>,
}

impl PreviousVersionsTabState {
    pub fn empty_notice(&self) -> Option<&'static str> {
        if self.versions.is_empty() {
            Some("There are no previous versions available")
        } else {
            None
        }
    }
}

/// Target Windows compatibility modes offered on the `Compatibility` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CompatibilityOsMode {
    Win95,
    Win98Me,
    WinNt4Sp5,
    Win2000,
    WinXpSp2,
    WinXpSp3,
    WinVista,
    WinVistaSp1,
    WinVistaSp2,
    Win7,
    Win8,
}

impl CompatibilityOsMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Win95 => "Windows 95",
            Self::Win98Me => "Windows 98 / Windows Me",
            Self::WinNt4Sp5 => "Windows NT 4.0 (Service Pack 5)",
            Self::Win2000 => "Windows 2000",
            Self::WinXpSp2 => "Windows XP (Service Pack 2)",
            Self::WinXpSp3 => "Windows XP (Service Pack 3)",
            Self::WinVista => "Windows Vista",
            Self::WinVistaSp1 => "Windows Vista (Service Pack 1)",
            Self::WinVistaSp2 => "Windows Vista (Service Pack 2)",
            Self::Win7 => "Windows 7",
            Self::Win8 => "Windows 8",
        }
    }

    /// Modes legitimately available on a given host Windows edition.
    pub fn available_for_host(edition: WindowsEdition) -> Vec<Self> {
        match edition {
            WindowsEdition::WinXp => vec![
                Self::Win95,
                Self::Win98Me,
                Self::WinNt4Sp5,
                Self::Win2000,
            ],
            WindowsEdition::WinVista => vec![
                Self::Win95,
                Self::Win98Me,
                Self::WinNt4Sp5,
                Self::Win2000,
                Self::WinXpSp2,
            ],
            WindowsEdition::Win7 => vec![
                Self::Win95,
                Self::Win98Me,
                Self::WinNt4Sp5,
                Self::Win2000,
                Self::WinXpSp2,
                Self::WinXpSp3,
                Self::WinVista,
                Self::WinVistaSp1,
                Self::WinVistaSp2,
            ],
            WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
                Self::Win95,
                Self::Win98Me,
                Self::WinXpSp2,
                Self::WinXpSp3,
                Self::WinVista,
                Self::WinVistaSp1,
                Self::WinVistaSp2,
                Self::Win7,
            ],
            WindowsEdition::Win10 | WindowsEdition::Win11 => vec![
                Self::Win95,
                Self::Win98Me,
                Self::WinXpSp2,
                Self::WinXpSp3,
                Self::WinVista,
                Self::WinVistaSp1,
                Self::WinVistaSp2,
                Self::Win7,
                Self::Win8,
            ],
            _ => Vec::new(),
        }
    }
}

/// Reduced color mode setting on the `Compatibility` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReducedColorMode {
    Color8Bit256,
    Color16Bit65536,
}

/// `Compatibility` tab state for `.exe` files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompatibilityTabState {
    pub run_in_compat_mode: bool,
    pub compat_mode: CompatibilityOsMode,
    pub available_modes: Vec<CompatibilityOsMode>,
    pub reduced_color_enabled: bool,
    pub reduced_color_mode: ReducedColorMode,
    pub run_in_640x480: bool,
    pub disable_visual_themes: bool,
    pub disable_fullscreen_optimizations: bool,
    pub override_high_dpi_scaling: bool,
    pub run_as_administrator: bool,
}

impl CompatibilityTabState {
    pub fn default_for(edition: WindowsEdition) -> Self {
        let available_modes = CompatibilityOsMode::available_for_host(edition);
        let default_mode = available_modes
            .last()
            .copied()
            .unwrap_or(CompatibilityOsMode::WinXpSp3);
        Self {
            run_in_compat_mode: false,
            compat_mode: default_mode,
            available_modes,
            reduced_color_enabled: false,
            reduced_color_mode: ReducedColorMode::Color8Bit256,
            run_in_640x480: false,
            disable_visual_themes: false,
            disable_fullscreen_optimizations: false,
            override_high_dpi_scaling: false,
            run_as_administrator: false,
        }
    }
}

/// Drive `Tools` tab state (Error checking, Defragment/Optimize, Backup).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveToolsTabState {
    pub error_check_button: &'static str,
    pub optimize_button: &'static str,
    pub shows_backup_section: bool,
    pub last_check_status: String,
    pub last_optimize_status: String,
}

impl DriveToolsTabState {
    pub fn default_for(edition: WindowsEdition) -> Self {
        let modern = matches!(
            edition,
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
        );
        Self {
            error_check_button: if modern { "Check" } else { "Check now..." },
            optimize_button: if modern {
                "Optimize"
            } else {
                "Defragment now..."
            },
            shows_backup_section: !modern,
            last_check_status: "You don't need to scan this drive.".to_string(),
            last_optimize_status: "OK (0% fragmented)".to_string(),
        }
    }
}

/// Hardware device row on the Drive `Hardware` tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HardwareDeviceEntry {
    pub name: String,
    pub device_type: String,
    pub manufacturer: String,
    pub location: String,
    pub status: String,
}

/// Drive `Hardware` tab state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveHardwareTabState {
    pub devices: Vec<HardwareDeviceEntry>,
    pub selected_index: usize,
}

impl DriveHardwareTabState {
    pub fn default_vibeos_drives() -> Self {
        Self {
            devices: vec![
                HardwareDeviceEntry {
                    name: "vibeOS Virtual NVMe Disk 0".to_string(),
                    device_type: "Disk drives".to_string(),
                    manufacturer: "(Standard disk drives)".to_string(),
                    location: "Bus Number 0, Target Id 0, LUN 0".to_string(),
                    status: "This device is working properly.".to_string(),
                },
                HardwareDeviceEntry {
                    name: "vibeOS Virtual DVD-ROM".to_string(),
                    device_type: "DVD/CD-ROM drives".to_string(),
                    manufacturer: "(Standard CD-ROM drives)".to_string(),
                    location: "Bus Number 1, Target Id 0, LUN 0".to_string(),
                    status: "This device is working properly.".to_string(),
                },
            ],
            selected_index: 0,
        }
    }
}

/// Drive `Quota` tab state (NTFS fixed volumes on Windows 2000+).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveQuotaTabState {
    pub enable_quota_management: bool,
    pub deny_disk_space_exceeding_limit: bool,
    pub limit_disk_space: bool,
    pub limit_mb: u64,
    pub warning_level_mb: u64,
    pub log_event_on_limit: bool,
    pub log_event_on_warning: bool,
}

impl Default for DriveQuotaTabState {
    fn default() -> Self {
        Self {
            enable_quota_management: false,
            deny_disk_space_exceeding_limit: false,
            limit_disk_space: false,
            limit_mb: 1024,
            warning_level_mb: 900,
            log_event_on_limit: false,
            log_event_on_warning: false,
        }
    }
}

/// Complete File / Folder / Drive Properties dialog (`SHObjectProperties`).
#[derive(Debug, Clone)]
pub struct PropertiesSheet {
    pub edition: WindowsEdition,
    pub kind: ShellObjectKind,
    pub tabs: Vec<PropertiesTabId>,
    pub active_tab: PropertiesTabId,
    pub general: GeneralTabState,
    pub security: Option<SecurityTabState>,
    pub details: Option<DetailsTabState>,
    pub previous_versions: Option<PreviousVersionsTabState>,
    pub compatibility: Option<CompatibilityTabState>,
    pub tools: Option<DriveToolsTabState>,
    pub hardware: Option<DriveHardwareTabState>,
    pub quota: Option<DriveQuotaTabState>,
    pub dirty: bool,
    pub lifecycle: DialogLifecycle,
    committed_general: GeneralTabState,
    committed_security: Option<SecurityTabState>,
    committed_compatibility: Option<CompatibilityTabState>,
    committed_quota: Option<DriveQuotaTabState>,
}

impl PropertiesSheet {
    /// Open a File Properties dialog for a regular document or executable.
    pub fn for_file(
        edition: WindowsEdition,
        name: impl Into<String>,
        location: impl Into<String>,
        type_of_file: impl Into<String>,
        opens_with: impl Into<String>,
        size_bytes: u64,
        is_executable: bool,
    ) -> Self {
        let name = name.into();
        let location = location.into();
        let type_of_file = type_of_file.into();
        let kind = if is_executable {
            ShellObjectKind::Executable
        } else {
            ShellObjectKind::File
        };
        let general = GeneralTabState {
            icon_id: if is_executable {
                "shell32:app_exe".to_string()
            } else {
                "shell32:document".to_string()
            },
            name: name.clone(),
            type_of_file: type_of_file.clone(),
            opens_with: Some(opens_with.into()),
            location: location.clone(),
            size_bytes,
            cluster_size: 4096,
            created: "Saturday, December 12, 2026, 12:00:00 PM".to_string(),
            modified: "Saturday, December 12, 2026, 12:30:00 PM".to_string(),
            accessed: "Saturday, December 12, 2026, 12:45:00 PM".to_string(),
            attributes: FileAttributes::default(),
            contains_files: None,
            contains_folders: None,
            file_system: None,
            used_space_bytes: None,
            free_space_bytes: None,
        };

        let mut tabs = vec![PropertiesTabId::General];
        let compatibility = if is_executable && edition.supports_compatibility_tab() {
            tabs.push(PropertiesTabId::Compatibility);
            Some(CompatibilityTabState::default_for(edition))
        } else {
            None
        };
        let security = if edition.supports_ntfs_security() {
            tabs.push(PropertiesTabId::Security);
            Some(SecurityTabState::default_for(
                edition,
                format!("{}\\{}", location, name),
            ))
        } else {
            None
        };
        let details = if edition >= WindowsEdition::Win2000 {
            tabs.push(PropertiesTabId::Details);
            let mut rows = vec![
                DetailPropertyRow {
                    category: "File".to_string(),
                    property: "Name".to_string(),
                    value: name.clone(),
                },
                DetailPropertyRow {
                    category: "File".to_string(),
                    property: "Type".to_string(),
                    value: type_of_file,
                },
                DetailPropertyRow {
                    category: "File".to_string(),
                    property: "Folder path".to_string(),
                    value: location,
                },
                DetailPropertyRow {
                    category: "File".to_string(),
                    property: "Size".to_string(),
                    value: general.formatted_size(),
                },
                DetailPropertyRow {
                    category: "File".to_string(),
                    property: "Owner".to_string(),
                    value: "VIBEOS\\User".to_string(),
                },
            ];
            if is_executable {
                rows.push(DetailPropertyRow {
                    category: "Description".to_string(),
                    property: "File version".to_string(),
                    value: format!("{}.0.0", edition.build_number()),
                });
                rows.push(DetailPropertyRow {
                    category: "Description".to_string(),
                    property: "Product name".to_string(),
                    value: edition.product_name().to_string(),
                });
                rows.push(DetailPropertyRow {
                    category: "Description".to_string(),
                    property: "Copyright".to_string(),
                    value: edition.copyright_notice().to_string(),
                });
            }
            Some(DetailsTabState { rows })
        } else {
            None
        };
        let previous_versions = if edition.supports_previous_versions() {
            tabs.push(PropertiesTabId::PreviousVersions);
            Some(PreviousVersionsTabState::default())
        } else {
            None
        };

        Self::assemble(
            edition,
            kind,
            tabs,
            general,
            security,
            details,
            previous_versions,
            compatibility,
            None,
            None,
            None,
        )
    }

    /// Open a Folder Properties dialog.
    pub fn for_folder(
        edition: WindowsEdition,
        name: impl Into<String>,
        location: impl Into<String>,
        size_bytes: u64,
        file_count: u64,
        folder_count: u64,
    ) -> Self {
        let name = name.into();
        let location = location.into();
        let general = GeneralTabState {
            icon_id: "shell32:folder".to_string(),
            name: name.clone(),
            type_of_file: "File folder".to_string(),
            opens_with: None,
            location: location.clone(),
            size_bytes,
            cluster_size: 4096,
            created: "Saturday, December 12, 2026, 12:00:00 PM".to_string(),
            modified: "Saturday, December 12, 2026, 12:30:00 PM".to_string(),
            accessed: "Saturday, December 12, 2026, 12:45:00 PM".to_string(),
            attributes: FileAttributes::default(),
            contains_files: Some(file_count),
            contains_folders: Some(folder_count),
            file_system: None,
            used_space_bytes: None,
            free_space_bytes: None,
        };

        let mut tabs = vec![PropertiesTabId::General];
        if !edition.is_win16() {
            tabs.push(PropertiesTabId::Sharing);
        }
        let security = if edition.supports_ntfs_security() {
            tabs.push(PropertiesTabId::Security);
            Some(SecurityTabState::default_for(
                edition,
                format!("{}\\{}", location, name),
            ))
        } else {
            None
        };
        let previous_versions = if edition.supports_previous_versions() {
            tabs.push(PropertiesTabId::PreviousVersions);
            Some(PreviousVersionsTabState::default())
        } else {
            None
        };
        if edition >= WindowsEdition::WinXp {
            tabs.push(PropertiesTabId::Customize);
        }

        Self::assemble(
            edition,
            ShellObjectKind::Folder,
            tabs,
            general,
            security,
            None,
            previous_versions,
            None,
            None,
            None,
            None,
        )
    }

    /// Open a Drive Properties dialog (`Local Disk (C:)`, removable, optical, or network).
    pub fn for_drive(
        edition: WindowsEdition,
        volume_label: impl Into<String>,
        drive_letter: char,
        drive_kind: DriveKind,
        file_system: impl Into<String>,
        used_space_bytes: u64,
        free_space_bytes: u64,
    ) -> Self {
        let label = volume_label.into();
        let fs = file_system.into();
        let type_of_file = match drive_kind {
            DriveKind::FixedLocal => "Local Disk",
            DriveKind::Removable => "Removable Disk",
            DriveKind::OpticalCdRom => "CD Drive",
            DriveKind::Network => "Network Drive",
        };
        let general = GeneralTabState {
            icon_id: "shell32:drive_fixed".to_string(),
            name: format!("{} ({}:)", label, drive_letter.to_ascii_uppercase()),
            type_of_file: type_of_file.to_string(),
            opens_with: None,
            location: format!("{}:\\", drive_letter.to_ascii_uppercase()),
            size_bytes: used_space_bytes,
            cluster_size: 4096,
            created: String::new(),
            modified: String::new(),
            accessed: String::new(),
            attributes: FileAttributes::default(),
            contains_files: None,
            contains_folders: None,
            file_system: Some(fs.clone()),
            used_space_bytes: Some(used_space_bytes),
            free_space_bytes: Some(free_space_bytes),
        };

        let mut tabs = vec![PropertiesTabId::General];
        let tools = if !edition.is_win16() {
            tabs.push(PropertiesTabId::Tools);
            Some(DriveToolsTabState::default_for(edition))
        } else {
            None
        };
        let hardware = if edition >= WindowsEdition::Win2000 {
            tabs.push(PropertiesTabId::Hardware);
            Some(DriveHardwareTabState::default_vibeos_drives())
        } else {
            None
        };
        if !edition.is_win16() {
            tabs.push(PropertiesTabId::Sharing);
        }
        let security = if edition.supports_ntfs_security() && fs.eq_ignore_ascii_case("NTFS") {
            tabs.push(PropertiesTabId::Security);
            Some(SecurityTabState::default_for(
                edition,
                format!("{}:\\", drive_letter.to_ascii_uppercase()),
            ))
        } else {
            None
        };
        let previous_versions = if edition.supports_previous_versions() {
            tabs.push(PropertiesTabId::PreviousVersions);
            Some(PreviousVersionsTabState::default())
        } else {
            None
        };
        let quota = if edition >= WindowsEdition::Win2000
            && drive_kind == DriveKind::FixedLocal
            && fs.eq_ignore_ascii_case("NTFS")
        {
            tabs.push(PropertiesTabId::Quota);
            Some(DriveQuotaTabState::default())
        } else {
            None
        };

        Self::assemble(
            edition,
            ShellObjectKind::Drive(drive_kind),
            tabs,
            general,
            security,
            None,
            previous_versions,
            None,
            tools,
            hardware,
            quota,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn assemble(
        edition: WindowsEdition,
        kind: ShellObjectKind,
        tabs: Vec<PropertiesTabId>,
        general: GeneralTabState,
        security: Option<SecurityTabState>,
        details: Option<DetailsTabState>,
        previous_versions: Option<PreviousVersionsTabState>,
        compatibility: Option<CompatibilityTabState>,
        tools: Option<DriveToolsTabState>,
        hardware: Option<DriveHardwareTabState>,
        quota: Option<DriveQuotaTabState>,
    ) -> Self {
        Self {
            edition,
            kind,
            tabs,
            active_tab: PropertiesTabId::General,
            committed_general: general.clone(),
            committed_security: security.clone(),
            committed_compatibility: compatibility.clone(),
            committed_quota: quota.clone(),
            general,
            security,
            details,
            previous_versions,
            compatibility,
            tools,
            hardware,
            quota,
            dirty: false,
            lifecycle: DialogLifecycle::Open,
        }
    }

    /// Authentic dialog window title (`<name> Properties`).
    pub fn title(&self) -> String {
        format!("{} Properties", self.general.name)
    }

    /// Select a tab if present on this sheet.
    pub fn select_tab(&mut self, tab: PropertiesTabId) -> bool {
        if self.tabs.contains(&tab) {
            self.active_tab = tab;
            true
        } else {
            false
        }
    }

    /// Return ordered footer buttons (`OK`, `Cancel`, `Apply`).
    pub fn buttons(&self) -> Vec<DialogButton> {
        vec![
            DialogButton::new(DialogButtonId::Ok, "OK", true, true),
            DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
            DialogButton::new(DialogButtonId::Apply, "Apply", self.dirty, false),
        ]
    }

    /// Rename the object on the `General` tab.
    pub fn set_name(&mut self, new_name: impl Into<String>) {
        self.general.name = new_name.into();
        self.dirty = true;
    }

    /// Change the `Opens with:` default application.
    pub fn set_opens_with(&mut self, app_name: impl Into<String>) {
        self.general.opens_with = Some(app_name.into());
        self.dirty = true;
    }

    /// Toggle Read-only or Hidden attributes.
    pub fn set_read_only(&mut self, read_only: bool) {
        self.general.attributes.read_only = read_only;
        self.dirty = true;
    }

    pub fn set_hidden(&mut self, hidden: bool) {
        self.general.attributes.hidden = hidden;
        self.dirty = true;
    }

    /// Apply pending changes without closing the dialog.
    pub fn apply(&mut self) {
        self.committed_general = self.general.clone();
        self.committed_security = self.security.clone();
        self.committed_compatibility = self.compatibility.clone();
        self.committed_quota = self.quota.clone();
        self.dirty = false;
    }

    /// Accept (`OK`): apply pending changes and close.
    pub fn accept(&mut self) {
        self.apply();
        self.lifecycle = DialogLifecycle::Accepted;
    }

    /// Cancel: revert unapplied edits back to the last committed snapshot and close.
    pub fn cancel(&mut self) {
        self.general = self.committed_general.clone();
        self.security = self.committed_security.clone();
        self.compatibility = self.committed_compatibility.clone();
        self.quota = self.committed_quota.clone();
        self.dirty = false;
        self.lifecycle = DialogLifecycle::Cancelled;
    }
}
