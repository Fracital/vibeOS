//! Authentic Windows built-in GUI diagnostics and system utilities:
//! - `winver.exe` (`WinVerInfo`, `WindowsRelease`)
//! - `msconfig.exe` (`MsConfigEngine`)
//! - `msinfo32.exe` (`MsInfo32Engine`, `.nfo` XML export)
//! - `dxdiag.exe` (`DxDiagEngine`, `DxDiag.txt` export)
//! - `cleanmgr.exe` (`CleanMgrEngine`)
//! - `defrag.exe` (`DefragEngine`)
//! - `perfmon.exe` (`PerfMonEngine`)

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

// ============================================================================
// 1. winver.exe (About Windows)
// ============================================================================

/// Authentic Microsoft Windows releases supported by `winver.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsRelease {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

/// Complete `winver.exe` ("About Windows") version banner and licensing info.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinVerInfo {
    pub release: WindowsRelease,
    pub product_name: String,
    pub edition: String,
    pub major: u16,
    pub minor: u16,
    pub build: u32,
    pub ubr: Option<u32>,
    pub display_version: Option<String>,
    pub service_pack: Option<String>,
    pub csd_build_string: Option<String>,
    pub copyright_banner: String,
    pub registered_owner: String,
    pub registered_organization: String,
    pub physical_memory_kb: Option<u64>,
}

impl WinVerInfo {
    /// Returns the authentic Microsoft `winver.exe` metadata for a Windows release.
    pub fn for_release(release: WindowsRelease) -> Self {
        match release {
            WindowsRelease::Win31 => Self {
                release,
                product_name: "Microsoft Windows".into(),
                edition: "Version 3.1".into(),
                major: 3,
                minor: 10,
                build: 103,
                ubr: None,
                display_version: Some("3.1".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) 1985-1992 Microsoft Corp.".into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(16_384),
            },
            WindowsRelease::Win95 => Self {
                release,
                product_name: "Microsoft Windows 95".into(),
                edition: "OSR 2".into(),
                major: 4,
                minor: 0,
                build: 950,
                ubr: None,
                display_version: Some("4.00.950 B".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) 1981-1995 Microsoft Corp.".into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(32_768),
            },
            WindowsRelease::Win98 => Self {
                release,
                product_name: "Microsoft Windows 98".into(),
                edition: "Second Edition".into(),
                major: 4,
                minor: 10,
                build: 2222,
                ubr: None,
                display_version: Some("4.10.2222 A".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) 1981-1999 Microsoft Corp.".into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(65_536),
            },
            WindowsRelease::WinMe => Self {
                release,
                product_name: "Microsoft Windows Millennium Edition".into(),
                edition: "Millennium Edition".into(),
                major: 4,
                minor: 90,
                build: 3000,
                ubr: None,
                display_version: Some("4.90.3000".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) 1981-2000 Microsoft Corp.".into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(131_072),
            },
            WindowsRelease::WinNt4 => Self {
                release,
                product_name: "Microsoft Windows NT".into(),
                edition: "Workstation".into(),
                major: 4,
                minor: 0,
                build: 1381,
                ubr: None,
                display_version: Some("4.0".into()),
                service_pack: Some("Service Pack 6a".into()),
                csd_build_string: None,
                copyright_banner: "Copyright (C) 1985-1996 Microsoft Corporation.".into(),
                registered_owner: "Administrator".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(131_072),
            },
            WindowsRelease::Win2000 => Self {
                release,
                product_name: "Microsoft Windows 2000".into(),
                edition: "Professional".into(),
                major: 5,
                minor: 0,
                build: 2195,
                ubr: None,
                display_version: Some("5.0".into()),
                service_pack: Some("Service Pack 4".into()),
                csd_build_string: None,
                copyright_banner: "Copyright (C) 1981-2000 Microsoft Corp.".into(),
                registered_owner: "Administrator".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(262_144),
            },
            WindowsRelease::WinXp => Self {
                release,
                product_name: "Microsoft Windows XP".into(),
                edition: "Professional".into(),
                major: 5,
                minor: 1,
                build: 2600,
                ubr: None,
                display_version: Some("5.1".into()),
                service_pack: Some("Service Pack 3".into()),
                csd_build_string: Some("xpsp_sp3_gdr.130828-1532".into()),
                copyright_banner: "Copyright (C) 1981-2007 Microsoft Corporation.".into(),
                registered_owner: "Administrator".into(),
                registered_organization: String::new(),
                physical_memory_kb: Some(524_288),
            },
            WindowsRelease::Win7 => Self {
                release,
                product_name: "Microsoft Windows".into(),
                edition: "Windows 7 Ultimate".into(),
                major: 6,
                minor: 1,
                build: 7601,
                ubr: None,
                display_version: Some("6.1".into()),
                service_pack: Some("Service Pack 1".into()),
                csd_build_string: None,
                copyright_banner: "Copyright (C) 2009 Microsoft Corporation. All rights reserved."
                    .into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: None,
            },
            WindowsRelease::Win81 => Self {
                release,
                product_name: "Microsoft Windows".into(),
                edition: "Windows 8.1 Pro".into(),
                major: 6,
                minor: 3,
                build: 9600,
                ubr: None,
                display_version: Some("6.3".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) 2013 Microsoft Corporation. All rights reserved."
                    .into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: None,
            },
            WindowsRelease::Win10 => Self {
                release,
                product_name: "Microsoft Windows".into(),
                edition: "Windows 10 Pro".into(),
                major: 10,
                minor: 0,
                build: 19045,
                ubr: Some(5011),
                display_version: Some("22H2".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) Microsoft Corporation. All rights reserved.".into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: None,
            },
            WindowsRelease::Win11 => Self {
                release,
                product_name: "Microsoft Windows".into(),
                edition: "Windows 11 Pro".into(),
                major: 10,
                minor: 0,
                build: 26100,
                ubr: Some(2033),
                display_version: Some("24H2".into()),
                service_pack: None,
                csd_build_string: None,
                copyright_banner: "Copyright (C) Microsoft Corporation. All rights reserved.".into(),
                registered_owner: "Windows User".into(),
                registered_organization: String::new(),
                physical_memory_kb: None,
            },
        }
    }

    pub fn with_registered_user(
        mut self,
        owner: impl Into<String>,
        organization: impl Into<String>,
    ) -> Self {
        self.registered_owner = owner.into();
        self.registered_organization = organization.into();
        self
    }

    pub fn with_memory_kb(mut self, kb: u64) -> Self {
        self.physical_memory_kb = Some(kb);
        self
    }

    pub fn major_minor_build(&self) -> (u16, u16, u32) {
        (self.major, self.minor, self.build)
    }

    /// Formats the version line exactly as displayed in `winver.exe`.
    pub fn version_line(&self) -> String {
        match self.release {
            WindowsRelease::Win10 | WindowsRelease::Win11 => {
                let ver = self.display_version.as_deref().unwrap_or("22H2");
                if let Some(ubr) = self.ubr {
                    format!("Version {} (OS Build {}.{})", ver, self.build, ubr)
                } else {
                    format!("Version {} (OS Build {})", ver, self.build)
                }
            }
            WindowsRelease::Win7 | WindowsRelease::Win81 => {
                if let Some(sp) = &self.service_pack {
                    format!(
                        "Version {}.{} (Build {}: {})",
                        self.major, self.minor, self.build, sp
                    )
                } else {
                    format!(
                        "Version {}.{} (Build {})",
                        self.major, self.minor, self.build
                    )
                }
            }
            WindowsRelease::WinXp => {
                let mut line = format!("Version {}.{} (Build {}", self.major, self.minor, self.build);
                if let Some(csd) = &self.csd_build_string {
                    let _ = write!(line, ".{}", csd);
                }
                if let Some(sp) = &self.service_pack {
                    let _ = write!(line, " : {}", sp);
                }
                line.push(')');
                line
            }
            WindowsRelease::WinNt4 | WindowsRelease::Win2000 => {
                if let Some(sp) = &self.service_pack {
                    format!(
                        "Version {}.{} (Build {}: {})",
                        self.major, self.minor, self.build, sp
                    )
                } else {
                    format!(
                        "Version {}.{} (Build {})",
                        self.major, self.minor, self.build
                    )
                }
            }
            WindowsRelease::Win95 | WindowsRelease::Win98 | WindowsRelease::WinMe => {
                let disp = self.display_version.as_deref().unwrap_or("");
                format!("Version {}", disp)
            }
            WindowsRelease::Win31 => {
                format!("Version {}.{:02} (Build {})", self.major, self.minor, self.build)
            }
        }
    }

