//! Full 1:1 Rust Windows Background Processes and System Daemons suite.
//!
//! Zero external dependencies, `#![forbid(unsafe_code)]`, native and
//! `wasm32-unknown-unknown` clean. Implements 16 Windows background daemons:
//! 1. `svchost.exe`
//! 2. `spoolsv.exe`
//! 3. `SearchIndexer.exe`
//! 4. `WmiPrvSE.exe`
//! 5. `MsMpEng.exe`
//! 6. `RuntimeBroker.exe`
//! 7. `ShellExperienceHost.exe` and `StartMenuExperienceHost.exe`
//! 8. `dllhost.exe`
//! 9. `sihost.exe`
//! 10. `fontdrvhost.exe`
//! 11. `audiodg.exe`
//! 12. `dasHost.exe`
//! 13. `TiWorker.exe`
//! 14. `backgroundTaskHost.exe`
//! 15. `SecurityHealthService.exe`
//! 16. `wlanext.exe`

#![forbid(unsafe_code)]

pub mod audiodg;
pub mod background_task_host;
pub mod dashost;
pub mod dllhost;
pub mod fontdrvhost;
pub mod msmpeng;
pub mod runtime_broker;
pub mod search_indexer;
pub mod security_health;
pub mod shell_experience;
pub mod sihost;
pub mod spoolsv;
pub mod svchost;
pub mod tiworker;
pub mod wlanext;
pub mod wmi_prv_se;

pub use audiodg::{ApoStage, AudioGraphError, AudiodgDaemon, PcmFormat, WasapiShareMode};
pub use background_task_host::{
    BackgroundTaskEntry, BackgroundTaskHostDaemon, BgTaskQuota, BgTaskState, BgTrigger,
    SystemTriggerEvent,
};
pub use dashost::{AssociatedDevice, AssociationProtocol, DasHostDaemon, DasHostError, PairingState};
pub use dllhost::{ComApartment, ComClassEntry, ComInstance, DllhostError, DllhostManager};
pub use fontdrvhost::{CachedGlyph, FontDriverError, FontFormat, FontdrvhostDaemon, LoadedFont};
pub use msmpeng::{
    MsMpEngDaemon, QuarantineEntry, ScanLifecycle, ScanSession, ScanType, ScanVerdict,
    ThreatSeverity, ThreatSignature,
};
pub use runtime_broker::{
    AppPermissionProfile, BrokerAuditRecord, BrokerCheckResult, ConsentDecision,
    RuntimeBrokerDaemon, UwpCapability,
};
pub use search_indexer::{
    AqsQuery, CrawlOp, DocumentKind, IndexedDocument, ModifiedPredicate, SearchIndexerDaemon,
};
pub use security_health::{
    FirewallProfiles, HealthStatus, PillarHealth, SecurityHealthReport,
    SecurityHealthServiceDaemon, SecurityPillar,
};
pub use shell_experience::{
    ActionCenterItem, JumpListEntry, PlmState, ShellExperienceHost, ShellFlyout,
    StartMenuExperienceHost,
};
pub use sihost::{
    AccentPalette, ShellVisualEvent, SihostDaemon, ThemeMode, VisualSubscriber, WallpaperFit,
};
pub use spoolsv::{
    PrintDataType, PrintJob, PrintJobState, PrinterQueue, PrinterStatus, SpoolerError,
    SpoolsvDaemon,
};
pub use svchost::{
    HostedService, ServiceControlsAccepted, ServiceState, SvchostError, SvchostGroup,
    SvchostManager, SvchostProcess,
};
pub use tiworker::{
    CbsPackage, CbsPackageState, ComponentCleanupReport, TiWorkerDaemon, TiWorkerError,
};
pub use wlanext::{
    EapMethod, IhvWlanProfile, WlanAuthSuite, WlanHandshakeState, WlanextDaemon, WlanextError,
};
pub use wmi_prv_se::{
    WmiError, WmiHostingModel, WmiInstance, WmiProvider, WmiPrvSeHost, WmiPrvSePool,
    WmiQuotaConfig, WmiValue,
};

