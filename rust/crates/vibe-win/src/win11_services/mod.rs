//! Windows 11 critical boot services for vibeOS.
//!
//! Zero external crate dependencies, portable across `x86_64` and
//! `wasm32-unknown-unknown`.
//!
//! Modules:
//! - [`state_repo`]: In-memory relational `StateRepository` (replacing the slow
//!   SQLite `StateRepository-Machine.srd`) and `AppXSvc` instant deployment.
//! - [`broker_dcom`]: `BrokerInfrastructure` (`bisrv.dll`) background task broker
//!   and `DcomLaunch` / `rpcss.dll` (`IObjectExporter`) OXID resolver.
//! - [`profsvc_net`]: `profsvc` + `userenv.dll`, `NlaSvc` / `netprofm`
//!   (`NetworkListManager`), `WpnService`, and `BFE` WFP firewall.

pub mod broker_dcom;
pub mod profsvc_net;
pub mod state_repo;

use std::collections::BTreeMap;
use std::fmt;

pub use broker_dcom::{
    BackgroundTaskRecord, BackgroundTaskState, BackgroundTrigger, BrokerActivationEvent,
    BrokerError, BrokerInfrastructure, ClsidActivationEntry, ComVersion, DcomActivationResult,
    DcomError, DcomOxidResolver, DualStringArray, OxidRecord, PingSet, RPC_C_AUTHN_DEFAULT,
    RPC_C_AUTHN_NONE, RPC_C_AUTHN_WINNT, ResolveOxid2Result, SecurityBinding, ServerAlive2Result,
    StringBinding, TOWER_ID_NCACN_IP_TCP, TOWER_ID_NCALRPC,
};
pub use profsvc_net::{
    BfeFirewall, Ipv4Cidr, NLM_CONNECTIVITY_DISCONNECTED, NLM_CONNECTIVITY_IPV4_INTERNET,
    NLM_CONNECTIVITY_IPV4_LOCALNETWORK, NLM_CONNECTIVITY_IPV4_NOTRAFFIC,
    NLM_CONNECTIVITY_IPV4_SUBNET, NLM_CONNECTIVITY_IPV6_INTERNET,
    NLM_CONNECTIVITY_IPV6_LOCALNETWORK, NLM_CONNECTIVITY_IPV6_NOTRAFFIC,
    NLM_CONNECTIVITY_IPV6_SUBNET, NetworkCategory, NetworkListManager, NetworkProfile,
    ProfileError, ProfileHandle, UserProfileRecord, UserProfileService, WfpAction, WfpDirection,
    WfpPacketMeta, WfpProtocol, WfpRule, WpnChannel, WpnService, WpnToastNotification,
};
pub use state_repo::{
    AppEntry, AppManifestEntry, AppXDeploymentRecord, AppXOperationKind, AppXSvc,
    PackageArchitecture, PackageInstallState, PackageKind, PackageManifest, PackageRecord,
    PackageVersion, StateRepository, StateRepositoryError,
};

/// Identifiers for the critical Windows 11 boot services managed by [`Win11ServiceBootCoordinator`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Win11ServiceId {
    DcomLaunch,
    RpcSs,
    Bfe,
    BrokerInfrastructure,
    ProfSvc,
    NlaSvc,
    StateRepository,
    AppXSvc,
    WpnService,
}

impl Win11ServiceId {
    /// Canonical Windows SCM service name.
    pub fn service_name(&self) -> &'static str {
        match self {
            Self::DcomLaunch => "DcomLaunch",
            Self::RpcSs => "RpcSs",
            Self::Bfe => "BFE",
            Self::BrokerInfrastructure => "BrokerInfrastructure",
            Self::ProfSvc => "ProfSvc",
            Self::NlaSvc => "NlaSvc",
            Self::StateRepository => "StateRepository",
            Self::AppXSvc => "AppXSvc",
            Self::WpnService => "WpnService",
        }
    }

    /// Direct boot dependencies required before this service may start.
    pub fn dependencies(&self) -> &'static [Win11ServiceId] {
        match self {
            Self::DcomLaunch => &[],
            Self::RpcSs => &[],
            Self::Bfe => &[],
            Self::BrokerInfrastructure => &[Self::DcomLaunch, Self::RpcSs],
            Self::ProfSvc => &[Self::RpcSs],
            Self::NlaSvc => &[Self::RpcSs, Self::Bfe],
            Self::StateRepository => &[Self::RpcSs, Self::BrokerInfrastructure, Self::ProfSvc],
            Self::AppXSvc => &[Self::RpcSs, Self::StateRepository],
            Self::WpnService => &[Self::RpcSs, Self::BrokerInfrastructure, Self::NlaSvc],
        }
    }
}