    /// Renders the complete `winver.exe` "About Windows" dialog text.
    pub fn format_dialog_text(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "About Windows");
        let _ = writeln!(out, "{}", self.product_name);
        let _ = writeln!(out, "{}", self.version_line());
        let _ = writeln!(out, "{}", self.copyright_banner);
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "The {} operating system and its user interface are protected by trademark and other pending or existing intellectual property rights in the United States and other countries/regions.",
            self.edition
        );
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "This product is licensed under the Microsoft Software License Terms to:"
        );
        let _ = writeln!(out, "    {}", self.registered_owner);
        if !self.registered_organization.is_empty() {
            let _ = writeln!(out, "    {}", self.registered_organization);
        }
        if let Some(mem_kb) = self.physical_memory_kb {
            let _ = writeln!(out);
            let _ = writeln!(out, "Physical memory available to Windows: {} KB", mem_kb);
        }
        out
    }
}

// ============================================================================
// 2. msconfig.exe (System Configuration Utility)
// ============================================================================

/// General tab startup selection in `msconfig.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupMode {
    Normal,
    Diagnostic,
    Selective {
        load_system_services: bool,
        load_startup_items: bool,
        use_original_boot_cfg: bool,
    },
}

/// Safe boot modes on the Boot tab of `msconfig.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SafeBootMode {
    Minimal,
    AlternateShell,
    ActiveDirectoryRepair,
    Network,
}

impl SafeBootMode {
    pub fn bcd_switch(self) -> &'static str {
        match self {
            Self::Minimal => "/safeboot:minimal",
            Self::AlternateShell => "/safeboot:minimal(alternateshell)",
            Self::ActiveDirectoryRepair => "/safeboot:dsrepair",
            Self::Network => "/safeboot:network",
        }
    }
}

/// Boot entry in the `msconfig.exe` Boot tab list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootEntry {
    pub id: String,
    pub description: String,
    pub os_device: String,
    pub is_default: bool,
    pub is_current: bool,
}

/// Boot tab options in `msconfig.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootOptions {
    pub timeout_secs: u32,
    pub safe_boot: Option<SafeBootMode>,
    pub no_gui_boot: bool,
    pub boot_log: bool,
    pub base_video: bool,
    pub os_boot_info: bool,
    pub num_processors: Option<u32>,
    pub max_memory_mb: Option<u32>,
    pub make_all_boot_settings_permanent: bool,
}

impl Default for BootOptions {
    fn default() -> Self {
        Self {
            timeout_secs: 30,
            safe_boot: None,
            no_gui_boot: false,
            boot_log: false,
            base_video: false,
            os_boot_info: false,
            num_processors: None,
            max_memory_mb: None,
            make_all_boot_settings_permanent: false,
        }
    }
}

/// Service runtime status shown on the Services tab of `msconfig.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceStatus {
    Running,
    Stopped,
}

/// Entry on the Services tab of `msconfig.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceItem {
    pub name: String,
    pub display_name: String,
    pub manufacturer: String,
    pub status: ServiceStatus,
    pub enabled: bool,
    pub is_microsoft: bool,
    pub date_disabled: Option<String>,
}

/// Registry or folder source for a Startup item in `msconfig.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupLocation {
    HkcuRun,
    HklmRun,
    CommonStartup,
    UserStartup,
}

/// Entry on the Startup tab of `msconfig.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupItem {
    pub name: String,
    pub manufacturer: String,
    pub command: String,
    pub location: StartupLocation,
    pub enabled: bool,
    pub date_disabled: Option<String>,
}

/// Result returned when applying changes in `msconfig.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MsConfigApplyResult {
    pub restart_required: bool,
    pub modified_count: usize,
}

/// Engine implementing Microsoft System Configuration (`msconfig.exe`).
#[derive(Debug, Clone)]
pub struct MsConfigEngine {
    pub startup_mode: StartupMode,
    pub boot_entries: Vec<BootEntry>,
    pub boot_options: BootOptions,
    pub services: Vec<ServiceItem>,
    pub hide_microsoft_services: bool,
    pub startup_items: Vec<StartupItem>,
    pending_changes: usize,
}

impl Default for MsConfigEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl MsConfigEngine {
    pub fn new() -> Self {
        Self {
            startup_mode: StartupMode::Normal,
            boot_entries: vec![BootEntry {
                id: "{current}".into(),
                description: "Windows 10 (C:\\Windows)".into(),
                os_device: "partition=C:".into(),
                is_default: true,
                is_current: true,
            }],
            boot_options: BootOptions::default(),
            services: vec![
                ServiceItem {
                    name: "EventLog".into(),
                    display_name: "Windows Event Log".into(),
                    manufacturer: "Microsoft Corporation".into(),
                    status: ServiceStatus::Running,
                    enabled: true,
                    is_microsoft: true,
                    date_disabled: None,
                },
                ServiceItem {
                    name: "RpcSs".into(),
                    display_name: "Remote Procedure Call (RPC)".into(),
                    manufacturer: "Microsoft Corporation".into(),
                    status: ServiceStatus::Running,
                    enabled: true,
                    is_microsoft: true,
                    date_disabled: None,
                },
                ServiceItem {
                    name: "Dhcp".into(),
                    display_name: "DHCP Client".into(),
                    manufacturer: "Microsoft Corporation".into(),
                    status: ServiceStatus::Running,
                    enabled: true,
                    is_microsoft: true,
                    date_disabled: None,
                },
            ],
            hide_microsoft_services: false,
            startup_items: Vec::new(),
            pending_changes: 0,
        }
    }

    /// Sets the General tab startup mode and synchronizes services/startup flags.
    pub fn set_startup_mode(&mut self, mode: StartupMode) {
        self.startup_mode = mode;
        match mode {
            StartupMode::Normal => {
                for svc in &mut self.services {
                    svc.enabled = true;
                    svc.date_disabled = None;
                }
                for item in &mut self.startup_items {
                    item.enabled = true;
                    item.date_disabled = None;
                }
                self.boot_options.safe_boot = None;
                self.boot_options.no_gui_boot = false;
            }
            StartupMode::Diagnostic => {
                for svc in &mut self.services {
                    svc.enabled = svc.is_microsoft;
                }
                for item in &mut self.startup_items {
                    item.enabled = false;
                }
            }
            StartupMode::Selective {
                load_system_services,
                load_startup_items,
                ..
            } => {
                if !load_system_services {
                    for svc in &mut self.services {
                        svc.enabled = false;
                    }
                }
                if !load_startup_items {
                    for item in &mut self.startup_items {
                        item.enabled = false;
                    }
                }
            }
        }
        self.pending_changes += 1;
    }

    /// Sets the boot menu timeout in seconds (clamped to authentic 3..=999).
    pub fn set_boot_timeout(&mut self, secs: u32) {
        self.boot_options.timeout_secs = secs.clamp(3, 999);
        self.pending_changes += 1;
    }

    pub fn set_safe_boot(&mut self, mode: Option<SafeBootMode>) {
        self.boot_options.safe_boot = mode;
        self.pending_changes += 1;
    }

    pub fn set_no_gui_boot(&mut self, enabled: bool) {
        self.boot_options.no_gui_boot = enabled;
        self.pending_changes += 1;
    }

    pub fn set_boot_log(&mut self, enabled: bool) {
        self.boot_options.boot_log = enabled;
        self.pending_changes += 1;
    }

    pub fn set_base_video(&mut self, enabled: bool) {
        self.boot_options.base_video = enabled;
        self.pending_changes += 1;
    }

    pub fn set_os_boot_info(&mut self, enabled: bool) {
        self.boot_options.os_boot_info = enabled;
        self.pending_changes += 1;
    }

