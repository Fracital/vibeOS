#![forbid(unsafe_code)]

//! Power management and Modern Standby stack: `powrprof.dll` and `umpdc.dll`.
//!
//! Implements power scheme GUIDs (Balanced, High Performance, Power Saver),
//! AC/DC setting reads and writes, `CallNtPowerInformation`, `GetSystemPowerStatus`,
//! `SetSuspendState`, and `umpdc.dll` User-Mode Power Dependency Coordinator
//! activation/task clients and resiliency state machine.

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Win32 / NTSTATUS constants
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;

pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_NOT_IMPLEMENTED: u32 = 0xC000_0002;

// Well-known Power Scheme GUIDs
pub const GUID_TYPICAL_POWER_SAVINGS: &str = "381b4222-f694-41f0-9685-ff5bb260df2e"; // Balanced
pub const GUID_MIN_POWER_SAVINGS: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c"; // High Performance
pub const GUID_MAX_POWER_SAVINGS: &str = "a1841308-3541-4fab-bc81-f71556f20b4a"; // Power Saver

// Well-known Subgroup GUIDs
pub const GUID_VIDEO_SUBGROUP: &str = "7516b95f-f776-4464-8c53-06167f40cc99";
pub const GUID_PROCESSOR_SETTINGS_SUBGROUP: &str = "54533251-82be-4824-96c1-47b60b740d00";
pub const GUID_SLEEP_SUBGROUP: &str = "238c9fa8-0aad-41ed-83f4-97be242c8f20";
pub const GUID_DISK_SUBGROUP: &str = "0012ee47-9041-4b5d-9b77-535fba8b1442";

// Well-known Setting GUIDs
pub const GUID_VIDEO_POWERDOWN_TIMEOUT: &str = "3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e";
pub const GUID_PROCTHROTTLEMIN: &str = "893dee8e-2bef-41e0-89c6-b55d0929964c";
pub const GUID_PROCTHROTTLEMAX: &str = "bc5038f7-23e0-4960-96da-33abaf5935ec";
pub const GUID_STANDBY_TIMEOUT: &str = "29f6c1db-86da-48c5-9fdb-f2b67b1f44da";
pub const GUID_DISK_POWERDOWN_TIMEOUT: &str = "6738e2c4-e8a5-4a42-b16a-e040e769756e";

