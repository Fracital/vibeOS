//! Vista/7/8.1/10/11 Session 0 initialization daemon (`wininit.exe`).
//!
//! Creates the isolated Session 0 window station and desktop, spawns
//! `services.exe`, `lsass.exe`, `lsm.exe`, and `fontdrvhost.exe`, tracks
//! `BOOT_OK` and `LastKnownGood` control-set promotion, and orchestrates
//! `InitiateSystemShutdownEx` with graceful reverse-dependency service
//! teardown and timeout enforcement.

use std::collections::BTreeMap;

use super::lsm::LocalSessionManager;
use super::scm::ServiceControlManager;
use super::{ScmError, ServiceControl, ServiceState};

/// Isolated Session 0 window station and desktop created by `wininit.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session0Desktop {
    pub window_station: String,
    pub desktop_name: String,
    pub session_id: u32,
    /// True on Vista+ where interactive UI is isolated from Session 0.
    pub interactive_blocked: bool,
    pub created_at_tick: u64,
}

/// Core Session 0 daemons spawned directly by `wininit.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum CriticalDaemonKind {
    Services,
    Lsass,
    Lsm,
    FontDrvHost,
}

impl CriticalDaemonKind {
    pub fn image_name(self) -> &'static str {
        match self {
            Self::Services => "services.exe",
            Self::Lsass => "lsass.exe",
            Self::Lsm => "lsm.exe",
            Self::FontDrvHost => "fontdrvhost.exe",
        }
    }

    pub fn is_critical(self) -> bool {
        matches!(self, Self::Services | Self::Lsass | Self::Lsm)
    }
}

/// Process record for a Session 0 daemon owned by `wininit.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonProcess {
    pub kind: CriticalDaemonKind,
    pub image_name: String,
    pub pid: u32,
    pub session_id: u32,
    pub running: bool,
    pub critical: bool,
    pub started_at_tick: u64,
    pub exit_code: Option<u32>,
}

/// `BOOT_OK` / `LastKnownGood` verification state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootVerificationState {
    Pending,
    BootOk,
    LastKnownGoodFallback,
}

/// Control set tracking for `HKLM\SYSTEM\Select` (`Current` / `LastKnownGood`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LastKnownGoodConfig {
    pub current_control_set: u32,
    pub last_known_good_set: u32,
    pub failed_control_set: Option<u32>,
    pub boot_status: BootVerificationState,
    pub verified_at_tick: Option<u64>,
    pub boot_ok_signaled_by: Vec<String>,
}

impl Default for LastKnownGoodConfig {
    fn default() -> Self {
        Self {
            current_control_set: 1,
            last_known_good_set: 1,
            failed_control_set: None,
            boot_status: BootVerificationState::Pending,
            verified_at_tick: None,
            boot_ok_signaled_by: Vec::new(),
        }
    }
}

/// Parameters for `InitiateSystemShutdownExW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutdownRequest {
    pub machine_name: Option<String>,
    pub message: Option<String>,
    pub timeout_ms: u32,
    pub force_apps_closed: bool,
    pub reboot_after_shutdown: bool,
    pub reason_code: u32,
    pub initiated_at_tick: u64,
}

/// Current stage of system shutdown orchestration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutdownPhase {
    None,
    NotifyingSessions,
    StoppingServices,
    FlushingRegistry,
    Completed,
    TimedOut,
    Aborted,
}

/// Outcome returned by `WininitDaemon::initiate_system_shutdown_ex`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutdownReport {
    pub phase: ShutdownPhase,
    pub logged_off_sessions: Vec<u32>,
    pub stopped_services: Vec<String>,
    pub timed_out_services: Vec<String>,
    pub stopped_daemons: Vec<String>,
    pub elapsed_ms: u64,
    pub reboot: bool,
}

/// `wininit.exe` Session 0 initialization and shutdown daemon.
#[derive(Debug, Clone)]
pub struct WininitDaemon {
    session0_desktop: Option<Session0Desktop>,
    daemons: BTreeMap<CriticalDaemonKind, DaemonProcess>,
    lkg: LastKnownGoodConfig,
    shutdown_phase: ShutdownPhase,
    active_shutdown: Option<ShutdownRequest>,
    next_pid: u32,
}

impl Default for WininitDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl WininitDaemon {
    pub fn new() -> Self {
        Self {
            session0_desktop: None,
            daemons: BTreeMap::new(),
            lkg: LastKnownGoodConfig::default(),
            shutdown_phase: ShutdownPhase::None,
            active_shutdown: None,
            next_pid: 500,
        }
    }

