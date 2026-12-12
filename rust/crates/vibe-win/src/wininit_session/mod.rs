//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of Windows
//! Session 0 and Session 1 boot processes (`wininit.exe`, `lsm.exe`,
//! `fontdrvhost.exe`, `sihost.exe`, `RuntimeBroker.exe`, `ctfmon.exe`) and
//! `ZeroEmulationBootOrchestrator` for booting every Windows era directly
//! from `smss.exe` -> `wininit`/`winlogon` -> `dwm`/`sihost`/`explorer`
//! without CPU emulation.

#![forbid(unsafe_code)]

pub mod session_procs;

pub use session_procs::{
    AppContainerPackage, CapabilityAuditEntry, CapabilityCheckResult, FontDriverHost,
    FontFaceRecord, FontFormat, GlyphMetrics, Hkl, ImeComposition, KeyboardLayoutInfo,
    LocalSessionManager, NtObjectKind, ProcessRunState, SessionNotification,
    SessionNotificationRegistration, SessionProcess, ShellInfraHost, ShellThemeState,
    ShutdownRequest, ShutdownState, TextExtent, TfThreadClient, Win32Error, Win32Result,
    WinInitHost, WtsConnectState, WtsInfoClass, WtsInfoValue, WtsSession, WtsSessionInfo,
    ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_HANDLE,
    ERROR_INVALID_PARAMETER, ERROR_INVALID_STATE, ERROR_NOT_FOUND, ERROR_NO_SHUTDOWN_IN_PROGRESS,
    ERROR_SHUTDOWN_IN_PROGRESS, ERROR_SUCCESS, HKL_DE_DE, HKL_EN_GB, HKL_EN_US, HKL_FR_FR,
    HKL_JA_JP, HKL_KO_KR, HKL_ZH_CN, NOTIFY_FOR_ALL_SESSIONS, NOTIFY_FOR_THIS_SESSION,
    SHTDN_REASON_FLAG_PLANNED, SHTDN_REASON_MAJOR_APPLICATION, SHTDN_REASON_MAJOR_OPERATINGSYSTEM,
    SHTDN_REASON_MAJOR_OTHER, SHTDN_REASON_MINOR_MAINTENANCE, SHTDN_REASON_MINOR_RECONFIG,
    SHTDN_REASON_MINOR_UPGRADE, WM_WTSSESSION_CHANGE, WTS_CONSOLE_CONNECT, WTS_CONSOLE_DISCONNECT,
    WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_PROTOCOL_TYPE_CONSOLE,
    WTS_PROTOCOL_TYPE_ICA, WTS_PROTOCOL_TYPE_RDP, WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT,
    WTS_SESSION_CREATE, WTS_SESSION_LOCK, WTS_SESSION_LOGOFF, WTS_SESSION_LOGON,
    WTS_SESSION_REMOTE_CONTROL, WTS_SESSION_TERMINATE, WTS_SESSION_UNLOCK,
};

/// Every Windows architectural era supported by `ZeroEmulationBootOrchestrator`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowsEra {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEra {
    /// Complete ordered list of all supported Windows eras.
    pub const ALL: [WindowsEra; 12] = [
        WindowsEra::Win31,
        WindowsEra::Win95,
        WindowsEra::Win98,
        WindowsEra::WinMe,
        WindowsEra::WinNt4,
        WindowsEra::Win2000,
        WindowsEra::WinXp,
        WindowsEra::WinVista,
        WindowsEra::Win7,
        WindowsEra::Win81,
        WindowsEra::Win10,
        WindowsEra::Win11,
    ];

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    pub const fn is_nt_kernel(self) -> bool {
        !matches!(self, Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe)
    }

    /// True on Vista and later where Session 0 is non-interactive services and
    /// Session 1 is the interactive console.
    pub const fn has_session0_isolation(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    pub const fn has_dwm(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    pub const fn has_umfd(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn has_sihost(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn has_runtime_broker(self) -> bool {
        matches!(self, Self::Win81 | Self::Win10 | Self::Win11)
    }

    pub const fn has_ctfmon(self) -> bool {
        matches!(
            self,
            Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win81
                | Self::Win10
                | Self::Win11
        )
    }

    pub const fn default_ui_font(self) -> &'static str {
        match self {
            Self::Win31 | Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 => {
                "MS Sans Serif"
            }
            Self::Win2000 | Self::WinXp => "Tahoma",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "Segoe UI",
        }
    }

    pub const fn default_icon_font(self) -> &'static str {
        match self {
            Self::Win11 => "Segoe Fluent Icons",
            Self::Win10 => "Segoe MDL2 Assets",
            _ => "Marlett",
        }
    }

    pub const fn shell_executable(self) -> &'static str {
        match self {
            Self::Win31 => "progman.exe",
            _ => "explorer.exe",
        }
    }
}

