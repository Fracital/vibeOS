//! Authentic Windows File, Folder, and Drive Properties Sheet
//! (`SHObjectProperties`) across Windows 3.1 through Windows 11.

use super::edition::{
    format_bytes_with_commas, format_windows_size, size_on_disk, DialogButton, DialogButtonId,
    DialogLifecycle, WindowsEdition,
};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// Integer pixel rectangle used for Properties Sheet layout and hit-testing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PropRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl PropRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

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

    /// Default authentic Windows Properties dialog client width in pixels.
    pub const DEFAULT_WIDTH: u32 = 368;
    /// Default authentic Windows Properties dialog client height in pixels.
    pub const DEFAULT_HEIGHT: u32 = 452;

    fn compute_tab_rects(&self, width: u32) -> (Vec<(PropertiesTabId, PropRect)>, i32) {
        let max_x = (width as i32 - 8).max(80);
        let tab_h = 22;
        let mut x = 8;
        let mut y = 8;
        let mut rects = Vec::with_capacity(self.tabs.len());
        for &tab in &self.tabs {
            let label = tab.title(self.edition);
            let tw = (measure_text_px(label, TextStyle::regular(11.0)) + 14).max(46);
            if x > 8 && x + tw > max_x {
                x = 8;
                y += tab_h;
            }
            rects.push((tab, PropRect::new(x, y, tw, tab_h)));
            x += tw + 1;
        }
        (rects, y + tab_h)
    }

    fn page_rect(&self, width: u32, height: u32) -> PropRect {
        let (_, tab_bottom) = self.compute_tab_rects(width);
        let w = (width as i32 - 16).max(60);
        let h = (height as i32 - tab_bottom - 42).max(60);
        PropRect::new(8, tab_bottom, w, h)
    }

    /// Hit-test rectangle for a tab header in the Properties Sheet.
    pub fn tab_rect(&self, tab: PropertiesTabId, width: u32, _height: u32) -> Option<PropRect> {
        let (rects, _) = self.compute_tab_rects(width);
        rects.into_iter().find(|(id, _)| *id == tab).map(|(_, r)| r)
    }

    /// Hit-test rectangle for a footer button (`OK`, `Cancel`, `Apply`).
    pub fn button_rect(&self, id: DialogButtonId, width: u32, height: u32) -> Option<PropRect> {
        let btn_w = 75;
        let btn_h = 23;
        let gap = 6;
        let y = (height as i32 - 32).max(4);
        let right = width as i32 - 8;
        let apply_x = right - btn_w;
        let cancel_x = apply_x - gap - btn_w;
        let ok_x = cancel_x - gap - btn_w;
        match id {
            DialogButtonId::Ok => Some(PropRect::new(ok_x, y, btn_w, btn_h)),
            DialogButtonId::Cancel => Some(PropRect::new(cancel_x, y, btn_w, btn_h)),
            DialogButtonId::Apply => Some(PropRect::new(apply_x, y, btn_w, btn_h)),
            _ => None,
        }
    }

    /// Hit-test rectangle for the `Read-only` checkbox on the `General` tab (files and folders).
    pub fn read_only_checkbox_rect(&self, width: u32, height: u32) -> Option<PropRect> {
        if self.active_tab != PropertiesTabId::General || matches!(self.kind, ShellObjectKind::Drive(_))
        {
            return None;
        }
        let page = self.page_rect(width, height);
        let y = self.general_attributes_y(page);
        Some(PropRect::new(page.x + 92, y, 88, 16))
    }

    /// Hit-test rectangle for the `Hidden` checkbox on the `General` tab (files and folders).
    pub fn hidden_checkbox_rect(&self, width: u32, height: u32) -> Option<PropRect> {
        if self.active_tab != PropertiesTabId::General || matches!(self.kind, ShellObjectKind::Drive(_))
        {
            return None;
        }
        let page = self.page_rect(width, height);
        let y = self.general_attributes_y(page);
        Some(PropRect::new(page.x + 188, y, 80, 16))
    }

    /// Hit-test rectangle for the `Compress this drive` checkbox on a Drive `General` tab.
    pub fn drive_compress_checkbox_rect(&self, width: u32, height: u32) -> Option<PropRect> {
        if self.active_tab != PropertiesTabId::General || !matches!(self.kind, ShellObjectKind::Drive(_))
        {
            return None;
        }
        let page = self.page_rect(width, height);
        Some(PropRect::new(page.x + 14, page.y + page.h - 46, page.w - 28, 16))
    }

    /// Hit-test rectangle for the `Allow files on this drive to have contents indexed` checkbox.
    pub fn drive_index_checkbox_rect(&self, width: u32, height: u32) -> Option<PropRect> {
        if self.active_tab != PropertiesTabId::General || !matches!(self.kind, ShellObjectKind::Drive(_))
        {
            return None;
        }
        let page = self.page_rect(width, height);
        Some(PropRect::new(page.x + 14, page.y + page.h - 26, page.w - 28, 16))
    }

    fn general_attributes_y(&self, page: PropRect) -> i32 {
        let mut y = page.y + 62;
        y += 20; // Type of file
        if self.general.opens_with.is_some() {
            y += 20;
        }
        y += 20; // Location
        y += 20; // Size
        y += 20; // Size on disk
        if self.general.formatted_contains().is_some() {
            y += 20;
        }
        y += 12; // divider
        y += 20; // Created
        y += 20; // Modified
        y += 20; // Accessed
        y + 12
    }

    fn security_principal_row_rect(page: PropRect, index: usize) -> PropRect {
        PropRect::new(page.x + 15, page.y + 58 + (index as i32) * 18, page.w - 30, 18)
    }

    fn security_perm_checkbox_rects(page: PropRect, row_idx: usize) -> (PropRect, PropRect) {
        let allow_x = page.x + page.w - 92;
        let deny_x = page.x + page.w - 46;
        let y = page.y + 196 + (row_idx as i32) * 18;
        (PropRect::new(allow_x, y, 16, 16), PropRect::new(deny_x, y, 16, 16))
    }

    fn tools_button_rects(&self, page: PropRect) -> (PropRect, PropRect) {
        let btn_w = 112;
        let btn_h = 23;
        let bx = page.x + page.w - btn_w - 22;
        (
            PropRect::new(bx, page.y + 64, btn_w, btn_h),
            PropRect::new(bx, page.y + 168, btn_w, btn_h),
        )
    }

    fn hardware_device_row_rect(page: PropRect, index: usize) -> PropRect {
        PropRect::new(page.x + 15, page.y + 52 + (index as i32) * 20, page.w - 30, 20)
    }

    fn compat_checkbox_rects(&self, page: PropRect) -> (PropRect, PropRect, PropRect) {
        (
            PropRect::new(page.x + 22, page.y + 38, page.w - 44, 16),
            PropRect::new(page.x + 22, page.y + 114, page.w - 44, 16),
            PropRect::new(page.x + 22, page.y + 156, page.w - 44, 16),
        )
    }

    fn quota_enable_checkbox_rect(&self, page: PropRect) -> PropRect {
        PropRect::new(page.x + 16, page.y + 24, page.w - 32, 16)
    }

    /// Handles a mouse click at client coordinates `(px, py)` for a dialog rendered at `(width, height)`.
    pub fn on_mouse_down(&mut self, px: i32, py: i32, width: u32, height: u32) -> bool {
        // 1. Tab strip hit-testing
        let (tab_rects, _) = self.compute_tab_rects(width);
        for (tab, r) in tab_rects {
            if r.contains(px, py) {
                return self.select_tab(tab);
            }
        }

        // 2. Footer buttons: OK, Cancel, Apply
        if let Some(r) = self.button_rect(DialogButtonId::Ok, width, height) {
            if r.contains(px, py) {
                self.accept();
                return true;
            }
        }
        if let Some(r) = self.button_rect(DialogButtonId::Cancel, width, height) {
            if r.contains(px, py) {
                self.cancel();
                return true;
            }
        }
        if let Some(r) = self.button_rect(DialogButtonId::Apply, width, height) {
            if r.contains(px, py) {
                if self.dirty {
                    self.apply();
                    return true;
                }
                return false;
            }
        }

        // 3. Active tab body controls
        let page = self.page_rect(width, height);
        match self.active_tab {
            PropertiesTabId::General => {
                if matches!(self.kind, ShellObjectKind::Drive(_)) {
                    if let Some(r) = self.drive_compress_checkbox_rect(width, height) {
                        if r.contains(px, py) {
                            self.general.attributes.compress_contents =
                                !self.general.attributes.compress_contents;
                            self.dirty = true;
                            return true;
                        }
                    }
                    if let Some(r) = self.drive_index_checkbox_rect(width, height) {
                        if r.contains(px, py) {
                            self.general.attributes.index_contents =
                                !self.general.attributes.index_contents;
                            self.dirty = true;
                            return true;
                        }
                    }
                } else {
                    if let Some(r) = self.read_only_checkbox_rect(width, height) {
                        if r.contains(px, py) {
                            self.set_read_only(!self.general.attributes.read_only);
                            return true;
                        }
                    }
                    if let Some(r) = self.hidden_checkbox_rect(width, height) {
                        if r.contains(px, py) {
                            self.set_hidden(!self.general.attributes.hidden);
                            return true;
                        }
                    }
                }
            }
            PropertiesTabId::Security => {
                let perms: &[NtfsPermission] = if self.kind == ShellObjectKind::Folder {
                    &NtfsPermission::FOLDER_PERMISSIONS
                } else {
                    &NtfsPermission::FILE_PERMISSIONS
                };
                if let Some(sec) = self.security.as_mut() {
                    for idx in 0..sec.principals.len() {
                        if Self::security_principal_row_rect(page, idx).contains(px, py) {
                            sec.selected_principal = idx;
                            return true;
                        }
                    }
                    for (row_idx, &perm) in perms.iter().enumerate() {
                        let (allow_r, deny_r) = Self::security_perm_checkbox_rects(page, row_idx);
                        if allow_r.contains(px, py) {
                            if let Some(p) = sec.current_principal_mut() {
                                let cur = p.get(perm).allow;
                                p.set_allow(perm, !cur);
                                self.dirty = true;
                                return true;
                            }
                        } else if deny_r.contains(px, py) {
                            if let Some(p) = sec.current_principal_mut() {
                                let cur = p.get(perm).deny;
                                p.set_deny(perm, !cur);
                                self.dirty = true;
                                return true;
                            }
                        }
                    }
                }
            }
            PropertiesTabId::Tools => {
                let (check_r, opt_r) = self.tools_button_rects(page);
                if let Some(tools) = self.tools.as_mut() {
                    if check_r.contains(px, py) {
                        tools.last_check_status =
                            "No errors were found on this drive.".to_string();
                        return true;
                    }
                    if opt_r.contains(px, py) {
                        tools.last_optimize_status = "OK (0% fragmented, optimized)".to_string();
                        return true;
                    }
                }
            }
            PropertiesTabId::Hardware => {
                if let Some(hw) = self.hardware.as_mut() {
                    for idx in 0..hw.devices.len() {
                        if Self::hardware_device_row_rect(page, idx).contains(px, py) {
                            hw.selected_index = idx;
                            return true;
                        }
                    }
                }
            }
            PropertiesTabId::Compatibility => {
                let (compat_r, res_r, admin_r) = self.compat_checkbox_rects(page);
                if let Some(compat) = self.compatibility.as_mut() {
                    if compat_r.contains(px, py) {
                        compat.run_in_compat_mode = !compat.run_in_compat_mode;
                        self.dirty = true;
                        return true;
                    }
                    if res_r.contains(px, py) {
                        compat.run_in_640x480 = !compat.run_in_640x480;
                        self.dirty = true;
                        return true;
                    }
                    if admin_r.contains(px, py) {
                        compat.run_as_administrator = !compat.run_as_administrator;
                        self.dirty = true;
                        return true;
                    }
                }
            }
            PropertiesTabId::Quota => {
                let q_r = self.quota_enable_checkbox_rect(page);
                if let Some(quota) = self.quota.as_mut() {
                    if q_r.contains(px, py) {
                        quota.enable_quota_management = !quota.enable_quota_management;
                        self.dirty = true;
                        return true;
                    }
                }
            }
            _ => {}
        }
        false
    }

    /// Renders the Properties Sheet to an RGBA32 pixel buffer using host TrueType text
    /// (`draw_text_rgba32`) with authentic Windows tab strip, checkboxes, footer buttons,
    /// and drive usage pie chart and capacity bar.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let dialog_bg = match self.edition {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => [0xD4, 0xD0, 0xC8, 0xFF],
            WindowsEdition::WinXp => [0xEC, 0xE9, 0xD8, 0xFF],
            _ => [0xF0, 0xF0, 0xF0, 0xFF],
        };
        let page_bg = match self.edition {
            WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => [0xD4, 0xD0, 0xC8, 0xFF],
            _ => [0xFF, 0xFF, 0xFF, 0xFF],
        };
        let text_col = [0x00, 0x00, 0x00, 0xFF];
        let muted_col = [0x6D, 0x6D, 0x6D, 0xFF];
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&dialog_bg);
        }

        let (tab_rects, _) = self.compute_tab_rects(width);
        let page = self.page_rect(width, height);

        // Draw tab page body
        prop_fill_rect(&mut buf, w, h, page, page_bg);
        prop_draw_bevel_3d(&mut buf, w, h, page, true);

        // Draw inactive tabs first, then active tab raised on top
        for &(tab, r) in &tab_rects {
            if tab == self.active_tab {
                continue;
            }
            let tab_r = PropRect::new(r.x, r.y + 2, r.w, r.h - 2);
            prop_fill_rect(&mut buf, w, h, tab_r, dialog_bg);
            prop_draw_tab_border(&mut buf, w, h, tab_r, false);
            let label = tab.title(self.edition);
            draw_text_rgba32(
                &mut buf,
                w,
                tab_r.x + 6,
                tab_r.y + 4,
                label,
                text_col,
                TextStyle::regular(11.0),
                tab_r.x + tab_r.w - 4,
            );
        }
        for &(tab, r) in &tab_rects {
            if tab != self.active_tab {
                continue;
            }
            let active_r = PropRect::new(r.x, r.y, r.w, r.h + 2);
            prop_fill_rect(&mut buf, w, h, active_r, page_bg);
            prop_draw_tab_border(&mut buf, w, h, active_r, true);
            let label = tab.title(self.edition);
            draw_text_rgba32(
                &mut buf,
                w,
                active_r.x + 6,
                active_r.y + 4,
                label,
                text_col,
                TextStyle::regular(11.0),
                active_r.x + active_r.w - 4,
            );
        }

        // Draw active tab content
        match self.active_tab {
            PropertiesTabId::General => {
                if matches!(self.kind, ShellObjectKind::Drive(_)) {
                    self.render_drive_general_tab(&mut buf, w, h, page, page_bg, text_col);
                } else {
                    self.render_file_folder_general_tab(&mut buf, w, h, page, page_bg, text_col);
                }
            }
            PropertiesTabId::Security => {
                self.render_security_tab(&mut buf, w, h, page, page_bg, text_col);
            }
            PropertiesTabId::Details => {
                self.render_details_tab(&mut buf, w, h, page, text_col, muted_col);
            }
            PropertiesTabId::PreviousVersions => {
                self.render_previous_versions_tab(&mut buf, w, h, page, text_col, muted_col);
            }
            PropertiesTabId::Tools => {
                self.render_tools_tab(&mut buf, w, h, page, page_bg, dialog_bg, text_col);
            }
            PropertiesTabId::Hardware => {
                self.render_hardware_tab(&mut buf, w, h, page, page_bg, text_col);
            }
            PropertiesTabId::Compatibility => {
                self.render_compatibility_tab(&mut buf, w, h, page, page_bg, text_col);
            }
            PropertiesTabId::Quota => {
                self.render_quota_tab(&mut buf, w, h, page, page_bg, text_col);
            }
            PropertiesTabId::Sharing => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    page.x + 14,
                    page.y + 18,
                    "Network File and Folder Sharing",
                    text_col,
                    TextStyle::bold(11.0),
                    page.x + page.w - 14,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    page.x + 14,
                    page.y + 42,
                    "Network Path: Not Shared",
                    muted_col,
                    TextStyle::regular(11.0),
                    page.x + page.w - 14,
                );
            }
            PropertiesTabId::Customize => {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    page.x + 14,
                    page.y + 18,
                    "What kind of folder do you want?",
                    text_col,
                    TextStyle::bold(11.0),
                    page.x + page.w - 14,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    page.x + 14,
                    page.y + 42,
                    "Optimize this folder for: General items",
                    text_col,
                    TextStyle::regular(11.0),
                    page.x + page.w - 14,
                );
            }
        }

        // Draw footer buttons (OK, Cancel, Apply)
        for btn in self.buttons() {
            if let Some(r) = self.button_rect(btn.id, width, height) {
                prop_draw_button(&mut buf, w, h, r, btn.label, btn.enabled, btn.is_default, dialog_bg);
            }
        }

        buf
    }

    fn render_file_folder_general_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let icon_r = PropRect::new(page.x + 16, page.y + 14, 32, 32);
        let icon_fill = match self.kind {
            ShellObjectKind::Folder => [0xF2, 0xC9, 0x4C, 0xFF],
            ShellObjectKind::Executable => [0x3B, 0x7D, 0xD8, 0xFF],
            _ => [0xE8, 0xEE, 0xF5, 0xFF],
        };
        prop_fill_rect(buf, w, h, icon_r, icon_fill);
        prop_draw_border_1px(buf, w, h, icon_r, [0x60, 0x60, 0x60, 0xFF]);

        let name_box = PropRect::new(page.x + 64, page.y + 20, page.w - 80, 21);
        prop_fill_rect(buf, w, h, name_box, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, name_box, false);
        draw_text_rgba32(
            buf,
            w,
            name_box.x + 4,
            name_box.y + 4,
            &self.general.name,
            text_col,
            TextStyle::regular(11.0),
            name_box.x + name_box.w - 4,
        );

        prop_draw_divider(buf, w, h, page.x + 14, page.y + 54, page.w - 28);

        let lx = page.x + 14;
        let vx = page.x + 104;
        let max_x = page.x + page.w - 12;
        let mut y = page.y + 62;

        let row = |buf: &mut [u8], label: &str, value: &str, cur_y: &mut i32| {
            draw_text_rgba32(buf, w, lx, *cur_y, label, text_col, TextStyle::regular(11.0), vx - 4);
            draw_text_rgba32(buf, w, vx, *cur_y, value, text_col, TextStyle::regular(11.0), max_x);
            *cur_y += 20;
        };

        let type_label = if self.kind == ShellObjectKind::Folder {
            "Type:"
        } else {
            "Type of file:"
        };
        row(buf, type_label, &self.general.type_of_file, &mut y);
        if let Some(ref opens) = self.general.opens_with {
            row(buf, "Opens with:", opens, &mut y);
        }
        row(buf, "Location:", &self.general.location, &mut y);
        row(buf, "Size:", &self.general.formatted_size(), &mut y);
        row(buf, "Size on disk:", &self.general.formatted_size_on_disk(), &mut y);
        if let Some(contains) = self.general.formatted_contains() {
            row(buf, "Contains:", &contains, &mut y);
        }

        prop_draw_divider(buf, w, h, page.x + 14, y + 2, page.w - 28);
        y += 12;

        row(buf, "Created:", &self.general.created, &mut y);
        row(buf, "Modified:", &self.general.modified, &mut y);
        row(buf, "Accessed:", &self.general.accessed, &mut y);

        prop_draw_divider(buf, w, h, page.x + 14, y + 2, page.w - 28);
        y += 12;

        draw_text_rgba32(buf, w, lx, y + 1, "Attributes:", text_col, TextStyle::regular(11.0), vx - 4);
        prop_draw_checkbox(
            buf,
            w,
            h,
            PropRect::new(page.x + 92, y, 88, 16),
            "Read-only",
            self.general.attributes.read_only,
            true,
            page_bg,
            text_col,
        );
        prop_draw_checkbox(
            buf,
            w,
            h,
            PropRect::new(page.x + 188, y, 80, 16),
            "Hidden",
            self.general.attributes.hidden,
            true,
            page_bg,
            text_col,
        );
    }

    fn render_drive_general_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let icon_r = PropRect::new(page.x + 16, page.y + 14, 32, 32);
        prop_fill_rect(buf, w, h, icon_r, [0x90, 0xA4, 0xB8, 0xFF]);
        prop_draw_border_1px(buf, w, h, icon_r, [0x50, 0x58, 0x64, 0xFF]);

        let name_box = PropRect::new(page.x + 64, page.y + 20, page.w - 80, 21);
        prop_fill_rect(buf, w, h, name_box, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, name_box, false);
        draw_text_rgba32(
            buf,
            w,
            name_box.x + 4,
            name_box.y + 4,
            &self.general.name,
            text_col,
            TextStyle::regular(11.0),
            name_box.x + name_box.w - 4,
        );

        prop_draw_divider(buf, w, h, page.x + 14, page.y + 52, page.w - 28);

        let lx = page.x + 14;
        let vx = page.x + 104;
        let max_x = page.x + page.w - 14;
        draw_text_rgba32(buf, w, lx, page.y + 60, "Type:", text_col, TextStyle::regular(11.0), vx - 4);
        draw_text_rgba32(
            buf,
            w,
            vx,
            page.y + 60,
            &self.general.type_of_file,
            text_col,
            TextStyle::regular(11.0),
            max_x,
        );
        draw_text_rgba32(
            buf,
            w,
            lx,
            page.y + 78,
            "File system:",
            text_col,
            TextStyle::regular(11.0),
            vx - 4,
        );
        draw_text_rgba32(
            buf,
            w,
            vx,
            page.y + 78,
            self.general.file_system.as_deref().unwrap_or("NTFS"),
            text_col,
            TextStyle::regular(11.0),
            max_x,
        );

        prop_draw_divider(buf, w, h, page.x + 14, page.y + 98, page.w - 28);

        let used = self.general.used_space_bytes.unwrap_or(0);
        let free = self.general.free_space_bytes.unwrap_or(0);
        let total = used.saturating_add(free);
        let used_ratio = if total > 0 {
            (used as f64 / total as f64).clamp(0.0, 1.0)
        } else {
            0.0
        };

        let modern_palette = self.edition >= WindowsEdition::Win10;
        let used_col = [0x26, 0x62, 0xD6, 0xFF];
        let used_rim = [0x17, 0x3D, 0x8F, 0xFF];
        let free_col = if modern_palette {
            [0xDC, 0xDC, 0xDC, 0xFF]
        } else {
            [0xD6, 0x26, 0xC8, 0xFF]
        };
        let free_rim = if modern_palette {
            [0xA0, 0xA0, 0xA0, 0xFF]
        } else {
            [0x8C, 0x16, 0x82, 0xFF]
        };

        // Legend swatches + numeric byte rows
        let swatch_used = PropRect::new(lx, page.y + 108, 12, 12);
        prop_fill_rect(buf, w, h, swatch_used, used_col);
        prop_draw_border_1px(buf, w, h, swatch_used, [0x40, 0x40, 0x40, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            lx + 18,
            page.y + 108,
            "Used space:",
            text_col,
            TextStyle::regular(11.0),
            vx + 20,
        );
        let used_str = format!("{} bytes", format_bytes_with_commas(used));
        draw_text_rgba32(buf, w, vx + 16, page.y + 108, &used_str, text_col, TextStyle::regular(11.0), max_x);

        let swatch_free = PropRect::new(lx, page.y + 128, 12, 12);
        prop_fill_rect(buf, w, h, swatch_free, free_col);
        prop_draw_border_1px(buf, w, h, swatch_free, [0x40, 0x40, 0x40, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            lx + 18,
            page.y + 128,
            "Free space:",
            text_col,
            TextStyle::regular(11.0),
            vx + 20,
        );
        let free_str = format!("{} bytes", format_bytes_with_commas(free));
        draw_text_rgba32(buf, w, vx + 16, page.y + 128, &free_str, text_col, TextStyle::regular(11.0), max_x);

        prop_draw_divider(buf, w, h, page.x + 14, page.y + 148, page.w - 28);

        draw_text_rgba32(buf, w, lx + 18, page.y + 156, "Capacity:", text_col, TextStyle::regular(11.0), vx + 20);
        let cap_str = format!("{} bytes", format_bytes_with_commas(total));
        draw_text_rgba32(buf, w, vx + 16, page.y + 156, &cap_str, text_col, TextStyle::regular(11.0), max_x);

        // Drive usage 3D elliptical pie chart
        let pie_cx = page.x + page.w / 2;
        let pie_cy = page.y + 216;
        let pie_rx = 72;
        let pie_ry = 34;
        let pie_depth = 12;
        prop_draw_drive_pie(
            buf,
            w,
            h,
            pie_cx,
            pie_cy,
            pie_rx,
            pie_ry,
            pie_depth,
            used_ratio,
            used_col,
            used_rim,
            free_col,
            free_rim,
        );

        // Horizontal capacity bar below pie chart
        let bar_r = PropRect::new(page.x + 24, page.y + 272, page.w - 48, 14);
        prop_fill_rect(buf, w, h, bar_r, free_col);
        let used_bar_w = ((bar_r.w - 2) as f64 * used_ratio).round() as i32;
        if used_bar_w > 0 {
            prop_fill_rect(
                buf,
                w,
                h,
                PropRect::new(bar_r.x + 1, bar_r.y + 1, used_bar_w, bar_r.h - 2),
                used_col,
            );
        }
        prop_draw_border_1px(buf, w, h, bar_r, [0x68, 0x68, 0x68, 0xFF]);

        let pct_label = format!("{}% used", (used_ratio * 100.0).round() as u32);
        draw_text_rgba32(
            buf,
            w,
            bar_r.x,
            bar_r.y + 18,
            &pct_label,
            text_col,
            TextStyle::regular(11.0),
            bar_r.x + bar_r.w,
        );

        // Drive checkboxes
        prop_draw_checkbox(
            buf,
            w,
            h,
            PropRect::new(page.x + 14, page.y + page.h - 46, page.w - 28, 16),
            "Compress this drive to save disk space",
            self.general.attributes.compress_contents,
            true,
            page_bg,
            text_col,
        );
        prop_draw_checkbox(
            buf,
            w,
            h,
            PropRect::new(page.x + 14, page.y + page.h - 26, page.w - 28, 16),
            "Allow files on this drive to have contents indexed",
            self.general.attributes.index_contents,
            true,
            page_bg,
            text_col,
        );
    }

    fn render_security_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(sec) = self.security.as_ref() else {
            return;
        };
        let lx = page.x + 14;
        let max_x = page.x + page.w - 14;
        draw_text_rgba32(buf, w, lx, page.y + 14, "Object name:", text_col, TextStyle::regular(11.0), lx + 78);
        draw_text_rgba32(buf, w, lx + 82, page.y + 14, &sec.object_name, text_col, TextStyle::regular(11.0), max_x);
        draw_text_rgba32(buf, w, lx, page.y + 38, "Group or user names:", text_col, TextStyle::regular(11.0), max_x);

        let list_r = PropRect::new(page.x + 14, page.y + 56, page.w - 28, 100);
        prop_fill_rect(buf, w, h, list_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, list_r, false);

        for (idx, p) in sec.principals.iter().enumerate() {
            let row_r = Self::security_principal_row_rect(page, idx);
            if row_r.y + row_r.h > list_r.y + list_r.h - 1 {
                break;
            }
            let selected = idx == sec.selected_principal;
            let (bg, fg) = if selected {
                ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
            } else {
                ([0xFF, 0xFF, 0xFF, 0xFF], text_col)
            };
            prop_fill_rect(buf, w, h, row_r, bg);
            draw_text_rgba32(
                buf,
                w,
                row_r.x + 4,
                row_r.y + 3,
                &p.display_name,
                fg,
                TextStyle::regular(11.0),
                row_r.x + row_r.w - 4,
            );
        }

        let header = match sec.current_principal() {
            Some(p) => format!("Permissions for {}", p.display_name),
            None => "Permissions".to_string(),
        };
        draw_text_rgba32(buf, w, lx, page.y + 170, &header, text_col, TextStyle::regular(11.0), page.x + page.w - 104);
        draw_text_rgba32(buf, w, page.x + page.w - 98, page.y + 170, "Allow", text_col, TextStyle::regular(11.0), page.x + page.w - 56);
        draw_text_rgba32(buf, w, page.x + page.w - 52, page.y + 170, "Deny", text_col, TextStyle::regular(11.0), max_x);

        let perm_box = PropRect::new(page.x + 14, page.y + 188, page.w - 28, (page.h - 202).max(40));
        prop_fill_rect(buf, w, h, perm_box, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, perm_box, false);

        let perms: &[NtfsPermission] = if self.kind == ShellObjectKind::Folder {
            &NtfsPermission::FOLDER_PERMISSIONS
        } else {
            &NtfsPermission::FILE_PERMISSIONS
        };
        if let Some(p) = sec.current_principal() {
            for (row_idx, &perm) in perms.iter().enumerate() {
                let (allow_r, deny_r) = Self::security_perm_checkbox_rects(page, row_idx);
                if allow_r.y + allow_r.h > perm_box.y + perm_box.h - 2 {
                    break;
                }
                let toggle = p.get(perm);
                draw_text_rgba32(
                    buf,
                    w,
                    perm_box.x + 6,
                    allow_r.y + 2,
                    perm.label(),
                    text_col,
                    TextStyle::regular(11.0),
                    allow_r.x - 6,
                );
                prop_draw_checkbox(buf, w, h, allow_r, "", toggle.allow, true, page_bg, text_col);
                prop_draw_checkbox(buf, w, h, deny_r, "", toggle.deny, true, page_bg, text_col);
            }
        }
    }

    fn render_details_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        text_col: [u8; 4],
        muted_col: [u8; 4],
    ) {
        let list_r = PropRect::new(page.x + 14, page.y + 16, page.w - 28, (page.h - 32).max(40));
        prop_fill_rect(buf, w, h, list_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, list_r, false);

        let hdr_r = PropRect::new(list_r.x + 1, list_r.y + 1, list_r.w - 2, 20);
        prop_fill_rect(buf, w, h, hdr_r, [0xEC, 0xEC, 0xEC, 0xFF]);
        let col_split = list_r.x + list_r.w / 2 - 16;
        draw_text_rgba32(buf, w, hdr_r.x + 6, hdr_r.y + 4, "Property", text_col, TextStyle::bold(11.0), col_split - 4);
        draw_text_rgba32(buf, w, col_split + 6, hdr_r.y + 4, "Value", text_col, TextStyle::bold(11.0), hdr_r.x + hdr_r.w - 4);
        prop_draw_divider(buf, w, h, hdr_r.x, hdr_r.y + hdr_r.h, hdr_r.w);

        if let Some(details) = self.details.as_ref() {
            let mut y = hdr_r.y + hdr_r.h + 4;
            for (idx, row) in details.rows.iter().enumerate() {
                if y + 18 > list_r.y + list_r.h - 2 {
                    break;
                }
                if idx % 2 == 1 {
                    prop_fill_rect(
                        buf,
                        w,
                        h,
                        PropRect::new(list_r.x + 2, y - 1, list_r.w - 4, 18),
                        [0xF7, 0xF9, 0xFC, 0xFF],
                    );
                }
                draw_text_rgba32(buf, w, list_r.x + 8, y + 2, &row.property, muted_col, TextStyle::regular(11.0), col_split - 4);
                draw_text_rgba32(buf, w, col_split + 6, y + 2, &row.value, text_col, TextStyle::regular(11.0), list_r.x + list_r.w - 6);
                y += 18;
            }
        }
    }

    fn render_previous_versions_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        text_col: [u8; 4],
        muted_col: [u8; 4],
    ) {
        let lx = page.x + 14;
        let max_x = page.x + page.w - 14;
        draw_text_rgba32(
            buf,
            w,
            lx,
            page.y + 16,
            "Previous versions come from File History or restore points.",
            text_col,
            TextStyle::regular(11.0),
            max_x,
        );
        draw_text_rgba32(buf, w, lx, page.y + 42, "File versions:", text_col, TextStyle::regular(11.0), max_x);

        let list_r = PropRect::new(page.x + 14, page.y + 60, page.w - 28, (page.h - 80).max(40));
        prop_fill_rect(buf, w, h, list_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, list_r, false);

        if let Some(pv) = self.previous_versions.as_ref() {
            if let Some(notice) = pv.empty_notice() {
                draw_text_rgba32(
                    buf,
                    w,
                    list_r.x + 12,
                    list_r.y + 24,
                    notice,
                    muted_col,
                    TextStyle::regular(11.0),
                    list_r.x + list_r.w - 12,
                );
            } else {
                let mut y = list_r.y + 6;
                for v in &pv.versions {
                    if y + 18 > list_r.y + list_r.h - 2 {
                        break;
                    }
                    let line = format!("{} ({})", v.name, v.date_modified);
                    draw_text_rgba32(
                        buf,
                        w,
                        list_r.x + 8,
                        y + 2,
                        &line,
                        text_col,
                        TextStyle::regular(11.0),
                        list_r.x + list_r.w - 8,
                    );
                    y += 18;
                }
            }
        }
    }

    fn render_tools_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        dialog_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(tools) = self.tools.as_ref() else {
            return;
        };
        let (check_r, opt_r) = self.tools_button_rects(page);
        let grp1 = PropRect::new(page.x + 14, page.y + 14, page.w - 28, 86);
        prop_draw_groupbox(buf, w, h, grp1, "Error checking", page_bg, text_col);
        draw_text_rgba32(
            buf,
            w,
            grp1.x + 12,
            grp1.y + 22,
            &tools.last_check_status,
            text_col,
            TextStyle::regular(11.0),
            grp1.x + grp1.w - 12,
        );
        prop_draw_button(buf, w, h, check_r, tools.error_check_button, true, false, dialog_bg);

        let grp2 = PropRect::new(page.x + 14, page.y + 114, page.w - 28, 88);
        prop_draw_groupbox(buf, w, h, grp2, "Optimize and defragment drive", page_bg, text_col);
        draw_text_rgba32(
            buf,
            w,
            grp2.x + 12,
            grp2.y + 22,
            &tools.last_optimize_status,
            text_col,
            TextStyle::regular(11.0),
            grp2.x + grp2.w - 12,
        );
        prop_draw_button(buf, w, h, opt_r, tools.optimize_button, true, false, dialog_bg);

        if tools.shows_backup_section {
            let grp3 = PropRect::new(page.x + 14, page.y + 216, page.w - 28, 72);
            prop_draw_groupbox(buf, w, h, grp3, "Backup", page_bg, text_col);
            draw_text_rgba32(
                buf,
                w,
                grp3.x + 12,
                grp3.y + 24,
                "Back up files stored on this volume.",
                text_col,
                TextStyle::regular(11.0),
                grp3.x + grp3.w - 12,
            );
        }
    }

    fn render_hardware_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(hw) = self.hardware.as_ref() else {
            return;
        };
        draw_text_rgba32(
            buf,
            w,
            page.x + 14,
            page.y + 14,
            "All disk drives:",
            text_col,
            TextStyle::regular(11.0),
            page.x + page.w - 14,
        );
        let list_r = PropRect::new(page.x + 14, page.y + 34, page.w - 28, 124);
        prop_fill_rect(buf, w, h, list_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, list_r, false);

        let hdr_r = PropRect::new(list_r.x + 1, list_r.y + 1, list_r.w - 2, 16);
        prop_fill_rect(buf, w, h, hdr_r, [0xEC, 0xEC, 0xEC, 0xFF]);
        let col_type = list_r.x + list_r.w - 110;
        draw_text_rgba32(buf, w, hdr_r.x + 6, hdr_r.y + 2, "Name", text_col, TextStyle::bold(10.0), col_type - 4);
        draw_text_rgba32(buf, w, col_type + 4, hdr_r.y + 2, "Type", text_col, TextStyle::bold(10.0), hdr_r.x + hdr_r.w - 4);

        for (idx, dev) in hw.devices.iter().enumerate() {
            let row_r = Self::hardware_device_row_rect(page, idx);
            if row_r.y + row_r.h > list_r.y + list_r.h - 1 {
                break;
            }
            let selected = idx == hw.selected_index;
            let (bg, fg) = if selected {
                ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
            } else {
                ([0xFF, 0xFF, 0xFF, 0xFF], text_col)
            };
            prop_fill_rect(buf, w, h, row_r, bg);
            draw_text_rgba32(buf, w, row_r.x + 4, row_r.y + 4, &dev.name, fg, TextStyle::regular(11.0), col_type - 4);
            draw_text_rgba32(buf, w, col_type + 4, row_r.y + 4, &dev.device_type, fg, TextStyle::regular(11.0), row_r.x + row_r.w - 4);
        }

        let grp = PropRect::new(page.x + 14, page.y + 170, page.w - 28, 108);
        prop_draw_groupbox(buf, w, h, grp, "Device Properties", page_bg, text_col);
        if let Some(dev) = hw.devices.get(hw.selected_index) {
            let mut y = grp.y + 22;
            for line in [
                format!("Manufacturer: {}", dev.manufacturer),
                format!("Location: {}", dev.location),
                format!("Device status: {}", dev.status),
            ] {
                draw_text_rgba32(buf, w, grp.x + 10, y, &line, text_col, TextStyle::regular(11.0), grp.x + grp.w - 10);
                y += 22;
            }
        }
    }

    fn render_compatibility_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(compat) = self.compatibility.as_ref() else {
            return;
        };
        let (compat_r, res_r, admin_r) = self.compat_checkbox_rects(page);
        let grp1 = PropRect::new(page.x + 14, page.y + 16, page.w - 28, 76);
        prop_draw_groupbox(buf, w, h, grp1, "Compatibility mode", page_bg, text_col);
        prop_draw_checkbox(
            buf,
            w,
            h,
            compat_r,
            "Run this program in compatibility mode for:",
            compat.run_in_compat_mode,
            true,
            page_bg,
            text_col,
        );
        let combo_r = PropRect::new(page.x + 34, page.y + 60, page.w - 64, 21);
        prop_fill_rect(buf, w, h, combo_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        prop_draw_bevel_3d(buf, w, h, combo_r, false);
        draw_text_rgba32(
            buf,
            w,
            combo_r.x + 4,
            combo_r.y + 4,
            compat.compat_mode.label(),
            text_col,
            TextStyle::regular(11.0),
            combo_r.x + combo_r.w - 6,
        );

        let grp2 = PropRect::new(page.x + 14, page.y + 100, page.w - 28, 92);
        prop_draw_groupbox(buf, w, h, grp2, "Settings", page_bg, text_col);
        prop_draw_checkbox(
            buf,
            w,
            h,
            res_r,
            "Run in 640 x 480 screen resolution",
            compat.run_in_640x480,
            true,
            page_bg,
            text_col,
        );
        prop_draw_checkbox(
            buf,
            w,
            h,
            admin_r,
            "Run this program as an administrator",
            compat.run_as_administrator,
            true,
            page_bg,
            text_col,
        );
    }

    fn render_quota_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        page: PropRect,
        page_bg: [u8; 4],
        text_col: [u8; 4],
    ) {
        let Some(quota) = self.quota.as_ref() else {
            return;
        };
        let q_r = self.quota_enable_checkbox_rect(page);
        prop_draw_checkbox(
            buf,
            w,
            h,
            q_r,
            "Enable quota management",
            quota.enable_quota_management,
            true,
            page_bg,
            text_col,
        );
        let status = if quota.enable_quota_management {
            format!("Limit: {} MB (Warning: {} MB)", quota.limit_mb, quota.warning_level_mb)
        } else {
            "Disk quotas are disabled.".to_string()
        };
        draw_text_rgba32(
            buf,
            w,
            page.x + 18,
            page.y + 54,
            &status,
            text_col,
            TextStyle::regular(11.0),
            page.x + page.w - 16,
        );
    }
}

