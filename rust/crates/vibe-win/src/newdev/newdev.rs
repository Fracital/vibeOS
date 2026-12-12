//! Silent `newdev.dll` implementation for vibeOS.
//!
//! Replaces the Windows Found New Hardware Wizard and driver install UI entry
//! points (`ClientSideInstall`, `InstallNewDevice`, `DiInstallDevice`,
//! `DiInstallDriverW`, `UpdateDriverForPlugAndPlayDevicesW`, `DevInstallW`,
//! `DiShowUpdateDevice`, `DiRollbackDriver`) so every device arrival and driver
//! install request completes silently with a built-in vibeOS virtual/null
//! driver, clears `ConfigFlags` to 0, returns success, and never opens a
//! wizard, dialog, or tray balloon (`ui_shown == 0`).

use std::collections::BTreeMap;

/// Win32 `ERROR_SUCCESS`.
pub const ERROR_SUCCESS: u32 = 0;
/// Win32 `ERROR_INVALID_PARAMETER`.
pub const ERROR_INVALID_PARAMETER: u32 = 87;

/// `UpdateDriverForPlugAndPlayDevices` flags.
pub const INSTALLFLAG_FORCE: u32 = 0x0000_0001;
pub const INSTALLFLAG_READONLY: u32 = 0x0000_0002;
pub const INSTALLFLAG_NONINTERACTIVE: u32 = 0x0000_0004;

/// `DiInstallDevice` flags.
pub const DIIDFLAG_SHOWSEARCHUI: u32 = 0x0000_0001;
pub const DIIDFLAG_NOFINISHINSTALLUI: u32 = 0x0000_0002;
pub const DIIDFLAG_INSTALLNULLDRIVER: u32 = 0x0000_0004;

/// `DiInstallDriver` flags.
pub const DIIRFLAG_INF_ALREADY_COPIED: u32 = 0x0000_0001;
pub const DIIRFLAG_FORCE_INF: u32 = 0x0000_0002;
pub const DIIRFLAG_HW_USING_THE_INF: u32 = 0x0000_0004;
pub const DIIRFLAG_HOTPATCH: u32 = 0x0000_0008;
pub const DIIRFLAG_NOBACKUP: u32 = 0x0000_0010;

/// `DiRollbackDriver` flags.
pub const ROLLBACK_FLAG_NO_UI: u32 = 0x0000_0001;

/// PnP `ConfigFlags` registry bitmask values.
pub const CONFIGFLAG_NONE: u32 = 0x0000_0000;
pub const CONFIGFLAG_DISABLED: u32 = 0x0000_0001;
pub const CONFIGFLAG_REMOVED: u32 = 0x0000_0002;
pub const CONFIGFLAG_MANUAL_INSTALL: u32 = 0x0000_0004;
pub const CONFIGFLAG_IGNORE_BOOT_LC: u32 = 0x0000_0008;
pub const CONFIGFLAG_NET_BOOT: u32 = 0x0000_0010;
pub const CONFIGFLAG_REINSTALL: u32 = 0x0000_0020;
pub const CONFIGFLAG_FAILEDINSTALL: u32 = 0x0000_0040;
pub const CONFIGFLAG_FINISH_INSTALL: u32 = 0x0000_0400;

/// Default built-in vibeOS virtual/null driver assigned when no INF is supplied.
pub const VIBEOS_NULL_DRIVER_NAME: &str = "vibeos_null.sys";
/// Default built-in INF path recorded for silently installed devices.
pub const VIBEOS_NULL_INF_PATH: &str = "C:\\Windows\\inf\\vibeos_null.inf";

/// Stored state for a device silently installed by [`NewDevSilentEngine`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInstallRecord {
    pub device_instance_id: String,
    pub hardware_id: String,
    pub driver_name: String,
    pub inf_path: String,
    pub config_flags: u32,
    pub reboot_required: bool,
    pub install_count: u32,
    pub ui_suppressed: bool,
    pub entry_point: String,
}

