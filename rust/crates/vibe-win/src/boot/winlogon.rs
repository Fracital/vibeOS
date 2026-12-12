//! Winlogon session subsystem (`winlogon.exe`), Userinit logon application
//! (`userinit.exe`), and Generic Service Host (`svchost.exe`).
//!
//! Drives the SAS/GINA state machine, manages `WinSta0\Winlogon` and
//! `WinSta0\Default`, resolves user profiles and era-appropriate shells
//! (`progman.exe` on Win3.1, `explorer.exe` on Win95 through Win11 / ReactOS),
//! and hosts shared `svchost.exe -k <Group>` service groups.

use std::collections::BTreeMap;

use super::WindowsEra;
use super::lsass::{
    LsaAuthority, LogonType, Luid, SID_LOCAL_SERVICE, SID_NETWORK_SERVICE, SID_SYSTEM,
};

pub const WLX_SAS_TYPE_TIMEOUT: u32 = 0;
pub const WLX_SAS_TYPE_CTRL_ALT_DEL: u32 = 1;
pub const WLX_SAS_TYPE_SCRNSVR_TIMEOUT: u32 = 2;
pub const WLX_SAS_TYPE_SCRNSVR_ACTIVITY: u32 = 3;
pub const WLX_SAS_TYPE_USER_LOGOFF: u32 = 4;