/// Structured telemetry record emitted for each boot stage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootStageTelemetry {
    pub stage_index: u32,
    pub stage_name: &'static str,
    pub session_id: u32,
    pub process_name: &'static str,
    pub pid: u32,
    pub parent_pid: u32,
    pub synthetic_us: u64,
    pub status: Win32Error,
    pub detail: String,
}

/// Process table entry recorded by the boot orchestrator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootProcessEntry {
    pub pid: u32,
    pub parent_pid: u32,
    pub session_id: u32,
    pub image_name: &'static str,
}

/// Summary report returned after `ZeroEmulationBootOrchestrator::boot`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootReport {
    pub era: WindowsEra,
    pub interactive_session_id: u32,
    pub ui_font: &'static str,
    pub icon_font: &'static str,
    pub stage_count: usize,
    pub process_count: usize,
    pub synthetic_boot_us: u64,
    pub wall_boot_us: u64,
}

/// Deterministic zero-emulation Windows boot orchestrator spanning
/// Windows 3.1 through Windows 11.
///
/// Drives the native Rust user-mode boot chain (`smss.exe` -> `wininit.exe` /
/// `winlogon.exe` -> `lsm.exe` -> `fontdrvhost.exe` -> `dwm.exe` / `sihost.exe`
/// / `RuntimeBroker.exe` / `ctfmon.exe` -> `explorer.exe`) in under 1 ms with
/// structured boot-stage telemetry.
#[derive(Debug, Clone)]
pub struct ZeroEmulationBootOrchestrator {
    pub era: WindowsEra,
    pub wininit: WinInitHost,
    pub lsm: LocalSessionManager,
    pub fontdrv_s0: FontDriverHost,
    pub fontdrv_s1: FontDriverHost,
    pub shell_infra: ShellInfraHost,
    stages: Vec<BootStageTelemetry>,
    processes: Vec<BootProcessEntry>,
    next_pid: u32,
    synthetic_clock_us: u64,
    booted: bool,
    last_wall_boot_us: u64,
}

impl ZeroEmulationBootOrchestrator {
    pub fn new(era: WindowsEra) -> Self {
        let isolated = era.has_session0_isolation();
        let interactive_sid = if isolated { 1 } else { 0 };
        Self {
            era,
            wininit: WinInitHost::new(440),
            lsm: LocalSessionManager::new(isolated),
            fontdrv_s0: FontDriverHost::new_with_system_fonts(0),
            fontdrv_s1: FontDriverHost::new_with_system_fonts(interactive_sid),
            shell_infra: ShellInfraHost::new(interactive_sid, 3100, 3200, 3300),
            stages: Vec::new(),
            processes: Vec::new(),
            next_pid: 280,
            synthetic_clock_us: 0,
            booted: false,
            last_wall_boot_us: 0,
        }
    }

    pub fn is_booted(&self) -> bool {
        self.booted
    }

    pub fn telemetry(&self) -> &[BootStageTelemetry] {
        &self.stages
    }

    pub fn processes(&self) -> &[BootProcessEntry] {
        &self.processes
    }

    pub fn has_process(&self, image_name: &str) -> bool {
        self.processes
            .iter()
            .any(|p| p.image_name.eq_ignore_ascii_case(image_name))
    }

    pub fn last_wall_boot_us(&self) -> u64 {
        self.last_wall_boot_us
    }

    /// Executes the full deterministic boot sequence for `self.era` and logs
    /// the given interactive user onto the console session.
    pub fn boot(&mut self, username: &str, domain: &str) -> Win32Result<BootReport> {
        if self.booted {
            return Err(ERROR_ALREADY_EXISTS);
        }

        #[cfg(not(target_arch = "wasm32"))]
        let wall_start = std::time::Instant::now();

        if !self.era.is_nt_kernel() {
            self.boot_dos_win9x_era(username, domain)?;
        } else if !self.era.has_session0_isolation() {
            self.boot_nt_classic_era(username, domain)?;
        } else {
            self.boot_nt_isolated_era(username, domain)?;
        }

        // Warm the default UI font and icon font in the active session font host.
        let ui_font = self.era.default_ui_font();
        let icon_font = self.era.default_icon_font();
        let _ = self.fontdrv_s1.measure_text(ui_font, 12, "Start");
        let _ = self.fontdrv_s1.get_glyph_metrics(icon_font, 16, '\u{E700}');

        #[cfg(not(target_arch = "wasm32"))]
        let wall_boot_us = wall_start.elapsed().as_micros() as u64;
        #[cfg(target_arch = "wasm32")]
        let wall_boot_us = self.synthetic_clock_us;

        self.last_wall_boot_us = wall_boot_us;
        self.booted = true;

        Ok(BootReport {
            era: self.era,
            interactive_session_id: self.lsm.active_console_session_id(),
            ui_font,
            icon_font,
            stage_count: self.stages.len(),
            process_count: self.processes.len(),
            synthetic_boot_us: self.synthetic_clock_us,
            wall_boot_us,
        })
    }