    /// Exports the active boot switches (matching `boot.ini` / BCD flags).
    pub fn export_bcd_switches(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(sb) = self.boot_options.safe_boot {
            out.push(sb.bcd_switch().to_string());
        }
        if self.boot_options.no_gui_boot {
            out.push("/noguiboot".into());
        }
        if self.boot_options.boot_log {
            out.push("/bootlog".into());
        }
        if self.boot_options.base_video {
            out.push("/basevideo".into());
        }
        if self.boot_options.os_boot_info {
            out.push("/sos".into());
        }
        if let Some(n) = self.boot_options.num_processors {
            out.push(format!("/numproc={}", n));
        }
        if let Some(m) = self.boot_options.max_memory_mb {
            out.push(format!("/maxmem={}", m));
        }
        out
    }

    pub fn add_service(&mut self, service: ServiceItem) {
        self.services.push(service);
    }

    pub fn add_startup_item(&mut self, item: StartupItem) {
        self.startup_items.push(item);
    }

    pub fn set_hide_microsoft_services(&mut self, hide: bool) {
        self.hide_microsoft_services = hide;
    }

    /// Returns services visible in the Services tab according to `hide_microsoft_services`.
    pub fn visible_services(&self) -> Vec<&ServiceItem> {
        self.services
            .iter()
            .filter(|s| !(self.hide_microsoft_services && s.is_microsoft))
            .collect()
    }

    /// Toggles a service by name and transitions General mode to Selective if needed.
    pub fn toggle_service(&mut self, name: &str, timestamp: Option<&str>) -> bool {
        if let Some(svc) = self.services.iter_mut().find(|s| s.name == name) {
            svc.enabled = !svc.enabled;
            svc.date_disabled = if svc.enabled {
                None
            } else {
                timestamp.map(str::to_string)
            };
            self.sync_selective_mode();
            self.pending_changes += 1;
            true
        } else {
            false
        }
    }

    /// Disables all currently visible services (used with "Hide all Microsoft services" + "Disable all").
    pub fn disable_all_visible_services(&mut self, timestamp: Option<&str>) -> usize {
        let hide_ms = self.hide_microsoft_services;
        let mut count = 0;
        for svc in &mut self.services {
            if hide_ms && svc.is_microsoft {
                continue;
            }
            if svc.enabled {
                svc.enabled = false;
                svc.date_disabled = timestamp.map(str::to_string);
                count += 1;
            }
        }
        if count > 0 {
            self.sync_selective_mode();
            self.pending_changes += count;
        }
        count
    }

    /// Toggles a startup item by name and transitions General mode to Selective if needed.
    pub fn toggle_startup_item(&mut self, name: &str, timestamp: Option<&str>) -> bool {
        if let Some(item) = self.startup_items.iter_mut().find(|i| i.name == name) {
            item.enabled = !item.enabled;
            item.date_disabled = if item.enabled {
                None
            } else {
                timestamp.map(str::to_string)
            };
            self.sync_selective_mode();
            self.pending_changes += 1;
            true
        } else {
            false
        }
    }

    pub fn has_pending_changes(&self) -> bool {
        self.pending_changes > 0
    }

    /// Applies pending `msconfig.exe` changes and reports whether a reboot is required.
    pub fn apply(&mut self) -> MsConfigApplyResult {
        let modified = self.pending_changes;
        self.pending_changes = 0;
        MsConfigApplyResult {
            restart_required: modified > 0,
            modified_count: modified,
        }
    }

    fn sync_selective_mode(&mut self) {
        let any_svc_disabled = self.services.iter().any(|s| !s.enabled);
        let any_startup_disabled = self.startup_items.iter().any(|i| !i.enabled);
        if any_svc_disabled || any_startup_disabled {
            self.startup_mode = StartupMode::Selective {
                load_system_services: self.services.iter().any(|s| s.enabled),
                load_startup_items: self.startup_items.iter().any(|i| i.enabled),
                use_original_boot_cfg: self.boot_options.safe_boot.is_none()
                    && !self.boot_options.no_gui_boot,
            };
        }
    }
}

// ============================================================================
// 3. msinfo32.exe (System Information + .nfo XML export)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemSummary {
    pub os_name: String,
    pub version: String,
    pub os_manufacturer: String,
    pub system_name: String,
    pub system_manufacturer: String,
    pub system_model: String,
    pub system_type: String,
    pub processor: String,
    pub bios_version_date: String,
    pub smbios_version: String,
    pub windows_directory: String,
    pub system_directory: String,
    pub boot_device: String,
    pub locale: String,
    pub hardware_abstraction_layer: String,
    pub user_name: String,
    pub time_zone: String,
    pub total_physical_memory_mb: u64,
    pub available_physical_memory_mb: u64,
    pub total_virtual_memory_mb: u64,
    pub available_virtual_memory_mb: u64,
    pub page_file_space_mb: u64,
    pub page_file: String,
}