pub const WLX_SAS_ACTION_LOGON: u32 = 1;
pub const WLX_SAS_ACTION_NONE: u32 = 2;
pub const WLX_SAS_ACTION_LOCK_WKSTA: u32 = 3;
pub const WLX_SAS_ACTION_LOGOFF: u32 = 4;
pub const WLX_SAS_ACTION_SHUTDOWN: u32 = 5;
pub const WLX_SAS_ACTION_TASKLIST: u32 = 7;
pub const WLX_SAS_ACTION_UNLOCK_WKSTA: u32 = 8;
pub const WLX_SAS_ACTION_SHUTDOWN_POWER_OFF: u32 = 10;
pub const WLX_SAS_ACTION_SHUTDOWN_REBOOT: u32 = 11;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinlogonState {
    Initializing,
    LoggedOff,
    LoggingOn,
    LoggedOn,
    Locked,
    LoggingOff,
    ShuttingDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogonStyle {
    Win31Classic,
    Win9xNetwork,
    NtGina,
    XpWelcome,
    Aero7,
    Metro81,
    Fluent10,
    Mica11,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopKind {
    Winlogon,
    Default,
    ScreenSaver,
}

impl DesktopKind {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Winlogon => "Winlogon",
            Self::Default => "Default",
            Self::ScreenSaver => "Screen-saver",
        }
    }

    pub fn full_path(self) -> String {
        format!("WinSta0\\{}", self.name())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserProfilePaths {
    pub home_drive: String,
    pub home_path: String,
    pub user_profile: String,
    pub app_data: String,
    pub local_app_data: String,
    pub temp_dir: String,
}

impl UserProfilePaths {
    pub fn for_era(username: &str, era: WindowsEra) -> Self {
        let clean = if username.trim().is_empty() {
            "vibeOS User"
        } else {
            username.trim()
        };
        let home_drive = "C:".to_string();
        match era {
            WindowsEra::Win31 => Self {
                home_drive,
                home_path: "\\WINDOWS".to_string(),
                user_profile: "C:\\WINDOWS".to_string(),
                app_data: "C:\\WINDOWS".to_string(),
                local_app_data: "C:\\WINDOWS".to_string(),
                temp_dir: "C:\\WINDOWS\\TEMP".to_string(),
            },
            WindowsEra::Win95 | WindowsEra::Win98 | WindowsEra::WinMe => {
                let home_path = format!("\\WINDOWS\\Profiles\\{}", clean);
                let user_profile = format!("C:{}", home_path);
                Self {
                    home_drive,
                    home_path,
                    app_data: format!("{}\\Application Data", user_profile),
                    local_app_data: format!("{}\\Local Settings\\Application Data", user_profile),
                    temp_dir: "C:\\WINDOWS\\TEMP".to_string(),
                    user_profile,
                }
            }
            WindowsEra::WinNt351
            | WindowsEra::WinNt4
            | WindowsEra::Win2k
            | WindowsEra::WinXp
            | WindowsEra::ReactOs => {
                let home_path = format!("\\Documents and Settings\\{}", clean);
                let user_profile = format!("C:{}", home_path);
                Self {
                    home_drive,
                    home_path,
                    app_data: format!("{}\\Application Data", user_profile),
                    local_app_data: format!("{}\\Local Settings\\Application Data", user_profile),
                    temp_dir: format!("{}\\Local Settings\\Temp", user_profile),
                    user_profile,
                }
            }
            WindowsEra::Win7 | WindowsEra::Win81 | WindowsEra::Win10 | WindowsEra::Win11 => {
                let home_path = format!("\\Users\\{}", clean);
                let user_profile = format!("C:{}", home_path);
                Self {
                    home_drive,
                    home_path,
                    app_data: format!("{}\\AppData\\Roaming", user_profile),
                    local_app_data: format!("{}\\AppData\\Local", user_profile),
                    temp_dir: format!("{}\\AppData\\Local\\Temp", user_profile),
                    user_profile,
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunHook {
    pub source: String,
    pub name: String,
    pub command_line: String,
    pub run_once: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserinitReport {
    pub exit_code: u32,
    pub era: WindowsEra,
    pub username: String,
    pub domain: String,
    pub user_sid: String,
    pub profile: UserProfilePaths,
    pub environment: BTreeMap<String, String>,
    pub executed_hooks: Vec<String>,
    pub launched_chain: Vec<String>,
    pub shell_executable: String,
    pub shell_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveLogonContext {
    pub username: String,
    pub domain: String,
    pub user_sid: String,
    pub logon_id: Luid,
    pub token_handle: u32,
    pub profile: UserProfilePaths,
    pub environment: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct WinlogonSession {
    pub era: WindowsEra,
    pub session_id: u32,
    pub machine_name: String,
    pub window_station: String,
    pub active_desktop: DesktopKind,
    pub state: WinlogonState,
    pub logon_style: LogonStyle,
    pub sas_dialog_open: bool,
    pub active_logon: Option<ActiveLogonContext>,
    pub run_hooks: Vec<RunHook>,
    pub last_userinit: Option<UserinitReport>,
}

impl WinlogonSession {
    pub fn new(era: WindowsEra, session_id: u32, machine_name: &str) -> Self {
        let logon_style = match era {
            WindowsEra::Win31 => LogonStyle::Win31Classic,
            WindowsEra::Win95 | WindowsEra::Win98 | WindowsEra::WinMe => LogonStyle::Win9xNetwork,
            WindowsEra::WinNt351
            | WindowsEra::WinNt4
            | WindowsEra::Win2k
            | WindowsEra::ReactOs => LogonStyle::NtGina,
            WindowsEra::WinXp => LogonStyle::XpWelcome,
            WindowsEra::Win7 => LogonStyle::Aero7,
            WindowsEra::Win81 => LogonStyle::Metro81,
            WindowsEra::Win10 => LogonStyle::Fluent10,
            WindowsEra::Win11 => LogonStyle::Mica11,
        };
        Self {
            era,
            session_id,
            machine_name: machine_name.to_ascii_uppercase(),
            window_station: "WinSta0".to_string(),
            active_desktop: DesktopKind::Winlogon,
            state: WinlogonState::Initializing,
            logon_style,
            sas_dialog_open: false,
            active_logon: None,
            run_hooks: Vec::new(),
            last_userinit: None,
        }
    }

    pub fn active_desktop_path(&self) -> String {
        self.active_desktop.full_path()
    }

    pub fn shell_executable(&self) -> &'static str {
        self.era.shell_executable()
    }

    pub fn shell_path(&self) -> String {
        format!("{}\\{}", self.era.system_root(), self.era.shell_executable())
    }

    pub fn userinit_chain(&self) -> Vec<&'static str> {
        match self.era {
            WindowsEra::Win31 => vec!["progman.exe"],
            WindowsEra::Win95 | WindowsEra::Win98 | WindowsEra::WinMe => vec!["explorer.exe"],
            _ => vec!["userinit.exe", "explorer.exe"],
        }
    }

    pub fn add_run_hook(
        &mut self,
        source: impl Into<String>,
        name: impl Into<String>,
        command_line: impl Into<String>,
        run_once: bool,
    ) {
        self.run_hooks.push(RunHook {
            source: source.into(),
            name: name.into(),
            command_line: command_line.into(),
            run_once,
        });
    }

    pub fn switch_desktop(&mut self, desktop: DesktopKind) {
        self.active_desktop = desktop;
    }

    pub fn initialize(&mut self) {
        self.active_desktop = DesktopKind::Winlogon;
        self.state = WinlogonState::LoggedOff;
    }

    pub fn dispatch_sas(&mut self, sas_type: u32) -> u32 {
        match (self.state, sas_type) {
            (WinlogonState::LoggedOff, WLX_SAS_TYPE_CTRL_ALT_DEL) => {
                self.sas_dialog_open = true;
                self.active_desktop = DesktopKind::Winlogon;
                WLX_SAS_ACTION_LOGON
            }
            (WinlogonState::LoggedOn, WLX_SAS_TYPE_CTRL_ALT_DEL) => {
                self.sas_dialog_open = true;
                self.active_desktop = DesktopKind::Winlogon;
                WLX_SAS_ACTION_TASKLIST
            }
            (WinlogonState::LoggedOn, WLX_SAS_TYPE_SCRNSVR_TIMEOUT) => {
                self.active_desktop = DesktopKind::ScreenSaver;
                WLX_SAS_ACTION_NONE
            }
            (WinlogonState::LoggedOn, WLX_SAS_TYPE_SCRNSVR_ACTIVITY) => {
                self.active_desktop = DesktopKind::Default;
                WLX_SAS_ACTION_NONE
            }
            (WinlogonState::Locked, WLX_SAS_TYPE_CTRL_ALT_DEL) => {
                self.sas_dialog_open = true;
                self.active_desktop = DesktopKind::Winlogon;
                WLX_SAS_ACTION_UNLOCK_WKSTA
            }
            _ => WLX_SAS_ACTION_NONE,
        }
    }

    pub fn logon(
        &mut self,
        username: &str,
        domain: Option<&str>,
        password: &str,
        lsa: &mut LsaAuthority,
    ) -> Result<&ActiveLogonContext, u32> {
        self.state = WinlogonState::LoggingOn;
        let token = match lsa.logon_user(
            username,
            domain,
            password,
            LogonType::Interactive,
            self.session_id,
        ) {
            Ok(t) => t,
            Err(status) => {
                self.state = WinlogonState::LoggedOff;
                return Err(status);
            }
        };

        let profile = UserProfilePaths::for_era(&token.username, self.era);
        let sys_root = self.era.system_root().to_string();
        let mut environment = BTreeMap::new();
        environment.insert("USERPROFILE".to_string(), profile.user_profile.clone());
        environment.insert("APPDATA".to_string(), profile.app_data.clone());
        environment.insert("LOCALAPPDATA".to_string(), profile.local_app_data.clone());
        environment.insert("HOMEDRIVE".to_string(), profile.home_drive.clone());
        environment.insert("HOMEPATH".to_string(), profile.home_path.clone());
        environment.insert("USERNAME".to_string(), token.username.clone());
        environment.insert("USERDOMAIN".to_string(), token.domain.clone());
        environment.insert("TEMP".to_string(), profile.temp_dir.clone());
        environment.insert("TMP".to_string(), profile.temp_dir.clone());
        environment.insert("SystemRoot".to_string(), sys_root.clone());
        environment.insert("WINDIR".to_string(), sys_root);

        self.active_logon = Some(ActiveLogonContext {
            username: token.username,
            domain: token.domain,
            user_sid: token.user.sid,
            logon_id: token.logon_id,
            token_handle: token.handle,
            profile,
            environment,
        });
        self.sas_dialog_open = false;
        self.active_desktop = DesktopKind::Default;
        self.state = WinlogonState::LoggedOn;

        Ok(self.active_logon.as_ref().expect("active logon set"))
    }

    /// Runs `userinit.exe` to execute startup hooks and launch the era shell
    /// (`progman.exe` on Win3.1, `explorer.exe` on Win95 through Win11 / ReactOS).
    pub fn activate_user_shell(
        &mut self,
        shell_override: Option<&str>,
    ) -> Result<UserinitReport, String> {
        let ctx = self
            .active_logon
            .as_ref()
            .ok_or_else(|| "cannot launch userinit without an active logon".to_string())?
            .clone();

        let executed_hooks: Vec<String> = self
            .run_hooks
            .iter()
            .map(|h| format!("{}!{}={}", h.source, h.name, h.command_line))
            .collect();
        self.run_hooks.retain(|h| !h.run_once);

        let (shell_executable, shell_path) = match shell_override.map(str::trim) {
            Some(custom) if !custom.is_empty() => {
                let exe = custom
                    .rsplit(['\\', '/'])
                    .next()
                    .unwrap_or(custom)
                    .to_string();
                let path = if custom.contains('\\') || custom.contains('/') {
                    custom.to_string()
                } else {
                    format!("{}\\{}", self.era.system_root(), custom)
                };
                (exe, path)
            }
            _ => (self.shell_executable().to_string(), self.shell_path()),
        };

        let mut launched_chain: Vec<String> = self
            .userinit_chain()
            .into_iter()
            .map(String::from)
            .collect();
        if let Some(last) = launched_chain.last_mut() {
            *last = shell_executable.clone();
        }

        self.active_desktop = DesktopKind::Default;

        let report = UserinitReport {
            exit_code: 0,
            era: self.era,
            username: ctx.username,
            domain: ctx.domain,
            user_sid: ctx.user_sid,
            profile: ctx.profile,
            environment: ctx.environment,
            executed_hooks,
            launched_chain,
            shell_executable,
            shell_path,
        };
        self.last_userinit = Some(report.clone());
        Ok(report)
    }

    pub fn lock_workstation(&mut self) -> bool {
        if self.state != WinlogonState::LoggedOn {
            return false;
        }
        self.state = WinlogonState::Locked;
        self.active_desktop = DesktopKind::Winlogon;
        self.sas_dialog_open = false;
        true
    }

    pub fn unlock_workstation(&mut self, password: &str, lsa: &mut LsaAuthority) -> Result<(), u32> {
        if self.state != WinlogonState::Locked {
            return Ok(());
        }
        let (username, domain) = match &self.active_logon {
            Some(ctx) => (ctx.username.clone(), ctx.domain.clone()),
            None => return Err(super::lsass::LSA_STATUS_ACCESS_DENIED),
        };
        let check = lsa.logon_user(
            &username,
            Some(&domain),
            password,
            LogonType::Interactive,
            self.session_id,
        )?;
        lsa.logoff_session(check.logon_id);
        self.state = WinlogonState::LoggedOn;
        self.active_desktop = DesktopKind::Default;
        self.sas_dialog_open = false;
        Ok(())
    }

    pub fn logoff(&mut self, lsa: &mut LsaAuthority) {
        self.state = WinlogonState::LoggingOff;
        if let Some(ctx) = self.active_logon.take() {
            lsa.logoff_session(ctx.logon_id);
        }
        self.active_desktop = DesktopKind::Winlogon;
        self.sas_dialog_open = false;
        self.state = WinlogonState::LoggedOff;
    }

    pub fn shutdown(&mut self, lsa: &mut LsaAuthority) {
        if let Some(ctx) = self.active_logon.take() {
            lsa.logoff_session(ctx.logon_id);
        }
        self.active_desktop = DesktopKind::Winlogon;
        self.sas_dialog_open = false;
        self.state = WinlogonState::ShuttingDown;
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SvchostGroupProfile {
    pub group: String,
    pub account_name: String,
    pub account_sid: String,
    pub base_mem_kb: u32,
    pub per_service_mem_kb: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SvchostServiceState {
    Running,
    Paused,
    Stopped,
    Crashed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SvchostServiceHealth {
    pub service_name: String,
    pub group: String,
    pub pid: u32,
    pub dll_path: String,
    pub healthy: bool,
    pub state: SvchostServiceState,
    pub restart_count: u32,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SvchostGroupInstance {
    pub pid: u32,
    pub parent_pid: u32,
    pub group: String,
    pub command_line: String,
    pub account_name: String,
    pub account_sid: String,
    pub session_id: u32,
    pub services: Vec<String>,
    pub mem_usage_kb: u32,
    pub running: bool,
}

/// Generic Service Host (`svchost.exe`) manager for shared DLL service groups.
#[derive(Debug, Clone)]
pub struct SvchostHost {
    pub system_root: String,
    pub scm_pid: u32,
    pub auto_shutdown_empty_groups: bool,
    next_pid: u32,
    groups: BTreeMap<String, SvchostGroupInstance>,
    service_health: BTreeMap<String, SvchostServiceHealth>,
}

impl SvchostHost {
    pub fn new(system_root: impl Into<String>, scm_pid: u32) -> Self {
        Self {
            system_root: system_root.into(),
            scm_pid,
            auto_shutdown_empty_groups: true,
            next_pid: 640,
            groups: BTreeMap::new(),
            service_health: BTreeMap::new(),
        }
    }

    pub fn profile_for_group(group: &str) -> SvchostGroupProfile {
        match group.to_ascii_lowercase().as_str() {
            "dcomlaunch" => SvchostGroupProfile {
                group: "DcomLaunch".to_string(),
                account_name: "NT AUTHORITY\\SYSTEM".to_string(),
                account_sid: SID_SYSTEM.to_string(),
                base_mem_kb: 6840,
                per_service_mem_kb: 1620,
            },
            "rpcss" => SvchostGroupProfile {
                group: "RPCSS".to_string(),
                account_name: "NT AUTHORITY\\NETWORK SERVICE".to_string(),
                account_sid: SID_NETWORK_SERVICE.to_string(),
                base_mem_kb: 5888,
                per_service_mem_kb: 1400,
            },
            "netsvcs" => SvchostGroupProfile {
                group: "netsvcs".to_string(),
                account_name: "NT AUTHORITY\\SYSTEM".to_string(),
                account_sid: SID_SYSTEM.to_string(),
                base_mem_kb: 9216,
                per_service_mem_kb: 2048,
            },
            "localservice" => SvchostGroupProfile {
                group: "LocalService".to_string(),
                account_name: "NT AUTHORITY\\LOCAL SERVICE".to_string(),
                account_sid: SID_LOCAL_SERVICE.to_string(),
                base_mem_kb: 5632,
                per_service_mem_kb: 1480,
            },
            "networkservice" => SvchostGroupProfile {
                group: "NetworkService".to_string(),
                account_name: "NT AUTHORITY\\NETWORK SERVICE".to_string(),
                account_sid: SID_NETWORK_SERVICE.to_string(),
                base_mem_kb: 6144,
                per_service_mem_kb: 1536,
            },
            "localsystemnetworkrestricted" => SvchostGroupProfile {
                group: "LocalSystemNetworkRestricted".to_string(),
                account_name: "NT AUTHORITY\\SYSTEM".to_string(),
                account_sid: SID_SYSTEM.to_string(),
                base_mem_kb: 7168,
                per_service_mem_kb: 1840,
            },
            _ => SvchostGroupProfile {
                group: group.to_string(),
                account_name: "NT AUTHORITY\\SYSTEM".to_string(),
                account_sid: SID_SYSTEM.to_string(),
                base_mem_kb: 5120,
                per_service_mem_kb: 1280,
            },
        }
    }

    pub fn extract_group_from_command_line(cmd: &str) -> Option<String> {
        let mut iter = cmd.split_whitespace();
        while let Some(tok) = iter.next() {
            if tok.eq_ignore_ascii_case("-k") {
                return iter.next().map(|g| g.trim_matches('"').to_string());
            }
        }
        None
    }

    pub fn start_group(&mut self, group: &str) -> &SvchostGroupInstance {
        let key = group.to_ascii_lowercase();
        if !self.groups.contains_key(&key) {
            let profile = Self::profile_for_group(group);
            let pid = self.next_pid;
            self.next_pid = self.next_pid.saturating_add(4);
            let command_line = format!(
                "{}\\System32\\svchost.exe -k {}",
                self.system_root, profile.group
            );
            self.groups.insert(
                key.clone(),
                SvchostGroupInstance {
                    pid,
                    parent_pid: self.scm_pid,
                    group: profile.group,
                    command_line,
                    account_name: profile.account_name,
                    account_sid: profile.account_sid,
                    session_id: 0,
                    services: Vec::new(),
                    mem_usage_kb: profile.base_mem_kb,
                    running: true,
                },
            );
        }
        self.groups.get(&key).expect("group exists")
    }

    pub fn load_service(
        &mut self,
        service_name: &str,
        group: &str,
        dll_path: Option<&str>,
    ) -> u32 {
        let key = group.to_ascii_lowercase();
        let pid = self.start_group(group).pid;
        let profile = Self::profile_for_group(group);

        let host = self.groups.get_mut(&key).expect("group started");
        if !host
            .services
            .iter()
            .any(|s| s.eq_ignore_ascii_case(service_name))
        {
            host.services.push(service_name.to_string());
            host.mem_usage_kb =
                profile.base_mem_kb + (host.services.len() as u32) * profile.per_service_mem_kb;
        }
        let group_canon = host.group.clone();

        let svc_key = service_name.to_ascii_lowercase();
        let restarts = self
            .service_health
            .get(&svc_key)
            .map(|h| h.restart_count + 1)
            .unwrap_or(0);
        let resolved_dll = dll_path
            .map(String::from)
            .unwrap_or_else(|| format!("{}\\System32\\{}.dll", self.system_root, svc_key));
        self.service_health.insert(
            svc_key,
            SvchostServiceHealth {
                service_name: service_name.to_string(),
                group: group_canon,
                pid,
                dll_path: resolved_dll,
                healthy: true,
                state: SvchostServiceState::Running,
                restart_count: restarts,
                last_error: None,
            },
        );
        pid
    }

    pub fn unload_service(&mut self, service_name: &str) -> bool {
        let svc_key = service_name.to_ascii_lowercase();
        let group_key = match self.service_health.get_mut(&svc_key) {
            Some(h) => {
                h.state = SvchostServiceState::Stopped;
                h.group.to_ascii_lowercase()
            }
            None => return false,
        };
        let mut should_stop = false;
        if let Some(host) = self.groups.get_mut(&group_key) {
            host.services.retain(|s| !s.eq_ignore_ascii_case(service_name));
            let profile = Self::profile_for_group(&host.group);
            host.mem_usage_kb =
                profile.base_mem_kb + (host.services.len() as u32) * profile.per_service_mem_kb;
            should_stop = self.auto_shutdown_empty_groups && host.services.is_empty();
        }
        if should_stop {
            self.stop_group(&group_key);
        }
        true
    }

    pub fn stop_group(&mut self, group: &str) -> bool {
        let key = group.to_ascii_lowercase();
        let Some(host) = self.groups.remove(&key) else {
            return false;
        };
        for svc in host.services {
            if let Some(h) = self.service_health.get_mut(&svc.to_ascii_lowercase()) {
                h.state = SvchostServiceState::Stopped;
            }
        }
        true
    }

    pub fn report_health(
        &mut self,
        service_name: &str,
        healthy: bool,
        detail: Option<&str>,
    ) -> Option<&SvchostServiceHealth> {
        let key = service_name.to_ascii_lowercase();
        let h = self.service_health.get_mut(&key)?;
        h.healthy = healthy;
        if !healthy {
            h.state = SvchostServiceState::Crashed;
            h.last_error = Some(detail.unwrap_or("Service health check failed").to_string());
        } else if h.state == SvchostServiceState::Crashed {
            h.state = SvchostServiceState::Running;
            h.last_error = None;
        }
        Some(h)
    }

    pub fn bootstrap_default_groups(&mut self, era: WindowsEra) {
        self.load_service("DcomLaunch", "DcomLaunch", Some("rpcss.dll"));
        self.load_service("PlugPlay", "DcomLaunch", Some("umpnpmgr.dll"));
        self.load_service("RpcSs", "RPCSS", Some("rpcss.dll"));
        self.load_service("Themes", "netsvcs", Some("themeservice.dll"));
        self.load_service("Schedule", "netsvcs", Some("schedsvc.dll"));
        self.load_service("EventLog", "LocalService", Some("wevtsvc.dll"));
        self.load_service("Dhcp", "LocalService", Some("dhcpcore.dll"));
        self.load_service("Dnscache", "NetworkService", Some("dnsrslvr.dll"));
        self.load_service("LanmanWorkstation", "NetworkService", Some("wkssvc.dll"));
        if era.uses_wininit() {
            self.load_service("UxSms", "LocalSystemNetworkRestricted", Some("uxsms.dll"));
        }
    }

    pub fn get_group(&self, group: &str) -> Option<&SvchostGroupInstance> {
        self.groups.get(&group.to_ascii_lowercase())
    }

    pub fn list_groups(&self) -> Vec<&SvchostGroupInstance> {
        self.groups.values().collect()
    }

    pub fn get_service_health(&self, service_name: &str) -> Option<&SvchostServiceHealth> {
        self.service_health.get(&service_name.to_ascii_lowercase())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winlogon_sas_logon_lock_unlock_and_shell_across_eras() {
        let mut lsa = LsaAuthority::new("VIBEOS-XP");
        let mut wl = WinlogonSession::new(WindowsEra::WinXp, 0, "VIBEOS-XP");
        wl.initialize();
        assert_eq!(wl.state, WinlogonState::LoggedOff);
        assert_eq!(wl.active_desktop_path(), "WinSta0\\Winlogon");

        assert_eq!(wl.dispatch_sas(WLX_SAS_TYPE_CTRL_ALT_DEL), WLX_SAS_ACTION_LOGON);
        wl.logon("vibeOS User", None, "", &mut lsa).expect("logon");
        assert_eq!(wl.state, WinlogonState::LoggedOn);
        assert_eq!(wl.active_desktop_path(), "WinSta0\\Default");

        wl.add_run_hook("HKLM\\Run", "Tray", "systray.exe", false);
        wl.add_run_hook("HKCU\\RunOnce", "Setup", "setup.exe", true);
        let report = wl.activate_user_shell(None).expect("userinit");
        assert_eq!(report.exit_code, 0);
        assert_eq!(report.shell_executable, "explorer.exe");
        assert_eq!(report.executed_hooks.len(), 2);
        assert_eq!(wl.run_hooks.len(), 1);

        assert!(wl.lock_workstation());
        assert_eq!(wl.state, WinlogonState::Locked);
        assert_eq!(wl.active_desktop_path(), "WinSta0\\Winlogon");
        wl.unlock_workstation("", &mut lsa).expect("unlock");
        assert_eq!(wl.state, WinlogonState::LoggedOn);

        let wl31 = WinlogonSession::new(WindowsEra::Win31, 0, "VIBEOS-31");
        assert_eq!(wl31.shell_executable(), "progman.exe");
    }

    #[test]
    fn svchost_groups_and_health_lifecycle() {
        let mut host = SvchostHost::new("C:\\Windows", 488);
        host.bootstrap_default_groups(WindowsEra::Win10);
        assert!(host.get_group("DcomLaunch").is_some());
        assert!(host.get_group("RPCSS").is_some());
        assert!(host.get_group("netsvcs").is_some());
        assert!(host.get_group("LocalService").is_some());
        assert!(host.get_group("NetworkService").is_some());

        assert_eq!(
            SvchostHost::extract_group_from_command_line("C:\\Windows\\System32\\svchost.exe -k netsvcs"),
            Some("netsvcs".to_string())
        );

        let crashed = host
            .report_health("Themes", false, Some("access violation"))
            .expect("themes health");
        assert_eq!(crashed.state, SvchostServiceState::Crashed);

        assert!(host.unload_service("UxSms"));
        assert!(host.get_group("LocalSystemNetworkRestricted").is_none());
    }
}