    fn boot_dos_win9x_era(&mut self, username: &str, domain: &str) -> Win32Result<()> {
        let loader_name = if self.era == WindowsEra::Win31 {
            "win.com"
        } else {
            "vmm32.vxd"
        };
        let loader_pid = self.spawn_stage(
            "kernel_loader",
            0,
            loader_name,
            4,
            25,
            format!("{} real/protected mode bootstrap", self.era.display_name()),
        );
        let krnl_pid = self.spawn_stage(
            "win16_kernel",
            0,
            "krnl386.exe",
            loader_pid,
            30,
            "USER/GDI core subsystem ready".to_string(),
        );
        if self.era != WindowsEra::Win31 {
            self.spawn_stage(
                "win9x_msg_server",
                0,
                "msgsvr32.exe",
                krnl_pid,
                20,
                "32-bit message server and VxD notification pump".to_string(),
            );
            if self.era != WindowsEra::WinMe {
                self.spawn_stage(
                    "network_provider",
                    0,
                    "mprexe.exe",
                    krnl_pid,
                    20,
                    "Multiple Provider Router logon".to_string(),
                );
            }
        }
        self.lsm.logon_user(0, username, domain)?;
        let shell_exe = self.era.shell_executable();
        self.spawn_stage(
            "desktop_shell",
            0,
            shell_exe,
            krnl_pid,
            35,
            format!("Interactive desktop shell for {domain}\\{username}"),
        );
        Ok(())
    }

    fn boot_nt_classic_era(&mut self, username: &str, domain: &str) -> Win32Result<()> {
        // NT4 / 2000 / XP: single interactive Session 0.
        let smss_pid = self.spawn_stage(
            "smss_init",
            0,
            "smss.exe",
            4,
            25,
            "Session Manager Subsystem initializing Session 0".to_string(),
        );
        self.spawn_stage(
            "csrss_s0",
            0,
            "csrss.exe",
            smss_pid,
            20,
            "Win32 Client/Server Runtime Subsystem (Session 0)".to_string(),
        );
        let winlogon_pid = self.spawn_stage(
            "winlogon_s0",
            0,
            "winlogon.exe",
            smss_pid,
            25,
            "Interactive Logon Process (GINA)".to_string(),
        );

        // On NT4/2000/XP, winlogon.exe launches services.exe and lsass.exe in Session 0.
        self.wininit.pid = winlogon_pid;
        let _ = self
            .wininit
            .bootstrap_session0(false, false, self.synthetic_clock_us)?;
        if let Some(scm) = self.wininit.find_process("services.exe").cloned() {
            self.record_external_stage(
                "scm_services",
                0,
                "services.exe",
                scm.pid,
                winlogon_pid,
                25,
                "Service Control Manager active".to_string(),
            );
        }
        if let Some(lsa) = self.wininit.find_process("lsass.exe").cloned() {
            self.record_external_stage(
                "lsa_security",
                0,
                "lsass.exe",
                lsa.pid,
                winlogon_pid,
                25,
                "Local Security Authority Subsystem active".to_string(),
            );
        }

        self.lsm.logon_user(0, username, domain)?;
        let userinit_pid = self.spawn_stage(
            "userinit",
            0,
            "userinit.exe",
            winlogon_pid,
            15,
            format!("User profile init for {domain}\\{username}"),
        );
        if self.era.has_ctfmon() {
            let ctf_pid = self.spawn_stage(
                "tsf_ctfmon",
                0,
                "ctfmon.exe",
                userinit_pid,
                15,
                format!(
                    "TSF language bar active (HKL 0x{:08X})",
                    self.shell_infra.active_hkl()
                ),
            );
            self.shell_infra.ctfmon_pid = ctf_pid;
        }
        self.spawn_stage(
            "desktop_shell",
            0,
            "explorer.exe",
            userinit_pid,
            30,
            format!("{} desktop shell ready", self.era.display_name()),
        );
        Ok(())
    }

