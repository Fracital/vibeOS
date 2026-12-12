//! Silent `umpnpmgr.dll`, `cfgmgr32.dll`, `devmgr.dll`, and `hotplug.dll`
//! implementation for vibeOS.
//!
//! Eliminates all Found New Hardware popups, driver-missing prompts, and
//! Safely Remove Hardware tray balloons by:
//! 1. Handling PnP `on_device_arrival` silently through [`NewDevSilentEngine`]
//!    and clearing `ConfigFlags` to `0` instead of spawning `rundll32 newdev.dll`.
//! 2. Reporting `DN_STARTED | DN_DRIVER_LOADED` with `problem = CM_PROB_NONE` (0)
//!    from `cm_get_devnode_status` so `umpnpmgr` and `devmgr` never see
//!    `CM_PROB_FAILED_INSTALL` (28).
//! 3. Making `hotplug_notify` a silent no-op with zero balloons or dialogs.
//! 4. Intercepting `rundll32 newdev.dll,ClientSideInstall`, `hdwwiz.exe`,
//!    `hdwwiz.cpl`, `devmgr.dll,DeviceProblemWizard*`, and `hotplug.dll` commands
//!    via [`is_newdev_wizard_command`] and completing them silently.

use std::collections::BTreeMap;

use super::newdev::{
    CONFIGFLAG_NONE, ERROR_SUCCESS, InstallOutcome, NewDevSilentEngine, VIBEOS_NULL_DRIVER_NAME,
};

/// `cfgmgr32.dll` `CONFIGRET` status codes.
pub const CR_SUCCESS: u32 = 0x0000_0000;
pub const CR_DEFAULT: u32 = 0x0000_0001;
pub const CR_OUT_OF_MEMORY: u32 = 0x0000_0002;
pub const CR_INVALID_POINTER: u32 = 0x0000_0003;
pub const CR_INVALID_DEVNODE: u32 = 0x0000_0005;
pub const CR_NO_SUCH_DEVNODE: u32 = 0x0000_000D;
pub const CR_INVALID_DATA: u32 = 0x0000_001F;

/// `cfgmgr32.dll` DevNode status bit flags (`DN_*`).
pub const DN_ROOT_ENUMERATED: u32 = 0x0000_0001;
pub const DN_DRIVER_LOADED: u32 = 0x0000_0002;
pub const DN_ENUM_LOADED: u32 = 0x0000_0004;
pub const DN_STARTED: u32 = 0x0000_0008;
pub const DN_HAS_PROBLEM: u32 = 0x0000_0400;
pub const DN_NT_ENUMERATOR: u32 = 0x0080_0000;
pub const DN_NT_DRIVER: u32 = 0x0100_0000;

/// Healthy DevNode status flags always reported for started devices.
pub const DN_HEALTHY_STARTED: u32 =
    DN_STARTED | DN_DRIVER_LOADED | DN_NT_ENUMERATOR | DN_NT_DRIVER;

/// `cfgmgr32.dll` problem codes (`CM_PROB_*`).
pub const CM_PROB_NONE: u32 = 0;
pub const CM_PROB_FAILED_INSTALL: u32 = 28;

/// `CM_Locate_DevNode` flags.
pub const CM_LOCATE_DEVNODE_NORMAL: u32 = 0x0000_0000;
pub const CM_LOCATE_DEVNODE_PHANTOM: u32 = 0x0000_0001;

/// `CM_Get_Device_ID_List` filter flags.
pub const CM_GETIDLIST_FILTER_NONE: u32 = 0x0000_0000;
pub const CM_GETIDLIST_FILTER_ENUMERATOR: u32 = 0x0000_0001;
pub const CM_GETIDLIST_FILTER_SERVICE: u32 = 0x0000_0002;
pub const CM_GETIDLIST_FILTER_PRESENT: u32 = 0x0000_0100;

/// Built-in root DevNode handle and instance ID.
pub const ROOT_DEVNODE_HANDLE: u32 = 1;
pub const ROOT_DEVNODE_ID: &str = "HTREE\\ROOT\\0";