impl Default for SystemSummary {
    fn default() -> Self {
        Self {
            os_name: "Microsoft Windows 10 Pro".into(),
            version: "10.0.19045 Build 19045".into(),
            os_manufacturer: "Microsoft Corporation".into(),
            system_name: "DESKTOP-VIBEOS".into(),
            system_manufacturer: "Standard PC".into(),
            system_model: "i440FX + PIIX".into(),
            system_type: "x64-based PC".into(),
            processor: "x86_64 Family 6 Model 158, 3200 Mhz, 4 Core(s), 4 Logical Processor(s)"
                .into(),
            bios_version_date: "SeaBIOS 1.16.0, 4/1/2014".into(),
            smbios_version: "2.8".into(),
            windows_directory: "C:\\Windows".into(),
            system_directory: "C:\\Windows\\system32".into(),
            boot_device: "\\Device\\HarddiskVolume1".into(),
            locale: "United States".into(),
            hardware_abstraction_layer: "Version = \"10.0.19041.1\"".into(),
            user_name: "DESKTOP-VIBEOS\\User".into(),
            time_zone: "UTC".into(),
            total_physical_memory_mb: 4096,
            available_physical_memory_mb: 2816,
            total_virtual_memory_mb: 6144,
            available_virtual_memory_mb: 4608,
            page_file_space_mb: 2048,
            page_file: "C:\\pagefile.sys".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IrqResource {
    pub irq: u32,
    pub device: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DmaResource {
    pub channel: u8,
    pub device: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IoPortResource {
    pub start: u32,
    pub end: u32,
    pub device: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryResource {
    pub start: u64,
    pub end: u64,
    pub device: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayComponent {
    pub name: String,
    pub pnp_device_id: String,
    pub adapter_type: String,
    pub adapter_ram_bytes: u64,
    pub driver_version: String,
    pub resolution: String,
    pub bits_per_pixel: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoundComponent {
    pub name: String,
    pub manufacturer: String,
    pub status: String,
    pub pnp_device_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageDriveComponent {
    pub drive_letter: String,
    pub description: String,
    pub file_system: String,
    pub size_bytes: u64,
    pub free_space_bytes: u64,
    pub volume_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkAdapterComponent {
    pub name: String,
    pub adapter_type: String,
    pub mac_address: String,
    pub ip_address: String,
    pub dhcp_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvVarEntry {
    pub name: String,
    pub value: String,
    pub user_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemDriverEntry {
    pub name: String,
    pub description: String,
    pub file: String,
    pub driver_type: String,
    pub started: bool,
    pub start_mode: String,
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningTaskEntry {
    pub name: String,
    pub path: String,
    pub pid: u32,
    pub priority: u32,
}

/// Engine implementing Microsoft System Information (`msinfo32.exe`).
#[derive(Debug, Clone)]
pub struct MsInfo32Engine {
    pub summary: SystemSummary,
    pub irqs: Vec<IrqResource>,
    pub dmas: Vec<DmaResource>,
    pub io_ports: Vec<IoPortResource>,
    pub memory_ranges: Vec<MemoryResource>,
    pub displays: Vec<DisplayComponent>,
    pub sounds: Vec<SoundComponent>,
    pub drives: Vec<StorageDriveComponent>,
    pub network_adapters: Vec<NetworkAdapterComponent>,
    pub env_vars: Vec<EnvVarEntry>,
    pub drivers: Vec<SystemDriverEntry>,
    pub running_tasks: Vec<RunningTaskEntry>,
    pub creation_utc: String,
}

impl Default for MsInfo32Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl MsInfo32Engine {
    pub fn new() -> Self {
        Self {
            summary: SystemSummary::default(),
            irqs: vec![
                IrqResource {
                    irq: 0,
                    device: "System timer".into(),
                    status: "OK".into(),
                },
                IrqResource {
                    irq: 1,
                    device: "Standard PS/2 Keyboard".into(),
                    status: "OK".into(),
                },
                IrqResource {
                    irq: 8,
                    device: "System CMOS/real time clock".into(),
                    status: "OK".into(),
                },
                IrqResource {
                    irq: 12,
                    device: "PS/2 Compatible Mouse".into(),
                    status: "OK".into(),
                },
                IrqResource {
                    irq: 14,
                    device: "Primary IDE Channel".into(),
                    status: "OK".into(),
                },
            ],
            dmas: vec![DmaResource {
                channel: 4,
                device: "Direct memory access controller".into(),
                status: "OK".into(),
            }],
            io_ports: vec![
                IoPortResource {
                    start: 0x0000,
                    end: 0x001F,
                    device: "Direct memory access controller".into(),
                    status: "OK".into(),
                },
                IoPortResource {
                    start: 0x0060,
                    end: 0x0060,
                    device: "Standard PS/2 Keyboard".into(),
                    status: "OK".into(),
                },
                IoPortResource {
                    start: 0x03B0,
                    end: 0x03DF,
                    device: "Microsoft Basic Display Adapter".into(),
                    status: "OK".into(),
                },
            ],
            memory_ranges: vec![
                MemoryResource {
                    start: 0x000A_0000,
                    end: 0x000B_FFFF,
                    device: "PCI Express Root Complex".into(),
                    status: "OK".into(),
                },
                MemoryResource {
                    start: 0xE000_0000,
                    end: 0xEFFF_FFFF,
                    device: "Microsoft Basic Display Adapter".into(),
                    status: "OK".into(),
                },
            ],
            displays: vec![DisplayComponent {
                name: "Microsoft Basic Display Adapter".into(),
                pnp_device_id: "PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02\\3&13C0B0C5&0&10"
                    .into(),
                adapter_type: "VESA Compatible".into(),
                adapter_ram_bytes: 256 * 1024 * 1024,
                driver_version: "10.0.19041.1".into(),
                resolution: "1024 x 768 x 60 hertz".into(),
                bits_per_pixel: 32,
            }],
            sounds: vec![SoundComponent {
                name: "High Definition Audio Device".into(),
                manufacturer: "Microsoft".into(),
                status: "OK".into(),
                pnp_device_id: "HDAUDIO\\FUNC_01&VEN_1AF4&DEV_0010\\4&1234&0&0001".into(),
            }],
            drives: vec![StorageDriveComponent {
                drive_letter: "C:".into(),
                description: "Local Fixed Disk".into(),
                file_system: "NTFS".into(),
                size_bytes: 64 * 1024 * 1024 * 1024,
                free_space_bytes: 42 * 1024 * 1024 * 1024,
                volume_name: "Windows".into(),
            }],
            network_adapters: vec![NetworkAdapterComponent {
                name: "Intel(R) PRO/1000 MT Desktop Adapter".into(),
                adapter_type: "Ethernet 802.3".into(),
                mac_address: "52:54:00:12:34:56".into(),
                ip_address: "10.0.2.15".into(),
                dhcp_enabled: true,
            }],
            env_vars: vec![
                EnvVarEntry {
                    name: "ComSpec".into(),
                    value: "C:\\Windows\\system32\\cmd.exe".into(),
                    user_name: "<SYSTEM>".into(),
                },
                EnvVarEntry {
                    name: "SystemRoot".into(),
                    value: "C:\\Windows".into(),
                    user_name: "<SYSTEM>".into(),
                },
            ],
            drivers: vec![SystemDriverEntry {
                name: "acpi".into(),
                description: "Microsoft ACPI Driver".into(),
                file: "c:\\windows\\system32\\drivers\\acpi.sys".into(),
                driver_type: "Kernel Driver".into(),
                started: true,
                start_mode: "Boot".into(),
                state: "Running".into(),
            }],
            running_tasks: vec![RunningTaskEntry {
                name: "explorer.exe".into(),
                path: "c:\\windows\\explorer.exe".into(),
                pid: 1024,
                priority: 8,
            }],
            creation_utc: "2026-12-12T00:00:00Z".into(),
        }
    }

    /// Computes IRQs shared by two or more devices (shown under Conflicts/Sharing).
    pub fn shared_irqs(&self) -> Vec<(u32, Vec<&str>)> {
        let mut by_irq: BTreeMap<u32, Vec<&str>> = BTreeMap::new();
        for item in &self.irqs {
            by_irq.entry(item.irq).or_default().push(item.device.as_str());
        }
        by_irq
            .into_iter()
            .filter(|(_, devs)| devs.len() > 1)
            .collect()
    }

    /// Exports an authentic Microsoft `msinfo32.exe` `.nfo` XML document.
    pub fn export_nfo_xml(&self) -> String {
        let mut xml = String::new();
        xml.push_str("<?xml version=\"1.0\"?>\n");
        xml.push_str("<MsInfo>\n");
        xml.push_str("<Metadata>\n");
        xml.push_str("<Version>8.0</Version>\n");
        let _ = writeln!(
            xml,
            "<CreationUTC>{}</CreationUTC>",
            xml_escape(&self.creation_utc)
        );
        xml.push_str("</Metadata>\n");

        // System Summary
        xml.push_str("<Category name=\"System Summary\">\n");
        let summary_rows = [
            ("OS Name", self.summary.os_name.clone()),
            ("Version", self.summary.version.clone()),
            ("OS Manufacturer", self.summary.os_manufacturer.clone()),
            ("System Name", self.summary.system_name.clone()),
            ("System Manufacturer", self.summary.system_manufacturer.clone()),
            ("System Model", self.summary.system_model.clone()),
            ("System Type", self.summary.system_type.clone()),
            ("Processor", self.summary.processor.clone()),
            ("BIOS Version/Date", self.summary.bios_version_date.clone()),
            ("SMBIOS Version", self.summary.smbios_version.clone()),
            ("Windows Directory", self.summary.windows_directory.clone()),
            ("System Directory", self.summary.system_directory.clone()),
            ("Boot Device", self.summary.boot_device.clone()),
            ("Locale", self.summary.locale.clone()),
            (
                "Hardware Abstraction Layer",
                self.summary.hardware_abstraction_layer.clone(),
            ),
            ("User Name", self.summary.user_name.clone()),
            ("Time Zone", self.summary.time_zone.clone()),
            (
                "Total Physical Memory",
                format!("{} MB", self.summary.total_physical_memory_mb),
            ),
            (
                "Available Physical Memory",
                format!("{} MB", self.summary.available_physical_memory_mb),
            ),
            (
                "Total Virtual Memory",
                format!("{} MB", self.summary.total_virtual_memory_mb),
            ),
            (
                "Available Virtual Memory",
                format!("{} MB", self.summary.available_virtual_memory_mb),
            ),
            (
                "Page File Space",
                format!("{} MB", self.summary.page_file_space_mb),
            ),
            ("Page File", self.summary.page_file.clone()),
        ];
        for (k, v) in summary_rows {
            write_nfo_kv(&mut xml, k, &v);
        }

        // Hardware Resources
        xml.push_str("<Category name=\"Hardware Resources\">\n");
        xml.push_str("<Category name=\"Conflicts/Sharing\">\n");
        for (irq, devs) in self.shared_irqs() {
            for d in devs {
                write_nfo_kv(&mut xml, &format!("IRQ {}", irq), d);
            }
        }
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"DMA\">\n");
        for d in &self.dmas {
            write_nfo_kv(
                &mut xml,
                &format!("Channel {}", d.channel),
                &format!("{} ({})", d.device, d.status),
            );
        }
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"I/O\">\n");
        for io in &self.io_ports {
            write_nfo_kv(
                &mut xml,
                &format!("0x{:08X}-0x{:08X}", io.start, io.end),
                &format!("{} ({})", io.device, io.status),
            );
        }
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"IRQs\">\n");
        for irq in &self.irqs {
            write_nfo_kv(
                &mut xml,
                &format!("IRQ {}", irq.irq),
                &format!("{} ({})", irq.device, irq.status),
            );
        }
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"Memory\">\n");
        for mem in &self.memory_ranges {
            write_nfo_kv(
                &mut xml,
                &format!("0x{:08X}-0x{:08X}", mem.start, mem.end),
                &format!("{} ({})", mem.device, mem.status),
            );
        }
        xml.push_str("</Category>\n");
        xml.push_str("</Category>\n");

        // Components
        xml.push_str("<Category name=\"Components\">\n");
        xml.push_str("<Category name=\"Display\">\n");
        for d in &self.displays {
            write_nfo_kv(&mut xml, "Name", &d.name);
            write_nfo_kv(&mut xml, "PNP Device ID", &d.pnp_device_id);
            write_nfo_kv(&mut xml, "Adapter Type", &d.adapter_type);
            write_nfo_kv(&mut xml, "Adapter RAM", &format!("{} bytes", d.adapter_ram_bytes));
            write_nfo_kv(&mut xml, "Driver Version", &d.driver_version);
            write_nfo_kv(&mut xml, "Resolution", &d.resolution);
            write_nfo_kv(&mut xml, "Bits/Pixel", &d.bits_per_pixel.to_string());
        }
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"Multimedia\">\n");
        xml.push_str("<Category name=\"Sound Device\">\n");
        for s in &self.sounds {
            write_nfo_kv(&mut xml, "Name", &s.name);
            write_nfo_kv(&mut xml, "Manufacturer", &s.manufacturer);
            write_nfo_kv(&mut xml, "Status", &s.status);
            write_nfo_kv(&mut xml, "PNP Device ID", &s.pnp_device_id);
        }
        xml.push_str("</Category>\n");
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"Storage\">\n");
        xml.push_str("<Category name=\"Drives\">\n");
        for drv in &self.drives {
            write_nfo_kv(&mut xml, "Drive", &drv.drive_letter);
            write_nfo_kv(&mut xml, "Description", &drv.description);
            write_nfo_kv(&mut xml, "File System", &drv.file_system);
            write_nfo_kv(&mut xml, "Size", &format!("{} bytes", drv.size_bytes));
            write_nfo_kv(
                &mut xml,
                "Free Space",
                &format!("{} bytes", drv.free_space_bytes),
            );
            write_nfo_kv(&mut xml, "Volume Name", &drv.volume_name);
        }
        xml.push_str("</Category>\n");
        xml.push_str("</Category>\n");

        xml.push_str("<Category name=\"Network\">\n");
        xml.push_str("<Category name=\"Adapter\">\n");
        for nic in &self.network_adapters {
            write_nfo_kv(&mut xml, "Name", &nic.name);
            write_nfo_kv(&mut xml, "Adapter Type", &nic.adapter_type);
            write_nfo_kv(&mut xml, "MAC Address", &nic.mac_address);
            write_nfo_kv(&mut xml, "IP Address", &nic.ip_address);
            write_nfo_kv(
                &mut xml,
                "DHCP Enabled",
                if nic.dhcp_enabled { "Yes" } else { "No" },
            );
        }
        xml.push_str("</Category>\n");
        xml.push_str("</Category>\n");
        xml.push_str("</Category>\n");

        // Software Environment
        xml.push_str("<Category name=\"Software Environment\">\n");
        xml.push_str("<Category name=\"Environment Variables\">\n");
        for e in &self.env_vars {
            write_nfo_kv(&mut xml, &e.name, &format!("{} ({})", e.value, e.user_name));
        }
        xml.push_str("</Category>\n");
        xml.push_str("<Category name=\"System Drivers\">\n");
        for drv in &self.drivers {
            write_nfo_kv(
                &mut xml,
                &drv.name,
                &format!(
                    "{} | {} | {} | {}",
                    drv.description, drv.file, drv.start_mode, drv.state
                ),
            );
        }
        xml.push_str("</Category>\n");
        xml.push_str("<Category name=\"Running Tasks\">\n");
        for t in &self.running_tasks {
            write_nfo_kv(
                &mut xml,
                &t.name,
                &format!("PID={} Priority={} Path={}", t.pid, t.priority, t.path),
            );
        }
        xml.push_str("</Category>\n");
        xml.push_str("</Category>\n");

        xml.push_str("</Category>\n");
        xml.push_str("</MsInfo>\n");
        xml
    }
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn cdata_safe(s: &str) -> String {
    s.replace("]]>", "]]]]><![CDATA[>")
}

fn write_nfo_kv(out: &mut String, item: &str, value: &str) {
    let _ = writeln!(
        out,
        "<Data><Item><![CDATA[{}]]></Item><Value><![CDATA[{}]]></Value></Data>",
        cdata_safe(item),
        cdata_safe(value)
    );
}

// ============================================================================
// 4. dxdiag.exe (DirectX Diagnostic Tool + DxDiag.txt export)
// ============================================================================

/// DirectX runtime generation reported by `dxdiag.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirectXVersion {
    Dx7,
    Dx9c,
    Dx11,
    Dx12,
}

impl DirectXVersion {
    pub fn version_string(self) -> &'static str {
        match self {
            Self::Dx7 => "DirectX 7.0 (4.07.00.0700)",
            Self::Dx9c => "DirectX 9.0c (4.09.0000.0904)",
            Self::Dx11 => "DirectX 11",
            Self::Dx12 => "DirectX 12",
        }
    }

    pub fn ddi_version(self) -> &'static str {
        match self {
            Self::Dx7 => "7",
            Self::Dx9c => "9",
            Self::Dx11 => "11",
            Self::Dx12 => "12",
        }
    }

    pub fn default_feature_levels(self) -> &'static str {
        match self {
            Self::Dx7 => "7_0",
            Self::Dx9c => "9_3,9_2,9_1",
            Self::Dx11 => "11_1,11_0,10_1,10_0,9_3,9_2,9_1",
            Self::Dx12 => "12_1,12_0,11_1,11_0,10_1,10_0,9_3,9_2,9_1",
        }
    }

    pub fn default_driver_model(self) -> &'static str {
        match self {
            Self::Dx7 | Self::Dx9c => "XDDM",
            Self::Dx11 => "WDDM 1.1",
            Self::Dx12 => "WDDM 3.1",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxSystemInfo {
    pub current_time: String,
    pub machine_name: String,
    pub operating_system: String,
    pub language: String,
    pub system_manufacturer: String,
    pub system_model: String,
    pub bios: String,
    pub processor: String,
    pub memory_mb: u64,
    pub page_file_used_mb: u64,
    pub page_file_available_mb: u64,
    pub windows_dir: String,
    pub directx_version: DirectXVersion,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxDisplayDevice {
    pub card_name: String,
    pub manufacturer: String,
    pub chip_type: String,
    pub dac_type: String,
    pub display_memory_mb: u64,
    pub dedicated_memory_mb: u64,
    pub shared_memory_mb: u64,
    pub current_mode: String,
    pub monitor_name: String,
    pub ddraw_enabled: bool,
    pub d3d_enabled: bool,
    pub agp_texture_enabled: bool,
    pub feature_levels: String,
    pub driver_model: String,
    pub driver_name: String,
    pub driver_version: String,
    pub whql_logoed: bool,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxSoundDevice {
    pub description: String,
    pub default_sound_playback: bool,
    pub hardware_id: String,
    pub driver_name: String,
    pub driver_version: String,
    pub hardware_acceleration: String,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DxInputDevice {
    pub device_name: String,
    pub attached: bool,
    pub controller_id: String,
    pub vendor_id: String,
    pub product_id: String,
    pub ff_driver: String,
}

/// Engine implementing Microsoft DirectX Diagnostic Tool (`dxdiag.exe`).
#[derive(Debug, Clone)]
pub struct DxDiagEngine {
    pub system: DxSystemInfo,
    pub displays: Vec<DxDisplayDevice>,
    pub sounds: Vec<DxSoundDevice>,
    pub inputs: Vec<DxInputDevice>,
}

impl DxDiagEngine {
    /// Constructs a `dxdiag.exe` report pre-populated for a DirectX generation.
    pub fn for_directx(version: DirectXVersion) -> Self {
        let (os_name, card_name) = match version {
            DirectXVersion::Dx7 => (
                "Windows 98 (4.10, Build 2222) A",
                "3dfx Voodoo3 / Standard SVGA",
            ),
            DirectXVersion::Dx9c => (
                "Windows XP Professional (5.1, Build 2600) Service Pack 3",
                "NVIDIA GeForce 6800 GT",
            ),
            DirectXVersion::Dx11 => (
                "Windows 7 Ultimate 64-bit (6.1, Build 7601) Service Pack 1",
                "Direct3D 11 Hardware Adapter",
            ),
            DirectXVersion::Dx12 => (
                "Windows 11 Pro 64-bit (10.0, Build 26100)",
                "Direct3D 12 Hardware Adapter",
            ),
        };

        Self {
            system: DxSystemInfo {
                current_time: "Saturday, December 12, 2026, 12:00:00 PM".into(),
                machine_name: "DESKTOP-VIBEOS".into(),
                operating_system: os_name.into(),
                language: "English (Regional Setting: English)".into(),
                system_manufacturer: "Standard PC".into(),
                system_model: "vibeBox".into(),
                bios: "Default System BIOS".into(),
                processor: "x86_64 Processor (4 CPUs), ~3.2GHz".into(),
                memory_mb: 4096,
                page_file_used_mb: 512,
                page_file_available_mb: 3584,
                windows_dir: "C:\\Windows".into(),
                directx_version: version,
            },
            displays: vec![DxDisplayDevice {
                card_name: card_name.into(),
                manufacturer: "Microsoft Corporation".into(),
                chip_type: "vibeGPU".into(),
                dac_type: "Integrated RAMDAC".into(),
                display_memory_mb: 2048,
                dedicated_memory_mb: 512,
                shared_memory_mb: 1536,
                current_mode: "1280 x 720 (32 bit) (60Hz)".into(),
                monitor_name: "Generic PnP Monitor".into(),
                ddraw_enabled: true,
                d3d_enabled: true,
                agp_texture_enabled: true,
                feature_levels: version.default_feature_levels().into(),
                driver_model: version.default_driver_model().into(),
                driver_name: "vibegpu.dll".into(),
                driver_version: "10.0.19041.1".into(),
                whql_logoed: true,
                notes: "No problems found.".into(),
            }],
            sounds: vec![DxSoundDevice {
                description: "Speakers (High Definition Audio Device)".into(),
                default_sound_playback: true,
                hardware_id: "HDAUDIO\\FUNC_01&VEN_1AF4&DEV_0010".into(),
                driver_name: "HdAudio.sys".into(),
                driver_version: "10.0.19041.1".into(),
                hardware_acceleration: "Full".into(),
                notes: "No problems found.".into(),
            }],
            inputs: vec![
                DxInputDevice {
                    device_name: "Mouse".into(),
                    attached: true,
                    controller_id: "n/a".into(),
                    vendor_id: "n/a".into(),
                    product_id: "n/a".into(),
                    ff_driver: "n/a".into(),
                },
                DxInputDevice {
                    device_name: "Keyboard".into(),
                    attached: true,
                    controller_id: "n/a".into(),
                    vendor_id: "n/a".into(),
                    product_id: "n/a".into(),
                    ff_driver: "n/a".into(),
                },
            ],
        }
    }

    /// Runs `dxdiag.exe` diagnostic checks and returns any problem strings.
    pub fn run_diagnostics(&self) -> Vec<String> {
        let mut issues = Vec::new();
        for d in &self.displays {
            if !d.ddraw_enabled {
                issues.push(format!("{}: DirectDraw Acceleration is disabled.", d.card_name));
            }
            if !d.d3d_enabled {
                issues.push(format!("{}: Direct3D Acceleration is disabled.", d.card_name));
            }
            if !d.whql_logoed {
                issues.push(format!(
                    "{}: The file {} is not digitally signed (WHQL).",
                    d.card_name, d.driver_name
                ));
            }
        }
        if self.sounds.is_empty() {
            issues.push("No sound card was found.".into());
        }
        issues
    }

    /// Exports the exact `DxDiag.txt` plain-text diagnostic report.
    pub fn export_dxdiag_txt(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "------------------");
        let _ = writeln!(out, "System Information");
        let _ = writeln!(out, "------------------");
        let _ = writeln!(out, "      Time of this report: {}", self.system.current_time);
        let _ = writeln!(out, "             Machine name: {}", self.system.machine_name);
        let _ = writeln!(out, "         Operating System: {}", self.system.operating_system);
        let _ = writeln!(out, "                 Language: {}", self.system.language);
        let _ = writeln!(
            out,
            "      System Manufacturer: {}",
            self.system.system_manufacturer
        );
        let _ = writeln!(out, "             System Model: {}", self.system.system_model);
        let _ = writeln!(out, "                     BIOS: {}", self.system.bios);
        let _ = writeln!(out, "                Processor: {}", self.system.processor);
        let _ = writeln!(out, "                   Memory: {}MB RAM", self.system.memory_mb);
        let _ = writeln!(
            out,
            "                Page File: {}MB used, {}MB available",
            self.system.page_file_used_mb, self.system.page_file_available_mb
        );
        let _ = writeln!(out, "              Windows Dir: {}", self.system.windows_dir);
        let _ = writeln!(
            out,
            "          DirectX Version: {}",
            self.system.directx_version.version_string()
        );
        let _ = writeln!(
            out,
            "              DDI Version: {}",
            self.system.directx_version.ddi_version()
        );
        let _ = writeln!(out);

        let _ = writeln!(out, "---------------");
        let _ = writeln!(out, "Display Devices");
        let _ = writeln!(out, "---------------");
        for d in &self.displays {
            let _ = writeln!(out, "           Card name: {}", d.card_name);
            let _ = writeln!(out, "        Manufacturer: {}", d.manufacturer);
            let _ = writeln!(out, "           Chip type: {}", d.chip_type);
            let _ = writeln!(out, "            DAC type: {}", d.dac_type);
            let _ = writeln!(out, "      Display Memory: {} MB", d.display_memory_mb);
            let _ = writeln!(out, "    Dedicated Memory: {} MB", d.dedicated_memory_mb);
            let _ = writeln!(out, "       Shared Memory: {} MB", d.shared_memory_mb);
            let _ = writeln!(out, "        Current Mode: {}", d.current_mode);
            let _ = writeln!(out, "        Monitor Name: {}", d.monitor_name);
            let _ = writeln!(
                out,
                "     DirectDraw Status: {}",
                if d.ddraw_enabled { "Enabled" } else { "Disabled" }
            );
            let _ = writeln!(
                out,
                "     Direct3D Status: {}",
                if d.d3d_enabled { "Enabled" } else { "Disabled" }
            );
            let _ = writeln!(
                out,
                "          AGP Status: {}",
                if d.agp_texture_enabled {
                    "Enabled"
                } else {
                    "Disabled"
                }
            );
            let _ = writeln!(out, "      Feature Levels: {}", d.feature_levels);
            let _ = writeln!(out, "        Driver Model: {}", d.driver_model);
            let _ = writeln!(out, "         Driver Name: {}", d.driver_name);
            let _ = writeln!(out, "      Driver Version: {}", d.driver_version);
            let _ = writeln!(
                out,
                "         WHQL Logo'd: {}",
                if d.whql_logoed { "Yes" } else { "No" }
            );
            let _ = writeln!(out, "         DxDiag Notes: {}", d.notes);
            let _ = writeln!(out);
        }

        let _ = writeln!(out, "-------------");
        let _ = writeln!(out, "Sound Devices");
        let _ = writeln!(out, "-------------");
        for s in &self.sounds {
            let _ = writeln!(out, "            Description: {}", s.description);
            let _ = writeln!(
                out,
                " Default Sound Playback: {}",
                if s.default_sound_playback { "Yes" } else { "No" }
            );
            let _ = writeln!(out, "            Hardware ID: {}", s.hardware_id);
            let _ = writeln!(out, "            Driver Name: {}", s.driver_name);
            let _ = writeln!(out, "         Driver Version: {}", s.driver_version);
            let _ = writeln!(
                out,
                "  Hardware Acceleration: {}",
                s.hardware_acceleration
            );
            let _ = writeln!(out, "           DxDiag Notes: {}", s.notes);
            let _ = writeln!(out);
        }

        let _ = writeln!(out, "-------------------");
        let _ = writeln!(out, "DirectInput Devices");
        let _ = writeln!(out, "-------------------");
        for inp in &self.inputs {
            let _ = writeln!(out, "      Device Name: {}", inp.device_name);
            let _ = writeln!(out, "         Attached: {}", u8::from(inp.attached));
            let _ = writeln!(out, "    Controller ID: {}", inp.controller_id);
            let _ = writeln!(out, "        Vendor ID: {}", inp.vendor_id);
            let _ = writeln!(out, "       Product ID: {}", inp.product_id);
            let _ = writeln!(out, "        FF Driver: {}", inp.ff_driver);
            let _ = writeln!(out);
        }

        out
    }
}

// ============================================================================
// 5. cleanmgr.exe (Disk Cleanup)
// ============================================================================

/// Authentic Windows Disk Cleanup (`cleanmgr.exe`) file categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CleanupCategory {
    DownloadedProgramFiles,
    TemporaryInternetFiles,
    RecycleBin,
    TemporaryFiles,
    ThumbnailCache,
    WindowsUpdateCleanup,
    SetupLogFiles,
    MemoryDumpFiles,
}

impl CleanupCategory {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::DownloadedProgramFiles => "Downloaded Program Files",
            Self::TemporaryInternetFiles => "Temporary Internet Files",
            Self::RecycleBin => "Recycle Bin",
            Self::TemporaryFiles => "Temporary files",
            Self::ThumbnailCache => "Thumbnails",
            Self::WindowsUpdateCleanup => "Windows Update Cleanup",
            Self::SetupLogFiles => "Setup Log Files",
            Self::MemoryDumpFiles => "System error memory dump files",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupItem {
    pub category: CleanupCategory,
    pub size_bytes: u64,
    pub file_count: u64,
    pub selected: bool,
    pub requires_admin: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CleanupReport {
    pub drive_letter: char,
    pub freed_bytes: u64,
    pub files_deleted: u64,
    pub categories_cleaned: usize,
}

/// Engine implementing Microsoft Disk Cleanup (`cleanmgr.exe`).
#[derive(Debug, Clone)]
pub struct CleanMgrEngine {
    pub drive_letter: char,
    pub items: Vec<CleanupItem>,
}

impl CleanMgrEngine {
    pub fn new(drive_letter: char) -> Self {
        Self {
            drive_letter: drive_letter.to_ascii_uppercase(),
            items: Vec::new(),
        }
    }

    pub fn scan(&mut self, discovered: Vec<CleanupItem>) {
        self.items = discovered;
    }

    pub fn set_selected(&mut self, category: CleanupCategory, selected: bool) -> bool {
        if let Some(item) = self.items.iter_mut().find(|i| i.category == category) {
            item.selected = selected;
            true
        } else {
            false
        }
    }

    pub fn total_reclaimable_bytes(&self) -> u64 {
        self.items.iter().map(|i| i.size_bytes).sum()
    }

    pub fn selected_reclaimable_bytes(&self) -> u64 {
        self.items
            .iter()
            .filter(|i| i.selected)
            .map(|i| i.size_bytes)
            .sum()
    }

    /// Executes cleanup on all selected categories, zeroing their reclaimed sizes.
    pub fn execute_cleanup(&mut self, is_admin: bool) -> CleanupReport {
        let mut freed_bytes = 0u64;
        let mut files_deleted = 0u64;
        let mut categories_cleaned = 0usize;

        for item in &mut self.items {
            if !item.selected {
                continue;
            }
            if item.requires_admin && !is_admin {
                continue;
            }
            if item.size_bytes > 0 || item.file_count > 0 {
                freed_bytes += item.size_bytes;
                files_deleted += item.file_count;
                categories_cleaned += 1;
                item.size_bytes = 0;
                item.file_count = 0;
            }
        }

        CleanupReport {
            drive_letter: self.drive_letter,
            freed_bytes,
            files_deleted,
            categories_cleaned,
        }
    }
}

// ============================================================================
// 6. defrag.exe (Disk Defragmenter)
// ============================================================================

/// Cluster allocation state on a volume map in `defrag.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClusterState {
    Free,
    File(u32),
    SystemUnmovable,
    Bad,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DefragAnalysis {
    pub total_clusters: usize,
    pub used_clusters: usize,
    pub free_clusters: usize,
    pub system_clusters: usize,
    pub total_files: usize,
    pub fragmented_files: usize,
    pub excess_fragments: usize,
    pub percent_fragmented: f64,
    pub needs_defrag: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DefragPassReport {
    pub clusters_moved: usize,
    pub before: DefragAnalysis,
    pub after: DefragAnalysis,
}

/// Engine implementing Microsoft Disk Defragmenter (`defrag.exe`).
#[derive(Debug, Clone)]
pub struct DefragEngine {
    pub volume_label: String,
    pub clusters: Vec<ClusterState>,
}

impl DefragEngine {
    pub fn new(volume_label: impl Into<String>, clusters: Vec<ClusterState>) -> Self {
        Self {
            volume_label: volume_label.into(),
            clusters,
        }
    }

    /// Analyzes cluster fragmentation across all movable files on the volume.
    pub fn analyze(&self) -> DefragAnalysis {
        let total_clusters = self.clusters.len();
        let mut free_clusters = 0usize;
        let mut system_clusters = 0usize;
        let mut file_runs: BTreeMap<u32, usize> = BTreeMap::new();
        let mut file_clusters: BTreeMap<u32, usize> = BTreeMap::new();

        let mut prev_file: Option<u32> = None;
        for &c in &self.clusters {
            match c {
                ClusterState::Free => {
                    free_clusters += 1;
                    prev_file = None;
                }
                ClusterState::SystemUnmovable | ClusterState::Bad => {
                    system_clusters += 1;
                    prev_file = None;
                }
                ClusterState::File(fid) => {
                    *file_clusters.entry(fid).or_insert(0) += 1;
                    if prev_file != Some(fid) {
                        *file_runs.entry(fid).or_insert(0) += 1;
                    }
                    prev_file = Some(fid);
                }
            }
        }

        let used_clusters = total_clusters - free_clusters;
        let total_files = file_runs.len();
        let mut fragmented_files = 0usize;
        let mut excess_fragments = 0usize;
        let mut fragmented_clusters = 0usize;
        let mut total_file_clusters = 0usize;

        for (&fid, &runs) in &file_runs {
            let sz = file_clusters[&fid];
            total_file_clusters += sz;
            if runs > 1 {
                fragmented_files += 1;
                excess_fragments += runs - 1;
                fragmented_clusters += sz;
            }
        }

        let percent_fragmented = if total_file_clusters == 0 {
            0.0
        } else {
            (fragmented_clusters as f64 / total_file_clusters as f64) * 100.0
        };

        DefragAnalysis {
            total_clusters,
            used_clusters,
            free_clusters,
            system_clusters,
            total_files,
            fragmented_files,
            excess_fragments,
            percent_fragmented,
            needs_defrag: percent_fragmented >= 10.0,
        }
    }

    /// Runs a consolidation pass, placing every movable file into a single contiguous
    /// extent where space permits while leaving `SystemUnmovable` and `Bad` clusters in place.
    pub fn consolidate_pass(&mut self) -> DefragPassReport {
        let before = self.analyze();

        // Collect per-file cluster counts in deterministic order of first appearance.
        let mut file_order = Vec::new();
        let mut seen = BTreeSet::new();
        let mut file_sizes: BTreeMap<u32, usize> = BTreeMap::new();
        for &c in &self.clusters {
            if let ClusterState::File(fid) = c {
                if seen.insert(fid) {
                    file_order.push(fid);
                }
                *file_sizes.entry(fid).or_insert(0) += 1;
            }
        }

        let old_map = self.clusters.clone();
        let mut new_map: Vec<ClusterState> = self
            .clusters
            .iter()
            .map(|&c| match c {
                ClusterState::SystemUnmovable | ClusterState::Bad => c,
                ClusterState::Free | ClusterState::File(_) => ClusterState::Free,
            })
            .collect();

        // First pass: place each file into the earliest contiguous free gap large enough.
        let mut unplaced = Vec::new();
        for &fid in &file_order {
            let needed = file_sizes[&fid];
            if let Some(start) = find_contiguous_free(&new_map, needed) {
                for slot in &mut new_map[start..start + needed] {
                    *slot = ClusterState::File(fid);
                }
            } else {
                unplaced.push(fid);
            }
        }

        // Fallback for any file larger than the biggest contiguous gap between unmovable clusters.
        for fid in unplaced {
            let mut remaining = file_sizes[&fid];
            for slot in &mut new_map {
                if remaining == 0 {
                    break;
                }
                if *slot == ClusterState::Free {
                    *slot = ClusterState::File(fid);
                    remaining -= 1;
                }
            }
        }

        let clusters_moved = old_map
            .iter()
            .zip(new_map.iter())
            .filter(|(a, b)| a != b && matches!(b, ClusterState::File(_)))
            .count();

        self.clusters = new_map;
        let after = self.analyze();

        DefragPassReport {
            clusters_moved,
            before,
            after,
        }
    }
}

fn find_contiguous_free(map: &[ClusterState], needed: usize) -> Option<usize> {
    if needed == 0 {
        return Some(0);
    }
    let mut run_start = 0usize;
    let mut run_len = 0usize;
    for (idx, &state) in map.iter().enumerate() {
        if state == ClusterState::Free {
            if run_len == 0 {
                run_start = idx;
            }
            run_len += 1;
            if run_len == needed {
                return Some(run_start);
            }
        } else {
            run_len = 0;
        }
    }
    None
}

// ============================================================================
// 7. perfmon.exe (Performance Monitor / PDH Counter Sampler)
// ============================================================================

/// Parsed Windows PDH counter path: `[\\Machine]\Object[(Instance)]\Counter`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PdhCounterPath {
    pub machine: Option<String>,
    pub object: String,
    pub instance: Option<String>,
    pub counter: String,
}

impl PdhCounterPath {
    /// Parses a Windows PDH counter path string.
    pub fn parse(path: &str) -> Option<Self> {
        let trimmed = path.trim();
        let (machine, rest) = if let Some(after_unc) = trimmed.strip_prefix("\\\\") {
            let slash = after_unc.find('\\')?;
            let host = &after_unc[..slash];
            if host.is_empty() {
                return None;
            }
            (Some(host.to_string()), &after_unc[slash + 1..])
        } else if let Some(after_slash) = trimmed.strip_prefix('\\') {
            (None, after_slash)
        } else {
            return None;
        };

        let sep = rest.find('\\')?;
        let obj_part = &rest[..sep];
        let counter = &rest[sep + 1..];
        if obj_part.is_empty() || counter.is_empty() {
            return None;
        }

        let (object, instance) = if let Some(lparen) = obj_part.find('(') {
            if !obj_part.ends_with(')') {
                return None;
            }
            let obj = &obj_part[..lparen];
            let inst = &obj_part[lparen + 1..obj_part.len() - 1];
            if obj.is_empty() || inst.is_empty() {
                return None;
            }
            (obj.to_string(), Some(inst.to_string()))
        } else {
            (obj_part.to_string(), None)
        };

        Some(Self {
            machine,
            object,
            instance,
            counter: counter.to_string(),
        })
    }

    pub fn format_path(&self) -> String {
        let mut s = String::new();
        if let Some(m) = &self.machine {
            let _ = write!(s, "\\\\{}", m);
        }
        let _ = write!(s, "\\{}", self.object);
        if let Some(inst) = &self.instance {
            let _ = write!(s, "({})", inst);
        }
        let _ = write!(s, "\\{}", self.counter);
        s
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PerfSample {
    pub timestamp_ms: u64,
    pub value: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PerfStats {
    pub last: f64,
    pub average: f64,
    pub minimum: f64,
    pub maximum: f64,
    pub sample_count: usize,
}

#[derive(Debug, Clone)]
pub struct PerfCounterSeries {
    pub path: PdhCounterPath,
    pub scale: f64,
    pub max_samples: usize,
    pub samples: Vec<PerfSample>,
}

/// Engine implementing Microsoft Performance Monitor (`perfmon.exe`).
#[derive(Debug, Clone)]
pub struct PerfMonEngine {
    pub sample_interval_ms: u64,
    counters: BTreeMap<String, PerfCounterSeries>,
}

impl Default for PerfMonEngine {
    fn default() -> Self {
        Self::new(1000)
    }
}

impl PerfMonEngine {
    pub fn new(sample_interval_ms: u64) -> Self {
        Self {
            sample_interval_ms: sample_interval_ms.max(100),
            counters: BTreeMap::new(),
        }
    }

    pub fn add_counter(&mut self, path_str: &str, scale: f64, max_samples: usize) -> Option<String> {
        let parsed = PdhCounterPath::parse(path_str)?;
        let key = parsed.format_path();
        self.counters.insert(
            key.clone(),
            PerfCounterSeries {
                path: parsed,
                scale,
                max_samples: max_samples.max(1),
                samples: Vec::new(),
            },
        );
        Some(key)
    }

    pub fn remove_counter(&mut self, path_str: &str) -> bool {
        let key = PdhCounterPath::parse(path_str)
            .map(|p| p.format_path())
            .unwrap_or_else(|| path_str.to_string());
        self.counters.remove(&key).is_some()
    }

    pub fn record_sample(&mut self, path_str: &str, timestamp_ms: u64, value: f64) -> bool {
        let key = PdhCounterPath::parse(path_str)
            .map(|p| p.format_path())
            .unwrap_or_else(|| path_str.to_string());
        if let Some(series) = self.counters.get_mut(&key) {
            if series.samples.len() >= series.max_samples {
                series.samples.remove(0);
            }
            series.samples.push(PerfSample {
                timestamp_ms,
                value,
            });
            true
        } else {
            false
        }
    }

    pub fn stats(&self, path_str: &str) -> Option<PerfStats> {
        let key = PdhCounterPath::parse(path_str)
            .map(|p| p.format_path())
            .unwrap_or_else(|| path_str.to_string());
        let series = self.counters.get(&key)?;
        if series.samples.is_empty() {
            return None;
        }
        let last = series.samples.last().map(|s| s.value).unwrap_or(0.0);
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut sum = 0.0;
        for s in &series.samples {
            if s.value < min {
                min = s.value;
            }
            if s.value > max {
                max = s.value;
            }
            sum += s.value;
        }
        Some(PerfStats {
            last,
            average: sum / series.samples.len() as f64,
            minimum: min,
            maximum: max,
            sample_count: series.samples.len(),
        })
    }

    /// Exports all counter series in authentic PerfMon CSV log format.
    pub fn export_csv(&self) -> String {
        let keys: Vec<&String> = self.counters.keys().collect();
        let mut out = String::new();
        out.push_str("\"(PDH-CSV 4.0)\"");
        for k in &keys {
            let _ = write!(out, ",\"{}\"", k);
        }
        out.push('\n');

        let max_len = self
            .counters
            .values()
            .map(|s| s.samples.len())
            .max()
            .unwrap_or(0);
        for row in 0..max_len {
            let ts = self
                .counters
                .values()
                .find_map(|s| s.samples.get(row).map(|x| x.timestamp_ms))
                .unwrap_or(0);
            let _ = write!(out, "\"{}\"", ts);
            for k in &keys {
                if let Some(sample) = self.counters[*k].samples.get(row) {
                    let _ = write!(out, ",\"{:.3}\"", sample.value);
                } else {
                    out.push_str(",\" \"");
                }
            }
            out.push('\n');
        }
        out
    }
}