// ---------------------------------------------------------------------------
// powrprof.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PowerSettingValue {
    pub ac_index: u32,
    pub dc_index: u32,
    pub friendly_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PowerScheme {
    pub guid: String,
    pub friendly_name: String,
    /// Keyed by `(subgroup_guid_lower, setting_guid_lower)`
    pub settings: BTreeMap<(String, String), PowerSettingValue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemPowerStatus {
    pub ac_line_status: u8,         // 0 = offline, 1 = online, 255 = unknown
    pub battery_flag: u8,           // 1 = high, 2 = low, 4 = critical, 8 = charging, 128 = no battery
    pub battery_life_percent: u8,   // 0..=100 or 255
    pub system_status_flag: u8,     // 0 = battery saver off, 1 = on
    pub battery_life_time: u32,     // seconds or u32::MAX (unknown)
    pub battery_full_life_time: u32,
}

impl Default for SystemPowerStatus {
    fn default() -> Self {
        Self {
            ac_line_status: 1,
            battery_flag: 128, // Desktop / virtual AC power
            battery_life_percent: 100,
            system_status_flag: 0,
            battery_life_time: u32::MAX,
            battery_full_life_time: u32::MAX,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum PowerInformationLevel {
    SystemPowerCapabilities = 4,
    SystemBatteryState = 5,
    ProcessorInformation = 11,
    SystemPowerInformation = 12,
    LastWakeTime = 14,
    LastSleepTime = 15,
    SystemExecutionState = 16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NtPowerInfoResult {
    SystemPowerCapabilities {
        power_button_present: bool,
        sleep_button_present: bool,
        system_s1: bool,
        system_s3: bool,
        system_s4: bool,
        system_s5: bool,
        hiber_file_present: bool,
        ao_ac: bool, // Modern Standby / S0 Low Power Idle
    },
    SystemBatteryState {
        ac_on_line: bool,
        battery_present: bool,
        charging: bool,
        discharging: bool,
        max_capacity: u32,
        remaining_capacity: u32,
        rate: i32,
    },
    SystemPowerInformation {
        max_idleness_allowed: u32,
        idleness: u32,
        time_remaining: u32,
        cooling_mode: u8,
    },
    ProcessorInformation {
        number: u32,
        max_mhz: u32,
        current_mhz: u32,
        mhz_limit: u32,
        max_idle_state: u32,
        current_idle_state: u32,
    },
    LastWakeTime(u64),
    LastSleepTime(u64),
    SystemExecutionState(u32),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SuspendTransition {
    pub hibernate: bool,
    pub force_critical: bool,
    pub disable_wake_event: bool,
    pub timestamp_ticks: u64,
}

#[derive(Debug, Clone)]
pub struct PowrProfState {
    schemes: BTreeMap<String, PowerScheme>,
    active_scheme: String,
    pub power_status: SystemPowerStatus,
    pub execution_state: u32,
    pub last_sleep_time: u64,
    pub last_wake_time: u64,
    pub suspend_history: Vec<SuspendTransition>,
    tick_counter: u64,
}

impl Default for PowrProfState {
    fn default() -> Self {
        Self::new()
    }
}

impl PowrProfState {
    pub fn new() -> Self {
        let mut schemes = BTreeMap::new();
        schemes.insert(
            GUID_TYPICAL_POWER_SAVINGS.to_string(),
            Self::make_scheme(
                GUID_TYPICAL_POWER_SAVINGS,
                "Balanced",
                600,
                5,
                100,
                1800,
                1200,
            ),
        );
        schemes.insert(
            GUID_MIN_POWER_SAVINGS.to_string(),
            Self::make_scheme(
                GUID_MIN_POWER_SAVINGS,
                "High performance",
                900,
                100,
                100,
                0,
                0,
            ),
        );
        schemes.insert(
            GUID_MAX_POWER_SAVINGS.to_string(),
            Self::make_scheme(
                GUID_MAX_POWER_SAVINGS,
                "Power saver",
                300,
                5,
                70,
                600,
                600,
            ),
        );

        Self {
            schemes,
            active_scheme: GUID_TYPICAL_POWER_SAVINGS.to_string(),
            power_status: SystemPowerStatus::default(),
            execution_state: 0,
            last_sleep_time: 0,
            last_wake_time: 1000,
            suspend_history: Vec::new(),
            tick_counter: 1000,
        }
    }

    fn make_scheme(
        guid: &str,
        name: &str,
        video_timeout: u32,
        proc_min: u32,
        proc_max: u32,
        standby_timeout: u32,
        disk_timeout: u32,
    ) -> PowerScheme {
        let mut settings = BTreeMap::new();
        settings.insert(
            (
                GUID_VIDEO_SUBGROUP.to_string(),
                GUID_VIDEO_POWERDOWN_TIMEOUT.to_string(),
            ),
            PowerSettingValue {
                ac_index: video_timeout,
                dc_index: video_timeout / 2,
                friendly_name: "Turn off display after".into(),
            },
        );
        settings.insert(
            (
                GUID_PROCESSOR_SETTINGS_SUBGROUP.to_string(),
                GUID_PROCTHROTTLEMIN.to_string(),
            ),
            PowerSettingValue {
                ac_index: proc_min,
                dc_index: 5,
                friendly_name: "Minimum processor state".into(),
            },
        );
        settings.insert(
            (
                GUID_PROCESSOR_SETTINGS_SUBGROUP.to_string(),
                GUID_PROCTHROTTLEMAX.to_string(),
            ),
            PowerSettingValue {
                ac_index: proc_max,
                dc_index: proc_max.min(80),
                friendly_name: "Maximum processor state".into(),
            },
        );
        settings.insert(
            (
                GUID_SLEEP_SUBGROUP.to_string(),
                GUID_STANDBY_TIMEOUT.to_string(),
            ),
            PowerSettingValue {
                ac_index: standby_timeout,
                dc_index: standby_timeout / 2,
                friendly_name: "Sleep after".into(),
            },
        );
        settings.insert(
            (
                GUID_DISK_SUBGROUP.to_string(),
                GUID_DISK_POWERDOWN_TIMEOUT.to_string(),
            ),
            PowerSettingValue {
                ac_index: disk_timeout,
                dc_index: disk_timeout / 2,
                friendly_name: "Turn off hard disk after".into(),
            },
        );
        PowerScheme {
            guid: guid.to_string(),
            friendly_name: name.to_string(),
            settings,
        }
    }

    /// `PowerGetActiveScheme`
    pub fn power_get_active_scheme(&self) -> Result<String, u32> {
        Ok(self.active_scheme.clone())
    }

    /// `PowerSetActiveScheme`
    pub fn power_set_active_scheme(&mut self, scheme_guid: &str) -> u32 {
        let key = normalize_guid(scheme_guid);
        if self.schemes.contains_key(&key) {
            self.active_scheme = key;
            ERROR_SUCCESS
        } else {
            ERROR_FILE_NOT_FOUND
        }
    }

    /// `PowerEnumerate` (returns list of registered scheme GUIDs)
    pub fn power_enumerate_schemes(&self) -> Vec<String> {
        self.schemes.keys().cloned().collect()
    }

    /// `PowerReadFriendlyName`
    pub fn power_read_friendly_name(&self, scheme_guid: &str) -> Result<String, u32> {
        let key = normalize_guid(scheme_guid);
        self.schemes
            .get(&key)
            .map(|s| s.friendly_name.clone())
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerReadACValue` / `PowerReadACValueIndex`
    pub fn power_read_ac_value(
        &self,
        scheme_guid: Option<&str>,
        subgroup_guid: &str,
        setting_guid: &str,
    ) -> Result<u32, u32> {
        let scheme_key = scheme_guid
            .map(normalize_guid)
            .unwrap_or_else(|| self.active_scheme.clone());
        let scheme = self.schemes.get(&scheme_key).ok_or(ERROR_FILE_NOT_FOUND)?;
        let key = (normalize_guid(subgroup_guid), normalize_guid(setting_guid));
        scheme
            .settings
            .get(&key)
            .map(|v| v.ac_index)
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerReadDCValue` / `PowerReadDCValueIndex`
    pub fn power_read_dc_value(
        &self,
        scheme_guid: Option<&str>,
        subgroup_guid: &str,
        setting_guid: &str,
    ) -> Result<u32, u32> {
        let scheme_key = scheme_guid
            .map(normalize_guid)
            .unwrap_or_else(|| self.active_scheme.clone());
        let scheme = self.schemes.get(&scheme_key).ok_or(ERROR_FILE_NOT_FOUND)?;
        let key = (normalize_guid(subgroup_guid), normalize_guid(setting_guid));
        scheme
            .settings
            .get(&key)
            .map(|v| v.dc_index)
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    /// `PowerWriteACValueIndex`
    pub fn power_write_ac_value_index(
        &mut self,
        scheme_guid: &str,
        subgroup_guid: &str,
        setting_guid: &str,
        ac_value_index: u32,
    ) -> u32 {
        let scheme_key = normalize_guid(scheme_guid);
        let Some(scheme) = self.schemes.get_mut(&scheme_key) else {
            return ERROR_FILE_NOT_FOUND;
        };
        let key = (normalize_guid(subgroup_guid), normalize_guid(setting_guid));
        scheme
            .settings
            .entry(key)
            .and_modify(|v| v.ac_index = ac_value_index)
            .or_insert(PowerSettingValue {
                ac_index: ac_value_index,
                dc_index: ac_value_index,
                friendly_name: "Custom setting".into(),
            });
        ERROR_SUCCESS
    }

    /// `PowerWriteDCValueIndex`
    pub fn power_write_dc_value_index(
        &mut self,
        scheme_guid: &str,
        subgroup_guid: &str,
        setting_guid: &str,
        dc_value_index: u32,
    ) -> u32 {
        let scheme_key = normalize_guid(scheme_guid);
        let Some(scheme) = self.schemes.get_mut(&scheme_key) else {
            return ERROR_FILE_NOT_FOUND;
        };
        let key = (normalize_guid(subgroup_guid), normalize_guid(setting_guid));
        scheme
            .settings
            .entry(key)
            .and_modify(|v| v.dc_index = dc_value_index)
            .or_insert(PowerSettingValue {
                ac_index: dc_value_index,
                dc_index: dc_value_index,
                friendly_name: "Custom setting".into(),
            });
        ERROR_SUCCESS
    }

    /// `GetSystemPowerStatus`
    pub fn get_system_power_status(&self) -> SystemPowerStatus {
        self.power_status
    }

    /// `CallNtPowerInformation`
    pub fn call_nt_power_information(
        &self,
        level: PowerInformationLevel,
    ) -> Result<NtPowerInfoResult, u32> {
        match level {
            PowerInformationLevel::SystemPowerCapabilities => {
                Ok(NtPowerInfoResult::SystemPowerCapabilities {
                    power_button_present: true,
                    sleep_button_present: true,
                    system_s1: false,
                    system_s3: true,
                    system_s4: true,
                    system_s5: true,
                    hiber_file_present: true,
                    ao_ac: true,
                })
            }
            PowerInformationLevel::SystemBatteryState => {
                Ok(NtPowerInfoResult::SystemBatteryState {
                    ac_on_line: self.power_status.ac_line_status == 1,
                    battery_present: (self.power_status.battery_flag & 128) == 0,
                    charging: (self.power_status.battery_flag & 8) != 0,
                    discharging: self.power_status.ac_line_status == 0,
                    max_capacity: 50_000,
                    remaining_capacity: (self.power_status.battery_life_percent as u32) * 500,
                    rate: 0,
                })
            }
            PowerInformationLevel::SystemPowerInformation => {
                let cooling_mode = if self.active_scheme == GUID_MAX_POWER_SAVINGS {
                    1 // Passive
                } else {
                    0 // Active
                };
                Ok(NtPowerInfoResult::SystemPowerInformation {
                    max_idleness_allowed: 80,
                    idleness: 12,
                    time_remaining: 1800,
                    cooling_mode,
                })
            }
            PowerInformationLevel::ProcessorInformation => {
                let max_pct = self
                    .power_read_ac_value(
                        None,
                        GUID_PROCESSOR_SETTINGS_SUBGROUP,
                        GUID_PROCTHROTTLEMAX,
                    )
                    .unwrap_or(100);
                let max_mhz = 3600u32;
                let limit = max_mhz * max_pct / 100;
                Ok(NtPowerInfoResult::ProcessorInformation {
                    number: 0,
                    max_mhz,
                    current_mhz: limit,
                    mhz_limit: limit,
                    max_idle_state: 3,
                    current_idle_state: 0,
                })
            }
            PowerInformationLevel::LastWakeTime => {
                Ok(NtPowerInfoResult::LastWakeTime(self.last_wake_time))
            }
            PowerInformationLevel::LastSleepTime => {
                Ok(NtPowerInfoResult::LastSleepTime(self.last_sleep_time))
            }
            PowerInformationLevel::SystemExecutionState => {
                Ok(NtPowerInfoResult::SystemExecutionState(self.execution_state))
            }
        }
    }

    /// `SetSuspendState`
    pub fn set_suspend_state(
        &mut self,
        hibernate: bool,
        force_critical: bool,
        disable_wake_event: bool,
    ) -> bool {
        self.tick_counter += 100;
        self.last_sleep_time = self.tick_counter;
        self.tick_counter += 50;
        self.last_wake_time = self.tick_counter;
        self.suspend_history.push(SuspendTransition {
            hibernate,
            force_critical,
            disable_wake_event,
            timestamp_ticks: self.last_sleep_time,
        });
        true
    }
}

fn normalize_guid(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('{')
        .trim_end_matches('}')
        .to_ascii_lowercase()
}

// ---------------------------------------------------------------------------
// umpdc.dll: User-Mode Power Dependency Coordinator
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PdcResiliencyState {
    Active,
    ScreenOff,
    Resiliency,
    DeepResiliency,
    Drips, // Deepest Runtime Idle Platform State
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdcActivationClient {
    pub handle: u64,
    pub client_name: String,
    pub active_requests: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdcTaskClient {
    pub handle: u64,
    pub client_name: String,
    pub active_tasks: u32,
    pub last_timeout_ms: u32,
}

#[derive(Debug, Clone)]
pub struct UmpdcState {
    next_handle: u64,
    activation_clients: BTreeMap<u64, PdcActivationClient>,
    task_clients: BTreeMap<u64, PdcTaskClient>,
    pub state: PdcResiliencyState,
    pub display_on: bool,
    pub state_history: Vec<PdcResiliencyState>,
}

impl Default for UmpdcState {
    fn default() -> Self {
        Self::new()
    }
}

impl UmpdcState {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            activation_clients: BTreeMap::new(),
            task_clients: BTreeMap::new(),
            state: PdcResiliencyState::Active,
            display_on: true,
            state_history: vec![PdcResiliencyState::Active],
        }
    }

    /// `PdcActivationClientRegister`
    pub fn pdc_activation_client_register(&mut self, client_name: &str) -> Result<u64, u32> {
        if client_name.is_empty() {
            return Err(STATUS_INVALID_PARAMETER);
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.activation_clients.insert(
            handle,
            PdcActivationClient {
                handle,
                client_name: client_name.to_string(),
                active_requests: 0,
            },
        );
        Ok(handle)
    }

    /// `PdcActivationClientUnregister`
    pub fn pdc_activation_client_unregister(&mut self, handle: u64) -> u32 {
        if self.activation_clients.remove(&handle).is_some() {
            self.recompute_resiliency();
            STATUS_SUCCESS
        } else {
            STATUS_INVALID_PARAMETER
        }
    }

    /// `PdcActivationClientActivityRequest`
    pub fn pdc_activation_client_activity_request(
        &mut self,
        handle: u64,
        activate: bool,
    ) -> u32 {
        let Some(client) = self.activation_clients.get_mut(&handle) else {
            return STATUS_INVALID_PARAMETER;
        };
        if activate {
            client.active_requests = client.active_requests.saturating_add(1);
        } else {
            client.active_requests = client.active_requests.saturating_sub(1);
        }
        self.recompute_resiliency();
        STATUS_SUCCESS
    }

    /// `PdcTaskClientRegister`
    pub fn pdc_task_client_register(&mut self, client_name: &str) -> Result<u64, u32> {
        if client_name.is_empty() {
            return Err(STATUS_INVALID_PARAMETER);
        }
        let handle = self.next_handle;
        self.next_handle += 1;
        self.task_clients.insert(
            handle,
            PdcTaskClient {
                handle,
                client_name: client_name.to_string(),
                active_tasks: 0,
                last_timeout_ms: 0,
            },
        );
        Ok(handle)
    }

    /// `PdcTaskClientRequest`
    pub fn pdc_task_client_request(
        &mut self,
        handle: u64,
        acquire: bool,
        timeout_ms: u32,
    ) -> u32 {
        let Some(client) = self.task_clients.get_mut(&handle) else {
            return STATUS_INVALID_PARAMETER;
        };
        if acquire {
            client.active_tasks = client.active_tasks.saturating_add(1);
            client.last_timeout_ms = timeout_ms;
        } else {
            client.active_tasks = client.active_tasks.saturating_sub(1);
        }
        self.recompute_resiliency();
        STATUS_SUCCESS
    }

    /// `PdcTaskClientUnregister`
    pub fn pdc_task_client_unregister(&mut self, handle: u64) -> u32 {
        if self.task_clients.remove(&handle).is_some() {
            self.recompute_resiliency();
            STATUS_SUCCESS
        } else {
            STATUS_INVALID_PARAMETER
        }
    }

    /// Transition display state (drives Modern Standby / Resiliency transitions).
    pub fn set_display_state(&mut self, on: bool) {
        self.display_on = on;
        self.recompute_resiliency();
    }

    pub fn active_blocker_count(&self) -> u32 {
        let act: u32 = self
            .activation_clients
            .values()
            .map(|c| c.active_requests)
            .sum();
        let tasks: u32 = self.task_clients.values().map(|c| c.active_tasks).sum();
        act.saturating_add(tasks)
    }

    fn recompute_resiliency(&mut self) {
        let next = if self.display_on {
            PdcResiliencyState::Active
        } else if self.active_blocker_count() > 0 {
            PdcResiliencyState::ScreenOff
        } else if !self.activation_clients.is_empty() || !self.task_clients.is_empty() {
            PdcResiliencyState::Resiliency
        } else {
            PdcResiliencyState::Drips
        };
        if next != self.state {
            self.state = next;
            self.state_history.push(next);
        }
    }
}