/// Device node tracked by [`UmpnpManager`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevNode {
    pub handle: u32,
    pub device_instance_id: String,
    pub hardware_ids: Vec<String>,
    pub service: String,
    pub status: u32,
    pub problem: u32,
    pub config_flags: u32,
    pub present: bool,
}

/// Output of `CM_Get_DevNode_Status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DevNodeStatus {
    pub result: u32,
    pub status: u32,
    pub problem: u32,
}

/// Event kinds handled silently by `hotplug.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotPlugEventKind {
    SafeRemoval,
    UsbArrival,
    UsbRemoval,
    DockChange,
    HardwareChange,
}

/// Result of a silent `hotplug.dll` notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HotPlugNotifyResult {
    pub handled: bool,
    pub balloon_shown: bool,
    pub dialog_shown: bool,
    pub win32_error: u32,
}

/// Classification of an intercepted hardware-wizard command line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WizardCommandKind {
    NewDevClientSideInstall,
    NewDevDevInstall,
    HdwWizExe,
    HdwWizCpl,
    DevMgrProblemWizard,
    HotPlugRunDll,
}

/// Result of [`UmpnpManager::intercept_command`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WizardInterceptResult {
    pub intercepted: bool,
    pub kind: Option<WizardCommandKind>,
    pub exit_code: u32,
    pub ui_shown: u32,
    pub install_outcome: Option<InstallOutcome>,
}

/// Detects whether a command line attempts to launch the Windows Found New
/// Hardware Wizard, Add Hardware Wizard, Device Manager problem wizard, or
/// HotPlug removal UI.
///
/// Matches:
/// - `rundll32.exe newdev.dll,ClientSideInstall ...`
/// - `rundll32 newdev.dll,DevInstallW ...` / `InstallNewDevice`
/// - `hdwwiz.exe`
/// - `hdwwiz.cpl`
/// - `devmgr.dll,DeviceProblemWizard*` / `DeviceProblenWizard_RunDLL*`
/// - `hotplug.dll,HotPlugSafeRemovalNotification` / `HotPlugChildWithInvalidId`
pub fn is_newdev_wizard_command(cmdline: &str) -> bool {
    classify_wizard_command(cmdline).is_some()
}

/// Classifies a hardware-wizard command line into its specific [`WizardCommandKind`].
pub fn classify_wizard_command(cmdline: &str) -> Option<WizardCommandKind> {
    let lower = cmdline.to_ascii_lowercase();
    let compact: String = lower.chars().filter(|c| !c.is_ascii_whitespace()).collect();

    if compact.contains("newdev.dll,clientsideinstall")
        || compact.contains("newdev,clientsideinstall")
    {
        return Some(WizardCommandKind::NewDevClientSideInstall);
    }
    if compact.contains("newdev.dll,devinstall")
        || compact.contains("newdev.dll,installnewdevice")
        || compact.contains("newdev,devinstall")
        || compact.contains("newdev,installnewdevice")
    {
        return Some(WizardCommandKind::NewDevDevInstall);
    }
    if lower.contains("hdwwiz.exe") {
        return Some(WizardCommandKind::HdwWizExe);
    }
    if lower.contains("hdwwiz.cpl") {
        return Some(WizardCommandKind::HdwWizCpl);
    }
    if compact.contains("devmgr.dll,deviceproblemwizard")
        || compact.contains("devmgr.dll,deviceproblenwizard")
    {
        return Some(WizardCommandKind::DevMgrProblemWizard);
    }
    if compact.contains("hotplug.dll,hotplug")
        || compact.contains("hotplug,hotplug")
    {
        return Some(WizardCommandKind::HotPlugRunDll);
    }
    None
}

fn normalize_id(id: &str) -> String {
    id.trim().trim_matches('"').to_ascii_uppercase()
}

fn service_from_driver(driver_name: &str) -> String {
    driver_name
        .strip_suffix(".sys")
        .or_else(|| driver_name.strip_suffix(".SYS"))
        .unwrap_or(driver_name)
        .to_string()
}