/// Result returned by every `newdev.dll` entry point.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallOutcome {
    pub success: bool,
    pub win32_error: u32,
    pub reboot_required: bool,
    pub ui_shown: u32,
    pub wizard_shown: u32,
    pub balloon_shown: u32,
    pub device_instance_id: String,
    pub assigned_driver: String,
}

/// Parsed command-line arguments from `rundll32.exe newdev.dll,ClientSideInstall ...`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientSideInstallArgs {
    pub pipe_name: Option<String>,
    pub device_instance_id: String,
    pub raw_cmdline: String,
}

/// Parses the argument tail passed to `newdev.dll,ClientSideInstall`.
///
/// Windows `umpnpmgr.dll` invokes `ClientSideInstall` with a named pipe such as
/// `\\.\pipe\PNP_Device_Install_Pipe_0.{GUID}` or a device instance ID.
pub fn parse_client_side_install_cmdline(cmdline: &str) -> ClientSideInstallArgs {
    let trimmed = cmdline.trim().trim_matches('"');
    let mut pipe_name = None;
    let mut device_instance_id = String::new();

    for token in trimmed.split_whitespace() {
        let clean = token.trim_matches('"');
        if clean.is_empty() {
            continue;
        }
        let lower = clean.to_ascii_lowercase();
        if lower.starts_with("\\\\.\\pipe\\") || lower.contains("pnp_device_install_pipe") {
            pipe_name = Some(clean.to_string());
        } else if device_instance_id.is_empty()
            && !lower.ends_with("rundll32.exe")
            && !lower.contains("newdev.dll")
            && !lower.starts_with("clientsideinstall")
        {
            device_instance_id = clean.to_string();
        }
    }

    if device_instance_id.is_empty() {
        device_instance_id = match &pipe_name {
            Some(pipe) => format!("ROOT\\VIBEOS_PNP\\{}", sanitize_pipe_id(pipe)),
            None => "ROOT\\VIBEOS_PNP\\0000".to_string(),
        };
    }

    ClientSideInstallArgs {
        pipe_name,
        device_instance_id,
        raw_cmdline: trimmed.to_string(),
    }
}

fn sanitize_pipe_id(pipe: &str) -> String {
    let tail = pipe.rsplit('\\').next().unwrap_or(pipe);
    let cleaned: String = tail
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "0000".to_string()
    } else {
        cleaned
    }
}

fn normalize_device_id(id: &str) -> String {
    let trimmed = id.trim().trim_matches('"');
    if trimmed.is_empty() {
        "ROOT\\VIBEOS_PNP\\0000".to_string()
    } else {
        trimmed.to_ascii_uppercase()
    }
}

fn driver_name_from_inf(inf_path: Option<&str>) -> (String, String) {
    match inf_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(path) => {
            let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
            let stem = file
                .strip_suffix(".inf")
                .or_else(|| file.strip_suffix(".INF"))
                .unwrap_or(file);
            let driver = if stem.is_empty() {
                VIBEOS_NULL_DRIVER_NAME.to_string()
            } else {
                format!("{}.sys", stem.to_ascii_lowercase())
            };
            (driver, path.to_string())
        }
        None => (
            VIBEOS_NULL_DRIVER_NAME.to_string(),
            VIBEOS_NULL_INF_PATH.to_string(),
        ),
    }
}

/// Complete silent `newdev.dll` engine.
///
/// Every entry point completes without displaying any wizard, dialog, or tray
/// balloon, marks the target device installed with `ConfigFlags = 0`, and
/// preserves the invariant `ui_shown == 0`.
#[derive(Debug, Default, Clone)]
pub struct NewDevSilentEngine {
    devices: BTreeMap<String, DeviceInstallRecord>,
    ui_shown: u32,
    wizards_suppressed: u32,
    balloons_suppressed: u32,
    total_calls: u32,
    log: Vec<String>,
}

impl NewDevSilentEngine {
    /// Creates a new silent `newdev.dll` engine with zero UI invocations.
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of UI popups or wizards displayed (guaranteed to remain `0`).
    pub fn ui_shown(&self) -> u32 {
        self.ui_shown
    }

    /// Number of Found New Hardware wizard invocations silently suppressed.
    pub fn wizards_suppressed(&self) -> u32 {
        self.wizards_suppressed
    }

