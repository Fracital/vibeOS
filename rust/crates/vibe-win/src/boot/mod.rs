//! NT boot daemons, session lifecycle, and NT Direct Boot subsystem.
//!
//! Coordinates the Windows NT boot pipeline across eras:
//! `direct_boot -> smss -> csrss + wininit -> lsass + svchost -> winlogon -> userinit -> explorer`.

pub mod csrss;
pub mod direct_boot;
pub mod lsass;
pub mod smss;
pub mod winlogon;

use std::collections::BTreeMap;

pub use csrss::{
    ATTACH_PARENT_PROCESS, CSR_STATUS_ACCESS_DENIED, CSR_STATUS_INVALID_PARAMETER,
    CSR_STATUS_NOT_IMPLEMENTED, CSR_STATUS_OBJECT_NAME_COLLISION, CSR_STATUS_OBJECT_NAME_NOT_FOUND,
    CSR_STATUS_PORT_DISCONNECTED, CSR_STATUS_SUCCESS, CSR_STATUS_UNSUCCESSFUL, CsrConsoleRecord,
    CsrProcessRecord, CsrShutdownMessageEvent, CsrShutdownResult, CsrSubsystem, CsrThreadRecord,
    DEFAULT_SHUTDOWN_LEVEL, ENDSESSION_CLOSEAPP, ENDSESSION_CRITICAL, ENDSESSION_LOGOFF,
    ENDSESSION_NONE, HardErrorEntry, HardErrorResponse, HardErrorResponseOption,
    MAX_SHUTDOWN_LEVEL, MIN_SHUTDOWN_LEVEL, SHUTDOWN_NORETRY, WM_ENDSESSION, WM_QUERYENDSESSION,
};
pub use direct_boot::{
    ArcPath, BiosDiskDescriptor, BootDriverDescriptor, BootIni, BootIniEntry, BootOptions,
    ConfigurationClass, ConfigurationType, HardwareComponent, HardwareResource, KIP0PCR_ADDRESS,
    KI_USER_SHARED_DATA, KSEG0_BASE, LoaderParameterBlock, MemoryDescriptor, MemoryDescriptorType,
    NtDetectHardwareTree,
};
pub use lsass::{
    AccessToken, BUGCHECK_CRITICAL_PROCESS_DIED, BugcheckPayload, CriticalProcessEntry,
    DEFAULT_MACHINE_DOMAIN_SID, LSA_STATUS_ACCESS_DENIED, LSA_STATUS_INVALID_HANDLE,
    LSA_STATUS_OBJECT_NAME_NOT_FOUND, LSA_STATUS_SUCCESS, LogonSession, LogonType, LsaAuthority,
    LsaPolicyInfo, LsaTranslatedName, LsaTranslatedSid, Luid, LuidAndAttributes, POLICY_ALL_ACCESS,
    POLICY_LOOKUP_NAMES, POLICY_VIEW_LOCAL_INFORMATION, Privilege, SID_ADMINISTRATORS,
    SID_AUTHENTICATED_USERS, SID_BUILTIN_DOMAIN, SID_EVERYONE, SID_GUESTS, SID_INTEGRITY_HIGH,
    SID_INTEGRITY_LOW, SID_INTEGRITY_MEDIUM, SID_INTEGRITY_SYSTEM, SID_INTEGRITY_UNTRUSTED,
    SID_INTERACTIVE, SID_LOCAL, SID_LOCAL_SERVICE, SID_NETWORK_SERVICE, SID_SERVICE, SID_SYSTEM,
    SID_USERS, SamUserAccount, Session0Environment, Sid, SidAndAttributes, SidNameUse, TokenType,
    WininitState,
};
pub use smss::{
    BootExecuteResult, ImageSubsystemType, KnownDllEntry, PagingFileSpec, PendingFileRenameOp,
    ProcessRecord, ProcessTable, ProcessedFileRenameResult, SM_API_PORT_NAME,
    SM_STATUS_INVALID_PARAMETER, SM_STATUS_OBJECT_NAME_NOT_FOUND, SM_STATUS_SUCCESS,
    SM_STATUS_UNSUCCESSFUL, SessionManager, SmConnectionRecord, SmSessionRecord, SmSessionState,
    SubsystemRegistration,
};
pub use winlogon::{
    ActiveLogonContext, DesktopKind, LogonStyle, RunHook, SvchostGroupInstance,
    SvchostGroupProfile, SvchostHost, SvchostServiceHealth, SvchostServiceState, UserProfilePaths,
    UserinitReport, WLX_SAS_ACTION_LOCK_WKSTA, WLX_SAS_ACTION_LOGOFF, WLX_SAS_ACTION_LOGON,
    WLX_SAS_ACTION_NONE, WLX_SAS_ACTION_SHUTDOWN, WLX_SAS_ACTION_SHUTDOWN_POWER_OFF,
    WLX_SAS_ACTION_SHUTDOWN_REBOOT, WLX_SAS_ACTION_TASKLIST, WLX_SAS_ACTION_UNLOCK_WKSTA,
    WLX_SAS_TYPE_CTRL_ALT_DEL, WLX_SAS_TYPE_SCRNSVR_ACTIVITY, WLX_SAS_TYPE_SCRNSVR_TIMEOUT,
    WLX_SAS_TYPE_TIMEOUT, WLX_SAS_TYPE_USER_LOGOFF, WinlogonSession, WinlogonState,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEra {
    Win31,
    Win95,
    WinNt351,
    WinNt4,
    Win98,
    WinMe,
    Win2k,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
    ReactOs,
}

impl WindowsEra {
    pub const ALL: &'static [WindowsEra] = &[
        Self::Win31,
        Self::Win95,
        Self::WinNt351,
        Self::WinNt4,
        Self::Win98,
        Self::WinMe,
        Self::Win2k,
        Self::WinXp,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
        Self::ReactOs,
    ];

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::WinNt351 => "Windows NT 3.51",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::Win2k => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
            Self::ReactOs => "ReactOS",
        }
    }

    pub const fn system_root(self) -> &'static str {
        match self {
            Self::WinNt351 | Self::WinNt4 | Self::Win2k => "C:\\WINNT",
            Self::ReactOs => "C:\\ReactOS",
            Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe | Self::WinXp => "C:\\WINDOWS",
            Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "C:\\Windows",
        }
    }

    pub const fn nt_version(self) -> (u16, u16) {
        match self {
            Self::Win31 => (3, 10),
            Self::Win95 => (4, 0),
            Self::WinNt351 => (3, 51),
            Self::WinNt4 => (4, 0),
            Self::Win98 => (4, 10),
            Self::WinMe => (4, 90),
            Self::Win2k => (5, 0),
            Self::WinXp => (5, 1),
            Self::Win7 => (6, 1),
            Self::Win81 => (6, 3),
            Self::Win10 => (10, 0),
            Self::Win11 => (10, 0),
            Self::ReactOs => (5, 2),
        }
    }

    pub const fn is_nt_based(self) -> bool {
        !matches!(self, Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe)
    }

    pub const fn uses_wininit(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    pub const fn uses_lsm(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81)
    }

    pub const fn uses_font_drv_host(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn shell_executable(self) -> &'static str {
        match self {
            Self::Win31 => "progman.exe",
            _ => "explorer.exe",
        }
    }

    pub fn default_known_dlls(self) -> Vec<&'static str> {
        let mut dlls = vec![
            "ntdll.dll",
            "kernel32.dll",
            "advapi32.dll",
            "gdi32.dll",
            "user32.dll",
            "rpcrt4.dll",
            "ole32.dll",
            "oleaut32.dll",
            "shell32.dll",
            "msvcrt.dll",
            "ws2_32.dll",
        ];
        if self.uses_wininit() {
            dlls.push("sechost.dll");
            dlls.push("kernelbase.dll");
        }
        dlls
    }

    pub fn parse(input: &str) -> Option<Self> {
        match input.trim().to_ascii_lowercase().as_str() {
            "win31" | "win3.1" | "windows 3.1" => Some(Self::Win31),
            "win95" | "windows 95" => Some(Self::Win95),
            "winnt351" | "nt351" | "nt3.51" => Some(Self::WinNt351),
            "winnt4" | "nt4" | "nt4.0" => Some(Self::WinNt4),
            "win98" | "windows 98" => Some(Self::Win98),
            "winme" | "windows me" => Some(Self::WinMe),
            "win2k" | "win2000" | "windows 2000" => Some(Self::Win2k),
            "winxp" | "xp" | "windows xp" => Some(Self::WinXp),
            "win7" | "windows 7" => Some(Self::Win7),
            "win81" | "win8.1" | "windows 8.1" => Some(Self::Win81),
            "win10" | "windows 10" => Some(Self::Win10),
            "win11" | "windows 11" => Some(Self::Win11),
            "reactos" => Some(Self::ReactOs),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootPhase {
    Uninitialized,
    DirectBoot,
    Smss,
    CsrssAndWininit,
    LsassAndSvchost,
    Winlogon,
    Userinit,
    ExplorerReady,
    ShuttingDown,
    Halted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootProgress {
    pub era: WindowsEra,
    pub phase: BootPhase,
    pub percent: u8,
    pub status_message: String,
    pub completed_phases: Vec<BootPhase>,
    pub errors: Vec<String>,
}

impl BootProgress {
    pub fn new(era: WindowsEra) -> Self {
        Self {
            era,
            phase: BootPhase::Uninitialized,
            percent: 0,
            status_message: format!("Ready to boot {}", era.display_name()),
            completed_phases: Vec::new(),
            errors: Vec::new(),
        }
    }

    fn advance(&mut self, phase: BootPhase, percent: u8, message: impl Into<String>) {
        self.phase = phase;
        self.percent = percent.min(100);
        self.status_message = message.into();
        if !self.completed_phases.contains(&phase) {
            self.completed_phases.push(phase);
        }
    }
}

#[derive(Debug, Clone)]
pub struct BootConfig {
    pub era: WindowsEra,
    pub machine_name: String,
    pub username: String,
    pub password: String,
    pub processor_count: u32,
    pub ram_mb: u32,
    pub boot_ini_text: Option<String>,
    pub shell_override: Option<String>,
}

impl Default for BootConfig {
    fn default() -> Self {
        Self {
            era: WindowsEra::WinXp,
            machine_name: "VIBEOS-PC".to_string(),
            username: "vibeOS User".to_string(),
            password: String::new(),
            processor_count: 2,
            ram_mb: 512,
            boot_ini_text: None,
            shell_override: None,
        }
    }
}

/// Coordinates the full Windows NT boot sequence:
/// `direct_boot -> smss -> csrss + wininit -> lsass + svchost -> winlogon -> userinit -> explorer`.
#[derive(Debug, Clone)]
pub struct SessionOrchestrator {
    pub config: BootConfig,
    pub progress: BootProgress,
    pub process_table: ProcessTable,
    pub boot_ini: Option<BootIni>,
    pub loader_block: Option<LoaderParameterBlock>,
    pub smss: SessionManager,
    pub csrss_sessions: BTreeMap<u32, CsrSubsystem>,
    pub wininit: Option<WininitState>,
    pub lsa: LsaAuthority,
    pub svchost: SvchostHost,
    pub winlogon: WinlogonSession,
    pub userinit_report: Option<UserinitReport>,
    pub explorer_pid: Option<u32>,
    pub system_token_handle: Option<u32>,
}

impl SessionOrchestrator {
    pub fn new(config: BootConfig) -> Self {
        let era = config.era;
        let interactive_session = if era.uses_wininit() { 1 } else { 0 };
        let smss = SessionManager::new(era, config.processor_count);
        let lsa = LsaAuthority::new(&config.machine_name);
        let svchost = SvchostHost::new(era.system_root(), 488);
        let winlogon = WinlogonSession::new(era, interactive_session, &config.machine_name);

        Self {
            progress: BootProgress::new(era),
            process_table: ProcessTable::new(),
            boot_ini: None,
            loader_block: None,
            smss,
            csrss_sessions: BTreeMap::new(),
            wininit: None,
            lsa,
            svchost,
            winlogon,
            userinit_report: None,
            explorer_pid: None,
            system_token_handle: None,
            config,
        }
    }

    pub fn step_direct_boot(&mut self) -> Result<&LoaderParameterBlock, String> {
        let boot_ini = match &self.config.boot_ini_text {
            Some(text) => BootIni::parse(text)?,
            None => BootIni::default_for_era(self.config.era),
        };
        let lpb = LoaderParameterBlock::from_boot_ini(
            self.config.era,
            &boot_ini,
            self.config.ram_mb,
            self.config.processor_count,
        )?;
        self.boot_ini = Some(boot_ini);
        self.loader_block = Some(lpb);
        self.progress.advance(
            BootPhase::DirectBoot,
            15,
            "NT Direct Boot parsed boot.ini and built LoaderParameterBlock",
        );
        Ok(self.loader_block.as_ref().expect("loader block set"))
    }

    pub fn step_smss(&mut self) -> ProcessRecord {
        let proc = self.smss.initialize(&mut self.process_table);
        self.progress.advance(
            BootPhase::Smss,
            30,
            format!("smss.exe (PID {}) initialized sessions and KnownDlls", proc.pid),
        );
        proc
    }

    pub fn step_csrss_and_wininit(&mut self) -> Result<(), String> {
        let smss_pid = self.smss.smss_pid.unwrap_or(260);
        let sys32 = format!("{}\\System32", self.config.era.system_root());

        for session_id in [0u32, 1u32] {
            let session_name = if session_id == 0 { "Services" } else { "Console" };
            let proc = self.process_table.spawn(
                smss_pid,
                "csrss.exe",
                format!("{}\\csrss.exe", sys32),
                format!("{}\\csrss.exe", sys32),
                session_id,
                session_name,
                true,
            );
            let mut csr = CsrSubsystem::new(proc.pid, smss_pid, session_id);
            csr.start();
            let port_name = csr.session_api_port_name.clone();
            let _ = self.smss.connect_subsystem(
                ImageSubsystemType::WindowsGui,
                port_name,
                proc.pid,
            );
            self.smss.set_session_csrss(session_id, proc.pid);
            self.csrss_sessions.insert(session_id, csr);
        }

        if self.config.era.uses_wininit() {
            let wininit_proc = self.process_table.spawn(
                smss_pid,
                "wininit.exe",
                format!("{}\\wininit.exe", sys32),
                format!("{}\\wininit.exe", sys32),
                0,
                "Services",
                true,
            );
            self.smss
                .set_session_controller(0, wininit_proc.pid, "wininit.exe");
            if let Some(csr0) = self.csrss_sessions.get_mut(&0) {
                let _ = csr0.register_process(wininit_proc.pid, "wininit.exe", smss_pid, None);
            }
            let wininit = WininitState::start(
                wininit_proc.pid,
                smss_pid,
                self.config.era,
                &mut self.process_table,
            )?;
            if let Some(csr0) = self.csrss_sessions.get_mut(&0) {
                for (pid, name) in wininit.spawned_pids() {
                    let _ = csr0.register_process(pid, name, wininit_proc.pid, None);
                }
            }
            if let Some(scm_pid) = wininit.services_pid {
                self.svchost.scm_pid = scm_pid;
            }
            self.wininit = Some(wininit);
        } else {
            let services_proc = self.process_table.spawn(
                smss_pid,
                "services.exe",
                format!("{}\\services.exe", sys32),
                format!("{}\\services.exe", sys32),
                0,
                "Services",
                true,
            );
            let lsass_proc = self.process_table.spawn(
                smss_pid,
                "lsass.exe",
                format!("{}\\lsass.exe", sys32),
                format!("{}\\lsass.exe", sys32),
                0,
                "Services",
                true,
            );
            self.svchost.scm_pid = services_proc.pid;
            if let Some(csr0) = self.csrss_sessions.get_mut(&0) {
                let _ = csr0.register_process(services_proc.pid, "services.exe", smss_pid, None);
                let _ = csr0.register_process(lsass_proc.pid, "lsass.exe", smss_pid, None);
            }
        }

        self.smss.complete_session(0, SM_STATUS_SUCCESS);
        self.smss.complete_session(1, SM_STATUS_SUCCESS);
        self.progress.advance(
            BootPhase::CsrssAndWininit,
            50,
            "csrss.exe and Session 0 startup controller active",
        );
        Ok(())
    }

    pub fn step_lsass_and_svchost(&mut self) -> Result<(), String> {
        let sys_token = self
            .lsa
            .create_service_token(SID_SYSTEM)
            .map_err(|code| format!("failed to create SYSTEM token: 0x{:08x}", code))?;
        self.system_token_handle = Some(sys_token.handle);

        self.svchost.bootstrap_default_groups(self.config.era);
        let scm_pid = self.svchost.scm_pid;
        for group in self.svchost.list_groups() {
            let proc = self.process_table.spawn(
                scm_pid,
                "svchost.exe",
                format!("{}\\System32\\svchost.exe", self.config.era.system_root()),
                group.command_line.clone(),
                0,
                "Services",
                false,
            );
            if let Some(csr0) = self.csrss_sessions.get_mut(&0) {
                let _ = csr0.register_process(proc.pid, "svchost.exe", scm_pid, None);
            }
        }

        self.progress.advance(
            BootPhase::LsassAndSvchost,
            68,
            format!(
                "lsass.exe authenticated SYSTEM and started {} svchost groups",
                self.svchost.list_groups().len()
            ),
        );
        Ok(())
    }

    pub fn step_winlogon(&mut self) -> Result<(), String> {
        let smss_pid = self.smss.smss_pid.unwrap_or(260);
        let session_id = self.winlogon.session_id;
        let session_name = if session_id == 0 { "Services" } else { "Console" };
        let sys32 = format!("{}\\System32", self.config.era.system_root());

        let wl_proc = self.process_table.spawn(
            smss_pid,
            "winlogon.exe",
            format!("{}\\winlogon.exe", sys32),
            format!("{}\\winlogon.exe", sys32),
            session_id,
            session_name,
            true,
        );
        self.smss
            .set_session_controller(session_id, wl_proc.pid, "winlogon.exe");
        if let Some(csr) = self.csrss_sessions.get_mut(&session_id) {
            let _ = csr.register_process(wl_proc.pid, "winlogon.exe", smss_pid, None);
        }
        if let Some(wininit) = &mut self.wininit {
            wininit.mark_critical(wl_proc.pid, "winlogon.exe".to_string(), session_id, true);
        }

        self.winlogon.initialize();
        let _ = self.winlogon.dispatch_sas(WLX_SAS_TYPE_CTRL_ALT_DEL);

        if self
            .lsa
            .lookup_account_by_name(&self.config.username)
            .is_none()
        {
            self.lsa
                .register_user(&self.config.username, &self.config.password, true, None);
        }
        self.winlogon
            .logon(
                &self.config.username,
                None,
                &self.config.password,
                &mut self.lsa,
            )
            .map_err(|code| format!("winlogon interactive logon failed: 0x{:08x}", code))?;

        self.progress.advance(
            BootPhase::Winlogon,
            82,
            format!(
                "winlogon.exe logged on '{}' on {}",
                self.config.username,
                self.winlogon.active_desktop_path()
            ),
        );
        Ok(())
    }

    pub fn step_userinit(&mut self) -> Result<&UserinitReport, String> {
        let report = self
            .winlogon
            .activate_user_shell(self.config.shell_override.as_deref())?;
        self.userinit_report = Some(report);
        self.progress.advance(
            BootPhase::Userinit,
            92,
            "userinit.exe loaded user profile and ran startup hooks",
        );
        Ok(self.userinit_report.as_ref().expect("userinit report set"))
    }

    pub fn step_explorer(&mut self) -> Result<u32, String> {
        let report = self
            .userinit_report
            .as_ref()
            .ok_or_else(|| "userinit must complete before shell launch".to_string())?;
        let session_id = self.winlogon.session_id;
        let session_name = if session_id == 0 { "Services" } else { "Console" };
        let parent_pid = self
            .smss
            .sessions
            .get(&session_id)
            .and_then(|s| s.controller_pid)
            .unwrap_or(260);
        let shell_proc = self.process_table.spawn(
            parent_pid,
            report.shell_executable.clone(),
            report.shell_path.clone(),
            report.shell_path.clone(),
            session_id,
            session_name,
            false,
        );
        if let Some(csr) = self.csrss_sessions.get_mut(&session_id) {
            let _ = csr.register_process(
                shell_proc.pid,
                report.shell_executable.clone(),
                parent_pid,
                None,
            );
        }
        self.explorer_pid = Some(shell_proc.pid);
        self.progress.advance(
            BootPhase::ExplorerReady,
            100,
            format!(
                "{} (PID {}) ready on {}",
                report.shell_executable,
                shell_proc.pid,
                self.winlogon.active_desktop_path()
            ),
        );
        Ok(shell_proc.pid)
    }

    pub fn boot_all(&mut self) -> Result<&BootProgress, String> {
        self.step_direct_boot()?;
        let _ = self.step_smss();
        self.step_csrss_and_wininit()?;
        self.step_lsass_and_svchost()?;
        self.step_winlogon()?;
        let _ = self.step_userinit()?;
        let _ = self.step_explorer()?;
        Ok(&self.progress)
    }

    pub fn shutdown(&mut self, force: bool) -> CsrShutdownResult {
        self.progress
            .advance(BootPhase::ShuttingDown, 100, "Shutting down interactive session");
        let session_id = self.winlogon.session_id;
        let result = self
            .csrss_sessions
            .get(&session_id)
            .map(|csr| csr.shutdown_session(ENDSESSION_NONE, force))
            .unwrap_or(CsrShutdownResult {
                status: CSR_STATUS_SUCCESS,
                session_id,
                completed: true,
                aborted_by_pid: None,
                ordered_pids: Vec::new(),
                events: Vec::new(),
            });
        if result.completed {
            self.winlogon.shutdown(&mut self.lsa);
            for csr in self.csrss_sessions.values_mut() {
                csr.stop();
            }
            self.progress
                .advance(BootPhase::Halted, 100, "System halted cleanly");
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_boot_sequence_win10_and_shutdown() {
        let mut orch = SessionOrchestrator::new(BootConfig {
            era: WindowsEra::Win10,
            machine_name: "VIBEOS-10".to_string(),
            ..BootConfig::default()
        });
        let progress = orch.boot_all().expect("full Win10 boot");
        assert_eq!(progress.phase, BootPhase::ExplorerReady);
        assert_eq!(progress.percent, 100);
        assert!(orch.loader_block.is_some());
        assert!(orch.wininit.is_some());
        assert!(orch.explorer_pid.is_some());
        assert_eq!(orch.winlogon.session_id, 1);
        assert_eq!(orch.winlogon.active_desktop_path(), "WinSta0\\Default");
        assert_eq!(
            orch.userinit_report.as_ref().unwrap().shell_executable,
            "explorer.exe"
        );

        let shutdown = orch.shutdown(false);
        assert!(shutdown.completed);
        assert_eq!(orch.progress.phase, BootPhase::Halted);
    }

    #[test]
    fn full_boot_sequence_across_all_eras() {
        for &era in WindowsEra::ALL {
            let mut orch = SessionOrchestrator::new(BootConfig {
                era,
                ..BootConfig::default()
            });
            let progress = orch.boot_all().expect("boot era");
            assert_eq!(progress.phase, BootPhase::ExplorerReady);
            let report = orch.userinit_report.as_ref().expect("userinit report");
            assert_eq!(report.shell_executable, era.shell_executable());
            assert_eq!(orch.wininit.is_some(), era.uses_wininit());
        }
    }

    #[test]
    fn windows_era_parsing_and_metadata() {
        assert_eq!(WindowsEra::parse("WinXP"), Some(WindowsEra::WinXp));
        assert_eq!(WindowsEra::parse("win8.1"), Some(WindowsEra::Win81));
        assert_eq!(WindowsEra::parse("ReactOS"), Some(WindowsEra::ReactOs));
        assert_eq!(WindowsEra::Win31.shell_executable(), "progman.exe");
        assert!(!WindowsEra::Win98.is_nt_based());
        assert!(WindowsEra::WinNt351.is_nt_based());
    }
}