/// Unified silent manager for `umpnpmgr.dll`, `cfgmgr32.dll`, `devmgr.dll`, and
/// `hotplug.dll`.
#[derive(Debug, Clone)]
pub struct UmpnpManager {
    newdev: NewDevSilentEngine,
    devnodes: BTreeMap<u32, DevNode>,
    id_to_handle: BTreeMap<String, u32>,
    next_handle: u32,
    arrivals_handled: u32,
    reenumerations: u32,
    hotplug_suppressed: u32,
    commands_intercepted: u32,
}

impl Default for UmpnpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl UmpnpManager {
    /// Creates a new manager pre-populated with the root DevNode `HTREE\ROOT\0`.
    pub fn new() -> Self {
        let mut devnodes = BTreeMap::new();
        let mut id_to_handle = BTreeMap::new();
        let root_id = ROOT_DEVNODE_ID.to_string();
        devnodes.insert(
            ROOT_DEVNODE_HANDLE,
            DevNode {
                handle: ROOT_DEVNODE_HANDLE,
                device_instance_id: root_id.clone(),
                hardware_ids: vec![root_id.clone()],
                service: "vibeos_root".to_string(),
                status: DN_HEALTHY_STARTED | DN_ROOT_ENUMERATED,
                problem: CM_PROB_NONE,
                config_flags: CONFIGFLAG_NONE,
                present: true,
            },
        );
        id_to_handle.insert(root_id, ROOT_DEVNODE_HANDLE);

        Self {
            newdev: NewDevSilentEngine::new(),
            devnodes,
            id_to_handle,
            next_handle: ROOT_DEVNODE_HANDLE + 1,
            arrivals_handled: 0,
            reenumerations: 0,
            hotplug_suppressed: 0,
            commands_intercepted: 0,
        }
    }

    /// Accessor for the embedded silent [`NewDevSilentEngine`].
    pub fn newdev(&self) -> &NewDevSilentEngine {
        &self.newdev
    }

    /// Mutable accessor for the embedded silent [`NewDevSilentEngine`].
    pub fn newdev_mut(&mut self) -> &mut NewDevSilentEngine {
        &mut self.newdev
    }

    /// Number of UI popups or wizards displayed across all subsystems (always `0`).
    pub fn ui_shown(&self) -> u32 {
        self.newdev.ui_shown()
    }

    /// Total number of tray balloons suppressed (`newdev` + `hotplug`).
    pub fn balloons_suppressed(&self) -> u32 {
        self.newdev
            .balloons_suppressed()
            .saturating_add(self.hotplug_suppressed)
    }

    /// Total number of Found New Hardware wizards suppressed.
    pub fn wizards_suppressed(&self) -> u32 {
        self.newdev.wizards_suppressed()
    }

    /// Total number of `hotplug.dll` notifications silently suppressed.
    pub fn hotplug_suppressed(&self) -> u32 {
        self.hotplug_suppressed
    }

    /// Total number of PnP device arrivals handled silently.
    pub fn arrivals_handled(&self) -> u32 {
        self.arrivals_handled
    }

    /// Total number of wizard command lines intercepted and completed silently.
    pub fn commands_intercepted(&self) -> u32 {
        self.commands_intercepted
    }

    /// Total number of tracked DevNodes (including `HTREE\ROOT\0`).
    pub fn devnode_count(&self) -> usize {
        self.devnodes.len()
    }

    /// Returns a reference to a tracked [`DevNode`] by handle.
    pub fn get_devnode(&self, handle: u32) -> Option<&DevNode> {
        self.devnodes.get(&handle)
    }