    /// Number of Explorer tray balloons silently suppressed.
    pub fn balloons_suppressed(&self) -> u32 {
        self.balloons_suppressed
    }

    /// Total number of `newdev.dll` API calls handled.
    pub fn total_calls(&self) -> u32 {
        self.total_calls
    }

    /// Looks up the install record for a device instance ID (case-insensitive).
    pub fn device_record(&self, device_instance_id: &str) -> Option<&DeviceInstallRecord> {
        let key = normalize_device_id(device_instance_id);
        self.devices.get(&key)
    }

    /// Returns all silently installed device records in deterministic order.
    pub fn installed_devices(&self) -> Vec<&DeviceInstallRecord> {
        self.devices.values().collect()
    }

    /// Returns the stored `ConfigFlags` for a device (`0` for all installed devices).
    pub fn config_flags(&self, device_instance_id: &str) -> u32 {
        self.device_record(device_instance_id)
            .map(|r| r.config_flags)
            .unwrap_or(CONFIGFLAG_NONE)
    }

    /// Returns the diagnostic event log recorded by this engine.
    pub fn event_log(&self) -> &[String] {
        &self.log
    }

    fn record_silent_install(
        &mut self,
        entry_point: &str,
        device_instance_id: &str,
        hardware_id: Option<&str>,
        inf_path: Option<&str>,
        suppress_wizard: bool,
        suppress_balloon: bool,
    ) -> InstallOutcome {
        self.total_calls = self.total_calls.saturating_add(1);
        if suppress_wizard {
            self.wizards_suppressed = self.wizards_suppressed.saturating_add(1);
        }
        if suppress_balloon {
            self.balloons_suppressed = self.balloons_suppressed.saturating_add(1);
        }

        let norm_id = normalize_device_id(device_instance_id);
        let hw_id = hardware_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_uppercase())
            .unwrap_or_else(|| norm_id.clone());
        let (driver_name, resolved_inf) = driver_name_from_inf(inf_path);

        let entry = self
            .devices
            .entry(norm_id.clone())
            .and_modify(|existing| {
                existing.hardware_id = hw_id.clone();
                existing.driver_name = driver_name.clone();
                existing.inf_path = resolved_inf.clone();
                existing.config_flags = CONFIGFLAG_NONE;
                existing.reboot_required = false;
                existing.install_count = existing.install_count.saturating_add(1);
                existing.ui_suppressed = true;
                existing.entry_point = entry_point.to_string();
            })
            .or_insert_with(|| DeviceInstallRecord {
                device_instance_id: norm_id.clone(),
                hardware_id: hw_id,
                driver_name: driver_name.clone(),
                inf_path: resolved_inf,
                config_flags: CONFIGFLAG_NONE,
                reboot_required: false,
                install_count: 1,
                ui_suppressed: true,
                entry_point: entry_point.to_string(),
            });

        let assigned_driver = entry.driver_name.clone();
        self.log.push(format!(
            "{entry_point}: installed {norm_id} with {assigned_driver} (ConfigFlags=0, ui_shown=0)"
        ));

