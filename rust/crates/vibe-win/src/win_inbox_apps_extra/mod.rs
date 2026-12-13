//! Extra Windows Inbox Programs (12 standalone 1:1 Rust implementations).
//!
//! Zero external dependencies, `#![forbid(unsafe_code)]`, and clean on both
//! native targets and `wasm32-unknown-unknown`.

#![forbid(unsafe_code)]

pub mod charmap;
pub mod cleanmgr;
pub mod dfrgui;
pub mod dxdiag;
pub mod eventvwr;
pub mod msinfo32;
pub mod mstsc;
pub mod perfmon;
pub mod regedit;
pub mod resmon;
pub mod sndvol;
pub mod wordpad;

/// Identifier for each of the 12 extra Windows inbox programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ExtraInboxAppId {
    Regedit,
    WordPad,
    CharMap,
    SndVol,
    Mstsc,
    CleanMgr,
    DfrgUi,
    MsInfo32,
    DxDiag,
    EventVwr,
    PerfMon,
    ResMon,
}

/// Static catalog metadata for an extra Windows inbox program.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtraInboxAppSpec {
    pub id: ExtraInboxAppId,
    pub exe_name: &'static str,
    pub alias_exe: Option<&'static str>,
    pub display_name: &'static str,
    pub system_path: &'static str,
}

/// All 12 extra Windows inbox programs.
pub const EXTRA_INBOX_APPS: &[ExtraInboxAppSpec] = &[
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::Regedit,
        exe_name: "regedit.exe",
        alias_exe: Some("regedt32.exe"),
        display_name: "Registry Editor",
        system_path: r"C:\Windows\regedit.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::WordPad,
        exe_name: "wordpad.exe",
        alias_exe: Some("write.exe"),
        display_name: "WordPad",
        system_path: r"C:\Program Files\Windows NT\Accessories\wordpad.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::CharMap,
        exe_name: "charmap.exe",
        alias_exe: None,
        display_name: "Character Map",
        system_path: r"C:\Windows\System32\charmap.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::SndVol,
        exe_name: "sndvol.exe",
        alias_exe: Some("sndvol32.exe"),
        display_name: "Volume Mixer",
        system_path: r"C:\Windows\System32\SndVol.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::Mstsc,
        exe_name: "mstsc.exe",
        alias_exe: None,
        display_name: "Remote Desktop Connection",
        system_path: r"C:\Windows\System32\mstsc.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::CleanMgr,
        exe_name: "cleanmgr.exe",
        alias_exe: None,
        display_name: "Disk Cleanup",
        system_path: r"C:\Windows\System32\cleanmgr.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::DfrgUi,
        exe_name: "dfrgui.exe",
        alias_exe: None,
        display_name: "Optimize Drives",
        system_path: r"C:\Windows\System32\dfrgui.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::MsInfo32,
        exe_name: "msinfo32.exe",
        alias_exe: None,
        display_name: "System Information",
        system_path: r"C:\Windows\System32\msinfo32.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::DxDiag,
        exe_name: "dxdiag.exe",
        alias_exe: None,
        display_name: "DirectX Diagnostic Tool",
        system_path: r"C:\Windows\System32\dxdiag.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::EventVwr,
        exe_name: "eventvwr.exe",
        alias_exe: Some("eventvwr.msc"),
        display_name: "Event Viewer",
        system_path: r"C:\Windows\System32\eventvwr.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::PerfMon,
        exe_name: "perfmon.exe",
        alias_exe: Some("perfmon.msc"),
        display_name: "Performance Monitor",
        system_path: r"C:\Windows\System32\perfmon.exe",
    },
    ExtraInboxAppSpec {
        id: ExtraInboxAppId::ResMon,
        exe_name: "resmon.exe",
        alias_exe: None,
        display_name: "Resource Monitor",
        system_path: r"C:\Windows\System32\resmon.exe",
    },
];

