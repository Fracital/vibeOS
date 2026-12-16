#![forbid(unsafe_code)]

//! Clean-room 1:1 Rust rewrite of core Windows system management utilities:
//! - `taskmgr.exe` (`TaskManagerEngine`: Classic NT/2k/XP/7 and Modern Win8.1/10/11)
//! - `regedit.exe` (`RegeditEngine`: hierarchical hive tree, `.reg` v5.00 & `REGEDIT4`,
//!   search, rename, and undo stack)
//! - `control.exe` (`ControlPanelHost`: `CPlApplet` message lifecycle, `.cpl` applets,
//!   and canonical `/name Microsoft.*` dispatch)
//! - `mmc.exe` (`MmcHost`: `devmgmt.msc`, `services.msc`, `eventvwr.msc`, `diskmgmt.msc`)

pub mod control_mmc;
pub mod taskmgr_regedit;

pub use control_mmc::{
    AudioDevice, AudioSettings, ControlError, ControlPanelHost, CplAppletDescriptor,
    CplAppletKind, CplInfo, CplLaunchResult, CplMessageEvent, DateTimeSettings,
    DeviceManagerState, DeviceNode, DeviceStatus, DiskManagementState, DisplaySettings,
    EventLevel, EventLogChannel, EventQuery, EventRecord, EventViewerState, FileSystemKind,
    InstalledProgram, MmcConsoleSession, MmcError, MmcHost, MmcSnapInKind, MouseSettings,
    NetworkAdapter, PartitionStyle, PhysicalDisk, RegionSettings, ScmServiceRecord, ScmStartType,
    ScmStatus, ServicesSnapInState, SystemProperties, VolumeHealth, VolumePartition,
    WallpaperStyle, CPL_DBLCLK, CPL_EXIT, CPL_GETCOUNT, CPL_INIT, CPL_INQUIRE, CPL_NEWINQUIRE,
    CPL_SELECT, CPL_STARTWPARMSW, CPL_STOP,
};
pub use taskmgr_regedit::{
    HistoryRingBuffer, PerformanceSummary, PriorityClass, ProcessEntry, ProcessSortColumn,
    ProcessStatus, RegFileVersion, RegImportStats, RegKeyNode, RegSearchHit, RegSearchMatchKind,
    RegSearchOptions, RegUndoEntry, RegValue, RegeditEngine, RegeditError, RegistryHive,
    ServiceRunState, ServiceStartMode, StartupImpact, StartupItem, StartupLocation,
    TaskManagerEngine, TaskManagerStyle, TaskManagerTab, TaskMgrError, TaskMgrServiceEntry,
};

/// Unified host combining the four authentic Windows system management utilities
/// (`taskmgr.exe`, `regedit.exe`, `control.exe`, and `mmc.exe`).
#[derive(Debug, Clone)]
pub struct SystemManagementSuite {
    pub taskmgr: TaskManagerEngine,
    pub regedit: RegeditEngine,
    pub control: ControlPanelHost,
    pub mmc: MmcHost,
}