fn prop_put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    if x < 0 || y < 0 {
        return;
    }
    let ux = x as usize;
    let uy = y as usize;
    if ux < w && uy < h {
        let idx = (uy * w + ux) * 4;
        buf[idx..idx + 4].copy_from_slice(&col);
    }
}

fn prop_fill_rect(buf: &mut [u8], w: usize, h: usize, r: PropRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn prop_draw_border_1px(buf: &mut [u8], w: usize, h: usize, r: PropRect, col: [u8; 4]) {
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y, r.w, 1), col);
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y + r.h - 1, r.w, 1), col);
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y, 1, r.h), col);
    prop_fill_rect(buf, w, h, PropRect::new(r.x + r.w - 1, r.y, 1, r.h), col);
}

fn prop_draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PropRect, raised: bool) {
    let (tl, br) = if raised {
        ([0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF])
    } else {
        ([0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
    };
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y, r.w, 1), tl);
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y, 1, r.h), tl);
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y + r.h - 1, r.w, 1), br);
    prop_fill_rect(buf, w, h, PropRect::new(r.x + r.w - 1, r.y, 1, r.h), br);
}

fn prop_draw_tab_border(buf: &mut [u8], w: usize, h: usize, r: PropRect, active: bool) {
    let top_col = if active {
        [0x2B, 0x73, 0xD2, 0xFF]
    } else {
        [0xA0, 0xA0, 0xA0, 0xFF]
    };
    let side_col = [0x89, 0x8C, 0x95, 0xFF];
    prop_fill_rect(buf, w, h, PropRect::new(r.x + 1, r.y, (r.w - 2).max(1), 1), top_col);
    prop_fill_rect(buf, w, h, PropRect::new(r.x, r.y + 1, 1, (r.h - 1).max(1)), side_col);
    prop_fill_rect(buf, w, h, PropRect::new(r.x + r.w - 1, r.y + 1, 1, (r.h - 1).max(1)), side_col);
}