/// Canonical image names for all 16 background daemon entries in this suite.
pub const DAEMON_IMAGE_NAMES: [&str; 17] = [
    "svchost.exe",
    "spoolsv.exe",
    "SearchIndexer.exe",
    "WmiPrvSE.exe",
    "MsMpEng.exe",
    "RuntimeBroker.exe",
    "ShellExperienceHost.exe",
    "StartMenuExperienceHost.exe",
    "dllhost.exe",
    "sihost.exe",
    "fontdrvhost.exe",
    "audiodg.exe",
    "dasHost.exe",
    "TiWorker.exe",
    "backgroundTaskHost.exe",
    "SecurityHealthService.exe",
    "wlanext.exe",
];

/// Unified container holding all 16 Windows background processes and daemons.
#[derive(Debug, Clone)]
pub struct WindowsBgDaemonSuite {
    pub svchost: SvchostManager,
    pub spoolsv: SpoolsvDaemon,
    pub search_indexer: SearchIndexerDaemon,
    pub wmi_prv_se: WmiPrvSePool,
    pub msmpeng: MsMpEngDaemon,
    pub runtime_broker: RuntimeBrokerDaemon,
    pub shell_experience: ShellExperienceHost,
    pub start_menu_experience: StartMenuExperienceHost,
    pub dllhost: DllhostManager,
    pub sihost: SihostDaemon,
    pub fontdrvhost: FontdrvhostDaemon,
    pub audiodg: AudiodgDaemon,
    pub dashost: DasHostDaemon,
    pub tiworker: TiWorkerDaemon,
    pub background_task_host: BackgroundTaskHostDaemon,
    pub security_health: SecurityHealthServiceDaemon,
    pub wlanext: WlanextDaemon,
}

impl Default for WindowsBgDaemonSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowsBgDaemonSuite {
    pub fn new() -> Self {
        Self {
            svchost: SvchostManager::with_default_groups(),
            spoolsv: SpoolsvDaemon::new(),
            search_indexer: SearchIndexerDaemon::new(),
            wmi_prv_se: WmiPrvSePool::default(),
            msmpeng: MsMpEngDaemon::new(),
            runtime_broker: RuntimeBrokerDaemon::new(),
            shell_experience: ShellExperienceHost::new(),
            start_menu_experience: StartMenuExperienceHost::new(),
            dllhost: DllhostManager::default(),
            sihost: SihostDaemon::new(),
            fontdrvhost: FontdrvhostDaemon::default(),
            audiodg: AudiodgDaemon::default(),
            dashost: DasHostDaemon::new(),
            tiworker: TiWorkerDaemon::new(),
            background_task_host: BackgroundTaskHostDaemon::new(),
            security_health: SecurityHealthServiceDaemon::new(),
            wlanext: WlanextDaemon::new(),
        }
    }

