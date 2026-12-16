#![forbid(unsafe_code)]

pub mod background_daemons;
pub mod shell_host_procs;

pub use background_daemons::*;
pub use shell_host_procs::*;

use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SystemProcessKind {
    SearchIndexer,
    SearchHost,
    SpoolSv,
    DllHost,
    TaskHostW,
    TaskHost,
    AudioDg,
    WmiPrvSe,
    TrustedInstaller,
    TiWorker,
    SppSvc,
    Vds,
    VsSvc,
    Alg,
    MsDtc,
    LsaIso,
    ShellExperienceHost,
    StartMenuExperienceHost,
    ApplicationFrameHost,
    TextInputHost,
    LockApp,
    WidgetService,
    SiHost,
    FontDrvHost,
}

impl SystemProcessKind {
    pub const ALL_24: [SystemProcessKind; 24] = [
        Self::SearchIndexer,
        Self::SearchHost,
        Self::SpoolSv,
        Self::DllHost,
        Self::TaskHostW,
        Self::TaskHost,
        Self::AudioDg,
        Self::WmiPrvSe,
        Self::TrustedInstaller,
        Self::TiWorker,
        Self::SppSvc,
        Self::Vds,
        Self::VsSvc,
        Self::Alg,
        Self::MsDtc,
        Self::LsaIso,
        Self::ShellExperienceHost,
        Self::StartMenuExperienceHost,
        Self::ApplicationFrameHost,
        Self::TextInputHost,
        Self::LockApp,
        Self::WidgetService,
        Self::SiHost,
        Self::FontDrvHost,
    ];