fn prop_draw_divider(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32) {
    prop_fill_rect(buf, w, h, PropRect::new(x, y, len, 1), [0xA0, 0xA0, 0xA0, 0xFF]);
    prop_fill_rect(buf, w, h, PropRect::new(x, y + 1, len, 1), [0xFF, 0xFF, 0xFF, 0xFF]);
}

#[allow(clippy::too_many_arguments)]
fn prop_draw_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PropRect,
    label: &str,
    enabled: bool,
    is_default: bool,
    bg: [u8; 4],
) {
    prop_fill_rect(buf, w, h, r, bg);
    prop_draw_bevel_3d(buf, w, h, r, true);
    if is_default {
        prop_draw_border_1px(buf, w, h, r, [0x00, 0x54, 0xE3, 0xFF]);
    }
    let text_col = if enabled {
        [0x00, 0x00, 0x00, 0xFF]
    } else {
        [0x80, 0x80, 0x80, 0xFF]
    };
    let tw = measure_text_px(label, TextStyle::regular(11.0));
    let tx = r.x + ((r.w - tw) / 2).max(2);
    let ty = r.y + ((r.h - 12) / 2).max(2);
    draw_text_rgba32(
        buf,
        w,
        tx,
        ty,
        label,
        text_col,
        TextStyle::regular(11.0),
        r.x + r.w - 2,
    );
}