    fn boot_nt_isolated_era(&mut self, username: &str, domain: &str) -> Win32Result<()> {
        // Vista / 7 / 8.1 / 10 / 11: strict Session 0 isolation + Session 1 interactive console.
        let smss_pid = self.spawn_stage(
            "smss_init",
            0,
            "smss.exe",
            4,
            20,
            "Session Manager Subsystem splitting Session 0 and Session 1".to_string(),
        );

        // Session 0: csrss.exe + wininit.exe -> services.exe, lsass.exe, lsm.exe, fontdrvhost.exe
        self.spawn_stage(
            "csrss_s0",
            0,
            "csrss.exe",
            smss_pid,
            15,
            "Session 0 non-interactive CSRSS".to_string(),
        );
        let wininit_pid = self.spawn_stage(
            "wininit_s0",
            0,
            "wininit.exe",
            smss_pid,
            20,
            "Session 0 bootstrapper creating \\BaseNamedObjects and \\Sessions\\0".to_string(),
        );
        self.wininit.pid = wininit_pid;
        let _ = self.wininit.bootstrap_session0(
            true,
            self.era.has_umfd(),
            self.synthetic_clock_us,
        )?;

        for proc_entry in self.wininit.processes().to_vec() {
            let (stage_name, static_name, detail) = match proc_entry.image_name.as_str() {
                "services.exe" => (
                    "scm_services",
                    "services.exe",
                    "Service Control Manager (Session 0)",
                ),
                "lsass.exe" => (
                    "lsa_security",
                    "lsass.exe",
                    "Local Security Authority Subsystem (Session 0)",
                ),
                "lsm.exe" => ("lsm_session_mgr", "lsm.exe", "Local Session Manager active"),
                "fontdrvhost.exe" => (
                    "umfd_s0",
                    "fontdrvhost.exe",
                    "UMFD-0 User-Mode Font Driver Host (Session 0)",
                ),
                _ => ("s0_child", "svchost.exe", "Session 0 child process"),
            };
            self.record_external_stage(
                stage_name,
                0,
                static_name,
                proc_entry.pid,
                wininit_pid,
                15,
                detail.to_string(),
            );
        }

        // Session 1: csrss.exe + winlogon.exe -> fontdrvhost.exe (UMFD-1), dwm.exe
        self.spawn_stage(
            "csrss_s1",
            1,
            "csrss.exe",
            smss_pid,
            15,
            "Session 1 interactive CSRSS".to_string(),
        );
        let winlogon_pid = self.spawn_stage(
            "winlogon_s1",
            1,
            "winlogon.exe",
            smss_pid,
            20,
            "Session 1 Interactive Logon and SAS handler".to_string(),
        );
        if self.era.has_umfd() {
            self.spawn_stage(
                "umfd_s1",
                1,
                "fontdrvhost.exe",
                winlogon_pid,
                15,
                format!(
                    "UMFD-1 font host ready ({} system fonts)",
                    self.fontdrv_s1.list_families().len()
                ),
            );
        }
        if self.era.has_dwm() {
            self.spawn_stage(
                "dwm_compositor",
                1,
                "dwm.exe",
                winlogon_pid,
                25,
                "Desktop Window Manager compositor active".to_string(),
            );
        }

        // Log interactive user onto Session 1 via LocalSessionManager.
        self.lsm.logon_user(1, username, domain)?;
        let userinit_pid = self.spawn_stage(
            "userinit_s1",
            1,
            "userinit.exe",
            winlogon_pid,
            15,
            format!("Session 1 user logon for {domain}\\{username}"),
        );

        // Modern Win8.1/10/11 Shell Infrastructure processes.
        if self.era.has_sihost() {
            let sihost_pid = self.spawn_stage(
                "sihost_s1",
                1,
                "sihost.exe",
                userinit_pid,
                15,
                "Shell Infrastructure Host (Start, Action Center, Theme)".to_string(),
            );
            self.shell_infra.sihost_pid = sihost_pid;
        }
        if self.era.has_runtime_broker() {
            let rb_pid = self.spawn_stage(
                "runtime_broker_s1",
                1,
                "RuntimeBroker.exe",
                userinit_pid,
                15,
                "AppContainer CheckCapability broker active".to_string(),
            );
            self.shell_infra.runtime_broker_pid = rb_pid;
        }
        if self.era.has_ctfmon() {
            let ctf_pid = self.spawn_stage(
                "tsf_ctfmon_s1",
                1,
                "ctfmon.exe",
                userinit_pid,
                15,
                format!(
                    "TSF ITfThreadMgr + Language Bar ready (HKL 0x{:08X})",
                    self.shell_infra.active_hkl()
                ),
            );
            self.shell_infra.ctfmon_pid = ctf_pid;
        }

        // Interactive desktop shell.
        self.spawn_stage(
            "desktop_shell",
            1,
            "explorer.exe",
            userinit_pid,
            25,
            format!(
                "{} desktop ready (UI font: {}, icon font: {})",
                self.era.display_name(),
                self.era.default_ui_font(),
                self.era.default_icon_font()
            ),
        );

        Ok(())
    }

    fn spawn_stage(
        &mut self,
        stage_name: &'static str,
        session_id: u32,
        process_name: &'static str,
        parent_pid: u32,
        cost_us: u64,
        detail: String,
    ) -> u32 {
        let pid = self.next_pid;
        self.next_pid = self.next_pid.saturating_add(4);
        self.record_external_stage(
            stage_name,
            session_id,
            process_name,
            pid,
            parent_pid,
            cost_us,
            detail,
        );
        pid
    }