    /// Initializes Session 0: creates the isolated Session 0 window station and
    /// desktop (`Service-0x0-3e7$\Default`) and spawns `services.exe`,
    /// `lsass.exe`, `lsm.exe`, and `fontdrvhost.exe`.
    pub fn initialize_session0(&mut self, tick: u64) -> Result<&Session0Desktop, ScmError> {
        if self.session0_desktop.is_none() {
            self.session0_desktop = Some(Session0Desktop {
                window_station: "Service-0x0-3e7$".into(),
                desktop_name: "Default".into(),
                session_id: 0,
                interactive_blocked: true,
                created_at_tick: tick,
            });
        }

        for kind in [
            CriticalDaemonKind::Services,
            CriticalDaemonKind::Lsass,
            CriticalDaemonKind::Lsm,
            CriticalDaemonKind::FontDrvHost,
        ] {
            if !self.daemons.contains_key(&kind) {
                let pid = self.next_pid;
                self.next_pid += 4;
                self.daemons.insert(
                    kind,
                    DaemonProcess {
                        kind,
                        image_name: kind.image_name().to_string(),
                        pid,
                        session_id: 0,
                        running: true,
                        critical: kind.is_critical(),
                        started_at_tick: tick,
                        exit_code: None,
                    },
                );
            }
        }

        Ok(self.session0_desktop.as_ref().unwrap())
    }

    pub fn session0_desktop(&self) -> Option<&Session0Desktop> {
        self.session0_desktop.as_ref()
    }

    pub fn daemon(&self, kind: CriticalDaemonKind) -> Option<&DaemonProcess> {
        self.daemons.get(&kind)
    }

    pub fn running_daemons(&self) -> Vec<&DaemonProcess> {
        self.daemons.values().filter(|d| d.running).collect()
    }

    pub fn last_known_good(&self) -> &LastKnownGoodConfig {
        &self.lkg
    }

    pub fn shutdown_phase(&self) -> ShutdownPhase {
        self.shutdown_phase
    }

    /// Signals `BOOT_OK` (e.g. from `winlogon.exe` or `services.exe` after
    /// critical services start) and promotes `current_control_set` to
    /// `last_known_good_set`.
    pub fn mark_boot_ok(&mut self, reporter: &str, tick: u64) -> Result<(), ScmError> {
        if self.session0_desktop.is_none() {
            return Err(ScmError::InvalidParameter(
                "session 0 has not been initialized".into(),
            ));
        }
        if !self
            .lkg
            .boot_ok_signaled_by
            .iter()
            .any(|r| r.eq_ignore_ascii_case(reporter))
        {
            self.lkg.boot_ok_signaled_by.push(reporter.to_string());
        }
        self.lkg.boot_status = BootVerificationState::BootOk;
        self.lkg.last_known_good_set = self.lkg.current_control_set;
        self.lkg.verified_at_tick = Some(tick);
        Ok(())
    }

    /// Marks the current control set as failed and falls back to
    /// `LastKnownGood`, returning the control set ID to boot next.
    pub fn report_boot_failure(&mut self, next_control_set_if_same: u32) -> u32 {
        self.lkg.failed_control_set = Some(self.lkg.current_control_set);
        self.lkg.boot_status = BootVerificationState::LastKnownGoodFallback;
        if self.lkg.last_known_good_set == self.lkg.current_control_set {
            self.lkg.last_known_good_set = next_control_set_if_same;
        }
        self.lkg.last_known_good_set
    }

    /// Stages a shutdown request before service teardown so callers can inspect
    /// or abort it via `abort_system_shutdown`.
    pub fn begin_shutdown_countdown(&mut self, request: ShutdownRequest) -> Result<(), ScmError> {
        if matches!(
            self.shutdown_phase,
            ShutdownPhase::NotifyingSessions
                | ShutdownPhase::StoppingServices
                | ShutdownPhase::FlushingRegistry
        ) {
            return Err(ScmError::ShutdownInProgress);
        }
        self.shutdown_phase = ShutdownPhase::NotifyingSessions;
        self.active_shutdown = Some(request);
        Ok(())
    }

    /// `AbortSystemShutdownW`: cancels a pending shutdown if service teardown
    /// has not started yet.
    pub fn abort_system_shutdown(&mut self) -> Result<(), ScmError> {
        match self.shutdown_phase {
            ShutdownPhase::NotifyingSessions => {
                self.shutdown_phase = ShutdownPhase::Aborted;
                self.active_shutdown = None;
                Ok(())
            }
            ShutdownPhase::None | ShutdownPhase::Aborted => Err(ScmError::NoShutdownInProgress),
            _ => Err(ScmError::ShutdownInProgress),
        }
    }