#[allow(clippy::too_many_arguments)]
fn prop_draw_checkbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PropRect,
    label: &str,
    checked: bool,
    enabled: bool,
    bg: [u8; 4],
    text_col: [u8; 4],
) {
    let box_r = PropRect::new(r.x, r.y + ((r.h - 13) / 2).max(0), 13, 13);
    let fill = if enabled {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        bg
    };
    prop_fill_rect(buf, w, h, box_r, fill);
    prop_draw_bevel_3d(buf, w, h, box_r, false);
    if checked {
        let check_col = if enabled { text_col } else { [0x80, 0x80, 0x80, 0xFF] };
        let pts = [
            (3, 6), (4, 7), (5, 8), (6, 7), (7, 6), (8, 5), (9, 4),
            (3, 7), (4, 8), (5, 9), (6, 8), (7, 7), (8, 6), (9, 5),
        ];
        for (dx, dy) in pts {
            prop_put_pixel(buf, w, h, box_r.x + dx, box_r.y + dy, check_col);
        }
    }
    if !label.is_empty() {
        draw_text_rgba32(
            buf,
            w,
            r.x + 18,
            r.y + 1,
            label,
            text_col,
            TextStyle::regular(11.0),
            r.x + r.w,
        );
    }
}

fn prop_draw_groupbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PropRect,
    caption: &str,
    bg: [u8; 4],
    text_col: [u8; 4],
) {
    let frame = PropRect::new(r.x, r.y + 6, r.w, (r.h - 6).max(2));
    prop_draw_border_1px(buf, w, h, frame, [0xB0, 0xB0, 0xB0, 0xFF]);
    if !caption.is_empty() {
        let cap_w = (measure_text_px(caption, TextStyle::regular(11.0)) + 8).min(r.w - 14).max(0);
        prop_fill_rect(buf, w, h, PropRect::new(r.x + 8, r.y, cap_w, 13), bg);
        draw_text_rgba32(
            buf,
            w,
            r.x + 11,
            r.y + 1,
            caption,
            text_col,
            TextStyle::regular(11.0),
            r.x + r.w - 4,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn prop_draw_drive_pie(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    rx: i32,
    ry: i32,
    depth: i32,
    used_ratio: f64,
    used_col: [u8; 4],
    used_rim: [u8; 4],
    free_col: [u8; 4],
    free_rim: [u8; 4],
) {
    let rx_f = rx.max(1) as f64;
    let ry_f = ry.max(1) as f64;
    let used_angle = used_ratio.clamp(0.0, 1.0) * std::f64::consts::TAU;

    // 3D extruded lower rim
    for dz in (1..=depth).rev() {
        for dy in -ry..=ry {
            let ny = dy as f64 / ry_f;
            for dx in -rx..=rx {
                let nx = dx as f64 / rx_f;
                if nx * nx + ny * ny <= 1.0 {
                    let mut angle = ny.atan2(nx);
                    if angle < 0.0 {
                        angle += std::f64::consts::TAU;
                    }
                    let col = if angle < used_angle { used_rim } else { free_rim };
                    prop_put_pixel(buf, w, h, cx + dx, cy + dy + dz, col);
                }
            }
        }
    }

    // Top elliptical pie face
    for dy in -ry..=ry {
        let ny = dy as f64 / ry_f;
        for dx in -rx..=rx {
            let nx = dx as f64 / rx_f;
            let dist2 = nx * nx + ny * ny;
            if dist2 <= 1.0 {
                let mut angle = ny.atan2(nx);
                if angle < 0.0 {
                    angle += std::f64::consts::TAU;
                }
                let col = if dist2 >= 0.94 {
                    [0x48, 0x48, 0x48, 0xFF]
                } else if angle < used_angle {
                    used_col
                } else {
                    free_col
                };
                prop_put_pixel(buf, w, h, cx + dx, cy + dy, col);
            }
        }
    }
}