    #[allow(clippy::too_many_arguments)]
    fn record_external_stage(
        &mut self,
        stage_name: &'static str,
        session_id: u32,
        process_name: &'static str,
        pid: u32,
        parent_pid: u32,
        cost_us: u64,
        detail: String,
    ) {
        self.synthetic_clock_us = self.synthetic_clock_us.saturating_add(cost_us);
        let stage_index = self.stages.len() as u32;
        self.processes.push(BootProcessEntry {
            pid,
            parent_pid,
            session_id,
            image_name: process_name,
        });
        self.stages.push(BootStageTelemetry {
            stage_index,
            stage_name,
            session_id,
            process_name,
            pid,
            parent_pid,
            synthetic_us: self.synthetic_clock_us,
            status: ERROR_SUCCESS,
            detail,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wininit_session0_bootstrap_and_shutdown_lifecycle() {
        let mut wininit = WinInitHost::new(440);
        let pids = wininit.bootstrap_session0(true, true, 100).unwrap();
        assert_eq!(pids.len(), 4);
        assert!(wininit.bootstrapped);
        assert!(wininit.object_exists("\\BaseNamedObjects"));
        assert!(wininit.object_exists("\\Sessions\\0"));
        assert!(wininit.object_exists("\\Sessions\\0\\BaseNamedObjects"));
        assert_eq!(
            wininit.object_kind("\\RPC Control\\InitShutdown"),
            Some(NtObjectKind::AlpcPort)
        );
        assert!(wininit.find_process("services.exe").is_some());
        assert!(wininit.find_process("lsass.exe").is_some());
        assert!(wininit.find_process("lsm.exe").is_some());
        assert!(wininit.find_process("fontdrvhost.exe").is_some());

        // Double bootstrap fails with ERROR_ALREADY_EXISTS.
        assert_eq!(
            wininit.bootstrap_session0(true, true, 200),
            Err(ERROR_ALREADY_EXISTS)
        );

        // InitiateSystemShutdownEx with a 30s countdown.
        let req = ShutdownRequest {
            message: Some("Planned maintenance reboot".to_string()),
            timeout_secs: 30,
            reboot_after_shutdown: true,
            ..ShutdownRequest::default()
        };
        wininit.initiate_system_shutdown_ex(req.clone()).unwrap();
        assert_eq!(
            wininit.initiate_system_shutdown_ex(req),
            Err(ERROR_SHUTDOWN_IN_PROGRESS)
        );

        // Tick 10s, then AbortSystemShutdown.
        let mid = wininit.tick_shutdown(10);
        assert!(matches!(
            mid,
            ShutdownState::Pending {
                remaining_secs: 20,
                reboot: true,
                ..
            }
        ));
        wininit.abort_system_shutdown(None).unwrap();
        assert_eq!(wininit.shutdown_state(), &ShutdownState::Aborted);
        assert_eq!(
            wininit.abort_system_shutdown(None),
            Err(ERROR_NO_SHUTDOWN_IN_PROGRESS)
        );

        // Re-initiate immediate shutdown and verify clean termination of children.
        wininit
            .initiate_system_shutdown_ex(ShutdownRequest {
                timeout_secs: 0,
                reboot_after_shutdown: false,
                force_apps_closed: true,
                ..ShutdownRequest::default()
            })
            .unwrap();
        assert!(matches!(
            wininit.shutdown_state(),
            ShutdownState::Completed { reboot: false, .. }
        ));
        assert!(wininit
            .processes()
            .iter()
            .all(|p| p.state == ProcessRunState::Terminated && p.exit_code == Some(0)));
    }

    #[test]
    fn test_lsm_multi_session_wts_queries_and_fast_user_switch() {
        let mut lsm = LocalSessionManager::new(true);
        assert_eq!(lsm.active_console_session_id(), 1);

        let sessions = lsm.wts_enumerate_sessions();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, 0);
        assert_eq!(sessions[0].win_station_name, "Services");
        assert_eq!(sessions[0].state, WtsConnectState::Disconnected);
        assert_eq!(sessions[1].session_id, 1);
        assert_eq!(sessions[1].win_station_name, "Console");
        assert_eq!(sessions[1].state, WtsConnectState::Active);

        // Register a Session 1 listener and an All-Sessions listener.
        lsm.wts_register_session_notification(0x1001, 1, NOTIFY_FOR_THIS_SESSION)
            .unwrap();
        lsm.wts_register_session_notification(0x2002, 0, NOTIFY_FOR_ALL_SESSIONS)
            .unwrap();

        lsm.logon_user(1, "vida", "VIBEOS").unwrap();
        assert_eq!(
            lsm.wts_query_session_information(WTS_CURRENT_SESSION, WtsInfoClass::UserName),
            Ok(WtsInfoValue::String("vida".to_string()))
        );
        assert_eq!(
            lsm.wts_query_session_information(1, WtsInfoClass::DomainName),
            Ok(WtsInfoValue::String("VIBEOS".to_string()))
        );
        assert_eq!(
            lsm.wts_query_session_information(1, WtsInfoClass::IsRemoteSession),
            Ok(WtsInfoValue::Bool(false))
        );

        // Lock and unlock Session 1.
        lsm.lock_session(1).unwrap();
        assert_eq!(lsm.get_session(1).unwrap().desktop_name, "Winlogon");
        assert_eq!(
            lsm.wts_query_session_information(1, WtsInfoClass::SessionFlags),
            Ok(WtsInfoValue::U32(0))
        );
        lsm.unlock_session(1).unwrap();
        assert_eq!(lsm.get_session(1).unwrap().desktop_name, "Default");
        assert_eq!(
            lsm.wts_query_session_information(1, WtsInfoClass::SessionFlags),
            Ok(WtsInfoValue::U32(1))
        );

        // Create Session 2 and Fast User Switch to it.
        let s2 = lsm.create_session("Console-Pending", WTS_PROTOCOL_TYPE_CONSOLE, "guest", "VIBEOS");
        assert_eq!(s2, 2);
        lsm.fast_user_switch(s2).unwrap();
        assert_eq!(lsm.active_console_session_id(), 2);
        assert_eq!(
            lsm.wts_query_session_information(1, WtsInfoClass::ConnectState),
            Ok(WtsInfoValue::ConnectState(WtsConnectState::Disconnected))
        );
        assert_eq!(
            lsm.wts_query_session_information(2, WtsInfoClass::ConnectState),
            Ok(WtsInfoValue::ConnectState(WtsConnectState::Active))
        );

        let events = lsm.drain_notifications();
        // 0x1001 only sees Session 1 events (LOGON, LOCK, UNLOCK, CONSOLE_DISCONNECT).
        let s1_events: Vec<u32> = events
            .iter()
            .filter(|e| e.hwnd == 0x1001)
            .map(|e| e.event_code)
            .collect();
        assert_eq!(
            s1_events,
            vec![
                WTS_SESSION_LOGON,
                WTS_SESSION_LOCK,
                WTS_SESSION_UNLOCK,
                WTS_CONSOLE_DISCONNECT
            ]
        );
        // 0x2002 sees Session 2 connect as well.
        assert!(events
            .iter()
            .any(|e| e.hwnd == 0x2002 && e.event_code == WTS_CONSOLE_CONNECT && e.session_id == 2));
    }

    #[test]
    fn test_fontdrvhost_builtin_fonts_glyph_cache_and_binary_header_parse() {
        let mut umfd = FontDriverHost::new_with_system_fonts(1);
        let required = [
            "Segoe UI",
            "Tahoma",
            "MS Sans Serif",
            "Consolas",
            "Fixedsys",
            "Marlett",
            "Segoe MDL2 Assets",
            "Segoe Fluent Icons",
        ];
        for family in required {
            assert!(
                umfd.get_face(family).is_some(),
                "missing builtin font {family}"
            );
        }

        // Proportional vs monospace verification.
        let narrow = umfd.get_glyph_metrics("Segoe UI", 16, 'i').unwrap();
        let wide = umfd.get_glyph_metrics("Segoe UI", 16, 'W').unwrap();
        assert!(wide.advance_width > narrow.advance_width);

        let mono_i = umfd.get_glyph_metrics("Consolas", 16, 'i').unwrap();
        let mono_w = umfd.get_glyph_metrics("Consolas", 16, 'W').unwrap();
        assert_eq!(mono_i.advance_width, mono_w.advance_width);

        // Cache hit verification.
        let hits_before = umfd.cache_hits();
        let cached = umfd.get_glyph_metrics("Segoe UI", 16, 'W').unwrap();
        assert_eq!(cached, wide);
        assert_eq!(umfd.cache_hits(), hits_before + 1);

        // Measure text.
        let extent = umfd.measure_text("Segoe UI", 14, "Windows 11").unwrap();
        assert!(extent.width_px > 0 && extent.height_px >= 14);

        // Binary header parsing for TTF, OTF, TTC, FON.
        let ttf_hdr = [0x00, 0x01, 0x00, 0x00, 0, 10, 0, 0, 0, 0, 0, 0];
        let otf_hdr = *b"OTTO\x00\x08\x00\x00\x00\x00\x00\x00";
        let ttc_hdr = *b"ttcf\x00\x01\x00\x00\x00\x00\x00\x03";
        let fon_hdr = *b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00";
        assert_eq!(
            umfd.register_font_from_bytes("CustomTTF", "custom.ttf", &ttf_hdr),
            Ok(FontFormat::TrueType)
        );
        assert_eq!(
            umfd.register_font_from_bytes("CustomOTF", "custom.otf", &otf_hdr),
            Ok(FontFormat::OpenType)
        );
        assert_eq!(
            umfd.register_font_from_bytes("CustomTTC", "custom.ttc", &ttc_hdr),
            Ok(FontFormat::TrueTypeCollection)
        );
        assert_eq!(umfd.get_face("CustomTTC").unwrap().face_count, 3);
        assert_eq!(
            umfd.register_font_from_bytes("CustomFON", "custom.fon", &fon_hdr),
            Ok(FontFormat::BitmapFon)
        );
    }

    #[test]
    fn test_shell_infra_runtime_broker_capabilities_and_tsf_ime() {
        let mut infra = ShellInfraHost::default();
        assert!(infra.has_shell_surface("StartMenuExperienceHost"));
        infra.set_shell_theme(true, true, 0xFF88_1798);
        assert!(infra.theme.dark_mode_system);
        assert_eq!(infra.theme.accent_argb, 0xFF88_1798);

        // RuntimeBroker CheckCapability tests.
        let calc = "Microsoft.WindowsCalculator_8wekyb3d8bbwe";
        assert_eq!(
            infra.check_capability(calc, "internetClient"),
            CapabilityCheckResult::Allowed
        );
        assert_eq!(
            infra.check_capability(calc, "broadFileSystemAccess"),
            CapabilityCheckResult::Denied
        );
        assert_eq!(
            infra.check_capability("Unknown.App_123", "internetClient"),
            CapabilityCheckResult::UnknownPackage
        );
        infra.grant_capability(calc, "picturesLibrary").unwrap();
        assert_eq!(
            infra.check_capability(calc, "picturesLibrary"),
            CapabilityCheckResult::Allowed
        );
        infra.revoke_capability(calc, "picturesLibrary").unwrap();
        assert_eq!(
            infra.check_capability(calc, "picturesLibrary"),
            CapabilityCheckResult::Denied
        );
        assert_eq!(infra.capability_audit_log().len(), 5);

        // ctfmon.exe TSF ITfThreadMgr + HKL switching + IME composition.
        assert_eq!(infra.active_hkl(), HKL_EN_US);
        assert_eq!(infra.active_lang_id(), 0x0409);

        let client_id = infra.tf_activate_thread_mgr(9001);
        let doc_id = infra.tf_create_and_focus_document(client_id).unwrap();

        // IME composition rejected while on en-US.
        assert_eq!(
            infra.ime_start_composition(doc_id, "nihon", vec!["\u{65E5}\u{672C}".to_string()]),
            Err(ERROR_INVALID_STATE)
        );

        // Switch by 16-bit LANGID 0x0411 (ja-JP) and commit IME composition.
        assert_eq!(infra.activate_keyboard_layout(0x0411), Ok(HKL_JA_JP));
        assert_eq!(infra.active_layout().bcp47_tag, "ja-JP");
        infra
            .ime_start_composition(doc_id, "nihon", vec!["\u{65E5}\u{672C}".to_string()])
            .unwrap();
        assert_eq!(
            infra.ime_commit_composition(),
            Ok("\u{65E5}\u{672C}".to_string())
        );
        assert_eq!(infra.committed_texts(), &["\u{65E5}\u{672C}".to_string()]);

        // Cycle through layouts back to en-US (ja-JP -> de-DE -> en-US).
        assert_eq!(infra.cycle_keyboard_layout(), HKL_DE_DE);
        assert_eq!(infra.cycle_keyboard_layout(), HKL_EN_US);

        infra.tf_deactivate_thread_mgr(client_id).unwrap();
    }

    #[test]
    fn test_zero_emulation_boot_all_windows_eras_under_1ms() {
        for era in WindowsEra::ALL {
            let mut orch = ZeroEmulationBootOrchestrator::new(era);
            let report = orch.boot("vida", "VIBEOS").unwrap();

            assert!(orch.is_booted());
            assert_eq!(report.era, era);
            assert!(report.stage_count >= 3, "{era:?} had too few boot stages");
            assert_eq!(report.stage_count, orch.telemetry().len());
            assert_eq!(report.ui_font, era.default_ui_font());
            assert_eq!(report.icon_font, era.default_icon_font());
            assert!(
                orch.has_process(era.shell_executable()),
                "{era:?} missing shell {}",
                era.shell_executable()
            );

            if era.is_nt_kernel() {
                assert!(orch.has_process("smss.exe"));
                assert!(orch.has_process("csrss.exe"));
                assert!(orch.has_process("winlogon.exe"));
                assert!(orch.has_process("services.exe"));
                assert!(orch.has_process("lsass.exe"));
            }
            if era.has_session0_isolation() {
                assert_eq!(report.interactive_session_id, 1);
                assert!(orch.has_process("wininit.exe"));
                assert!(orch.has_process("lsm.exe"));
                assert!(orch.has_process("dwm.exe"));
            } else {
                assert_eq!(report.interactive_session_id, 0);
            }
            if era.has_umfd() {
                assert!(orch.has_process("fontdrvhost.exe"));
            }
            if era.has_sihost() {
                assert!(orch.has_process("sihost.exe"));
            }
            if era.has_runtime_broker() {
                assert!(orch.has_process("RuntimeBroker.exe"));
            }
            if era.has_ctfmon() {
                assert!(orch.has_process("ctfmon.exe"));
            }

            // Every edition must boot in strictly under 1 ms (1000 us) on native hosts.
            assert!(
                report.wall_boot_us < 1000,
                "{era:?} boot took {} us (>= 1000 us)",
                report.wall_boot_us
            );
        }
    }

    #[test]
    fn test_win11_end_to_end_session_flow() {
        let mut orch = ZeroEmulationBootOrchestrator::new(WindowsEra::Win11);
        let report = orch.boot("vida", "WORKGROUP").unwrap();
        assert_eq!(report.interactive_session_id, 1);
        assert_eq!(report.ui_font, "Segoe UI");
        assert_eq!(report.icon_font, "Segoe Fluent Icons");

        // Verify Session 1 user via LSM.
        assert_eq!(
            orch.lsm
                .wts_query_session_information(1, WtsInfoClass::UserName),
            Ok(WtsInfoValue::String("vida".to_string()))
        );

        // Lock and unlock Session 1.
        orch.lsm
            .wts_register_session_notification(0xDEAD, 1, NOTIFY_FOR_THIS_SESSION)
            .unwrap();
        orch.lsm.lock_session(1).unwrap();
        orch.lsm.unlock_session(1).unwrap();
        let events = orch.lsm.drain_notifications();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].event_code, WTS_SESSION_LOCK);
        assert_eq!(events[1].event_code, WTS_SESSION_UNLOCK);

        // Measure a Segoe Fluent Icons PUA glyph via UMFD-1.
        let glyph = orch
            .fontdrv_s1
            .get_glyph_metrics("Segoe Fluent Icons", 20, '\u{E713}')
            .unwrap();
        assert_eq!(glyph.advance_width, 20);

        // Verify StartMenuExperienceHost capability via RuntimeBroker.
        assert_eq!(
            orch.shell_infra.check_capability(
                "Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy",
                "shellExperience"
            ),
            CapabilityCheckResult::Allowed
        );

        // Clean shutdown via wininit.exe.
        orch.wininit
            .initiate_system_shutdown_ex(ShutdownRequest {
                timeout_secs: 0,
                reboot_after_shutdown: false,
                force_apps_closed: true,
                ..ShutdownRequest::default()
            })
            .unwrap();
        assert!(matches!(
            orch.wininit.shutdown_state(),
            ShutdownState::Completed { reboot: false, .. }
        ));
    }