impl fmt::Display for Win11ServiceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.service_name())
    }
}

/// Runtime state of a service inside [`Win11ServiceBootCoordinator`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Win11ServiceState {
    Stopped,
    Starting,
    Running,
    Failed(String),
}

/// Summary of one parallel boot wave executed by [`Win11ServiceBootCoordinator`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootWaveRecord {
    pub wave_index: usize,
    pub services: Vec<Win11ServiceId>,
    pub all_succeeded: bool,
}

/// Coordinates parallel-wave boot and runtime access for all critical Windows 11 services.
#[derive(Debug, Clone)]
pub struct Win11ServiceBootCoordinator {
    pub state_repo: StateRepository,
    pub appx_svc: AppXSvc,
    pub broker: BrokerInfrastructure,
    pub dcom: DcomOxidResolver,
    pub profsvc: UserProfileService,
    pub nlasvc: NetworkListManager,
    pub wpn: WpnService,
    pub bfe: BfeFirewall,
    states: BTreeMap<Win11ServiceId, Win11ServiceState>,
    boot_waves: Vec<BootWaveRecord>,
}

impl Default for Win11ServiceBootCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl Win11ServiceBootCoordinator {
    /// Creates a new coordinator with all services initialized and in `Stopped` state.
    pub fn new() -> Self {
        let mut states = BTreeMap::new();
        for svc in Self::all_services() {
            states.insert(svc, Win11ServiceState::Stopped);
        }
        Self {
            state_repo: StateRepository::with_win11_inbox_packages(),
            appx_svc: AppXSvc::new(),
            broker: BrokerInfrastructure::new(),
            dcom: DcomOxidResolver::with_win11_defaults(),
            profsvc: UserProfileService::new(),
            nlasvc: NetworkListManager::new_online(),
            wpn: WpnService::new(),
            bfe: BfeFirewall::with_vibeos_defaults(),
            states,
            boot_waves: Vec::new(),
        }
    }

    /// Returns all managed service IDs in canonical order.
    pub fn all_services() -> [Win11ServiceId; 9] {
        [
            Win11ServiceId::DcomLaunch,
            Win11ServiceId::RpcSs,
            Win11ServiceId::Bfe,
            Win11ServiceId::BrokerInfrastructure,
            Win11ServiceId::ProfSvc,
            Win11ServiceId::NlaSvc,
            Win11ServiceId::StateRepository,
            Win11ServiceId::AppXSvc,
            Win11ServiceId::WpnService,
        ]
    }

    /// Returns the dependency-ordered parallel boot waves for Windows 11 critical services.
    pub fn wave_plan() -> Vec<Vec<Win11ServiceId>> {
        vec![
            // Stage 0: RPC/DCOM foundation and Base Filtering Engine.
            vec![
                Win11ServiceId::DcomLaunch,
                Win11ServiceId::RpcSs,
                Win11ServiceId::Bfe,
            ],
            // Stage 1: Background task broker, user profiles, and network list manager.
            vec![
                Win11ServiceId::BrokerInfrastructure,
                Win11ServiceId::ProfSvc,
                Win11ServiceId::NlaSvc,
            ],
            // Stage 2: In-memory StateRepository package store.
            vec![Win11ServiceId::StateRepository],
            // Stage 3: AppX deployment and Windows Push Notifications.
            vec![Win11ServiceId::AppXSvc, Win11ServiceId::WpnService],
        ]
    }