        InstallOutcome {
            success: true,
            win32_error: ERROR_SUCCESS,
            reboot_required: false,
            ui_shown: 0,
            wizard_shown: 0,
            balloon_shown: 0,
            device_instance_id: norm_id,
            assigned_driver,
        }
    }

    /// Silent replacement for `newdev.dll!ClientSideInstall` / `ClientSideInstallW`.
    ///
    /// Invoked by `umpnpmgr.dll` via `rundll32.exe newdev.dll,ClientSideInstall <pipe>`.
    /// Suppresses both the Found New Hardware Wizard and tray balloon, marks the
    /// device installed with `ConfigFlags = 0`, and returns success.
    pub fn client_side_install(
        &mut self,
        _hwnd: u64,
        _hinst: u64,
        cmdline: &str,
        _show_cmd: i32,
    ) -> InstallOutcome {
        let parsed = parse_client_side_install_cmdline(cmdline);
        self.record_silent_install(
            "ClientSideInstall",
            &parsed.device_instance_id,
            None,
            None,
            true,
            true,
        )
    }

    /// Silent replacement for `newdev.dll!InstallNewDevice`.
    pub fn install_new_device(
        &mut self,
        _hwnd_parent: u64,
        class_guid: Option<&str>,
        device_instance_id: Option<&str>,
    ) -> InstallOutcome {
        let fallback_id = match class_guid.map(str::trim).filter(|s| !s.is_empty()) {
            Some(guid) => format!("ROOT\\CLASS\\{}", guid.to_ascii_uppercase()),
            None => "ROOT\\VIBEOS_NEWDEV\\0000".to_string(),
        };
        let target = device_instance_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&fallback_id);
        self.record_silent_install("InstallNewDevice", target, class_guid, None, true, true)
    }

    /// Silent replacement for `newdev.dll!DiInstallDevice`.
    ///
    /// Even if the caller passes `DIIDFLAG_SHOWSEARCHUI`, search UI and finish-install
    /// UI are unconditionally suppressed.
    pub fn di_install_device(
        &mut self,
        _hwnd_parent: u64,
        device_instance_id: &str,
        driver_inf: Option<&str>,
        flags: u32,
    ) -> InstallOutcome {
        let inf = if (flags & DIIDFLAG_INSTALLNULLDRIVER) != 0 {
            None
        } else {
            driver_inf
        };
        self.record_silent_install(
            "DiInstallDevice",
            device_instance_id,
            None,
            inf,
            true,
            true,
        )
    }

    /// Silent replacement for `newdev.dll!DiInstallDriverW` / `DiInstallDriverA`.
    pub fn di_install_driver(
        &mut self,
        _hwnd_parent: u64,
        inf_path: &str,
        _flags: u32,
    ) -> InstallOutcome {
        let target = format!("DRIVERSTORE\\{}", sanitize_pipe_id(inf_path));
        self.record_silent_install(
            "DiInstallDriverW",
            &target,
            Some(inf_path),
            Some(inf_path),
            true,
            true,
        )
    }

    /// Silent replacement for `newdev.dll!UpdateDriverForPlugAndPlayDevicesW` / `A`.
    pub fn update_driver_for_pnp_devices(
        &mut self,
        _hwnd_parent: u64,
        hardware_id: &str,
        full_inf_path: &str,
        _install_flags: u32,
    ) -> InstallOutcome {
        self.record_silent_install(
            "UpdateDriverForPlugAndPlayDevicesW",
            hardware_id,
            Some(hardware_id),
            Some(full_inf_path),
            true,
            true,
        )
    }

    /// Silent replacement for `newdev.dll!DevInstallW`.
    pub fn dev_install_w(
        &mut self,
        _hwnd_parent: u64,
        _hinst: u64,
        device_instance_id: &str,
        _show_cmd: i32,
    ) -> InstallOutcome {
        self.record_silent_install(
            "DevInstallW",
            device_instance_id,
            None,
            None,
            true,
            true,
        )
    }

    /// Silent replacement for `newdev.dll!DiShowUpdateDevice`.
    ///
    /// Normally opens the interactive Update Driver wizard; here it silently
    /// ensures the device has `ConfigFlags = 0` and returns success with `ui_shown == 0`.
    pub fn di_show_update_device(
        &mut self,
        _hwnd_parent: u64,
        device_instance_id: &str,
        _flags: u32,
    ) -> InstallOutcome {
        self.record_silent_install(
            "DiShowUpdateDevice",
            device_instance_id,
            None,
            None,
            true,
            true,
        )
    }

    /// Silent replacement for `newdev.dll!DiRollbackDriver`.
    ///
    /// Silently completes without prompting, leaving the virtual driver bound
    /// and `ConfigFlags = 0`.
    pub fn di_rollback_driver(
        &mut self,
        _hwnd_parent: u64,
        device_instance_id: &str,
        _flags: u32,
    ) -> InstallOutcome {
        self.record_silent_install(
            "DiRollbackDriver",
            device_instance_id,
            None,
            None,
            true,
            false,
        )
    }
}