    /// `InitiateSystemShutdownExW`: orchestrates a clean system shutdown:
    /// 1. Logs off all interactive/RDP user sessions through `lsm` (if provided).
    /// 2. Stops running services in reverse dependency order (`scm.plan_shutdown_order()`),
    ///    honoring `timeout_ms` and `force_apps_closed`.
    /// 3. Stops Session 0 daemons (`fontdrvhost.exe`, `lsm.exe`, `services.exe`, `lsass.exe`).
    pub fn initiate_system_shutdown_ex(
        &mut self,
        request: ShutdownRequest,
        scm: &mut ServiceControlManager,
        lsm: Option<&mut LocalSessionManager>,
        per_wave_stop_latency_ms: u32,
    ) -> Result<ShutdownReport, ScmError> {
        if matches!(
            self.shutdown_phase,
            ShutdownPhase::StoppingServices | ShutdownPhase::FlushingRegistry
        ) {
            return Err(ScmError::ShutdownInProgress);
        }

        self.active_shutdown = Some(request.clone());
        self.shutdown_phase = ShutdownPhase::NotifyingSessions;

        let logged_off_sessions = match lsm {
            Some(manager) => manager.logoff_all_user_sessions(request.initiated_at_tick),
            None => Vec::new(),
        };

        self.shutdown_phase = ShutdownPhase::StoppingServices;
        let shutdown_waves = scm.plan_shutdown_order();
        let mut stopped_services = Vec::new();
        let mut timed_out_services = Vec::new();
        let mut elapsed_ms: u64 = 0;
        let timeout_budget = u64::from(request.timeout_ms);

        for wave in shutdown_waves {
            let wave_cost = u64::from(per_wave_stop_latency_ms);
            let would_exceed = timeout_budget > 0 && elapsed_ms.saturating_add(wave_cost) > timeout_budget;

            for svc_name in wave {
                if would_exceed {
                    timed_out_services.push(svc_name.clone());
                    if request.force_apps_closed {
                        let _ = scm.set_service_status(&svc_name, ServiceState::Stopped, 1460, 0, 0, 0);
                    }
                    continue;
                }

                // Prefer SERVICE_CONTROL_SHUTDOWN, falling back to Stop if needed.
                let ctrl_res = scm
                    .control_service_by_name(&svc_name, ServiceControl::Shutdown)
                    .or_else(|_| scm.control_service_by_name(&svc_name, ServiceControl::Stop));
                if ctrl_res.is_ok() {
                    let _ = scm.complete_stop(&svc_name, 0);
                    stopped_services.push(svc_name);
                } else if request.force_apps_closed {
                    let _ = scm.set_service_status(&svc_name, ServiceState::Stopped, 0, 0, 0, 0);
                    stopped_services.push(svc_name);
                } else {
                    timed_out_services.push(svc_name);
                }
            }

            if !would_exceed {
                elapsed_ms = elapsed_ms.saturating_add(wave_cost);
            }
        }

        self.shutdown_phase = ShutdownPhase::FlushingRegistry;

        let mut stopped_daemons = Vec::new();
        for kind in [
            CriticalDaemonKind::FontDrvHost,
            CriticalDaemonKind::Lsm,
            CriticalDaemonKind::Services,
            CriticalDaemonKind::Lsass,
        ] {
            if let Some(daemon) = self.daemons.get_mut(&kind) {
                if daemon.running {
                    daemon.running = false;
                    daemon.exit_code = Some(0);
                    stopped_daemons.push(daemon.image_name.clone());
                }
            }
        }

        let final_phase = if timed_out_services.is_empty() {
            ShutdownPhase::Completed
        } else {
            ShutdownPhase::TimedOut
        };
        self.shutdown_phase = final_phase;
        self.active_shutdown = None;

        Ok(ShutdownReport {
            phase: final_phase,
            logged_off_sessions,
            stopped_services,
            timed_out_services,
            stopped_daemons,
            elapsed_ms,
            reboot: request.reboot_after_shutdown,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shutdown_timeout_and_abort_behavior() {
        let mut wininit = WininitDaemon::new();
        wininit.initialize_session0(1).unwrap();

        // Test abort during countdown phase.
        wininit
            .begin_shutdown_countdown(ShutdownRequest {
                machine_name: None,
                message: Some("Rebooting in 60s".into()),
                timeout_ms: 60_000,
                force_apps_closed: false,
                reboot_after_shutdown: true,
                reason_code: 0,
                initiated_at_tick: 10,
            })
            .unwrap();
        wininit.abort_system_shutdown().unwrap();
        assert_eq!(wininit.shutdown_phase(), ShutdownPhase::Aborted);

        // Test tight timeout budget triggers ShutdownPhase::TimedOut.
        let mut scm = ServiceControlManager::with_default_catalog();
        scm.boot_auto_start_services().unwrap();

        let report = wininit
            .initiate_system_shutdown_ex(
                ShutdownRequest {
                    machine_name: None,
                    message: None,
                    timeout_ms: 500,
                    force_apps_closed: false,
                    reboot_after_shutdown: false,
                    reason_code: 0,
                    initiated_at_tick: 20,
                },
                &mut scm,
                None,
                300,
            )
            .unwrap();
        assert_eq!(report.phase, ShutdownPhase::TimedOut);
        assert!(!report.timed_out_services.is_empty());
        assert!(!report.stopped_services.is_empty());
    }

    #[test]
    fn lkg_fallback_records_failed_control_set() {
        let mut wininit = WininitDaemon::new();
        wininit.initialize_session0(1).unwrap();
        let fallback = wininit.report_boot_failure(2);
        assert_eq!(fallback, 2);
        assert_eq!(
            wininit.last_known_good().boot_status,
            BootVerificationState::LastKnownGoodFallback
        );
        assert_eq!(wininit.last_known_good().failed_control_set, Some(1));
    }
}