    /// Boots all Windows 11 critical services in parallel dependency stages.
    ///
    /// Also registers default inbox shell background tasks in `BrokerInfrastructure`
    /// once stages 2 and 3 complete.
    pub fn boot_all_waves(&mut self) -> Vec<BootWaveRecord> {
        self.boot_waves.clear();
        let plan = Self::wave_plan();

        for (wave_index, wave_services) in plan.into_iter().enumerate() {
            let mut all_succeeded = true;
            for &svc in &wave_services {
                self.states.insert(svc, Win11ServiceState::Starting);
                if let Err(reason) = self.start_single_service(svc) {
                    self.states.insert(svc, Win11ServiceState::Failed(reason));
                    all_succeeded = false;
                } else {
                    self.states.insert(svc, Win11ServiceState::Running);
                }
            }
            self.boot_waves.push(BootWaveRecord {
                wave_index,
                services: wave_services,
                all_succeeded,
            });
        }

        // Wire default background tasks for StartMenu and ShellExperienceHost.
        if self.broker.is_running() {
            let _ = self.broker.bi_register_background_task(
                "StartMenuSessionWarmup",
                "Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy",
                "StartMenuExperienceHost.SessionWarmupTask",
                0,
                BackgroundTrigger::SessionConnected,
            );
            let _ = self.broker.bi_register_background_task(
                "ShellNetworkStatusSync",
                "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy",
                "ShellExperienceHost.NetworkSyncTask",
                0,
                BackgroundTrigger::NetworkStateChange,
            );
        }

        self.boot_waves.clone()
    }

    fn start_single_service(&mut self, svc: Win11ServiceId) -> Result<(), String> {
        for &dep in svc.dependencies() {
            if self.states.get(&dep) != Some(&Win11ServiceState::Running) {
                return Err(format!(
                    "dependency {} is not running (state: {:?})",
                    dep.service_name(),
                    self.states.get(&dep)
                ));
            }
        }

        match svc {
            Win11ServiceId::DcomLaunch | Win11ServiceId::RpcSs => {
                self.dcom.start();
            }
            Win11ServiceId::Bfe => {
                self.bfe.start();
            }
            Win11ServiceId::BrokerInfrastructure => {
                self.broker.start();
            }
            Win11ServiceId::ProfSvc => {
                self.profsvc.start();
            }
            Win11ServiceId::NlaSvc => {
                self.nlasvc.start();
            }
            Win11ServiceId::StateRepository => {
                // In-memory store is pre-seeded and instantly ready.
            }
            Win11ServiceId::AppXSvc => {
                self.appx_svc.start();
            }
            Win11ServiceId::WpnService => {
                self.wpn.start();
            }
        }
        Ok(())
    }

    /// Stops all managed services in reverse wave order.
    pub fn shutdown_all_waves(&mut self) {
        let mut plan = Self::wave_plan();
        plan.reverse();
        for wave in plan {
            for svc in wave {
                match svc {
                    Win11ServiceId::DcomLaunch | Win11ServiceId::RpcSs => self.dcom.stop(),
                    Win11ServiceId::Bfe => self.bfe.stop(),
                    Win11ServiceId::BrokerInfrastructure => self.broker.stop(),
                    Win11ServiceId::ProfSvc => self.profsvc.stop(),
                    Win11ServiceId::NlaSvc => self.nlasvc.stop(),
                    Win11ServiceId::StateRepository => {}
                    Win11ServiceId::AppXSvc => self.appx_svc.stop(),
                    Win11ServiceId::WpnService => self.wpn.stop(),
                }
                self.states.insert(svc, Win11ServiceState::Stopped);
            }
        }
    }

    pub fn service_state(&self, svc: Win11ServiceId) -> &Win11ServiceState {
        self.states
            .get(&svc)
            .unwrap_or(&Win11ServiceState::Stopped)
    }

    pub fn all_running(&self) -> bool {
        Self::all_services()
            .iter()
            .all(|svc| self.service_state(*svc) == &Win11ServiceState::Running)
    }

