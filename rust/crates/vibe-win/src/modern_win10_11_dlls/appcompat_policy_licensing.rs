use std::collections::{BTreeMap, BTreeSet};

use super::winrt_appcore_storage::{E_FILENOTFOUND, E_INVALIDARG, HResult};

// Standard Win32 / Licensing error codes.
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const SL_E_VALUE_NOT_FOUND: u32 = 0xC004_F012;

// -----------------------------------------------------------------------------
// apphelp.dll: AppHelpShimEngine
// -----------------------------------------------------------------------------

pub const HID_DOS_PATHS: u32 = 0x0000_0001;
pub const SDB_DATABASE_MAIN_SHIM: u32 = 0x8003_0000;
pub const SDB_DATABASE_MAIN_DRIVERS: u32 = 0x8003_0001;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DpiAwarenessShim {
    Unmodified,
    HighDpiAware,
    DpiUnaware,
    GdiDpiScaling,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VersionLie {
    pub major: u32,
    pub minor: u32,
    pub build: u32,
    pub sp_major: u16,
    pub sp_minor: u16,
    pub os_name: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SdbDatabaseHandle {
    pub handle_id: u32,
    pub flags: u32,
    pub path: String,
    pub entry_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellObjectCheckResult {
    pub clsid: String,
    pub allowed: bool,
    pub flags_out: u64,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedShimPlan {
    pub exe_name: String,
    pub layers: Vec<String>,
    pub version_lie: Option<VersionLie>,
    pub dpi_awareness: DpiAwarenessShim,
    pub run_as_admin: bool,
    pub applied_shims: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct AppHelpShimEngine {
    open_databases: BTreeMap<u32, SdbDatabaseHandle>,
    next_db_handle: u32,
    blocked_shell_clsids: BTreeMap<String, String>,
    exe_sdb_layers: BTreeMap<String, Vec<String>>,
    registry_exe_layers: BTreeMap<String, String>,
}

impl Default for AppHelpShimEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AppHelpShimEngine {
    pub fn new() -> Self {
        let mut engine = Self {
            open_databases: BTreeMap::new(),
            next_db_handle: 0x4000_0001,
            blocked_shell_clsids: BTreeMap::new(),
            exe_sdb_layers: BTreeMap::new(),
            registry_exe_layers: BTreeMap::new(),
        };
        // Known incompatible legacy shell extension CLSIDs blocked by Windows sysmain.sdb.
        engine.blocked_shell_clsids.insert(
            "{00000000-DEAD-BEEF-0000-000000000001}".to_string(),
            "Blocked legacy shell extension (known explorer crash)".to_string(),
        );
        engine.blocked_shell_clsids.insert(
            "{DEADBEEF-1995-2000-0000-000000000099}".to_string(),
            "Blocked incompatible shell namespace handler".to_string(),
        );
        // Seed representative SDB entries.
        engine.exe_sdb_layers.insert(
            "legacy_xp_app.exe".to_string(),
            vec!["WINXPSP3".to_string(), "HIGHDPIAWARE".to_string()],
        );
        engine.exe_sdb_layers.insert(
            "old_installer.exe".to_string(),
            vec!["WIN7RTM".to_string(), "RUNASADMIN".to_string()],
        );
        engine
    }

    /// Implements `apphelp.dll!SdbInitDatabase`.
    pub fn sdb_init_database(
        &mut self,
        flags: u32,
        db_path: Option<&str>,
    ) -> Result<SdbDatabaseHandle, u32> {
        let resolved_path = match db_path {
            Some(p) if !p.trim().is_empty() => p.trim().to_string(),
            _ => {
                if flags == SDB_DATABASE_MAIN_DRIVERS {
                    "C:\\Windows\\AppPatch\\drvmain.sdb".to_string()
                } else {
                    "C:\\Windows\\AppPatch\\sysmain.sdb".to_string()
                }
            }
        };
        let handle_id = self.next_db_handle;
        self.next_db_handle += 1;
        let db = SdbDatabaseHandle {
            handle_id,
            flags,
            path: resolved_path,
            entry_count: self.exe_sdb_layers.len() + self.blocked_shell_clsids.len(),
        };
        self.open_databases.insert(handle_id, db.clone());
        Ok(db)
    }

    /// Implements `apphelp.dll!SdbReleaseDatabase`.
    pub fn sdb_release_database(&mut self, handle_id: u32) -> Result<(), u32> {
        self.open_databases
            .remove(&handle_id)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    pub fn open_database_count(&self) -> usize {
        self.open_databases.len()
    }

    /// Implements `apphelp.dll!ApphelpCheckShellObject`.
    /// Returns `Ok(result)` where `result.allowed == true` means the shell object may load.
    pub fn apphelp_check_shell_object(
        &self,
        clsid: &str,
        flags_in: u64,
    ) -> Result<ShellObjectCheckResult, u32> {
        let normalized = clsid.trim().to_ascii_uppercase();
        if !normalized.starts_with('{') || !normalized.ends_with('}') || normalized.len() != 38 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        if let Some(reason) = self.blocked_shell_clsids.get(&normalized) {
            return Ok(ShellObjectCheckResult {
                clsid: normalized,
                allowed: false,
                flags_out: flags_in | 0x1,
                reason: reason.clone(),
            });
        }
        Ok(ShellObjectCheckResult {
            clsid: normalized,
            allowed: true,
            flags_out: flags_in,
            reason: "Allowed".to_string(),
        })
    }

    pub fn block_shell_object(&mut self, clsid: &str, reason: &str) {
        self.blocked_shell_clsids
            .insert(clsid.trim().to_ascii_uppercase(), reason.to_string());
    }

    pub fn set_registry_compat_layers(&mut self, exe_path: &str, layers: &str) {
        let key = exe_basename(exe_path).to_ascii_lowercase();
        self.registry_exe_layers.insert(key, layers.to_string());
    }

    pub fn register_sdb_exe_layers(&mut self, exe_name: &str, layers: &[&str]) {
        let key = exe_basename(exe_name).to_ascii_lowercase();
        self.exe_sdb_layers
            .insert(key, layers.iter().map(|s| s.to_ascii_uppercase()).collect());
    }

    /// Resolves compatibility shim layers from SDB, registry `AppCompatFlags\Layers`,
    /// and `__COMPAT_LAYER` environment variable.
    pub fn resolve_shim_layers(
        &self,
        exe_path: &str,
        env_compat_layer: Option<&str>,
    ) -> ResolvedShimPlan {
        let basename = exe_basename(exe_path);
        let key = basename.to_ascii_lowercase();

        let mut layer_set: BTreeSet<String> = BTreeSet::new();

        if let Some(sdb_layers) = self.exe_sdb_layers.get(&key) {
            for l in sdb_layers {
                layer_set.insert(l.to_ascii_uppercase());
            }
        }
        if let Some(reg_str) = self.registry_exe_layers.get(&key) {
            for tok in reg_str.split_whitespace() {
                let clean = tok.trim_start_matches('~').to_ascii_uppercase();
                if !clean.is_empty() {
                    layer_set.insert(clean);
                }
            }
        }
        if let Some(env_str) = env_compat_layer {
            for tok in env_str.split_whitespace() {
                let clean = tok.trim_start_matches('~').to_ascii_uppercase();
                if !clean.is_empty() {
                    layer_set.insert(clean);
                }
            }
        }

        let layers: Vec<String> = layer_set.into_iter().collect();
        let mut version_lie: Option<VersionLie> = None;
        let mut dpi_awareness = DpiAwarenessShim::Unmodified;
        let mut run_as_admin = false;
        let mut applied_shims = Vec::new();

        for layer in &layers {
            match layer.as_str() {
                "WINXPSP3" => {
                    version_lie = Some(VersionLie {
                        major: 5,
                        minor: 1,
                        build: 2600,
                        sp_major: 3,
                        sp_minor: 0,
                        os_name: "Windows XP SP3",
                    });
                    applied_shims.push("WinXPSP3VersionLie".to_string());
                    applied_shims.push("CorrectFilePaths".to_string());
                }
                "WINVISTASP2" => {
                    version_lie = Some(VersionLie {
                        major: 6,
                        minor: 0,
                        build: 6002,
                        sp_major: 2,
                        sp_minor: 0,
                        os_name: "Windows Vista SP2",
                    });
                    applied_shims.push("WinVistaSP2VersionLie".to_string());
                }
                "WIN7RTM" => {
                    version_lie = Some(VersionLie {
                        major: 6,
                        minor: 1,
                        build: 7600,
                        sp_major: 0,
                        sp_minor: 0,
                        os_name: "Windows 7 RTM",
                    });
                    applied_shims.push("Win7RTMVersionLie".to_string());
                }
                "WIN8RTM" => {
                    version_lie = Some(VersionLie {
                        major: 6,
                        minor: 2,
                        build: 9200,
                        sp_major: 0,
                        sp_minor: 0,
                        os_name: "Windows 8 RTM",
                    });
                    applied_shims.push("Win8RTMVersionLie".to_string());
                }
                "HIGHDPIAWARE" => {
                    dpi_awareness = DpiAwarenessShim::HighDpiAware;
                    applied_shims.push("HighDpiAware".to_string());
                }
                "DPIUNAWARE" => {
                    dpi_awareness = DpiAwarenessShim::DpiUnaware;
                    applied_shims.push("DpiUnaware".to_string());
                }
                "GDIDPISCALING" => {
                    dpi_awareness = DpiAwarenessShim::GdiDpiScaling;
                    applied_shims.push("GdiDPIScaling".to_string());
                }
                "RUNASADMIN" => {
                    run_as_admin = true;
                    applied_shims.push("ElevateCreateProcess".to_string());
                }
                "256COLOR" => {
                    applied_shims.push("Force8BitColor".to_string());
                }
                "640X480" => {
                    applied_shims.push("Force640x480".to_string());
                }
                other => {
                    applied_shims.push(format!("CustomLayer:{}", other));
                }
            }
        }

        ResolvedShimPlan {
            exe_name: basename.to_string(),
            layers,
            version_lie,
            dpi_awareness,
            run_as_admin,
            applied_shims,
        }
    }
}

fn exe_basename(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

// -----------------------------------------------------------------------------
// profapi.dll + devobj.dll + winsta.dll + umpdc.dll + slc.dll/sppc.dll + policymanager.dll
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BasicProfileFolder {
    AppDataLocal = 0,
    AppDataRoaming = 1,
    AppDataLocalLow = 2,
    ProgramData = 3,
    UserProfile = 4,
    Public = 5,
    Desktop = 6,
    Documents = 7,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevObjDeviceInfo {
    pub dev_inst: u32,
    pub class_guid: String,
    pub instance_id: String,
    pub friendly_name: String,
    pub hardware_id: String,
    pub driver_desc: String,
    pub present: bool,
}

#[derive(Debug, Clone)]
struct DevObjListHandle {
    class_filter: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinStationInfoClass {
    WinStationInformation = 8,
    WinStationClient = 1,
    WinStationConfiguration = 6,
    WinStationIsSessionRemoteable = 30,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinStationState {
    Active = 0,
    Connected = 1,
    Disconnected = 4,
    Idle = 5,
    Listen = 6,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinStationRecord {
    pub session_id: u32,
    pub station_name: String,
    pub domain: String,
    pub user_name: String,
    pub state: WinStationState,
    pub client_name: String,
    pub protocol_type: u16,
    pub remoteable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinStationInfoResult {
    Information(WinStationRecord),
    ClientName(String),
    Configuration {
        station_name: String,
        protocol_type: u16,
    },
    IsRemoteable(bool),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerScheme {
    Balanced,
    HighPerformance,
    PowerSaver,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerThrottlingState {
    pub eco_qos_enabled: bool,
    pub execution_speed_throttled: bool,
    pub ignore_timer_resolution: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlGenuineState {
    Genuine = 0,
    InvalidLicense = 1,
    Tampered = 2,
    Offline = 3,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PolicyValue {
    Int(u32),
    String(String),
    Binary(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyEntry {
    pub value: PolicyValue,
    pub set_by_mdm: bool,
}

#[derive(Debug, Clone)]
pub struct ModernSysServicesDlls {
    // profapi.dll
    default_user: String,
    sid_to_user: BTreeMap<String, String>,

    // devobj.dll
    devices: Vec<DevObjDeviceInfo>,
    dev_lists: BTreeMap<u32, DevObjListHandle>,
    next_dev_list_handle: u32,
    next_dev_inst: u32,

    // winsta.dll
    sessions: BTreeMap<u32, WinStationRecord>,

    // umpdc.dll
    power_scheme: PowerScheme,
    process_throttling: BTreeMap<u32, PowerThrottlingState>,
    resiliency_clients: BTreeSet<u32>,
    next_resiliency_id: u32,

    // slc.dll + sppc.dll
    sl_dwords: BTreeMap<String, u32>,
    sl_strings: BTreeMap<String, String>,
    genuine_state: SlGenuineState,

    // policymanager.dll
    policies: BTreeMap<(String, String), PolicyEntry>,
}

impl Default for ModernSysServicesDlls {
    fn default() -> Self {
        Self::new()
    }
}

impl ModernSysServicesDlls {
    pub fn new() -> Self {
        let mut svc = Self {
            default_user: "User".to_string(),
            sid_to_user: BTreeMap::new(),
            devices: Vec::new(),
            dev_lists: BTreeMap::new(),
            next_dev_list_handle: 0x5000_0001,
            next_dev_inst: 100,
            sessions: BTreeMap::new(),
            power_scheme: PowerScheme::Balanced,
            process_throttling: BTreeMap::new(),
            resiliency_clients: BTreeSet::new(),
            next_resiliency_id: 1,
            sl_dwords: BTreeMap::new(),
            sl_strings: BTreeMap::new(),
            genuine_state: SlGenuineState::Genuine,
            policies: BTreeMap::new(),
        };
        svc.seed_defaults();
        svc
    }

    fn seed_defaults(&mut self) {
        self.sid_to_user.insert(
            "S-1-5-21-1000000000-1000000000-1000000000-1001".to_string(),
            "User".to_string(),
        );
        self.sid_to_user
            .insert("S-1-5-18".to_string(), "SYSTEM".to_string());

        // Seed devobj.dll system devices.
        let default_devices = [
            (
                "{4D36E968-E325-11CE-BFC1-08002BE10318}",
                "PCI\\VEN_1234&DEV_1111&SUBSYS_11001AF4&REV_02\\3&13C0B0C5&0&10",
                "vibeOS Basic Display Adapter",
                "PCI\\VEN_1234&DEV_1111",
                "Standard Display Driver",
            ),
            (
                "{4D36E967-E325-11CE-BFC1-08002BE10318}",
                "SCSI\\DISK&VEN_VIBE&PROD_NVME\\4&1A2B3C4D&0&000000",
                "vibeOS Virtual NVMe Disk",
                "SCSI\\DiskVibe____NVMe____",
                "Disk drive",
            ),
            (
                "{4D36E972-E325-11CE-BFC1-08002BE10318}",
                "PCI\\VEN_8086&DEV_100E&SUBSYS_001E8086&REV_03\\3&13C0B0C5&0&18",
                "vibeOS Virtual Gigabit Network Adapter",
                "PCI\\VEN_8086&DEV_100E",
                "Intel PRO/1000 MT Desktop Adapter",
            ),
            (
                "{4D36E96B-E325-11CE-BFC1-08002BE10318}",
                "ACPI\\PNP0303\\4&1A2B3C4D&0",
                "Standard PS/2 Keyboard",
                "ACPI\\PNP0303",
                "Standard PS/2 Keyboard",
            ),
        ];
        for (guid, inst, name, hwid, desc) in default_devices {
            self.dev_obj_register_device(guid, inst, name, hwid, desc);
        }

        // Seed winsta.dll sessions (Session 0 Services, Session 1 Console).
        self.sessions.insert(
            0,
            WinStationRecord {
                session_id: 0,
                station_name: "Services".to_string(),
                domain: "NT AUTHORITY".to_string(),
                user_name: "SYSTEM".to_string(),
                state: WinStationState::Disconnected,
                client_name: String::new(),
                protocol_type: 0,
                remoteable: false,
            },
        );
        self.sessions.insert(
            1,
            WinStationRecord {
                session_id: 1,
                station_name: "Console".to_string(),
                domain: "VIBEOS-PC".to_string(),
                user_name: "User".to_string(),
                state: WinStationState::Active,
                client_name: "VIBEOS-PC".to_string(),
                protocol_type: 0,
                remoteable: true,
            },
        );

        // Seed slc.dll / sppc.dll genuine activated Windows 10/11 Pro policy DWORDs.
        let dwords = [
            ("Security-SPP-GenuineLocalStatus", 1u32),
            ("License-Status", 1u32),
            ("Kernel-ProductInfo", 48u32), // PRODUCT_PROFESSIONAL
            ("Kernel-WindowsMaxMemAllowedx64", 2_097_152u32), // 2 TB in MB
            ("WorkstationService-DomainJoinEnabled", 1u32),
            ("TerminalServices-RemoteConnectionManager-AllowRemoteConnections", 1u32),
            ("Shell-InBoxGames-FreeCell-EnableGame", 1u32),
            ("Microsoft-Windows-Core-AllowDesktop", 1u32),
            ("Windows-Activation-Genuine", 1u32),
        ];
        for (k, v) in dwords {
            self.sl_dwords.insert(k.to_ascii_lowercase(), v);
        }
        self.sl_strings
            .insert("kernel-edition".to_string(), "Professional".to_string());
        self.sl_strings
            .insert("license-channel".to_string(), "Retail".to_string());

        // Seed policymanager.dll default desktop policies.
        let int_policies = [
            ("ApplicationManagement", "AllowAppStoreAutoUpdate", 1u32),
            ("Experience", "AllowCortana", 0u32),
            ("Privacy", "LetAppsRunInBackground", 1u32),
            ("Start", "HideRestart", 0u32),
            ("System", "AllowTelemetry", 1u32),
            ("WindowsDefenderSecurityCenter", "DisableNotifications", 0u32),
        ];
        for (area, name, val) in int_policies {
            self.policies.insert(
                (area.to_ascii_lowercase(), name.to_ascii_lowercase()),
                PolicyEntry {
                    value: PolicyValue::Int(val),
                    set_by_mdm: false,
                },
            );
        }
        self.policies.insert(
            ("device".to_string(), "edition".to_string()),
            PolicyEntry {
                value: PolicyValue::String("Windows 11 Pro".to_string()),
                set_by_mdm: false,
            },
        );
    }

    // --- profapi.dll ---

    /// Implements `profapi.dll!GetBasicProfileFolderPath`.
    pub fn get_basic_profile_folder_path(
        &self,
        folder: BasicProfileFolder,
        sid_or_user: Option<&str>,
    ) -> Result<String, HResult> {
        let user = match sid_or_user {
            Some(s) if !s.trim().is_empty() => {
                if let Some(mapped) = self.sid_to_user.get(s.trim()) {
                    mapped.as_str()
                } else {
                    s.trim()
                }
            }
            _ => self.default_user.as_str(),
        };

        let path = match folder {
            BasicProfileFolder::AppDataLocal => format!("C:\\Users\\{}\\AppData\\Local", user),
            BasicProfileFolder::AppDataRoaming => format!("C:\\Users\\{}\\AppData\\Roaming", user),
            BasicProfileFolder::AppDataLocalLow => {
                format!("C:\\Users\\{}\\AppData\\LocalLow", user)
            }
            BasicProfileFolder::ProgramData => "C:\\ProgramData".to_string(),
            BasicProfileFolder::UserProfile => format!("C:\\Users\\{}", user),
            BasicProfileFolder::Public => "C:\\Users\\Public".to_string(),
            BasicProfileFolder::Desktop => format!("C:\\Users\\{}\\Desktop", user),
            BasicProfileFolder::Documents => format!("C:\\Users\\{}\\Documents", user),
        };
        Ok(path)
    }

    // --- devobj.dll ---

    pub fn dev_obj_register_device(
        &mut self,
        class_guid: &str,
        instance_id: &str,
        friendly_name: &str,
        hardware_id: &str,
        driver_desc: &str,
    ) -> u32 {
        let dev_inst = self.next_dev_inst;
        self.next_dev_inst += 1;
        self.devices.push(DevObjDeviceInfo {
            dev_inst,
            class_guid: class_guid.to_ascii_uppercase(),
            instance_id: instance_id.to_string(),
            friendly_name: friendly_name.to_string(),
            hardware_id: hardware_id.to_string(),
            driver_desc: driver_desc.to_string(),
            present: true,
        });
        dev_inst
    }

    /// Implements `devobj.dll!DevObjCreateDeviceInfoList`.
    pub fn dev_obj_create_device_info_list(&mut self, class_guid: Option<&str>) -> u32 {
        let handle = self.next_dev_list_handle;
        self.next_dev_list_handle += 1;
        self.dev_lists.insert(
            handle,
            DevObjListHandle {
                class_filter: class_guid.map(|g| g.trim().to_ascii_uppercase()),
            },
        );
        handle
    }

    /// Implements `devobj.dll!DevObjDestroyDeviceInfoList`.
    pub fn dev_obj_destroy_device_info_list(&mut self, handle: u32) -> Result<(), u32> {
        self.dev_lists
            .remove(&handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    /// Implements `devobj.dll!DevObjEnumDeviceInfo`.
    pub fn dev_obj_enum_device_info(
        &self,
        handle: u32,
        member_index: usize,
    ) -> Result<&DevObjDeviceInfo, u32> {
        let list = self.dev_lists.get(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        let matching: Vec<&DevObjDeviceInfo> = self
            .devices
            .iter()
            .filter(|d| match &list.class_filter {
                Some(filter) => d.class_guid == *filter,
                None => true,
            })
            .collect();
        matching.get(member_index).copied().ok_or(ERROR_NO_MORE_ITEMS)
    }

    // --- winsta.dll ---

    /// Implements `winsta.dll!WinStationQueryInformationW`.
    pub fn win_station_query_information_w(
        &self,
        session_id: u32,
        info_class: WinStationInfoClass,
    ) -> Result<WinStationInfoResult, u32> {
        let rec = self.sessions.get(&session_id).ok_or(ERROR_FILE_NOT_FOUND)?;
        match info_class {
            WinStationInfoClass::WinStationInformation => {
                Ok(WinStationInfoResult::Information(rec.clone()))
            }
            WinStationInfoClass::WinStationClient => {
                Ok(WinStationInfoResult::ClientName(rec.client_name.clone()))
            }
            WinStationInfoClass::WinStationConfiguration => Ok(WinStationInfoResult::Configuration {
                station_name: rec.station_name.clone(),
                protocol_type: rec.protocol_type,
            }),
            WinStationInfoClass::WinStationIsSessionRemoteable => {
                Ok(WinStationInfoResult::IsRemoteable(rec.remoteable))
            }
        }
    }

    /// Implements `winsta.dll!WinStationEnumerateW`.
    pub fn win_station_enumerate_w(&self) -> Vec<WinStationRecord> {
        self.sessions.values().cloned().collect()
    }

    // --- umpdc.dll ---

    /// Implements `umpdc.dll` process power throttling (EcoQoS / execution speed).
    pub fn set_process_power_throttling(
        &mut self,
        pid: u32,
        state: PowerThrottlingState,
    ) -> Result<(), u32> {
        if pid == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.process_throttling.insert(pid, state);
        Ok(())
    }

    pub fn query_process_power_throttling(&self, pid: u32) -> PowerThrottlingState {
        self.process_throttling.get(&pid).copied().unwrap_or(
            PowerThrottlingState {
                eco_qos_enabled: false,
                execution_speed_throttled: false,
                ignore_timer_resolution: false,
            },
        )
    }

    pub fn pdc_activate_resiliency_client(&mut self) -> u32 {
        let id = self.next_resiliency_id;
        self.next_resiliency_id += 1;
        self.resiliency_clients.insert(id);
        id
    }

    pub fn pdc_deactivate_resiliency_client(&mut self, client_id: u32) -> bool {
        self.resiliency_clients.remove(&client_id)
    }

    pub fn active_power_scheme(&self) -> PowerScheme {
        self.power_scheme
    }

    pub fn set_active_power_scheme(&mut self, scheme: PowerScheme) {
        self.power_scheme = scheme;
    }

    // --- slc.dll + sppc.dll ---

    /// Implements `slc.dll!SLGetWindowsInformationDWORD` and `sppc.dll!SLGetWindowsInformationDWORD`.
    /// Returns genuine activated state for standard Windows licensing policy queries.
    pub fn sl_get_windows_information_dword(&self, value_name: &str) -> Result<u32, u32> {
        let key = value_name.trim().to_ascii_lowercase();
        if key.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.sl_dwords
            .get(&key)
            .copied()
            .ok_or(SL_E_VALUE_NOT_FOUND)
    }

    pub fn sl_get_windows_information_string(&self, value_name: &str) -> Result<&str, u32> {
        let key = value_name.trim().to_ascii_lowercase();
        self.sl_strings
            .get(&key)
            .map(|s| s.as_str())
            .ok_or(SL_E_VALUE_NOT_FOUND)
    }

    pub fn sl_set_windows_information_dword(&mut self, value_name: &str, value: u32) {
        self.sl_dwords
            .insert(value_name.trim().to_ascii_lowercase(), value);
    }

    /// Implements `slc.dll!SLIsGenuineLocal` / `sppc.dll!SLIsGenuineLocal`.
    pub fn sl_is_genuine_local(&self) -> SlGenuineState {
        self.genuine_state
    }

    // --- policymanager.dll ---

    /// Implements `policymanager.dll!PolicyManager_GetPolicyInt`.
    pub fn policy_manager_get_policy_int(
        &self,
        area: &str,
        name: &str,
    ) -> Result<u32, HResult> {
        let key = (area.to_ascii_lowercase(), name.to_ascii_lowercase());
        match self.policies.get(&key) {
            Some(PolicyEntry {
                value: PolicyValue::Int(v),
                ..
            }) => Ok(*v),
            Some(_) => Err(E_INVALIDARG),
            None => Err(E_FILENOTFOUND),
        }
    }

    /// Implements `policymanager.dll!PolicyManager_GetPolicyString`.
    pub fn policy_manager_get_policy_string(
        &self,
        area: &str,
        name: &str,
    ) -> Result<&str, HResult> {
        let key = (area.to_ascii_lowercase(), name.to_ascii_lowercase());
        match self.policies.get(&key) {
            Some(PolicyEntry {
                value: PolicyValue::String(s),
                ..
            }) => Ok(s.as_str()),
            Some(_) => Err(E_INVALIDARG),
            None => Err(E_FILENOTFOUND),
        }
    }

    /// Implements `policymanager.dll` MDM policy assignment.
    pub fn policy_manager_set_policy(
        &mut self,
        area: &str,
        name: &str,
        value: PolicyValue,
        set_by_mdm: bool,
    ) {
        self.policies.insert(
            (area.to_ascii_lowercase(), name.to_ascii_lowercase()),
            PolicyEntry { value, set_by_mdm },
        );
    }

    pub fn policy_manager_is_set_by_mdm(&self, area: &str, name: &str) -> bool {
        let key = (area.to_ascii_lowercase(), name.to_ascii_lowercase());
        self.policies.get(&key).map(|e| e.set_by_mdm).unwrap_or(false)
    }
}