    pub const fn exe_name(self) -> &'static str {
        match self {
            Self::SearchIndexer => "searchindexer.exe",
            Self::SearchHost => "searchhost.exe",
            Self::SpoolSv => "spoolsv.exe",
            Self::DllHost => "dllhost.exe",
            Self::TaskHostW => "taskhostw.exe",
            Self::TaskHost => "taskhost.exe",
            Self::AudioDg => "audiodg.exe",
            Self::WmiPrvSe => "wmiprvse.exe",
            Self::TrustedInstaller => "trustedinstaller.exe",
            Self::TiWorker => "tiworker.exe",
            Self::SppSvc => "sppsvc.exe",
            Self::Vds => "vds.exe",
            Self::VsSvc => "vssvc.exe",
            Self::Alg => "alg.exe",
            Self::MsDtc => "msdtc.exe",
            Self::LsaIso => "lsaiso.exe",
            Self::ShellExperienceHost => "shellexperiencehost.exe",
            Self::StartMenuExperienceHost => "startmenuexperiencehost.exe",
            Self::ApplicationFrameHost => "applicationframehost.exe",
            Self::TextInputHost => "textinputhost.exe",
            Self::LockApp => "lockapp.exe",
            Self::WidgetService => "widgetservice.exe",
            Self::SiHost => "sihost.exe",
            Self::FontDrvHost => "fontdrvhost.exe",
        }
    }

    pub fn from_exe_name(name: &str) -> Option<Self> {
        let base = name
            .rsplit(|c| c == '\\' || c == '/')
            .next()
            .unwrap_or(name)
            .to_ascii_lowercase();
        Self::ALL_24.into_iter().find(|k| k.exe_name() == base)
    }

    pub const fn default_session_id(self) -> u32 {
        match self {
            Self::SearchHost
            | Self::TaskHostW
            | Self::TaskHost
            | Self::ShellExperienceHost
            | Self::StartMenuExperienceHost
            | Self::ApplicationFrameHost
            | Self::TextInputHost
            | Self::LockApp
            | Self::WidgetService
            | Self::SiHost => 1,
            _ => 0,
        }
    }

    pub const fn default_account(self) -> &'static str {
        match self {
            Self::AudioDg | Self::Alg | Self::SppSvc => "NT AUTHORITY\\LOCAL SERVICE",
            Self::WmiPrvSe | Self::MsDtc => "NT AUTHORITY\\NETWORK SERVICE",
            Self::FontDrvHost => "Font Driver Host\\UMFD-0",
            Self::SearchHost
            | Self::TaskHostW
            | Self::TaskHost
            | Self::ShellExperienceHost
            | Self::StartMenuExperienceHost
            | Self::ApplicationFrameHost
            | Self::TextInputHost
            | Self::LockApp
            | Self::WidgetService
            | Self::SiHost => "VIBEOS\\Darcy Reed",
            _ => "NT AUTHORITY\\SYSTEM",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessRunState {
    Stopped,
    Idle,
    Active,
    Suspended,
    Bypassed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemProcessEntry {
    pub kind: SystemProcessKind,
    pub pid: u32,
    pub ppid: u32,
    pub session_id: u32,
    pub exe_name: &'static str,
    pub account: &'static str,
    pub state: ProcessRunState,
    pub wake_count: u64,
    pub cpu_spin_cycles: u64,
    pub working_set_kb: u32,
}

#[derive(Debug, Clone)]
pub struct SystemDaemonsSupervisor {
    pub search: SearchIndexerDaemon,
    pub com_audio_wmi: ComAudioWmiHosts,
    pub maintenance_storage: MaintenanceStorageDaemons,
    pub shell_hosts: ModernShellHostProcs,
    processes: BTreeMap<SystemProcessKind, SystemProcessEntry>,
    tick: u64,
}

impl Default for SystemDaemonsSupervisor {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemDaemonsSupervisor {
    pub fn new() -> Self {
        let mut processes = BTreeMap::new();
        let mut next_pid: u32 = 1200;

        for kind in SystemProcessKind::ALL_24 {
            let session_id = kind.default_session_id();
            let ppid = if session_id == 0 { 600 } else { 900 };
            let state = match kind {
                SystemProcessKind::LockApp => ProcessRunState::Bypassed,
                SystemProcessKind::TiWorker | SystemProcessKind::WidgetService => ProcessRunState::Suspended,
                _ => ProcessRunState::Idle,
            };
            let working_set_kb = match kind {
                SystemProcessKind::SearchIndexer => 8_192,
                SystemProcessKind::AudioDg => 4_096,
                SystemProcessKind::WmiPrvSe => 3_584,
                SystemProcessKind::LsaIso => 2_048,
                _ => 1_536,
            };
            processes.insert(
                kind,
                SystemProcessEntry {
                    kind,
                    pid: next_pid,
                    ppid,
                    session_id,
                    exe_name: kind.exe_name(),
                    account: kind.default_account(),
                    state,
                    wake_count: 0,
                    cpu_spin_cycles: 0,
                    working_set_kb,
                },
            );
            next_pid += 4;
        }

        Self {
            search: SearchIndexerDaemon::new(),
            com_audio_wmi: ComAudioWmiHosts::new(),
            maintenance_storage: MaintenanceStorageDaemons::new(),
            shell_hosts: ModernShellHostProcs::new(),
            processes,
            tick: 1,
        }
    }

    pub fn advance_tick(&mut self) -> u64 {
        self.tick += 1;
        self.tick
    }

    pub fn current_tick(&self) -> u64 {
        self.tick
    }

    pub fn all_24_registered(&self) -> bool {
        self.processes.len() == 24
            && SystemProcessKind::ALL_24
                .iter()
                .all(|k| self.processes.contains_key(k))
    }

    pub fn process(&self, kind: SystemProcessKind) -> Option<&SystemProcessEntry> {
        self.processes.get(&kind)
    }

    pub fn lookup_by_exe(&self, exe: &str) -> Option<&SystemProcessEntry> {
        let kind = SystemProcessKind::from_exe_name(exe)?;
        self.processes.get(&kind)
    }

    pub fn lookup_by_pid(&self, pid: u32) -> Option<&SystemProcessEntry> {
        self.processes.values().find(|p| p.pid == pid)
    }

    pub fn process_list(&self) -> Vec<&SystemProcessEntry> {
        self.processes.values().collect()
    }

    pub fn wake_process(&mut self, kind: SystemProcessKind) -> bool {
        let Some(entry) = self.processes.get_mut(&kind) else {
            return false;
        };
        entry.wake_count += 1;
        if kind == SystemProcessKind::LockApp {
            entry.state = ProcessRunState::Bypassed;
        } else {
            entry.state = ProcessRunState::Active;
        }
        true
    }

    pub fn quiesce_idle_processes(&mut self) -> usize {
        let mut quiesced = 0;
        for (kind, entry) in &mut self.processes {
            if *kind == SystemProcessKind::LockApp {
                entry.state = ProcessRunState::Bypassed;
                continue;
            }
            if entry.state == ProcessRunState::Active {
                entry.state = match kind {
                    SystemProcessKind::TiWorker | SystemProcessKind::WidgetService => {
                        ProcessRunState::Suspended
                    }
                    _ => ProcessRunState::Idle,
                };
                quiesced += 1;
            }
        }
        quiesced
    }

    pub fn total_cpu_spin_cycles(&self) -> u64 {
        self.processes.values().map(|p| p.cpu_spin_cycles).sum()
    }

    pub fn request_workstation_lock(&mut self, reason: &str) -> bool {
        self.wake_process(SystemProcessKind::LockApp);
        self.shell_hosts.lock_app.request_lock(reason)
    }

    pub fn search_query_via_host(&mut self, session_id: u32, query: &str, max_results: usize) -> Vec<SearchHit> {
        self.wake_process(SystemProcessKind::SearchHost);
        self.wake_process(SystemProcessKind::SearchIndexer);
        self.search.connect_searchhost_session(session_id);
        let hits = self.search.query(query, max_results);
        self.quiesce_idle_processes();
        hits
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_24_system_exes_registered_zero_spin() {
        let sup = SystemDaemonsSupervisor::new();
        assert!(sup.all_24_registered());
        assert_eq!(sup.process_list().len(), 24);
        assert_eq!(sup.total_cpu_spin_cycles(), 0);

        let expected = [
            "searchindexer.exe",
            "searchhost.exe",
            "spoolsv.exe",
            "dllhost.exe",
            "taskhostw.exe",
            "taskhost.exe",
            "audiodg.exe",
            "wmiprvse.exe",
            "trustedinstaller.exe",
            "tiworker.exe",
            "sppsvc.exe",
            "vds.exe",
            "vssvc.exe",
            "alg.exe",
            "msdtc.exe",
            "lsaiso.exe",
            "shellexperiencehost.exe",
            "startmenuexperiencehost.exe",
            "applicationframehost.exe",
            "textinputhost.exe",
            "lockapp.exe",
            "widgetservice.exe",
            "sihost.exe",
            "fontdrvhost.exe",
        ];

        let mut pids = std::collections::BTreeSet::new();
        for name in expected {
            let entry = sup.lookup_by_exe(name).expect("missing process");
            assert_eq!(entry.exe_name, name);
            assert!(pids.insert(entry.pid), "duplicate pid for {name}");
            assert_eq!(sup.lookup_by_pid(entry.pid), Some(entry));
        }
        assert_eq!(
            sup.lookup_by_exe("C:\\Windows\\System32\\spoolsv.exe")
                .map(|e| e.kind),
            Some(SystemProcessKind::SpoolSv)
        );
    }

    #[test]
    fn test_search_indexer_trigram_and_prefix_query() {
        let mut sup = SystemDaemonsSupervisor::new();
        assert!(sup.search.enqueue_crawl(PendingCrawlItem {
            path: "C:\\Users\\vida\\Documents\\vibeos_kernel_notes.txt".to_string(),
            title: "vibeOS Kernel Architecture".to_string(),
            content: "Rust zero-copy scheduler and NTFS volume indexer".to_string(),
            size_bytes: 4096,
            modified_tick: 10,
        }));
        assert!(!sup.search.enqueue_crawl(PendingCrawlItem {
            path: "C:\\Windows\\WinSxS\\manifest.xml".to_string(),
            title: "Excluded".to_string(),
            content: "Should not be crawled".to_string(),
            size_bytes: 128,
            modified_tick: 11,
        }));
        assert_eq!(sup.search.process_crawl_batch(10), 1);

        sup.search.index_document(
            "C:\\Users\\vida\\Desktop\\readme.md",
            "Quick Start Guide",
            "Getting started with vibeOS desktop",
            512,
            12,
        );
        assert_eq!(sup.search.document_count(), 2);

        let hits = sup.search_query_via_host(1, "kernel sched", 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "vibeOS Kernel Architecture");

        let short_prefix = sup.search.query("qu", 5);
        assert_eq!(short_prefix.len(), 1);
        assert_eq!(short_prefix[0].title, "Quick Start Guide");

        assert!(sup.search.remove_document("C:\\Users\\vida\\Desktop\\readme.md"));
        assert!(sup.search.query("Quick", 5).is_empty());
        assert_eq!(sup.search.searchhost_session_count(), 1);
    }

    #[test]
    fn test_dllhost_com_surrogate_and_taskhost_dispatch() {
        let mut hosts = ComAudioWmiHosts::new();
        let clsid = "{3EB3C877-1F16-487C-9050-104DBCD66683}";
        let inst = hosts.dllhost.activate_object(clsid, 1).unwrap();
        assert_eq!(hosts.dllhost.active_count(), 1);
        assert_eq!(hosts.dllhost.add_ref(inst), Some(2));
        assert_eq!(hosts.dllhost.release_object(inst), Some(1));
        assert_eq!(hosts.dllhost.release_object(inst), Some(0));
        assert_eq!(hosts.dllhost.active_count(), 0);
        assert!(hosts.dllhost.activate_object("{00000000-0000-0000-0000-000000000000}", 2).is_err());

        let modern = hosts
            .taskhost
            .dispatch_trigger("UserLogon", Some(TaskHostFlavor::ModernTaskHostW));
        assert_eq!(modern, vec!["WininetCacheTask".to_string()]);
        let legacy = hosts
            .taskhost
            .dispatch_trigger("DeviceArrival", Some(TaskHostFlavor::LegacyTaskHost));
        assert_eq!(legacy, vec!["PlugAndPlayDeviceInstall".to_string()]);
        assert_eq!(hosts.taskhost.task("WininetCacheTask").unwrap().run_count, 1);
    }

    #[test]
    fn test_audiodg_mixer_gain_mute_and_clamping() {
        let mut audio = AudioDeviceGraph::new();
        let s1 = audio.open_stream("Chrome", 0.5);
        let s2 = audio.open_stream("Game", 1.0);
        assert_eq!(audio.active_stream_count(), 2);

        audio.push_samples(s1, &[0.8, 0.8, 1.0]);
        audio.push_samples(s2, &[0.5, 0.9, -1.0]);

        let mixed = audio.mix_samples(3);
        assert!((mixed[0] - 0.9).abs() < 1e-5);
        assert!((mixed[1] - 1.0).abs() < 1e-5); // clamped from 1.3
        assert!((mixed[2] - (-0.5)).abs() < 1e-5);

        audio.set_stream_mute(s2, true);
        audio.push_samples(s1, &[0.4]);
        audio.push_samples(s2, &[0.9]);
        let muted_mix = audio.mix_samples(1);
        assert!((muted_mix[0] - 0.2).abs() < 1e-5);

        assert!(audio.close_stream(s1));
        assert_eq!(audio.active_stream_count(), 1);
    }

    #[test]
    fn test_wmiprvse_wql_and_spoolsv_print_queue() {
        let mut hosts = ComAudioWmiHosts::new();
        let rows = hosts
            .wmiprvse
            .query_wql(
                "root\\cimv2",
                "SELECT Caption, Version FROM Win32_OperatingSystem WHERE OSArchitecture = '64-bit'",
            )
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get("Caption").map(String::as_str), Some("vibeOS NT Workstation"));
        assert_eq!(rows[0].get("Version").map(String::as_str), Some("10.0.22631"));

        let j1 = hosts
            .spoolsv
            .submit_job("Microsoft Print to PDF", "invoice.pdf", 3)
            .unwrap();
        let j2 = hosts
            .spoolsv
            .submit_job("Microsoft XPS Document Writer", "report.xps", 5)
            .unwrap();
        assert!(hosts.spoolsv.pause_job(j1));
        assert_eq!(hosts.spoolsv.process_next_job(), Some(j2));
        assert_eq!(hosts.spoolsv.job(j2).unwrap().status, PrintJobStatus::Completed);
        assert_eq!(hosts.spoolsv.job(j1).unwrap().status, PrintJobStatus::Paused);

        assert!(hosts.spoolsv.resume_job(j1));
        assert_eq!(hosts.spoolsv.process_next_job(), Some(j1));
        assert_eq!(hosts.spoolsv.job(j1).unwrap().status, PrintJobStatus::Completed);
    }

    #[test]
    fn test_trustedinstaller_tiworker_cbs_servicing() {
        let mut maint = MaintenanceStorageDaemons::new();
        assert!(!maint.cbs.tiworker_active);
        maint.cbs.stage_package("KB5044285", "10.0.22631.4317");
        assert!(!maint.cbs.tiworker_active);
        assert_eq!(
            maint.cbs.query_package("KB5044285").unwrap().state,
            CbsPackageState::Staged
        );

        maint.cbs.install_package("KB5044285").unwrap();
        assert_eq!(
            maint.cbs.query_package("KB5044285").unwrap().state,
            CbsPackageState::Installed
        );

        maint.cbs.uninstall_package("KB5044285").unwrap();
        assert_eq!(
            maint.cbs.query_package("KB5044285").unwrap().state,
            CbsPackageState::Uninstalled
        );
        assert_eq!(maint.cbs.completed_transactions, 3);
    }

    #[test]
    fn test_sppsvc_licensing_and_vds_virtual_disks() {
        let mut maint = MaintenanceStorageDaemons::new();
        assert!(maint.sppsvc.is_genuine());
        maint
            .sppsvc
            .install_product_key("W269N-WFGWX-YVC9B-4J6C9-T83GX")
            .unwrap();
        assert_eq!(maint.sppsvc.partial_product_key, "T83GX");
        assert!(maint.sppsvc.install_product_key("BAD").is_err());

        let disk_id = maint.vds.attach_disk(1024, true);
        let p1 = maint
            .vds
            .create_partition(disk_id, 512, "NTFS", Some('d'))
            .unwrap();
        assert_eq!(p1, 1);
        assert_eq!(maint.vds.disk(disk_id).unwrap().partitions[0].drive_letter, Some('D'));
        assert!(maint.vds.create_partition(disk_id, 600, "NTFS", None).is_err());
    }

    #[test]
    fn test_vssvc_alg_and_msdtc_two_phase_commit() {
        let mut maint = MaintenanceStorageDaemons::new();

        // VSS shadow copy
        let set_id = maint.vssvc.start_snapshot_set();
        maint.vssvc.add_volume_to_set(set_id, "C:\\").unwrap();
        let snaps = maint.vssvc.commit_snapshot_set(set_id, 100).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(maint.vssvc.snapshot_count(), 1);
        assert!(maint.vssvc.delete_snapshot(snaps[0]));
        assert_eq!(maint.vssvc.snapshot_count(), 0);

        // ALG pinhole
        let pin = maint.alg.open_pinhole("ftp", 2121, 21);
        assert_eq!(maint.alg.active_pinhole_count(), 1);
        assert!(maint.alg.close_pinhole(pin));
        assert_eq!(maint.alg.active_pinhole_count(), 0);

        // MS DTC 2PC commit
        let tx1 = maint.msdtc.begin_transaction();
        maint.msdtc.enlist_resource(tx1, "SQLServer").unwrap();
        maint.msdtc.enlist_resource(tx1, "NTFS_TxF").unwrap();
        assert_eq!(
            maint.msdtc.vote_prepare(tx1, "SQLServer", true).unwrap(),
            DtcTxState::Active
        );
        assert_eq!(
            maint.msdtc.vote_prepare(tx1, "NTFS_TxF", true).unwrap(),
            DtcTxState::Prepared
        );
        maint.msdtc.commit(tx1).unwrap();
        assert_eq!(maint.msdtc.state(tx1), Some(DtcTxState::Committed));

        // MS DTC 2PC abort on vote=false
        let tx2 = maint.msdtc.begin_transaction();
        maint.msdtc.enlist_resource(tx2, "MQ").unwrap();
        assert_eq!(
            maint.msdtc.vote_prepare(tx2, "MQ", false).unwrap(),
            DtcTxState::Aborted
        );
    }

    #[test]
    fn test_lsaiso_credential_guard_sealing() {
        let mut lsa = IsolatedLsaGuard::new();
        let h = lsa.seal_credential("VIBEOS\\vida", b"s3cr3t-pass");
        assert_eq!(lsa.account_for_handle(h), Some("VIBEOS\\vida"));
        assert!(lsa.verify_secret(h, b"s3cr3t-pass"));
        assert!(!lsa.verify_secret(h, b"wrong-pass"));

        let t1 = lsa.derive_challenge_token(h, 0x1122_3344).unwrap();
        let t2 = lsa.derive_challenge_token(h, 0x5566_7788).unwrap();
        assert_ne!(t1, t2);
        assert!(lsa.revoke_credential(h));
        assert!(!lsa.verify_secret(h, b"s3cr3t-pass"));
    }

    #[test]
    fn test_modern_shell_hosts_flyouts_start_uwp_input_widgets() {
        let mut shell = ModernShellHostProcs::new();

        // shellexperiencehost.exe
        shell.shell_experience.open_flyout(ShellFlyoutKind::QuickSettings);
        assert_eq!(shell.shell_experience.active_flyout(), Some(ShellFlyoutKind::QuickSettings));
        let toast = shell.shell_experience.push_toast("vibeOS.Update", "Ready", "No restart needed");
        assert_eq!(shell.shell_experience.active_toast_count(), 1);
        assert!(shell.shell_experience.dismiss_toast(toast));
        assert_eq!(shell.shell_experience.active_toast_count(), 0);

        // startmenuexperiencehost.exe
        assert!(shell.start_menu.toggle());
        shell.start_menu.set_search_query("notepad");
        assert_eq!(shell.start_menu.search_query, "notepad");
        assert!(shell.start_menu.pin_app("vibeOS.Calculator"));
        assert!(!shell.start_menu.toggle());
        assert!(shell.start_menu.search_query.is_empty());

        // applicationframehost.exe
        let frame = shell.app_frame_host.create_frame("Microsoft.WindowsCalculator", "Calculator", 400, 600);
        assert_eq!(shell.app_frame_host.focused_frame(), Some(frame));
        assert!(shell.app_frame_host.suspend_frame(frame));
        assert_eq!(shell.app_frame_host.frame(frame).unwrap().lifecycle, UwpLifecycleState::Suspended);
        assert!(shell.app_frame_host.activate_frame(frame));
        assert_eq!(shell.app_frame_host.frame(frame).unwrap().lifecycle, UwpLifecycleState::Running);

        // textinputhost.exe
        shell.text_input.begin_composition("nihongo");
        assert_eq!(shell.text_input.commit_composition(), "nihongo");
        shell.text_input.push_clipboard_entry("copied text");
        assert_eq!(shell.text_input.clipboard_entries().front().map(String::as_str), Some("copied text"));

        // widgetservice.exe
        assert!(!shell.widget_service.board_open);
        assert!(shell.widget_service.toggle_board());
        assert!(shell.widget_service.refresh_widget("weather", "{\"temp_c\":24}", 55));
        assert_eq!(shell.widget_service.widget("weather").unwrap().payload_json, "{\"temp_c\":24}");
    }

    #[test]
    fn test_lockapp_always_unlocked_policy() {
        let mut sup = SystemDaemonsSupervisor::new();
        assert!(!sup.shell_hosts.lock_app.is_locked());
        assert_eq!(sup.shell_hosts.lock_app.policy, LockScreenPolicy::AlwaysUnlocked);

        assert!(!sup.request_workstation_lock("Win+L"));
        assert!(!sup.request_workstation_lock("IdleTimeout"));
        assert!(!sup.shell_hosts.lock_app.is_locked());
        assert_eq!(sup.shell_hosts.lock_app.lock_requests_bypassed, 2);
        assert_eq!(
            sup.process(SystemProcessKind::LockApp).unwrap().state,
            ProcessRunState::Bypassed
        );
    }

    #[test]
    fn test_sihost_fontdrvhost_and_supervisor_quiesce() {
        let mut sup = SystemDaemonsSupervisor::new();
        sup.wake_process(SystemProcessKind::SiHost);
        sup.shell_hosts.sihost.set_theme(true, 0x00_8817_98);
        assert!(sup.shell_hosts.sihost.dark_mode);
        assert_eq!(sup.shell_hosts.sihost.theme_change_epoch, 1);

        sup.wake_process(SystemProcessKind::FontDrvHost);
        let metrics = sup
            .shell_hosts
            .font_driver_host
            .lookup_glyph_metrics("Consolas", 'A')
            .unwrap();
        assert_eq!(metrics.advance_width, 1024);

        let quiesced = sup.quiesce_idle_processes();
        assert!(quiesced >= 2);
        assert_eq!(sup.process(SystemProcessKind::SiHost).unwrap().state, ProcessRunState::Idle);
        assert_eq!(sup.total_cpu_spin_cycles(), 0);
    }
}