    pub fn boot_waves(&self) -> &[BootWaveRecord] {
        &self.boot_waves
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn coordinator_boots_all_win11_waves_and_wires_subsystems() {
        let mut coord = Win11ServiceBootCoordinator::new();
        assert!(!coord.all_running());

        let waves = coord.boot_all_waves();
        assert_eq!(waves.len(), 4);
        assert!(waves.iter().all(|w| w.all_succeeded));
        assert!(coord.all_running());

        // 1. User logon via profsvc + userenv.dll
        let profile_handle = coord
            .profsvc
            .load_user_profile("S-1-5-21-5001", "vida", "VIBEOS")
            .expect("load user profile");
        let expanded = coord
            .profsvc
            .expand_environment_strings_for_user(
                Some(profile_handle),
                r"%USERPROFILE%\Desktop",
            )
            .unwrap();
        assert_eq!(expanded, r"C:\Users\vida\Desktop");

        // 2. Session connect triggers BrokerInfrastructure inbox background task
        let session_events = coord.broker.bi_notify_session_change(1, true);
        assert!(!session_events.is_empty());

        // 3. StateRepository resolves built-in Win11 inbox apps with zero SQLite stall
        let (term_pkg, term_app) = coord
            .state_repo
            .query_by_aumid("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App")
            .expect("Windows Terminal AUMID");
        assert_eq!(term_pkg.name, "Microsoft.WindowsTerminal");
        assert_eq!(term_app.executable, "WindowsTerminal.exe");

        // 4. AppXSvc deploys a new package for the logged-in user
        let custom_pkg = PackageManifest {
            name: "VibeOS.BrowserHost".to_string(),
            publisher: "CN=VibeOS".to_string(),
            publisher_id: "vibe987654321".to_string(),
            version: PackageVersion::new(2, 0, 0, 1),
            architecture: PackageArchitecture::X64,
            resource_id: String::new(),
            install_location: r"C:\Program Files\WindowsApps\VibeOS.BrowserHost".to_string(),
            kind: PackageKind::Store,
            is_framework: false,
            dependencies: Vec::new(),
            apps: vec![AppManifestEntry {
                app_id: "App".to_string(),
                display_name: "Vibe Browser".to_string(),
                executable: "VibeBrowser.exe".to_string(),
                entry_point: "VibeBrowser.App".to_string(),
                file_type_associations: vec![".html".to_string()],
                protocol_associations: vec!["https".to_string()],
            }],
        };
        coord
            .appx_svc
            .add_package(&mut coord.state_repo, custom_pkg, "S-1-5-21-5001")
            .unwrap();
        assert_eq!(coord.state_repo.query_by_file_extension(".html").len(), 1);

        // 5. DcomLaunch activates NetworkListManager CLSID and resolves its OXID
        let nlm_act = coord
            .dcom
            .activate_clsid("{DCB00C01-570F-4A9B-8D69-199FDBA5723B}")
            .unwrap();
        let oxid_info = coord
            .dcom
            .resolve_oxid2(nlm_act.oxid, &[TOWER_ID_NCALRPC])
            .unwrap();
        assert_eq!(
            oxid_info.bindings.string_bindings[0].network_addr,
            "ncalrpc:[OLE-NetProfm]"
        );

        // 6. NlaSvc reports instant IPv4 internet connectivity and BFE allows wisp relay traffic
        assert_ne!(
            coord.nlasvc.get_connectivity() & NLM_CONNECTIVITY_IPV4_INTERNET,
            0
        );
        let relay_pkt = WfpPacketMeta {
            direction: WfpDirection::Outbound,
            protocol: WfpProtocol::Tcp,
            local_ip: [10, 0, 2, 15],
            remote_ip: [104, 21, 0, 1],
            local_port: 51234,
            remote_port: 443,
            app_path: Some(r"C:\Program Files\WindowsApps\VibeOS.BrowserHost\VibeBrowser.exe".to_string()),
        };
        assert_eq!(coord.bfe.evaluate(&relay_pkt).0, WfpAction::Allow);

        // 7. WpnService creates a channel and delivers a toast notification
        let ch = coord
            .wpn
            .create_channel("Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App")
            .unwrap();
        assert!(ch.active);
        coord
            .wpn
            .deliver_toast(
                "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App",
                "boot",
                "system",
                "Windows 11 Ready",
                "All critical boot services started",
            )
            .unwrap();
        assert_eq!(coord.wpn.get_active_toasts(None).len(), 1);

        // 8. Clean shutdown in reverse wave order
        coord.shutdown_all_waves();
        assert!(!coord.all_running());
        assert_eq!(
            coord.service_state(Win11ServiceId::DcomLaunch),
            &Win11ServiceState::Stopped
        );
    }
}