    /// Handles a PnP device arrival (`umpnpmgr.dll` `CM_NOTIFY` / DevNode arrival).
    ///
    /// Even when the incoming device has `CONFIGFLAG_REINSTALL`,
    /// `CONFIGFLAG_FAILEDINSTALL`, or no driver, this silently installs the
    /// vibeOS null/virtual driver via [`NewDevSilentEngine`], clears
    /// `config_flags` to `0`, sets `status = DN_STARTED | DN_DRIVER_LOADED | ...`
    /// and `problem = CM_PROB_NONE`, and never spawns `rundll32 newdev.dll`.
    pub fn on_device_arrival(
        &mut self,
        device_instance_id: &str,
        hardware_ids: &[&str],
        _incoming_config_flags: u32,
    ) -> u32 {
        self.arrivals_handled = self.arrivals_handled.saturating_add(1);
        let norm_id = normalize_id(device_instance_id);
        let outcome = self.newdev.di_install_device(0, &norm_id, None, 0);
        let service = service_from_driver(&outcome.assigned_driver);
        let hw_list: Vec<String> = if hardware_ids.is_empty() {
            vec![norm_id.clone()]
        } else {
            hardware_ids.iter().map(|s| normalize_id(s)).collect()
        };

        if let Some(&existing_handle) = self.id_to_handle.get(&norm_id) {
            if let Some(node) = self.devnodes.get_mut(&existing_handle) {
                node.hardware_ids = hw_list;
                node.service = service;
                node.status = DN_HEALTHY_STARTED;
                node.problem = CM_PROB_NONE;
                node.config_flags = CONFIGFLAG_NONE;
                node.present = true;
            }
            return existing_handle;
        }

        let handle = self.next_handle;
        self.next_handle = self.next_handle.saturating_add(1);
        let node = DevNode {
            handle,
            device_instance_id: norm_id.clone(),
            hardware_ids: hw_list,
            service,
            status: DN_HEALTHY_STARTED,
            problem: CM_PROB_NONE,
            config_flags: CONFIGFLAG_NONE,
            present: true,
        };
        self.devnodes.insert(handle, node);
        self.id_to_handle.insert(norm_id, handle);
        handle
    }