    /// Synchronizes `MsMpEng.exe` real-time protection and quarantine telemetry into `SecurityHealthService.exe`.
    pub fn sync_defender_health(&mut self) -> SecurityHealthReport {
        self.security_health.av_realtime_enabled = self.msmpeng.realtime_protection_enabled;
        self.security_health.active_threats = self.msmpeng.quarantine.len() as u32;
        self.security_health.evaluate_health()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_01_svchost_groups_lifecycle_and_heartbeat() {
        let mut mgr = SvchostManager::with_default_groups();
        assert_eq!(mgr.hosts.len(), 6);
        assert_eq!(
            SvchostGroup::LocalSystemNetworkRestricted.group_name(),
            "LocalSystemNetworkRestricted"
        );
        assert_eq!(
            SvchostGroup::NetworkService.security_account(),
            "NT AUTHORITY\\NetworkService"
        );

        let netsvcs = mgr.host_mut(SvchostGroup::Netsvcs).expect("netsvcs");
        netsvcs
            .register_service(HostedService::new(
                "wuauserv",
                "Windows Update",
                "wuaueng.dll",
            ))
            .expect("register");
        assert_eq!(
            netsvcs.start_service("wuauserv").expect("start"),
            ServiceState::Running
        );
        assert_eq!(
            netsvcs.pause_service("wuauserv").expect("pause"),
            ServiceState::Paused
        );
        assert_eq!(
            netsvcs.continue_service("wuauserv").expect("continue"),
            ServiceState::Running
        );

        netsvcs.advance_tick(35);
        assert_eq!(netsvcs.stale_services(), vec!["wuauserv".to_string()]);
        netsvcs.scm_heartbeat("wuauserv").expect("heartbeat");
        assert!(netsvcs.stale_services().is_empty());

        assert_eq!(
            netsvcs.stop_service("wuauserv").expect("stop"),
            ServiceState::Stopped
        );
    }

    #[test]
    fn test_02_spoolsv_queues_emf_raw_and_job_controls() {
        let mut spooler = SpoolsvDaemon::new();
        spooler
            .add_printer("Microsoft Print to PDF", "PORTPROMPT:", "Microsoft Print To PDF")
            .expect("add pdf");
        spooler
            .add_printer("LaserJet Pro", "USB001", "HP Universal PCL6")
            .expect("add laser");
        assert_eq!(
            spooler.default_printer.as_deref(),
            Some("Microsoft Print to PDF")
        );

        spooler
            .set_default_printer("LaserJet Pro")
            .expect("set default");
        let j1 = spooler
            .submit_job(None, "Invoice.pdf", "vida", PrintDataType::Emf, vec![1, 2, 3], 2)
            .expect("submit j1");
        let j2 = spooler
            .submit_job(
                Some("LaserJet Pro"),
                "Label.zpl",
                "vida",
                PrintDataType::Raw,
                b"^XA^XZ".to_vec(),
                1,
            )
            .expect("submit j2");

        spooler.pause_job(j1).expect("pause j1");
        assert_eq!(spooler.get_job(j1).unwrap().state, PrintJobState::Paused);

        // With j1 paused, j2 prints and completes on the first tick.
        let done = spooler.process_page_tick();
        assert_eq!(done, vec![j2]);
        assert_eq!(spooler.get_job(j2).unwrap().state, PrintJobState::Completed);

        spooler.resume_job(j1).expect("resume j1");
        assert!(spooler.process_page_tick().is_empty());
        assert_eq!(spooler.get_job(j1).unwrap().pages_printed, 1);
        spooler.cancel_job(j1).expect("cancel j1");
        assert_eq!(spooler.get_job(j1).unwrap().state, PrintJobState::Canceled);
    }

    #[test]
    fn test_03_search_indexer_inverted_index_and_aqs() {
        let mut idx = SearchIndexerDaemon::new();
        idx.enqueue_upsert(
            "C:\\Users\\vida\\Docs\\kernel_notes.md",
            "Windows NT scheduler and memory manager notes",
            1_700_000_500,
            4096,
        );
        idx.enqueue_upsert(
            "C:\\Users\\vida\\Pictures\\desktop_wall.png",
            "wallpaper blue sky",
            1_700_000_900,
            102400,
        );
        idx.enqueue_upsert(
            "C:\\Users\\vida\\Docs\\old_log.txt",
            "scheduler trace old log",
            1_600_000_000,
            1024,
        );

        assert_eq!(idx.process_crawl_batch(2), 2);
        assert_eq!(idx.crawl_queue.len(), 1);
        assert_eq!(idx.process_crawl_batch(10), 1);

        let hits = idx.query("scheduler kind:document ext:md modified:>=1700000000");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "C:\\Users\\vida\\Docs\\kernel_notes.md");

        let pics = idx.query("kind:picture ext:png");
        assert_eq!(pics.len(), 1);

        idx.enqueue_delete("C:\\Users\\vida\\Docs\\old_log.txt");
        idx.process_crawl_batch(1);
        assert_eq!(idx.query("old").len(), 0);
    }