impl SystemManagementSuite {
    /// Initializes all four utilities with consistent computer name and hardware metrics.
    pub fn new(
        computer_name: &str,
        taskmgr_style: TaskManagerStyle,
        logical_processors: u32,
        memory_total_bytes: u64,
    ) -> Self {
        let mut control = ControlPanelHost::new();
        control.system.computer_name = computer_name.to_string();
        Self {
            taskmgr: TaskManagerEngine::new(taskmgr_style, logical_processors, memory_total_bytes),
            regedit: RegeditEngine::new(),
            control,
            mmc: MmcHost::new(computer_name),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_taskmgr_process_controls_and_60s_history() {
        let mut tm = TaskManagerEngine::new(TaskManagerStyle::Modern, 8, 8 * 1024 * 1024 * 1024);
        assert!(tm.available_tabs().contains(&TaskManagerTab::Startup));
        assert!(tm.available_tabs().contains(&TaskManagerTab::Details));

        let classic = TaskManagerEngine::new(TaskManagerStyle::Classic, 4, 4 * 1024 * 1024 * 1024);
        assert!(classic.available_tabs().contains(&TaskManagerTab::Applications));
        assert!(classic.available_tabs().contains(&TaskManagerTab::Networking));

        // Add a user process and exercise SetPriorityClass, SetProcessAffinityMask, Suspend, Terminate.
        tm.upsert_process(ProcessEntry {
            pid: 4242,
            parent_pid: 1420,
            name: "notepad.exe".to_string(),
            user_name: "Darcy Reed".to_string(),
            session_id: 1,
            cpu_percent: 4.5,
            cpu_time_ms: 500,
            working_set_bytes: 12 * 1024 * 1024,
            commit_bytes: 16 * 1024 * 1024,
            handle_count: 140,
            thread_count: 3,
            priority_class: PriorityClass::Normal,
            affinity_mask: tm.system_affinity_mask(),
            command_line: r"C:\Windows\system32\notepad.exe".to_string(),
            status: ProcessStatus::Running,
            critical: false,
            io_read_bytes_per_sec: 2048,
            io_write_bytes_per_sec: 1024,
            net_bytes_per_sec: 0,
        });

        tm.set_priority_class(4242, PriorityClass::AboveNormal)
            .expect("set priority");
        assert_eq!(
            tm.get_process(4242).unwrap().priority_class,
            PriorityClass::AboveNormal
        );
        assert_eq!(PriorityClass::from_win32(0x8000), Some(PriorityClass::AboveNormal));

        // Valid affinity mask on 8 logical processors (0xFF).
        tm.set_process_affinity_mask(4242, 0x0F)
            .expect("set affinity");
        assert_eq!(tm.get_process(4242).unwrap().affinity_mask, 0x0F);

        // Out-of-range affinity mask must fail.
        assert!(matches!(
            tm.set_process_affinity_mask(4242, 0x100),
            Err(TaskMgrError::InvalidAffinityMask { .. })
        ));

        // Critical process termination must be rejected.
        assert_eq!(
            tm.terminate_process(4, 1),
            Err(TaskMgrError::AccessDeniedCriticalProcess(4))
        );

        // Suspend, resume, then terminate notepad.exe.
        tm.suspend_process(4242).expect("suspend");
        assert_eq!(tm.get_process(4242).unwrap().status, ProcessStatus::Suspended);
        tm.resume_process(4242).expect("resume");
        tm.terminate_process(4242, 0xDEAD).expect("terminate");
        assert!(tm.get_process(4242).is_none());
        assert_eq!(tm.terminated_exit_codes.get(&4242), Some(&0xDEAD));

        // Services & Startup tabs.
        tm.start_service("W32Time").expect("start W32Time");
        assert_eq!(tm.services["W32Time"].status, ServiceRunState::Running);
        tm.stop_service("W32Time").expect("stop W32Time");
        assert_eq!(tm.services["W32Time"].status, ServiceRunState::Stopped);

        tm.set_startup_enabled("OneDrive", false).expect("disable OneDrive");
        assert!(!tm.startup_items.iter().find(|s| s.name == "OneDrive").unwrap().enabled);

        // Push 75 ticks to verify 60-second ring buffer capacity & rollover.
        for _ in 0..75 {
            tm.sample_tick();
        }
        assert_eq!(tm.cpu_history.len(), HistoryRingBuffer::<u8>::CAPACITY);
        assert_eq!(tm.memory_history.len(), 60);
        assert_eq!(tm.disk_history.len(), 60);
        assert_eq!(tm.network_history.len(), 60);
        assert_eq!(tm.cpu_history.as_ordered_vec().len(), 60);

        let summary = tm.performance_summary();
        assert_eq!(summary.logical_processors, 8);
        assert_eq!(summary.process_count, tm.processes.len());
        assert!(summary.handle_count > 0);
        assert!(summary.thread_count > 0);
    }

    #[test]
    fn test_regedit_v500_import_export_roundtrip() {
        let mut reg = RegeditEngine::new_empty();
        let path = r"HKEY_CURRENT_USER\Software\VibeTest\RoundTrip";

        reg.set_value(path, "", RegValue::Sz("Default \"Quoted\" \\ Path".to_string()))
            .expect("default sz");
        reg.set_value(path, "StringVal", RegValue::Sz(r"C:\Windows\System32".to_string()))
            .expect("sz");
        reg.set_value(
            path,
            "ExpandVal",
            RegValue::ExpandSz(r"%SystemRoot%\System32\cmd.exe".to_string()),
        )
        .expect("expand_sz");
        reg.set_value(path, "DwordVal", RegValue::Dword(0xCAFE_BABE))
            .expect("dword");
        reg.set_value(path, "QwordVal", RegValue::Qword(0x0123_4567_89AB_CDEF))
            .expect("qword");
        reg.set_value(
            path,
            "MultiVal",
            RegValue::MultiSz(vec![
                "LineOne".to_string(),
                "LineTwo".to_string(),
                "LineThree".to_string(),
            ]),
        )
        .expect("multi_sz");
        // Long binary value to trigger 78-column line wrapping with `\` continuations.
        let long_bin: Vec<u8> = (0u8..48).collect();
        reg.set_value(path, "BinVal", RegValue::Binary(long_bin.clone()))
            .expect("binary");
        reg.set_value(path, "NoneVal", RegValue::None(vec![0xAA, 0xBB]))
            .expect("none");

        let exported = reg
            .export_reg(r"HKCU\Software\VibeTest", RegFileVersion::V500)
            .expect("export v5.00");
        assert!(exported.starts_with("Windows Registry Editor Version 5.00\r\n"));
        assert!(exported.contains("\\\r\n  "));
        assert!(exported.contains("@=\"Default \\\"Quoted\\\" \\\\ Path\""));
        assert!(exported.contains("\"DwordVal\"=dword:cafebabe"));
        assert!(exported.contains("\"QwordVal\"=hex(b):ef,cd,ab,89,67,45,23,01"));

        // Import into a brand new engine and verify exact 1:1 round-trip equality.
        let mut reg2 = RegeditEngine::new_empty();
        let stats = reg2.import_reg(&exported).expect("import v5.00");
        assert_eq!(stats.version, Some(RegFileVersion::V500));
        assert_eq!(stats.values_set, 8);

        assert_eq!(
            reg2.get_value(path, ""),
            Some(&RegValue::Sz("Default \"Quoted\" \\ Path".to_string()))
        );
        assert_eq!(
            reg2.get_value(path, "StringVal"),
            Some(&RegValue::Sz(r"C:\Windows\System32".to_string()))
        );
        assert_eq!(
            reg2.get_value(path, "ExpandVal"),
            Some(&RegValue::ExpandSz(r"%SystemRoot%\System32\cmd.exe".to_string()))
        );
        assert_eq!(reg2.get_value(path, "DwordVal"), Some(&RegValue::Dword(0xCAFE_BABE)));
        assert_eq!(
            reg2.get_value(path, "QwordVal"),
            Some(&RegValue::Qword(0x0123_4567_89AB_CDEF))
        );
        assert_eq!(
            reg2.get_value(path, "MultiVal"),
            Some(&RegValue::MultiSz(vec![
                "LineOne".to_string(),
                "LineTwo".to_string(),
                "LineThree".to_string(),
            ]))
        );
        assert_eq!(reg2.get_value(path, "BinVal"), Some(&RegValue::Binary(long_bin)));
        assert_eq!(
            reg2.get_value(path, "NoneVal"),
            Some(&RegValue::None(vec![0xAA, 0xBB]))
        );
    }

    #[test]
    fn test_regedit_regedit4_and_delete_semantics() {
        let mut reg = RegeditEngine::new_empty();
        reg.set_value(
            r"HKLM\SOFTWARE\LegacyApp",
            "Path",
            RegValue::ExpandSz(r"%WINDIR%\Legacy".to_string()),
        )
        .unwrap();
        reg.set_value(
            r"HKLM\SOFTWARE\LegacyApp",
            "List",
            RegValue::MultiSz(vec!["Alpha".to_string(), "Beta".to_string()]),
        )
        .unwrap();
        reg.set_value(r"HKLM\SOFTWARE\LegacyApp", "RemoveMe", RegValue::Dword(1))
            .unwrap();
        reg.set_value(r"HKLM\SOFTWARE\LegacyApp\TempSub", "X", RegValue::Dword(2))
            .unwrap();

        let reg4_export = reg
            .export_reg(r"HKLM\SOFTWARE\LegacyApp", RegFileVersion::Regedit4)
            .expect("export REGEDIT4");
        assert!(reg4_export.starts_with("REGEDIT4\r\n"));

        let mut fresh = RegeditEngine::new_empty();
        let st = fresh.import_reg(&reg4_export).expect("import REGEDIT4");
        assert_eq!(st.version, Some(RegFileVersion::Regedit4));
        assert_eq!(
            fresh.get_value(r"HKLM\SOFTWARE\LegacyApp", "Path"),
            Some(&RegValue::ExpandSz(r"%WINDIR%\Legacy".to_string()))
        );
        assert_eq!(
            fresh.get_value(r"HKLM\SOFTWARE\LegacyApp", "List"),
            Some(&RegValue::MultiSz(vec!["Alpha".to_string(), "Beta".to_string()]))
        );

        // Apply `-` key delete and `-` value delete script.
        let delete_script = "\
REGEDIT4\r\n\
\r\n\
[-HKEY_LOCAL_MACHINE\\SOFTWARE\\LegacyApp\\TempSub]\r\n\
\r\n\
[HKEY_LOCAL_MACHINE\\SOFTWARE\\LegacyApp]\r\n\
\"RemoveMe\"=-\r\n";
        let del_stats = fresh.import_reg(delete_script).expect("delete script");
        assert_eq!(del_stats.keys_deleted, 1);
        assert_eq!(del_stats.values_deleted, 1);
        assert!(!fresh.key_exists(r"HKLM\SOFTWARE\LegacyApp\TempSub"));
        assert!(fresh.get_value(r"HKLM\SOFTWARE\LegacyApp", "RemoveMe").is_none());
    }

    #[test]
    fn test_regedit_search_rename_and_undo_stack() {
        let mut reg = RegeditEngine::new();
        reg.set_value(
            r"HKCU\Software\MyVendor\OldApp",
            "OldFlag",
            RegValue::Sz("MagicToken123".to_string()),
        )
        .unwrap();

        // Search across keys, values, and data.
        let hits = reg.search("MagicToken", RegSearchOptions::default());
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, RegSearchMatchKind::ValueData);
        assert_eq!(hits[0].value_name.as_deref(), Some("OldFlag"));

        // Rename value, then rename key, then delete key.
        reg.rename_value(r"HKCU\Software\MyVendor\OldApp", "OldFlag", "NewFlag")
            .expect("rename value");
        assert!(reg.get_value(r"HKCU\Software\MyVendor\OldApp", "OldFlag").is_none());
        assert_eq!(
            reg.get_value(r"HKCU\Software\MyVendor\OldApp", "NewFlag"),
            Some(&RegValue::Sz("MagicToken123".to_string()))
        );

        reg.rename_key(r"HKCU\Software\MyVendor\OldApp", "NewApp")
            .expect("rename key");
        assert!(!reg.key_exists(r"HKCU\Software\MyVendor\OldApp"));
        assert!(reg.key_exists(r"HKCU\Software\MyVendor\NewApp"));

        reg.delete_key(r"HKCU\Software\MyVendor\NewApp")
            .expect("delete key");
        assert!(!reg.key_exists(r"HKCU\Software\MyVendor\NewApp"));

        // Undo delete_key -> NewApp returns.
        reg.undo().expect("undo delete");
        assert!(reg.key_exists(r"HKCU\Software\MyVendor\NewApp"));
        // Undo rename_key -> OldApp returns.
        reg.undo().expect("undo rename key");
        assert!(reg.key_exists(r"HKCU\Software\MyVendor\OldApp"));
        // Undo rename_value -> OldFlag returns.
        reg.undo().expect("undo rename value");
        assert_eq!(
            reg.get_value(r"HKCU\Software\MyVendor\OldApp", "OldFlag"),
            Some(&RegValue::Sz("MagicToken123".to_string()))
        );
    }

    #[test]
    fn test_control_panel_cpl_dispatch_and_applets() {
        let mut cpl = ControlPanelHost::new();
        assert_eq!(cpl.list_applets().len(), 8);

        // Launch via canonical name (`control /name Microsoft.Personalization`).
        let res = cpl
            .launch_command("control /name Microsoft.Personalization")
            .expect("launch desk.cpl via canonical name");
        assert_eq!(res.applet, CplAppletKind::Desk);
        assert_eq!(
            res.messages_dispatched,
            vec![CPL_INIT, CPL_GETCOUNT, CPL_INQUIRE, CPL_DBLCLK, CPL_STOP, CPL_EXIT]
        );

        // Launch with page parameter (`control sysdm.cpl,,3` -> Advanced tab).
        let sys_res = cpl
            .launch_command("control sysdm.cpl,,3")
            .expect("launch sysdm.cpl page 3");
        assert_eq!(sys_res.applet, CplAppletKind::Sysdm);
        assert_eq!(sys_res.page_index, 3);
        assert!(sys_res.messages_dispatched.contains(&CPL_STARTWPARMSW));

        // Verify all 8 authentic .cpl applets resolve and mutate state properly.
        for kind in CplAppletKind::ALL {
            let desc = kind.descriptor();
            assert_eq!(CplAppletKind::resolve(desc.filename), Some(kind));
            assert_eq!(CplAppletKind::resolve(desc.canonical_name), Some(kind));
        }

        cpl.set_display_resolution(2560, 1440).expect("set resolution");
        assert_eq!((cpl.display.width, cpl.display.height), (2560, 1440));

        cpl.set_env_var(true, "VIBE_MODE", "1");
        assert_eq!(cpl.system.system_env.get("VIBE_MODE").map(String::as_str), Some("1"));

        let removed = cpl.uninstall_program("Microsoft Edge").expect("uninstall");
        assert_eq!(removed.name, "Microsoft Edge");

        cpl.configure_adapter_ipv4("Ethernet", false, "192.168.1.50", "255.255.255.0", "192.168.1.1")
            .expect("static ipv4");
        assert!(!cpl.adapters[0].dhcp_enabled);
        assert_eq!(cpl.adapters[0].ipv4_address, "192.168.1.50");

        cpl.set_audio_volume("playback-0", 40, true).expect("mute");
        assert_eq!(cpl.audio.devices[0].volume_percent, 40);
        assert!(cpl.audio.devices[0].muted);

        cpl.set_mouse_pointer_speed(15).expect("mouse speed");
        assert_eq!(cpl.mouse.pointer_speed, 15);
        assert!(cpl.set_mouse_pointer_speed(25).is_err());
    }

    #[test]
    fn test_mmc_devmgmt_and_services_snapins() {
        let mut mmc = MmcHost::new("DESKTOP-TEST");

        let s1 = mmc.open_msc("devmgmt.msc").expect("open devmgmt");
        assert_eq!(s1.snap_in, MmcSnapInKind::DevMgmt);
        let s2 = mmc.open_msc("services.msc").expect("open services");
        assert_eq!(s2.snap_in, MmcSnapInKind::Services);
        assert_eq!(mmc.open_sessions.len(), 2);

        // Device Manager operations.
        let classes = mmc.devmgmt.list_classes();
        assert!(classes.contains(&"Display adapters".to_string()));
        assert!(classes.contains(&"Network adapters".to_string()));

        let nic_id = mmc.devmgmt.devices_in_class("Network adapters")[0]
            .instance_id
            .clone();
        mmc.devmgmt.disable_device(&nic_id).expect("disable nic");
        assert_eq!(mmc.devmgmt.devices[&nic_id].status, DeviceStatus::Disabled);
        mmc.devmgmt.enable_device(&nic_id).expect("enable nic");
        assert_eq!(mmc.devmgmt.devices[&nic_id].status, DeviceStatus::Working);
        mmc.devmgmt
            .update_driver(&nic_id, "Intel Corporation", "12.19.1.37")
            .expect("update driver");
        assert_eq!(mmc.devmgmt.devices[&nic_id].driver_version, "12.19.1.37");
        assert_eq!(mmc.devmgmt.scan_for_hardware_changes(), 1);

        // Services snap-in dependency checks and lifecycle.
        assert!(matches!(
            mmc.services.stop_service("RpcSs", false),
            Err(MmcError::ServiceHasDependents { .. })
        ));
        mmc.services.pause_service("Spooler").expect("pause spooler");
        assert_eq!(mmc.services.services["Spooler"].status, ScmStatus::Paused);
        mmc.services.resume_service("Spooler").expect("resume spooler");
        assert_eq!(mmc.services.services["Spooler"].status, ScmStatus::Running);

        mmc.services.start_service("W32Time").expect("start W32Time");
        assert_eq!(mmc.services.services["W32Time"].status, ScmStatus::Running);
        mmc.services
            .stop_service("W32Time", false)
            .expect("stop W32Time");
        mmc.services
            .set_start_type("W32Time", ScmStartType::Disabled)
            .expect("disable W32Time");
        assert_eq!(
            mmc.services.start_service("W32Time"),
            Err(MmcError::ServiceDisabled("W32Time".to_string()))
        );
    }

    #[test]
    fn test_mmc_eventvwr_and_diskmgmt_snapins() {
        let mut mmc = MmcHost::new("DESKTOP-TEST");
        mmc.open_msc("eventvwr.msc").expect("open eventvwr");
        mmc.open_msc("diskmgmt.msc").expect("open diskmgmt");

        // Event Viewer queries and clear-log audit events (1102 / 104).
        mmc.eventvwr.log_event(
            EventLogChannel::Application,
            EventLevel::Error,
            "Application Error",
            1000,
            "2026-12-12T12:05:00Z",
            "Faulting application name: demo.exe",
        );
        let errors = mmc.eventvwr.query_events(&EventQuery {
            channel: Some(EventLogChannel::Application),
            level: Some(EventLevel::Error),
            ..EventQuery::default()
        });
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].event_id, 1000);