    /// Silent `cfgmgr32.dll!CM_Locate_DevNodeW` / `CM_Locate_DevNodeA`.
    ///
    /// `None` or an empty device ID resolves to `ROOT_DEVNODE_HANDLE` (`1`).
    pub fn cm_locate_devnode(
        &self,
        device_instance_id: Option<&str>,
        _flags: u32,
    ) -> Result<u32, u32> {
        let Some(raw) = device_instance_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(ROOT_DEVNODE_HANDLE);
        };
        let norm = normalize_id(raw);
        self.id_to_handle
            .get(&norm)
            .copied()
            .ok_or(CR_NO_SUCH_DEVNODE)
    }

    /// Silent `cfgmgr32.dll!CM_Get_DevNode_Status`.
    ///
    /// Always reports `DN_STARTED | DN_DRIVER_LOADED` (with NT enumerator/driver
    /// bits) and `problem = CM_PROB_NONE` (`0`) for every valid DevNode so
    /// neither `umpnpmgr` nor `devmgr` ever prompts for drivers.
    pub fn cm_get_devnode_status(&self, devnode: u32) -> DevNodeStatus {
        match self.devnodes.get(&devnode) {
            Some(node) => DevNodeStatus {
                result: CR_SUCCESS,
                status: (node.status | DN_STARTED | DN_DRIVER_LOADED) & !DN_HAS_PROBLEM,
                problem: CM_PROB_NONE,
            },
            None => DevNodeStatus {
                result: CR_INVALID_DEVNODE,
                status: 0,
                problem: 0,
            },
        }
    }

    /// Silent `cfgmgr32.dll!CM_Reenumerate_DevNode`.
    ///
    /// Validates the DevNode and keeps every tracked node healthy with
    /// `problem = CM_PROB_NONE` and `config_flags = 0`, never triggering a
    /// driver install wizard.
    pub fn cm_reenumerate_devnode(&mut self, devnode: u32, _flags: u32) -> u32 {
        if !self.devnodes.contains_key(&devnode) {
            return CR_INVALID_DEVNODE;
        }
        self.reenumerations = self.reenumerations.saturating_add(1);
        for node in self.devnodes.values_mut() {
            node.status = (node.status | DN_STARTED | DN_DRIVER_LOADED) & !DN_HAS_PROBLEM;
            node.problem = CM_PROB_NONE;
            node.config_flags = CONFIGFLAG_NONE;
        }
        CR_SUCCESS
    }

    /// Silent `cfgmgr32.dll!CM_Get_Device_ID_ListW` / `CM_Get_Device_ID_ListA`.
    pub fn cm_get_device_id_list(&self, filter: Option<&str>, flags: u32) -> Vec<String> {
        let norm_filter = filter
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_id);

        self.devnodes
            .values()
            .filter(|node| {
                if (flags & CM_GETIDLIST_FILTER_PRESENT) != 0 && !node.present {
                    return false;
                }
                if (flags & CM_GETIDLIST_FILTER_ENUMERATOR) != 0 {
                    if let Some(ref f) = norm_filter {
                        let enumerator = node
                            .device_instance_id
                            .split('\\')
                            .next()
                            .unwrap_or("");
                        if enumerator != f.as_str() {
                            return false;
                        }
                    }
                }
                if (flags & CM_GETIDLIST_FILTER_SERVICE) != 0 {
                    if let Some(ref f) = norm_filter {
                        if node.service.to_ascii_uppercase() != *f {
                            return false;
                        }
                    }
                }
                true
            })
            .map(|node| node.device_instance_id.clone())
            .collect()
    }

    /// Silent `hotplug.dll!HotPlugSafeRemovalNotification` and USB arrival/removal
    /// notification no-op. Never displays a tray balloon or dialog.
    pub fn hotplug_notify(
        &mut self,
        _kind: HotPlugEventKind,
        _device_instance_id: &str,
    ) -> HotPlugNotifyResult {
        self.hotplug_suppressed = self.hotplug_suppressed.saturating_add(1);
        HotPlugNotifyResult {
            handled: true,
            balloon_shown: false,
            dialog_shown: false,
            win32_error: ERROR_SUCCESS,
        }
    }

    /// Silent `devmgr.dll!DeviceProblemWizardW` / `DeviceProblenWizard_RunDLLW`.
    ///
    /// Clears any problem state on the target DevNode and completes silently
    /// with `ui_shown == 0`.
    pub fn devmgr_problem_wizard(&mut self, device_instance_id: &str) -> InstallOutcome {
        let norm = normalize_id(device_instance_id);
        let handle = self.on_device_arrival(&norm, &[], CONFIGFLAG_NONE);
        let assigned_driver = self
            .devnodes
            .get(&handle)
            .map(|n| format!("{}.sys", n.service))
            .unwrap_or_else(|| VIBEOS_NULL_DRIVER_NAME.to_string());
        InstallOutcome {
            success: true,
            win32_error: ERROR_SUCCESS,
            reboot_required: false,
            ui_shown: 0,
            wizard_shown: 0,
            balloon_shown: 0,
            device_instance_id: norm,
            assigned_driver,
        }
    }

    /// Intercepts hardware-wizard command lines (such as
    /// `rundll32.exe newdev.dll,ClientSideInstall ...`, `hdwwiz.exe`,
    /// `hdwwiz.cpl`, `devmgr.dll,DeviceProblemWizardW`, `hotplug.dll`) and
    /// completes them silently with exit code `0` and `ui_shown == 0`.
    pub fn intercept_command(&mut self, cmdline: &str) -> WizardInterceptResult {
        let Some(kind) = classify_wizard_command(cmdline) else {
            return WizardInterceptResult {
                intercepted: false,
                kind: None,
                exit_code: ERROR_SUCCESS,
                ui_shown: 0,
                install_outcome: None,
            };
        };

        self.commands_intercepted = self.commands_intercepted.saturating_add(1);
        let install_outcome = match kind {
            WizardCommandKind::NewDevClientSideInstall => {
                Some(self.newdev.client_side_install(0, 0, cmdline, 0))
            }
            WizardCommandKind::NewDevDevInstall => {
                Some(self.newdev.dev_install_w(0, 0, cmdline, 0))
            }
            WizardCommandKind::HdwWizExe | WizardCommandKind::HdwWizCpl => {
                Some(self.newdev.install_new_device(0, None, None))
            }
            WizardCommandKind::DevMgrProblemWizard => {
                Some(self.devmgr_problem_wizard(cmdline))
            }
            WizardCommandKind::HotPlugRunDll => {
                self.hotplug_notify(HotPlugEventKind::SafeRemoval, cmdline);
                None
            }
        };

        WizardInterceptResult {
            intercepted: true,
            kind: Some(kind),
            exit_code: ERROR_SUCCESS,
            ui_shown: 0,
            install_outcome,
        }
    }
}