    #[test]
    fn test_04_wmi_prv_se_pool_quota_and_wql_dispatch() {
        let mut pool = WmiPrvSePool::new(WmiQuotaConfig {
            max_providers_per_host: 1,
            max_memory_bytes: 64 * 1024 * 1024,
            max_handles: 512,
            max_hosts: 2,
        });

        let mut cim_prov = WmiProvider::new(
            "CIMWin32",
            "root\\cimv2",
            WmiHostingModel::NetworkServiceHost,
            16 * 1024 * 1024,
            64,
        );
        cim_prov.add_instance(
            WmiInstance::new("Win32_OperatingSystem")
                .with_prop("Caption", WmiValue::String("Windows 11 Pro".to_string()))
                .with_prop("BuildNumber", WmiValue::Uint32(22631)),
        );
        cim_prov.add_instance(
            WmiInstance::new("Win32_OperatingSystem")
                .with_prop("Caption", WmiValue::String("Windows 10 Pro".to_string()))
                .with_prop("BuildNumber", WmiValue::Uint32(19045)),
        );

        let pid1 = pool.register_provider(cim_prov).expect("register 1");
        let p2 = WmiProvider::new(
            "StdRegProv",
            "root\\default",
            WmiHostingModel::NetworkServiceHost,
            8 * 1024 * 1024,
            32,
        );
        let pid2 = pool.register_provider(p2).expect("register 2");
        assert_ne!(pid1, pid2);

        // Third provider hits ProcessLimitAllHosts quota.
        let p3 = WmiProvider::new(
            "OverflowProv",
            "root\\cimv2",
            WmiHostingModel::NetworkServiceHost,
            1024,
            4,
        );
        assert_eq!(
            pool.register_provider(p3),
            Err(WmiError::QuotaExceeded("ProcessLimitAllHosts"))
        );

        let rows = pool
            .exec_wql(
                "root\\cimv2",
                "SELECT * FROM Win32_OperatingSystem WHERE BuildNumber=22631",
            )
            .expect("wql");
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].properties.get("Caption"),
            Some(&WmiValue::String("Windows 11 Pro".to_string()))
        );
    }

    #[test]
    fn test_05_msmpeng_realtime_quarantine_exclusions_and_scans() {
        let mut av = MsMpEngDaemon::new();
        let eicar = b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

        let verdict = av.realtime_scan("C:\\Downloads\\eicar.com", eicar);
        let qid = match verdict {
            ScanVerdict::Quarantined {
                quarantine_id,
                threat_name,
                severity,
            } => {
                assert_eq!(threat_name, "Virus:DOS/EICAR_Test_File");
                assert_eq!(severity, ThreatSeverity::Severe);
                quarantine_id
            }
            other => panic!("expected quarantine, got {:?}", other),
        };
        assert_eq!(av.quarantine.len(), 1);
        assert!(av.restore_quarantined(qid).is_some());

        av.add_path_exclusion("C:\\Dev\\Sandbox\\");
        assert_eq!(
            av.realtime_scan("C:\\Dev\\Sandbox\\eicar.com", eicar),
            ScanVerdict::Excluded
        );

        av.start_scan(ScanType::Quick);
        let batch = av.step_scan(&[
            ("C:\\Windows\\notepad.exe", b"clean binary"),
            ("C:\\Temp\\drop.exe", eicar),
        ]);
        assert_eq!(batch.len(), 2);
        av.complete_scan();
        let sess = av.active_scan.as_ref().unwrap();
        assert_eq!(sess.state, ScanLifecycle::Completed);
        assert_eq!(sess.files_scanned, 2);
        assert_eq!(sess.threats_detected, 1);
    }

    #[test]
    fn test_06_runtime_broker_capabilities_and_privacy_controls() {
        let mut broker = RuntimeBrokerDaemon::new();
        let aumid = "Contoso.CameraApp_8wekyb3d8bbwe!App";
        broker.register_app(AppPermissionProfile::new(
            aumid,
            [UwpCapability::Webcam, UwpCapability::Network],
        ));

        assert_eq!(
            broker.check_capability(aumid, UwpCapability::Network, "https://contoso.test"),
            BrokerCheckResult::Granted
        );
        assert_eq!(
            broker.check_capability(aumid, UwpCapability::Filesystem, "C:\\Users\\vida"),
            BrokerCheckResult::DeniedNotDeclared
        );
        assert_eq!(
            broker.check_capability(aumid, UwpCapability::Webcam, "Camera0"),
            BrokerCheckResult::PromptRequired
        );

        broker.set_user_consent(aumid, UwpCapability::Webcam, ConsentDecision::Allow);
        assert_eq!(
            broker.check_capability(aumid, UwpCapability::Webcam, "Camera0"),
            BrokerCheckResult::Granted
        );

        broker.set_global_privacy(UwpCapability::Webcam, false);
        assert_eq!(
            broker.check_capability(aumid, UwpCapability::Webcam, "Camera0"),
            BrokerCheckResult::DeniedByGlobalPrivacy
        );
        assert_eq!(broker.audit_log.len(), 5);
    }

    #[test]
    fn test_07_shell_and_start_menu_experience_hosts() {
        let mut start = StartMenuExperienceHost::new();
        assert_eq!(start.plm_state, PlmState::Suspended);
        start.open_start();
        assert_eq!(start.plm_state, PlmState::Running);
        assert!(start.is_open);
        start.pin_app("Microsoft.Paint");
        start.close_and_suspend();
        assert_eq!(start.plm_state, PlmState::Suspended);
        assert_eq!(start.suspend_count, 1);
        assert_eq!(start.resume_count, 1);

        let mut shell = ShellExperienceHost::new();
        shell.register_jump_list_item(
            "Microsoft.WindowsTerminal",
            JumpListEntry {
                title: "PowerShell 7".to_string(),
                target_path: "pwsh.exe".to_string(),
                arguments: "-NoLogo".to_string(),
                category: "Tasks".to_string(),
            },
        );
        let nid = shell.push_notification("WindowsUpdate", "Restart required", "Updates ready");
        assert_eq!(nid, 1);
        shell.open_flyout(ShellFlyout::ClockCalendar);
        assert_eq!(shell.active_flyout, Some(ShellFlyout::ClockCalendar));
        shell.open_jump_list("Microsoft.WindowsTerminal");
        assert_eq!(shell.active_flyout, Some(ShellFlyout::JumpList));
        shell.dismiss_flyout_and_suspend();
        assert_eq!(shell.plm_state, PlmState::Suspended);
    }

    #[test]
    fn test_08_dllhost_com_surrogate_apartments_and_idle_shutdown() {
        let mut mgr = DllhostManager::new(10);
        mgr.register_class(ComClassEntry {
            clsid: "{A1B2C3D4-0000-0000-0000-000000000001}".to_string(),
            app_id: "{APPID-THUMBNAIL}".to_string(),
            dll_path: "thumbcache.dll".to_string(),
            apartment: ComApartment::Sta,
        });

        let (pid, iid) = mgr
            .activate_clsid("{A1B2C3D4-0000-0000-0000-000000000001}")
            .expect("activate");
        assert_eq!(mgr.add_ref(iid).expect("add_ref"), 2);
        assert_eq!(mgr.release(iid).expect("release 1"), 1);
        assert!(mgr.tick_idle(20).is_empty());

        assert_eq!(mgr.release(iid).expect("release 2"), 0);
        assert!(mgr.tick_idle(5).is_empty());
        let stopped = mgr.tick_idle(5);
        assert_eq!(stopped, vec![pid]);
    }

    #[test]
    fn test_09_sihost_theme_accent_and_wallpaper_broadcasts() {
        let mut si = SihostDaemon::new();
        let explorer_sub = si.subscribe("explorer.exe");
        let start_sub = si.subscribe("StartMenuExperienceHost.exe");

        si.set_theme(ThemeMode::Dark, ThemeMode::Dark);
        si.set_accent(AccentPalette {
            accent_argb: 0xFF88_1798,
            show_on_taskbar: true,
            show_on_titlebars: true,
            transparency_enabled: true,
        });
        si.set_wallpaper("C:\\Wallpapers\\bloom.jpg", WallpaperFit::Fill);

        let exp_events = si.drain_events(explorer_sub);
        let start_events = si.drain_events(start_sub);
        assert_eq!(exp_events.len(), 3);
        assert_eq!(start_events.len(), 3);
        assert!(si.drain_events(explorer_sub).is_empty());
    }

    #[test]
    fn test_10_fontdrvhost_sandbox_parser_and_glyph_cache() {
        let mut drv = FontdrvhostDaemon::new(1024 * 1024, 2);
        let mut otf = vec![0u8; 32];
        otf[0..4].copy_from_slice(b"OTTO");
        otf[4..6].copy_from_slice(&12u16.to_be_bytes());

        let font = drv.load_font("Segoe UI", &otf).expect("load otf");
        assert_eq!(font.format, FontFormat::OpenType);
        assert_eq!(font.num_tables, 12);

        let bad = b"NOTAFONT123456";
        assert_eq!(
            drv.load_font("Corrupt", bad),
            Err(FontDriverError::UnsupportedMagic)
        );

        let g1 = drv.rasterize_glyph(font.font_id, 65, 16).expect("g1");
        let g1_again = drv.rasterize_glyph(font.font_id, 65, 16).expect("g1 hit");
        assert_eq!(g1, g1_again);
        assert_eq!(drv.cache_misses, 1);
        assert_eq!(drv.cache_hits, 1);

        // Cache capacity is 2; rasterizing 2 more glyphs evicts the oldest.
        drv.rasterize_glyph(font.font_id, 66, 16).expect("g2");
        drv.rasterize_glyph(font.font_id, 67, 16).expect("g3");
        assert_eq!(drv.glyph_cache.len(), 2);
        assert!(drv.unload_font(font.font_id));
        assert!(drv.glyph_cache.is_empty());
    }

    #[test]
    fn test_11_audiodg_wasapi_shared_exclusive_src_and_apo() {
        let mut audio = AudiodgDaemon::new(PcmFormat {
            sample_rate_hz: 48_000,
            channels: 1,
            bits_per_sample: 16,
        });

        let s1 = audio
            .open_stream(
                "Browser",
                WasapiShareMode::Shared,
                PcmFormat {
                    sample_rate_hz: 24_000,
                    channels: 1,
                    bits_per_sample: 16,
                },
            )
            .expect("s1");
        let s2 = audio
            .open_stream("Game", WasapiShareMode::Shared, PcmFormat::default())
            .expect("s2");

        // Exclusive open must fail while shared streams exist.
        assert_eq!(
            audio.open_stream("DAW", WasapiShareMode::Exclusive, PcmFormat::default()),
            Err(AudioGraphError::SharedStreamsActive)
        );

        audio.push_samples(s1, &[1000, 1000]).expect("push s1");
        audio
            .push_samples(s2, &[2000, 2000, 2000, 2000])
            .expect("push s2");
        audio
            .add_stream_apo(s2, ApoStage::GainQ8(128))
            .expect("apo");
        audio.master_apo_chain.push(ApoStage::Limiter { ceiling: 1800 });

        let mixed = audio.mix_frame(4);
        assert_eq!(mixed, vec![1800, 1800, 1800, 1800]);

        audio.close_stream(s1).expect("close s1");
        audio.close_stream(s2).expect("close s2");
        let ex = audio
            .open_stream("DAW", WasapiShareMode::Exclusive, PcmFormat::default())
            .expect("exclusive");
        assert_eq!(
            audio.open_stream("Other", WasapiShareMode::Shared, PcmFormat::default()),
            Err(AudioGraphError::ExclusiveDeviceInUse)
        );
        audio.close_stream(ex).expect("close ex");
    }

    #[test]
    fn test_12_dashost_bluetooth_upnp_wifi_direct_pairing() {
        let mut das = DasHostDaemon::new();
        das.discover_device(
            "BTH\\001122334455",
            "WH-1000XM5",
            AssociationProtocol::Bluetooth,
            "00:11:22:33:44:55",
            vec!["A2DP".to_string(), "HFP".to_string()],
        );
        das.discover_device(
            "WFD\\AA-BB",
            "LivingRoomTV",
            AssociationProtocol::WiFiDirect,
            "AA:BB:CC:DD:EE:FF",
            vec!["Miracast".to_string()],
        );

        assert_eq!(
            das.connect_device("BTH\\001122334455"),
            Err(DasHostError::NotPaired("BTH\\001122334455".to_string()))
        );
        assert_eq!(
            das.pair_device("BTH\\001122334455").expect("pair"),
            PairingState::Paired
        );
        assert_eq!(
            das.connect_device("BTH\\001122334455").expect("connect"),
            PairingState::Connected
        );
        assert_eq!(
            das.devices_by_protocol(AssociationProtocol::WiFiDirect).len(),
            1
        );
        das.unpair_device("BTH\\001122334455").expect("unpair");
        assert_eq!(
            das.devices.get("BTH\\001122334455").unwrap().state,
            PairingState::Unpaired
        );
    }

    #[test]
    fn test_13_tiworker_cbs_staging_lock_and_store_cleanup() {
        let mut ti = TiWorkerDaemon::new();
        assert_eq!(
            ti.stage_package("WU", "KB5001", "10.0.22621.1", 10_000, vec![]),
            Err(TiWorkerError::ServicingLockNotHeld)
        );

        ti.acquire_servicing_lock("TrustedInstaller").expect("lock");
        assert_eq!(
            ti.acquire_servicing_lock("OtherClient"),
            Err(TiWorkerError::ServicingLockHeldBy(
                "TrustedInstaller".to_string()
            ))
        );

        ti.stage_package("TrustedInstaller", "BaseSSU", "10.0.1", 40_000, vec![])
            .expect("stage base");
        ti.stage_package(
            "TrustedInstaller",
            "CumulativeKB",
            "10.0.2",
            250_000,
            vec!["BaseSSU".to_string()],
        )
        .expect("stage kb");

        // Dependency check fails before BaseSSU is installed.
        assert!(matches!(
            ti.install_package("TrustedInstaller", "CumulativeKB"),
            Err(TiWorkerError::MissingDependency { .. })
        ));

        ti.install_package("TrustedInstaller", "BaseSSU")
            .expect("install base");
        ti.install_package("TrustedInstaller", "CumulativeKB")
            .expect("install kb");
        ti.mark_superseded("TrustedInstaller", "BaseSSU")
            .expect("supersede");

        let report = ti
            .cleanup_component_store("TrustedInstaller")
            .expect("cleanup");
        assert_eq!(report.packages_removed, 1);
        assert_eq!(report.bytes_reclaimed, 40_000);
        ti.release_servicing_lock("TrustedInstaller")
            .expect("release lock");
    }

    #[test]
    fn test_14_background_task_host_triggers_and_quotas() {
        let mut host = BackgroundTaskHostDaemon::new();
        let t_time = host.register_task(
            "MailApp!App",
            "MailApp.SyncTask",
            BgTrigger::Time {
                interval_minutes: 15,
            },
            BgTaskQuota {
                max_cpu_ms: 500,
                max_memory_kb: 16_384,
            },
        );
        let t_net = host.register_task(
            "WeatherApp!App",
            "WeatherApp.RefreshTask",
            BgTrigger::NetworkStateChange,
            BgTaskQuota::default(),
        );
        let t_sys = host.register_task(
            "OneDrive!App",
            "OneDrive.ResumeTask",
            BgTrigger::System(SystemTriggerEvent::UserPresent),
            BgTaskQuota::default(),
        );

        assert!(host.fire_time_trigger(10).is_empty());
        assert_eq!(host.fire_time_trigger(15), vec![t_time]);
        assert_eq!(
            host.charge_resource_usage(t_time, 600, 4096),
            Some(BgTaskState::CanceledQuotaCpu)
        );

        assert_eq!(host.fire_network_trigger(), vec![t_net]);
        assert_eq!(
            host.charge_resource_usage(t_net, 100, 64_000),
            Some(BgTaskState::CanceledQuotaMemory)
        );

        assert_eq!(
            host.fire_system_trigger(SystemTriggerEvent::UserPresent),
            vec![t_sys]
        );
        assert!(host.complete_task(t_sys));
        assert_eq!(host.tasks[&t_sys].state, BgTaskState::Completed);
    }

    #[test]
    fn test_15_security_health_service_aggregate_report() {
        let mut health = SecurityHealthServiceDaemon::new();
        let clean = health.evaluate_health();
        assert_eq!(clean.overall, HealthStatus::Healthy);
        assert_eq!(clean.action_required_count, 0);

        health.smartscreen_browser_enabled = false;
        let warn = health.evaluate_health();
        assert_eq!(warn.overall, HealthStatus::Warning);
        assert_eq!(warn.action_required_count, 1);

        health.firewall.public_enabled = false;
        let crit = health.evaluate_health();
        assert_eq!(crit.overall, HealthStatus::Critical);
        assert_eq!(crit.action_required_count, 2);
    }

    #[test]
    fn test_16_wlanext_eap_wpa2_wpa3_handshake_and_profiles() {
        let mut wlan = WlanextDaemon::new();
        // Enterprise profile without EAP method must be rejected.
        assert_eq!(
            wlan.add_profile(IhvWlanProfile {
                profile_name: "CorpBad".to_string(),
                ssid: "CorpWiFi".to_string(),
                auth_suite: WlanAuthSuite::Wpa3Enterprise,
                eap_method: EapMethod::None,
                ihv_oui: [0x00, 0x10, 0x18],
                auto_connect: true,
                pmk_cached: false,
            }),
            Err(WlanextError::EapMethodRequired)
        );

        wlan.add_profile(IhvWlanProfile {
            profile_name: "CorpWPA3".to_string(),
            ssid: "CorpWiFi".to_string(),
            auth_suite: WlanAuthSuite::Wpa3Enterprise,
            eap_method: EapMethod::EapTls,
            ihv_oui: [0x00, 0x10, 0x18],
            auto_connect: true,
            pmk_cached: false,
        })
        .expect("add profile");

        wlan.begin_connect("CorpWPA3", "AA:BB:CC:11:22:33", 88)
            .expect("connect");
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::Authenticating
        );
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::EapExchange
        );
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::FourWayMsg1
        );
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::FourWayMsg2
        );
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::FourWayMsg3
        );
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::FourWayMsg4
        );
        assert_eq!(
            wlan.advance_handshake().unwrap(),
            WlanHandshakeState::Connected
        );
        assert!(wlan.pairwise_key_installed);
        assert!(wlan.profiles["CorpWPA3"].pmk_cached);
    }

    #[test]
    fn test_17_suite_integration_and_manifest() {
        assert_eq!(DAEMON_IMAGE_NAMES.len(), 17);
        let mut suite = WindowsBgDaemonSuite::new();
        let eicar = b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
        suite.msmpeng.realtime_scan("C:\\Temp\\bad.exe", eicar);
        let report = suite.sync_defender_health();
        assert_eq!(report.overall, HealthStatus::Critical);
        assert_eq!(report.action_required_count, 1);
    }
}