        mmc.eventvwr
            .clear_log(EventLogChannel::Security, "2026-12-12T12:10:00Z");
        let sec = mmc.eventvwr.query_events(&EventQuery {
            channel: Some(EventLogChannel::Security),
            ..EventQuery::default()
        });
        assert_eq!(sec.len(), 1);
        assert_eq!(sec[0].event_id, 1102);

        mmc.eventvwr
            .clear_log(EventLogChannel::Application, "2026-12-12T12:11:00Z");
        let app = mmc.eventvwr.query_events(&EventQuery {
            channel: Some(EventLogChannel::Application),
            ..EventQuery::default()
        });
        assert_eq!(app.len(), 1);
        assert_eq!(app[0].event_id, 104);

        // Disk Management volume create, format, shrink, extend, letter assign, boot protection.
        let gib = 1024u64 * 1024 * 1024;
        assert!(mmc.diskmgmt.unallocated_bytes(0).unwrap() > 40 * gib);

        // Duplicate drive letter 'C' must fail.
        assert_eq!(
            mmc.diskmgmt
                .create_volume(0, 10 * gib, Some('C'), "Dup", FileSystemKind::Ntfs),
            Err(MmcError::DriveLetterInUse('C'))
        );

        let vol_id = mmc
            .diskmgmt
            .create_volume(0, 20 * gib, Some('D'), "Data", FileSystemKind::Ntfs)
            .expect("create D:");
        mmc.diskmgmt
            .format_volume(vol_id, FileSystemKind::ExFat, "Projects")
            .expect("format D:");
        let shrunk = mmc
            .diskmgmt
            .shrink_volume(vol_id, 5 * gib)
            .expect("shrink D:");
        assert_eq!(shrunk, 15 * gib);
        let extended = mmc
            .diskmgmt
            .extend_volume(vol_id, 10 * gib)
            .expect("extend D:");
        assert_eq!(extended, 25 * gib);
        mmc.diskmgmt
            .assign_drive_letter(vol_id, Some('E'))
            .expect("reassign E:");

        // Boot volume (volume_id 2) cannot be deleted.
        assert_eq!(
            mmc.diskmgmt.delete_volume(2),
            Err(MmcError::ProtectedVolume(2))
        );
        // Newly created volume can be deleted.
        mmc.diskmgmt.delete_volume(vol_id).expect("delete E:");
    }

    #[test]
    fn test_system_management_suite_integration() {
        let mut suite = SystemManagementSuite::new(
            "WORKSTATION-01",
            TaskManagerStyle::Modern,
            4,
            16 * 1024 * 1024 * 1024,
        );
        assert_eq!(suite.control.system.computer_name, "WORKSTATION-01");
        assert_eq!(suite.mmc.computer_name, "WORKSTATION-01");

        let launched = suite
            .control
            .launch_command("control ncpa.cpl")
            .expect("launch ncpa.cpl");
        assert_eq!(launched.applet, CplAppletKind::Ncpa);

        let session = suite.mmc.open_msc("devmgmt.msc").expect("open devmgmt");
        assert!(suite.mmc.close_session(session.session_id));

        assert!(suite
            .regedit
            .key_exists(r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion"));
        assert!(suite.taskmgr.performance_summary().process_count >= 10);
    }
}