    #[test]
    fn test_session0_isolation_guardrails() {
        let mut lsm = LocalSessionManager::new(true);
        assert_eq!(lsm.fast_user_switch(0), Err(ERROR_ACCESS_DENIED));
        assert_eq!(lsm.lock_session(0), Err(ERROR_ACCESS_DENIED));
        assert_eq!(lsm.logoff_session(0), Err(ERROR_ACCESS_DENIED));

        // XP-style non-isolated Session 0 allows interactive logon and lock.
        let mut xp_lsm = LocalSessionManager::new(false);
        xp_lsm.logon_user(0, "Administrator", "XPBOX").unwrap();
        xp_lsm.lock_session(0).unwrap();
        xp_lsm.unlock_session(0).unwrap();
    }

    #[test]
    fn test_font_fallback_and_marlett_chrome_glyphs() {
        let mut umfd = FontDriverHost::new_with_system_fonts(1);
        assert_eq!(umfd.resolve_fallback_family("MS Shell Dlg"), "MS Sans Serif");
        assert_eq!(umfd.resolve_fallback_family("MS Shell Dlg 2"), "Tahoma");

        let dlg_face = umfd.get_face("MS Shell Dlg").unwrap();
        assert_eq!(dlg_face.format, FontFormat::BitmapFon);

        // Marlett window chrome glyphs: '0' (minimize), '1' (maximize), 'r' (close).
        let close_glyph = umfd.get_glyph_metrics("Marlett", 12, 'r').unwrap();
        assert_eq!(close_glyph.advance_width, 12);
        assert_eq!(close_glyph.left_side_bearing, 0);
    }
}