/// Resolves an executable name (with or without `.exe`, case-insensitive) to its spec.
pub fn lookup_extra_inbox_app(name: &str) -> Option<&'static ExtraInboxAppSpec> {
    let normalized = name.trim().to_ascii_lowercase();
    let with_exe = if normalized.ends_with(".exe") || normalized.ends_with(".msc") {
        normalized.clone()
    } else {
        format!("{}.exe", normalized)
    };
    EXTRA_INBOX_APPS.iter().find(|spec| {
        spec.exe_name.eq_ignore_ascii_case(&normalized)
            || spec.exe_name.eq_ignore_ascii_case(&with_exe)
            || spec.alias_exe.is_some_and(|a| {
                a.eq_ignore_ascii_case(&normalized) || a.eq_ignore_ascii_case(&with_exe)
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn test_catalog_lookup_all_12_apps() {
        assert_eq!(EXTRA_INBOX_APPS.len(), 12);
        assert_eq!(
            lookup_extra_inbox_app("regedit").unwrap().id,
            ExtraInboxAppId::Regedit
        );
        assert_eq!(
            lookup_extra_inbox_app("sndvol32.exe").unwrap().id,
            ExtraInboxAppId::SndVol
        );
        assert_eq!(
            lookup_extra_inbox_app("sndvol.exe").unwrap().id,
            ExtraInboxAppId::SndVol
        );
        assert_eq!(
            lookup_extra_inbox_app("RESMON").unwrap().id,
            ExtraInboxAppId::ResMon
        );
    }

    #[test]
    fn test_01_regedit_hives_crud_find_favorites_and_reg_v5_roundtrip() {
        use regedit::{RegFindOptions, RegValue, RegeditApp, RegistryHive};

        let mut app = RegeditApp::new();
        for hive in RegistryHive::ALL {
            assert!(app.get_key(hive.full_name()).is_ok());
        }

        let key = r"HKCU\Software\vibeOS\TestApp";
        app.set_value(key, "", RegValue::Sz("DefaultVal".to_string()))
            .unwrap();
        app.set_value(key, "StrVal", RegValue::Sz("Hello\\World".to_string()))
            .unwrap();
        app.set_value(key, "DwordVal", RegValue::Dword(0x1234_ABCD))
            .unwrap();
        app.set_value(key, "QwordVal", RegValue::Qword(0x0102_0304_0506_0708))
            .unwrap();
        app.set_value(key, "BinVal", RegValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF]))
            .unwrap();
        app.set_value(
            key,
            "ExpandVal",
            RegValue::ExpandSz("%SystemRoot%\\System32".to_string()),
        )
        .unwrap();
        app.set_value(
            key,
            "MultiVal",
            RegValue::MultiSz(vec!["Alpha".to_string(), "Beta".to_string()]),
        )
        .unwrap();

        // Favorites
        app.add_favorite("TestFav", key).unwrap();
        assert_eq!(app.list_favorites().len(), 1);
        let jumped = app.jump_to_favorite("TestFav").unwrap();
        assert_eq!(jumped, r"HKEY_CURRENT_USER\Software\vibeOS\TestApp");

        // Search
        let hits = app.find("Hello\\World", RegFindOptions::default());
        assert!(!hits.is_empty());

        // Export .reg v5.00 and import into fresh RegeditApp
        let exported = app.export_reg_v5(Some(key)).unwrap();
        assert!(exported.starts_with("Windows Registry Editor Version 5.00"));
        assert!(exported.contains("dword:1234abcd"));
        assert!(exported.contains("hex(b):"));
        assert!(exported.contains("hex(2):"));
        assert!(exported.contains("hex(7):"));

        let mut fresh = RegeditApp::new();
        let applied = fresh.import_reg_v5(&exported).unwrap();
        assert!(applied >= 7);
        assert_eq!(
            fresh.get_value(key, "QwordVal").unwrap(),
            &RegValue::Qword(0x0102_0304_0506_0708)
        );
        assert_eq!(
            fresh.get_value(key, "MultiVal").unwrap(),
            &RegValue::MultiSz(vec!["Alpha".to_string(), "Beta".to_string()])
        );
        assert_eq!(
            fresh.get_value(key, "ExpandVal").unwrap(),
            &RegValue::ExpandSz("%SystemRoot%\\System32".to_string())
        );

        // Delete key via .reg syntax
        let del_script = format!(
            "Windows Registry Editor Version 5.00\r\n\r\n[-{}]\r\n",
            jumped
        );
        fresh.import_reg_v5(&del_script).unwrap();
        assert!(fresh.get_key(key).is_err());
    }

    #[test]
    fn test_02_wordpad_rtf_roundtrip_bullets_undo_redo_and_page_setup() {
        use wordpad::{CharFormat, PageOrientation, PaperSize, ParagraphAlign, WordPadApp};

        let mut wp = WordPadApp::new();
        wp.page_setup.paper_size = PaperSize::A4;
        wp.page_setup.orientation = PageOrientation::Landscape;
        let (pw, ph) = wp.page_setup.printable_area_twips();
        assert!(pw > ph);

        wp.set_paragraph_style(0, ParagraphAlign::Center, false);
        wp.append_run(
            0,
            "Heading",
            CharFormat {
                bold: true,
                italic: false,
                underline: true,
                font_family: "Georgia".to_string(),
                font_size_pt: 16,
                color_rgb: (20, 40, 180),
            },
        );
        wp.set_paragraph_style(1, ParagraphAlign::Left, true);
        wp.append_run(1, "Bullet item", CharFormat::default());

        assert!(wp.can_undo());
        assert!(wp.undo());
        assert!(wp.can_redo());
        assert!(wp.redo());

        let rtf = wp.to_rtf();
        assert!(rtf.starts_with("{\\rtf1"));
        assert!(rtf.contains("\\landscape"));

        let parsed = WordPadApp::from_rtf(&rtf).unwrap();
        assert_eq!(parsed.paragraphs.len(), 2);
        assert_eq!(parsed.paragraphs[0].alignment, ParagraphAlign::Center);
        assert!(parsed.paragraphs[0].runs[0].format.bold);
        assert!(parsed.paragraphs[0].runs[0].format.underline);
        assert_eq!(parsed.paragraphs[0].runs[0].format.font_size_pt, 16);
        assert_eq!(parsed.paragraphs[0].runs[0].format.color_rgb, (20, 40, 180));
        assert!(parsed.paragraphs[1].bullet);
        assert!(parsed.plain_text().contains("* Bullet item"));
    }

    #[test]
    fn test_03_charmap_blocks_zoom_alt_keystroke_and_copy_builder() {
        use charmap::{CharMapApp, BMP_BLOCKS};

        let mut cm = CharMapApp::new();
        assert!(BMP_BLOCKS.len() >= 10);
        assert!(cm.select_font("Consolas"));
        assert_eq!(cm.selected_font, "Consolas");
        assert!(cm.select_block_by_name("Latin-1 Supplement"));
        let chars = cm.current_block_chars();
        assert!(chars.contains(&'\u{00A9}'));

        let preview = cm.zoom_char('\u{00A9}');
        assert_eq!(preview.unicode_notation, "U+00A9");
        assert_eq!(preview.alt_keystroke.as_deref(), Some("Alt+0169"));
        assert_eq!(preview.block_name, "Latin-1 Supplement");

        let euro = cm.inspect_char('\u{20AC}');
        assert_eq!(euro.unicode_notation, "U+20AC");
        assert_eq!(euro.alt_keystroke.as_deref(), Some("Alt+0128"));

        cm.select_char('\u{00A9}');
        cm.select_char('\u{20AC}');
        let copied = cm.copy_to_clipboard();
        assert_eq!(copied, "\u{00A9}\u{20AC}");
        cm.clear_selection();
        assert!(cm.copy_buffer.is_empty());
    }

    #[test]
    fn test_04_sndvol_channels_balance_mute_and_app_sessions() {
        use sndvol::{MixerChannelId, SndVolApp};

        let mut vol = SndVolApp::new();
        vol.set_channel_volume(MixerChannelId::Master, 80);
        vol.set_channel_balance(MixerChannelId::Master, -50);
        let master = vol.channels.get(&MixerChannelId::Master).unwrap();
        assert_eq!(master.effective_lr_pct(), (80, 40));

        vol.upsert_app_session(1337, "winamp.exe", 50);
        assert_eq!(vol.effective_app_output_lr(1337), Some((40, 20)));

        vol.set_channel_mute(MixerChannelId::Master, true);
        assert_eq!(vol.effective_app_output_lr(1337), Some((0, 0)));

        vol.set_channel_mute(MixerChannelId::Master, false);
        assert!(vol.set_app_mute(1337, true));
        assert_eq!(vol.effective_app_output_lr(1337), Some((0, 0)));
    }

    #[test]
    fn test_05_mstsc_rdp_roundtrip_and_connection_state_machine() {
        use mstsc::{MstscApp, RdpAudioMode, RdpConnectionState};

        let mut rdp = MstscApp::new();
        assert!(rdp.begin_connect().is_err());

        rdp.full_address = "10.0.0.50:3389".to_string();
        rdp.username = "CORP\\vida".to_string();
        rdp.display.desktop_width = 2560;
        rdp.display.desktop_height = 1440;
        rdp.display.smart_sizing = true;
        rdp.local_resources.audio_mode = RdpAudioMode::PlayRemote;
        rdp.local_resources.redirect_drives = true;

        let serialized = rdp.to_rdp_file();
        let parsed = MstscApp::from_rdp_file(&serialized).unwrap();
        assert_eq!(parsed.full_address, "10.0.0.50:3389");
        assert_eq!(parsed.username, "CORP\\vida");
        assert_eq!(parsed.display.desktop_width, 2560);
        assert_eq!(parsed.local_resources.audio_mode, RdpAudioMode::PlayRemote);
        assert!(parsed.local_resources.redirect_drives);

        rdp.begin_connect().unwrap();
        assert_eq!(rdp.state, RdpConnectionState::ResolvingHost);
        assert_eq!(*rdp.advance_handshake(), RdpConnectionState::ConnectingTcp);
        assert_eq!(*rdp.advance_handshake(), RdpConnectionState::TlsHandshake);
        assert_eq!(*rdp.advance_handshake(), RdpConnectionState::CredSspAuth);
        assert_eq!(*rdp.advance_handshake(), RdpConnectionState::ChannelSetup);
        assert_eq!(*rdp.advance_handshake(), RdpConnectionState::Connected);

        rdp.trigger_reconnect();
        assert_eq!(rdp.state, RdpConnectionState::Reconnecting { attempt: 1 });
        assert_eq!(*rdp.advance_handshake(), RdpConnectionState::Connected);
        rdp.disconnect();
        assert_eq!(rdp.state, RdpConnectionState::Disconnected);
    }

    #[test]
    fn test_06_cleanmgr_scan_reclaim_calculation_and_locked_files() {
        use cleanmgr::{CleanMgrApp, CleanupCategoryId};

        let mut cm = CleanMgrApp::new('C');
        cm.scan_drive();
        assert!(cm.scanned);

        // Windows Update Cache requires elevation.
        assert!(!cm.set_category_selected(CleanupCategoryId::WindowsUpdateCache, true));

        let expected_reclaim = cm.selected_reclaimable_bytes();
        assert!(expected_reclaim > 0);

        let report = cm.execute_cleanup();
        assert_eq!(report.bytes_reclaimed, expected_reclaim);
        assert!(report.files_deleted >= 4);
        assert_eq!(report.files_skipped_locked, 1);
        assert_eq!(cm.selected_reclaimable_bytes(), 0);
    }

    #[test]
    fn test_07_dfrgui_hdd_defrag_vs_ssd_trim_and_schedule() {
        use dfrgui::{DfrgUiApp, DriveMediaType, OptimizeFrequency};

        let mut df = DfrgUiApp::new();
        let c_an = df.analyze_drive('C').unwrap();
        assert_eq!(c_an.media_type, DriveMediaType::SolidStateDrive);
        assert!(c_an.needs_optimization);

        let d_an = df.analyze_drive('D').unwrap();
        assert_eq!(d_an.media_type, DriveMediaType::HardDiskDrive);
        assert_eq!(d_an.fragmentation_percent, 18);
        assert!(d_an.needs_optimization);

        let c_opt = df.optimize_drive('C').unwrap();
        assert_eq!(c_opt.operation, "TRIM");
        assert!(c_opt.trimmed_blocks > 0);

        let d_opt = df.optimize_drive('D').unwrap();
        assert_eq!(d_opt.operation, "Defragmentation");
        assert_eq!(d_opt.after_frag_pct, 0);

        df.set_schedule(true, OptimizeFrequency::Daily);
        assert_eq!(df.schedule.frequency, OptimizeFrequency::Daily);
    }

    #[test]
    fn test_08_msinfo32_tree_search_and_nfo_xml_export() {
        use msinfo32::MsInfo32App;

        let mut info = MsInfo32App::new();
        assert!(info.select_category("Display"));
        assert!(!info.selected_entries().is_empty());

        let hits = info.search("vibeCPU");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].0, "System Summary");

        let xml = info.export_nfo_xml();
        assert!(xml.starts_with("<?xml version=\"1.0\""));
        assert!(xml.contains("<MsInfo>"));
        assert!(xml.contains("<Category name=\"Hardware Resources\">"));
        assert!(xml.contains("<Category name=\"Software Environment\">"));
    }

    #[test]
    fn test_09_dxdiag_tabs_acceleration_and_txt_report() {
        use dxdiag::{AccelerationStatus, DxDiagApp, DxDiagTab};

        let mut dx = DxDiagApp::new();
        dx.active_tab = DxDiagTab::Display;
        assert!(dx.all_graphics_accelerations_enabled());

        dx.displays[0].agp_status = AccelerationStatus::Disabled;
        assert!(!dx.all_graphics_accelerations_enabled());

        let report = dx.export_dxdiag_txt();
        assert!(report.contains("System Information"));
        assert!(report.contains("Display Devices"));
        assert!(report.contains("Sound Devices"));
        assert!(report.contains("DirectInput Devices"));
        assert!(report.contains("AGP Status: Disabled"));
    }

    #[test]
    fn test_10_eventvwr_channels_filters_xml_and_clear_log() {
        use eventvwr::{EventChannel, EventFilter, EventLevel, EventViewerApp};

        let mut ev = EventViewerApp::new();
        let mut filter = EventFilter::default();
        filter.levels = BTreeSet::from([EventLevel::Critical, EventLevel::Warning]);
        let sys_hits = ev.query(EventChannel::System, &filter);
        assert_eq!(sys_hits.len(), 2);

        let xml = sys_hits[0].to_event_xml();
        assert!(xml.contains("<Event xmlns="));
        assert!(xml.contains("<Channel>System</Channel>"));

        let general = sys_hits[0].to_general_pane();
        assert!(general.contains("Log Name:"));

        let cleared = ev.clear_log(EventChannel::Security, true);
        assert_eq!(cleared, 1);
        assert_eq!(ev.count(EventChannel::Security), 1);
        let post_clear = ev.query(EventChannel::Security, &EventFilter::default());
        assert_eq!(post_clear[0].event_id, 1102);
    }

    #[test]
    fn test_11_perfmon_counters_ring_stats_and_collector_sets() {
        use perfmon::{CollectorStatus, CounterPath, PerfMonApp};

        let parsed = CounterPath::parse(r"\Processor(_Total)\% Processor Time").unwrap();
        assert_eq!(parsed.object, "Processor");
        assert_eq!(parsed.instance.as_deref(), Some("_Total"));
        assert_eq!(parsed.counter, "% Processor Time");

        let mut pm = PerfMonApp::new(3);
        let cpu_path = r"\Processor(_Total)\% Processor Time";
        pm.record_sample(cpu_path, 10.0).unwrap();
        pm.record_sample(cpu_path, 20.0).unwrap();
        pm.record_sample(cpu_path, 30.0).unwrap();
        pm.record_sample(cpu_path, 40.0).unwrap(); // evicts 10.0

        let stats = pm.counter_stats(cpu_path).unwrap();
        assert_eq!(stats.count, 3);
        assert!((stats.min - 20.0).abs() < 1e-6);
        assert!((stats.max - 40.0).abs() < 1e-6);
        assert!((stats.average - 30.0).abs() < 1e-6);

        assert!(pm.start_collector_set("System Performance"));
        assert_eq!(
            pm.collector_sets.get("System Performance").unwrap().status,
            CollectorStatus::Running
        );
        pm.poll_collector_sets();
        let csv = pm.export_collector_csv("System Performance").unwrap();
        assert!(csv.contains(r#"\Processor(_Total)\% Processor Time"#));
        assert!(csv.contains("40.00"));
        assert!(pm.stop_collector_set("System Performance"));
    }

    #[test]
    fn test_12_resmon_tabs_pid_filtering_handles_modules_and_tcp() {
        use resmon::{ProcessRunState, ResMonApp, ResMonTab};

        let mut rm = ResMonApp::new();
        rm.active_tab = ResMonTab::Network;
        assert_eq!(rm.visible_tcp_connections().len(), 2);

        rm.set_pid_filter(1024, true);
        assert_eq!(rm.visible_tcp_connections().len(), 1);
        assert_eq!(rm.visible_modules().len(), 2);
        assert_eq!(rm.visible_handles("explorer").len(), 2);

        let (cpu_before, ws, _, _) = rm.totals();
        assert!(cpu_before > 0.0);
        assert_eq!(ws, 96_000);

        assert!(rm.set_process_state(1024, ProcessRunState::Suspended));
        let (cpu_after, _, _, _) = rm.totals();
        assert_eq!(cpu_after, 0.0);
    }
}
