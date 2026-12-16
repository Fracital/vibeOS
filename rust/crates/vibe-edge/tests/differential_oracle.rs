//! Differential oracle and property tests verifying 1:1 behavioral parity between
//! `Generalkidd/LegacyEdge` (C#/XAML) and `vibe-edge` (Rust).

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::json;
use vibe_edge::devtools::{CallFrame, CssRule, DebuggerState};
use vibe_edge::stomp_bridge::resolve_redirect_url;
use vibe_edge::theme::icons;
use vibe_edge::util::{format_general_datetime, percent_decode};
use vibe_edge::*;

// =============================================================================
// Models differential oracle tests
// =============================================================================

#[test]
fn browser_item_detail_and_serde_schema() {
    let item = BrowserItem {
        title: "Wikipedia".into(),
        url: "https://en.wikipedia.org/wiki/Main_Page".into(),
        icon_url: "https://en.wikipedia.org/favicon.ico".into(),
        token: String::new(),
        folder: "FavoritesBar".into(),
        added: 1_700_000_000, // 2023-11-14 22:13:20 UTC
    };
    assert_eq!(item.detail(), "11/14/2023 10:13 PM");
    let json_val = serde_json::to_value(&item).unwrap();
    assert_eq!(json_val["title"], "Wikipedia");
    assert_eq!(json_val["url"], "https://en.wikipedia.org/wiki/Main_Page");
    assert_eq!(json_val["icon"], "https://en.wikipedia.org/favicon.ico");
    assert_eq!(json_val["folder"], "FavoritesBar");
    assert_eq!(json_val["added"], 1_700_000_000);
}

#[test]
fn browser_tab_defaults_match_csharp() {
    let mut tab = BrowserTab::new();
    assert_eq!(tab.title, "New tab");
    assert_eq!(tab.address, "");
    assert_eq!(tab.zoom_percent, 100.0);
    assert_eq!(tab.pdf_raster_scale, 1.0);
    assert_eq!(tab.pdf_zoom, 1.0);
    assert!(tab.pdf_fit_width);
    assert_eq!(tab.pdf_current_page, 1);
    assert!(!tab.is_private);
    assert!(!tab.is_pinned);
    assert!(!tab.is_muted);
    assert!(!tab.is_aside);

    tab.is_pdf_view = true;
    tab.pdf_current_page = 7;
    tab.clear_pdf_state();
    assert!(!tab.is_pdf_view);
    assert_eq!(tab.pdf_current_page, 1);
    assert_eq!(tab.pdf_load_generation, 1);

    let priv_tab = BrowserTab::new_private();
    assert!(priv_tab.is_private);
}

#[test]
fn download_item_format_bytes_matches_csharp_oracle() {
    assert_eq!(DownloadItem::format_bytes(0), "0 B");
    assert_eq!(DownloadItem::format_bytes(512), "512 B");
    assert_eq!(DownloadItem::format_bytes(1023), "1023 B");
    assert_eq!(DownloadItem::format_bytes(1024), "1.00 KB");
    assert_eq!(DownloadItem::format_bytes(1536), "1.50 KB");
    assert_eq!(DownloadItem::format_bytes(10 * 1024), "10.0 KB");
    assert_eq!(DownloadItem::format_bytes(1024 * 1024), "1.00 MB");
    assert_eq!(DownloadItem::format_bytes(12_500_000), "11.9 MB");
    assert_eq!(DownloadItem::format_bytes(5 * 1024 * 1024 * 1024), "5.00 GB");
    assert_eq!(
        DownloadItem::format_bytes(2 * 1024 * 1024 * 1024 * 1024),
        "2.00 TB"
    );
}

#[test]
fn download_item_state_presentation_and_visibility() {
    let mut item = DownloadItem {
        id: Guid::new_v4().to_hyphenated(),
        title: "setup.exe".into(),
        source_url: "https://cdn.example.com/files/setup.exe".into(),
        added: 1_700_000_000,
        state: LegacyDownloadState::Queued,
        ..Default::default()
    };

    assert_eq!(item.source_text(), "cdn.example.com");
    assert_eq!(item.status_text(), "Starting\u{2026}");
    assert!(item.is_indeterminate());
    assert!(item.is_active());
    assert!(!item.is_terminal());
    assert!(!item.can_pause());
    assert!(item.can_cancel());
    assert_eq!(item.active_visibility(), Visibility::Visible);
    assert_eq!(item.terminal_visibility(), Visibility::Collapsed);
    assert_eq!(item.cancel_visibility(), Visibility::Visible);

    // Running with known total
    item.state = LegacyDownloadState::Running;
    item.bytes_received = 512 * 1024;
    item.total_bytes = 1024 * 1024;
    assert!(!item.is_indeterminate());
    assert!((item.progress_value() - 50.0).abs() < 1e-9);
    assert!(item.can_pause());
    assert_eq!(item.pause_visibility(), Visibility::Visible);
    assert_eq!(
        item.status_text(),
        "Downloading \u{2014} 512.0 KB of 1.00 MB (50%)"
    );
    assert_eq!(item.hub_status_text(), "512.0 KB  Downloading - 50%");
    assert_eq!(item.estimate_eta_seconds(512.0 * 1024.0), Some(1));
    assert_eq!(DownloadItem::format_speed(1024 * 1024), "1.00 MB/s");
    assert_eq!(DownloadItem::format_eta(3665), "1h 01m");

    // Paused
    item.state = LegacyDownloadState::Paused;
    assert!(item.can_resume());
    assert!(!item.can_pause());
    assert_eq!(item.resume_visibility(), Visibility::Visible);
    assert_eq!(item.hub_status_text(), "512.0 KB  Paused - 50%");

    // Completed
    item.state = LegacyDownloadState::Completed;
    item.bytes_received = 1024 * 1024;
    item.completed_at = Some(1_700_000_000);
    assert!(item.is_terminal());
    assert!(item.can_open());
    assert!(!item.can_retry());
    assert_eq!(item.open_visibility(), Visibility::Visible);
    assert_eq!(
        item.status_text(),
        format!(
            "1.00 MB  \u{2022}  Downloaded {}",
            format_general_datetime(1_700_000_000)
        )
    );

    // Failed with error message
    item.state = LegacyDownloadState::Failed;
    item.error_message = Some("The connection timed out.".into());
    assert!(item.is_failure());
    assert!(item.can_retry());
    assert_eq!(item.retry_visibility(), Visibility::Visible);
    assert_eq!(
        item.status_text(),
        "Couldn't download \u{2014} The connection timed out."
    );
}

#[test]
fn omnibox_suggestion_automation_name() {
    let mut s = OmniboxSuggestion {
        title: "Wikipedia".into(),
        detail: "https://en.wikipedia.org".into(),
        ..Default::default()
    };
    assert_eq!(s.automation_name(), "Wikipedia, https://en.wikipedia.org");
    s.detail = "   ".into();
    assert_eq!(s.automation_name(), "Wikipedia");
}

// =============================================================================
// BrowserDataStore differential oracle tests
// =============================================================================

#[test]
fn browser_data_store_settings_defaults_and_home_recovery() {
    let store = BrowserDataStore::new_in_memory();
    assert_eq!(store.home_page(), "https://en.wikipedia.org/wiki/Main_Page");
    assert_eq!(store.startup_page(), store.home_page());
    assert_eq!(store.startup_mode(), "PreviousPages");
    assert_eq!(store.search_template(), "https://www.bing.com/search?q={0}");
    assert_eq!(store.new_tab_mode(), "TopSitesAndSuggestedContent");
    assert_eq!(store.app_theme(), "Light");
    assert!(!store.show_favorites_bar());
    assert!(store.show_home_button());
    assert!(store.restore_previous_session());
    assert!(store.show_legacy_support_notice());
    assert!(store.show_search_suggestions());
    assert!(store.ask_what_to_do_with_each_download());

    // AppTheme coerces unknown values to Light
    store.set_app_theme("Dark");
    assert_eq!(store.app_theme(), "Dark");
    store.set_app_theme("InvalidTheme");
    assert_eq!(store.app_theme(), "Light");

    // One-time RecoverHomeButtonAfterChromeFix migration
    store.set_show_home_button(false);
    assert!(!store.show_home_button());
    store.recover_home_button_after_chrome_fix();
    assert!(store.show_home_button());
    // Subsequent user toggle is preserved
    store.set_show_home_button(false);
    store.recover_home_button_after_chrome_fix();
    assert!(!store.show_home_button());
}

#[test]
fn browser_data_store_history_dedup_caps_and_top_sites() {
    let backend = Arc::new(InMemoryStorageBackend::new());
    let clock = Arc::new(FixedClock::new_seconds(1_700_000_000));
    let store = BrowserDataStore::with_backend_and_clock(backend, clock.clone());

    // Two visits within 2 minutes to same URL (different case) collapse into one
    store.record_history("Initial", "https://Example.COM/page", "");
    clock.advance_seconds(60);
    let h = store.record_history("Updated", "https://example.com/page", "icon.ico");
    assert_eq!(h.len(), 1);
    assert_eq!(h[0].title, "Updated");
    assert_eq!(h[0].icon_url, "icon.ico");

    // Visit after >= 120 seconds creates a new row
    clock.advance_seconds(120);
    let h = store.record_history("Second Visit", "https://example.com/page", "icon.ico");
    assert_eq!(h.len(), 2);

    // Cap at 250 entries
    for i in 0..260 {
        clock.advance_seconds(1);
        store.record_history(&format!("Page {i}"), &format!("https://site{i}.test/"), "");
    }
    assert_eq!(store.load_history().len(), 250);

    // Top sites ranks most frequent first
    clock.advance_seconds(200);
    store.record_history("Fav", "https://frequent.test/", "");
    clock.advance_seconds(200);
    store.record_history("Fav", "https://frequent.test/", "");
    clock.advance_seconds(200);
    store.record_history("Fav", "https://frequent.test/", "");
    let top = store.top_sites(1);
    assert_eq!(top[0].url, "https://frequent.test/");

    // Clear browsing data wipes History and Session
    store.save_session(&["https://a.test".into(), "https://b.test".into()]);
    assert_eq!(store.load_session().len(), 2);
    store.clear_browsing_data();
    assert!(store.load_history().is_empty());
    assert!(store.load_session().is_empty());
}

#[test]
fn browser_data_store_legacy_download_migration_and_fallback() {
    let backend = Arc::new(InMemoryStorageBackend::new());
    let clock = Arc::new(FixedClock::new_seconds(1_700_000_000));
    let store = BrowserDataStore::with_backend_and_clock(backend.clone(), clock);

    // Seed legacy BrowserItem-era "Downloads"
    store.save_legacy_downloads(&[BrowserItem {
        title: "legacy.zip".into(),
        url: "https://example.com/legacy.zip".into(),
        icon_url: String::new(),
        token: "tok-1".into(),
        folder: String::new(),
        added: 1_699_000_000,
    }]);

    // First load migrates once and deletes legacy "Downloads"
    let records = store.load_download_records();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].title, "legacy.zip");
    assert_eq!(records[0].state, LegacyDownloadState::Completed);
    assert!(store.load_downloads().is_empty());

    // Clearing migrated records must NOT resurrect legacy rows
    store.replace_download_records(&[]);
    assert!(store.load_download_records().is_empty());

    // Simulate file write failure -> falls back to LocalSettings for payloads < 6000 bytes
    backend.set_fail_file_writes(true);
    store.upsert_favorite(BrowserItem::new("Bing", "https://www.bing.com"));
    backend.set_fail_file_writes(false);
    let favs = store.load_favorites();
    assert_eq!(favs.len(), 1);
    assert_eq!(favs[0].title, "Bing");
}

// =============================================================================
// DownloadCoordinator state machine tests
// =============================================================================

#[test]
fn download_coordinator_full_lifecycle_and_reconciliation() {
    let backend = Arc::new(InMemoryStorageBackend::new());
    let clock = Arc::new(FixedClock::new_seconds(1_700_000_000));
    let store = Arc::new(BrowserDataStore::with_backend_and_clock(
        backend,
        clock.clone(),
    ));
    let transport = Arc::new(InMemoryDownloadTransport::new());
    let fal = Arc::new(InMemoryFutureAccessRegistry::new());

    // Pre-seed an orphaned active download in store so initialize() marks it Failed
    let orphan_id = Guid::new_v4().to_hyphenated();
    store.save_download_records(&[DownloadItem {
        id: orphan_id.clone(),
        title: "orphan.bin".into(),
        source_url: "https://example.com/orphan.bin".into(),
        operation_id: Guid::new_v4().to_hyphenated(),
        added: 1_699_999_000,
        state: LegacyDownloadState::Running,
        ..Default::default()
    }]);

    let coord = DownloadCoordinator::new(store.clone(), transport.clone(), fal.clone(), clock.clone());
    let events = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
    let events_clone = events.clone();
    coord.on_snapshots_changed(move |ev| {
        events_clone.lock().unwrap().push(ev.changed_id.clone());
    });

    coord.initialize();
    assert!(coord.is_initialized());
    let orphan = coord.get_snapshot(&orphan_id).unwrap();
    assert_eq!(orphan.state, LegacyDownloadState::Failed);
    assert_eq!(
        orphan.error_message.as_deref(),
        Some("The transfer is no longer available.")
    );

    // Unsupported URI scheme rejected
    let dest = coord.create_default_destination("archive.zip");
    assert!(coord.enqueue("javascript:alert(1)", dest.clone()).is_err());

    // Enqueue valid HTTPS download
    let item = coord
        .enqueue("https://example.com/archive.zip", dest)
        .unwrap();
    assert_eq!(item.state, LegacyDownloadState::Running);
    assert!(item.file_token.starts_with(DownloadCoordinator::MANAGED_TOKEN_PREFIX));

    // Pause -> Resume -> Complete
    assert!(coord.pause(&item.id));
    assert_eq!(
        coord.get_snapshot(&item.id).unwrap().state,
        LegacyDownloadState::Paused
    );
    assert!(coord.resume(&item.id));
    assert_eq!(
        coord.get_snapshot(&item.id).unwrap().state,
        LegacyDownloadState::Running
    );

    let op_guid = Guid::try_parse(&item.operation_id).unwrap();
    let updated = transport
        .set_progress(
            op_guid,
            4096,
            4096,
            BackgroundTransferStatus::Completed,
            None,
        )
        .unwrap();
    clock.advance_seconds(2);
    coord.report_operation_update(&item.id, &updated);

    let completed = coord.get_snapshot(&item.id).unwrap();
    assert_eq!(completed.state, LegacyDownloadState::Completed);
    assert_eq!(completed.bytes_received, 4096);
    assert!(completed.completed_at.is_some());

    // Resolve file succeeds while in FAL, then marks Missing if removed from FAL
    assert!(coord.resolve_file(&item.id).is_some());
    fal.remove(&completed.file_token);
    assert!(coord.resolve_file(&item.id).is_none());
    assert_eq!(
        coord.get_snapshot(&item.id).unwrap().state,
        LegacyDownloadState::Missing
    );

    // Retry with replacement file succeeds
    let replacement = coord.create_default_destination("archive.zip");
    let retried = coord.retry(&item.id, Some(replacement)).unwrap().unwrap();
    assert_eq!(retried.state, LegacyDownloadState::Running);

    // Cancel transitions to Canceled, then clear_terminal removes it
    assert!(coord.cancel(&item.id));
    assert_eq!(
        coord.get_snapshot(&item.id).unwrap().state,
        LegacyDownloadState::Canceled
    );
    assert!(coord.clear_terminal() >= 2);
    assert!(coord.get_snapshots().is_empty());
    assert!(!events.lock().unwrap().is_empty());
}

// =============================================================================
// Theme, Win10 visual tokens, and AppLifecycle tests
// =============================================================================

#[test]
fn theme_palette_matches_app_xaml_exact_hex_tokens() {
    assert_eq!(EdgePalette::LIGHT.title_bar.to_hex(), "#CCCCCC");
    assert_eq!(EdgePalette::LIGHT.active_tab.to_hex(), "#F2F2F2");
    assert_eq!(EdgePalette::LIGHT.text.to_hex(), "#1B1B1B");
    assert_eq!(EdgePalette::LIGHT.rail.tint_color.to_hex(), "#E7E7E7");
    assert!((EdgePalette::LIGHT.rail.tint_opacity - 0.88).abs() < 1e-6);

    assert_eq!(EdgePalette::DARK.title_bar.to_hex(), "#1F1F1F");
    assert_eq!(EdgePalette::DARK.active_tab.to_hex(), "#171717");
    assert_eq!(EdgePalette::DARK.address_background.to_hex(), "#373737");
    assert_eq!(EdgePalette::DARK.toolbar_divider.to_hex(), "#080808");
    assert_eq!(EdgePalette::DARK.rail.tint_color.to_hex(), "#202020");
    assert!((EdgePalette::DARK.rail.tint_opacity - 0.74).abs() < 1e-6);

    assert_eq!(EDGE_BLUE.to_hex(), "#0078D7");
    assert_eq!(EDGE_SECURE_LOCK_GREEN.to_hex(), "#007855");
    assert_eq!(EDGE_PDF_TOOLBAR_BG.to_hex(), "#2B2B2B");
    assert_eq!(EDGE_PDF_CANVAS_BG.to_hex(), "#4A4A4A");

    // InPrivate forces Dark palette over Light, but respects HighContrast
    assert_eq!(
        EdgePalette::resolve(ThemeMode::Light, true),
        EdgePalette::DARK
    );
    assert_eq!(
        EdgePalette::resolve(ThemeMode::HighContrast, true),
        EdgePalette::HIGH_CONTRAST
    );
    assert_eq!(
        EdgePalette::LIGHT.brush_by_key("EdgeBlueBrush"),
        Some(EDGE_BLUE)
    );
    assert_eq!(icons::SECURITY_LOCK, '\u{E72E}');

    // Backwards compatibility down to Win 1.01
    assert!(!WindowsCompatEra::Win101.supports_acrylic());
    assert!(!WindowsCompatEra::Win101.supports_truecolor());
    assert!(WindowsCompatEra::Win10EdgeHtml.supports_acrylic());
    assert!(WindowsCompatEra::Win10EdgeHtml.supports_truecolor());
}

#[test]
fn app_lifecycle_protocol_and_suspend_resume() {
    let mut app = AppLifecycle::default();
    app.write_startup_failure("2026-12-16", "App constructor", "test error");
    assert!(app.startup_failure_log.is_some());

    app.on_launched();
    assert!(app.window_active);
    assert!(app.main_page_loaded);
    assert!(app.startup_failure_log.is_none());

    let act = app.on_protocol_activated("legacyedge:///https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FMain_Page");
    assert_eq!(
        act,
        AppActivation::Protocol {
            raw_uri: "legacyedge:///https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FMain_Page".into(),
            resolved_address: Some("https://en.wikipedia.org/wiki/Main_Page".into()),
        }
    );
    assert_eq!(
        app.opened_external_addresses,
        vec!["https://en.wikipedia.org/wiki/Main_Page"]
    );

    let mut saved = false;
    let mut flushed = false;
    let mut refreshed = false;
    app.on_suspending(|| saved = true, || flushed = true);
    app.on_resuming(|| refreshed = true);
    assert!(saved && flushed && refreshed);
    assert_eq!(app.suspend_count, 1);
    assert_eq!(app.resume_count, 1);
}

// =============================================================================
// Stomp bridge + vibeDOS launch alignment tests
// =============================================================================

#[test]
fn stomp_codec_roundtrip_property_and_redirects_cookies() {
    let cfg = StompConfig::default();
    for url in [
        "https://en.wikipedia.org/wiki/Main_Page",
        "https://www.bing.com/search?q=vibeOS+LegacyEdge&form=QBLH",
        "http://127.0.0.1:8080/test?a=1&b=2#frag",
        "https://example.com/path/with spaces/file.pdf",
    ] {
        let encoded = cfg.encode_url(url);
        assert!(encoded.starts_with("/scripts/stomp/service/"));
        assert_eq!(cfg.decode_url(&encoded).as_deref(), Some(url));
    }

    // Redirect + cookie jar + download transport
    let mock = Arc::new(MockStompTransport::new());
    let mut redir_headers = BTreeMap::new();
    redir_headers.insert("Location".into(), "/final.bin".into());
    mock.add_route(
        "https://cdn.example.com/start",
        StompResponse {
            status: 302,
            final_url: "https://cdn.example.com/start".into(),
            headers: redir_headers,
            set_cookies: vec!["sid=abc123; Path=/; Secure; HttpOnly; Max-Age=3600".into()],
            body: Vec::new(),
            redirect_chain: Vec::new(),
        },
    );
    mock.add_route(
        "https://cdn.example.com/final.bin",
        StompResponse {
            status: 200,
            final_url: "https://cdn.example.com/final.bin".into(),
            headers: BTreeMap::new(),
            set_cookies: Vec::new(),
            body: b"EDGE_PAYLOAD".to_vec(),
            redirect_chain: Vec::new(),
        },
    );

    let bridge = Arc::new(StompFetchBridge::new(cfg, mock.clone()));
    let resp = bridge
        .fetch(StompRequest::get("https://cdn.example.com/start"), 1000)
        .unwrap();
    assert_eq!(resp.status, 200);
    assert_eq!(resp.final_url, "https://cdn.example.com/final.bin");
    assert_eq!(resp.redirect_chain, vec!["https://cdn.example.com/start"]);
    assert_eq!(resp.body, b"EDGE_PAYLOAD");

    // Verify cookie was forwarded on redirected HTTPS request
    let seen = mock.requests_seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].headers.get("Cookie").map(String::as_str), Some("sid=abc123"));

    // Wire StompDownloadTransport into DownloadCoordinator
    let store = Arc::new(BrowserDataStore::new_in_memory());
    let dl_transport = Arc::new(StompDownloadTransport::new(bridge));
    let fal = Arc::new(InMemoryFutureAccessRegistry::new());
    let clock = Arc::new(FixedClock::new_seconds(1_700_000_000));
    let coord = DownloadCoordinator::new(store, dl_transport, fal, clock);
    let dest = coord.create_default_destination("final.bin");
    let dl = coord
        .enqueue("https://cdn.example.com/start", dest)
        .unwrap();
    assert_eq!(dl.state, LegacyDownloadState::Completed);

    // Relative redirect helper
    assert_eq!(
        resolve_redirect_url("https://a.test/dir/page.html", "next.html"),
        "https://a.test/dir/next.html"
    );
    assert_eq!(percent_decode("hello%20world%21"), "hello world!");
}

#[test]
fn vibedos_suite_shortcut_launch_alignment_win101_to_win11() {
    // Win 1.01 .COM via port 0x51A
    let win101 = EdgeLaunchDescriptor::resolve(
        "C:\\VIBEDOS\\EDGE.COM",
        VibeDosLaunchChannel::ComPort0x51A,
        WindowsCompatEra::Win101,
        &["https://en.wikipedia.org/wiki/Main_Page"],
    )
    .unwrap();
    assert_eq!(win101.app_id, "msedge");
    assert_eq!(win101.canonical_exe, "msedge.exe");
    assert_eq!(VibeDosLaunchChannel::DOS_LAUNCH_IO_PORT, 0x051A);

    // Win 95 - Win 11 PE32 .EXE via CPUID 0x40000099
    let win10 = EdgeLaunchDescriptor::resolve(
        "C:\\Program Files\\Microsoft\\Edge\\msedge.exe",
        VibeDosLaunchChannel::Pe32Cpuid0x40000099,
        WindowsCompatEra::Win10EdgeHtml,
        &["--inprivate", "https://www.bing.com"],
    )
    .unwrap();
    assert_eq!(win10.app_id, "msedge");
    assert!(win10.in_private);
    assert_eq!(win10.initial_url.as_deref(), Some("https://www.bing.com"));
    assert_eq!(VibeDosLaunchChannel::WIN32_LAUNCH_CPUID_LEAF, 0x4000_0099);

    // Native vibeOS desktop alias
    assert!(EdgeLaunchDescriptor::matches_app_alias("legacy-edge"));
    assert!(EdgeLaunchDescriptor::matches_app_alias("iexplore.exe"));
    assert!(!EdgeLaunchDescriptor::matches_app_alias("notepad.exe"));
}

// =============================================================================
// F12 Edge DevTools + js2wasm bridge tests
// =============================================================================

#[test]
fn devtools_elements_console_network_sources_perf_emulation() {
    let mut dt = EdgeDevTools::new();
    let mut js = BuiltinJsBridge::default();
    js.globals.insert("navigator.appName".into(), "\"LegacyEdge\"".into());

    assert!(dt.toggle_open());
    dt.select_panel(DevToolsPanel::Elements);

    // Elements DOM + CSS cascade
    let html = dt.elements.add_node(None, "html", None);
    let body = dt.elements.add_node(Some(html), "body", None);
    dt.elements.set_attribute(body, "id", "app");
    dt.elements.set_attribute(body, "class", "fluent light");
    let mut decls = BTreeMap::new();
    decls.insert("color".into(), "#1B1B1B".into());
    decls.insert("background".into(), "#FAFAFA".into());
    dt.elements.stylesheets.push(CssRule {
        selector: ".fluent".into(),
        declarations: decls,
        source_url: "edge.css".into(),
        line: 1,
    });
    dt.elements.edit_inline_style(body, "color", "#0078D7");
    let computed = dt.elements.computed_styles(body);
    assert_eq!(computed.get("color").map(String::as_str), Some("#0078D7"));
    assert_eq!(
        computed.get("background").map(String::as_str),
        Some("#FAFAFA")
    );

    // Console REPL via JSON-RPC 2.0
    let eval_res = dt
        .dispatch_command(
            "Runtime.evaluate",
            &json!({ "expression": "40 + 2" }),
            &mut js,
            1000,
        )
        .unwrap();
    assert_eq!(eval_res["ok"], true);
    assert_eq!(eval_res["value_json"], "42");
    assert_eq!(eval_res["wasm_compiled"], true);

    // Network waterfall
    dt.record_network(NetworkRecord {
        id: "req-1".into(),
        method: "GET".into(),
        url: "https://en.wikipedia.org/".into(),
        resource_type: "document".into(),
        status: 200,
        response_bytes: 12345,
        request_headers: BTreeMap::new(),
        response_headers: BTreeMap::new(),
        timing: NetworkTiming {
            dns_ms: 5,
            connect_ms: 10,
            tls_ms: 15,
            ttfb_ms: 40,
            download_ms: 20,
        },
        started_at_ms: 1000,
        proxied_via_stomp: true,
    });
    assert_eq!(dt.network_records[0].timing.total_ms(), 90);
    dt.on_navigation_started();
    assert!(dt.network_records.is_empty());

    // Sources / Breakpoints
    let bp = dt
        .dispatch_command(
            "Debugger.setBreakpointByUrl",
            &json!({ "url": "app.js", "lineNumber": 42, "columnNumber": 4 }),
            &mut js,
            1001,
        )
        .unwrap();
    assert_eq!(bp["line"], 42);
    dt.pause_on_frame(CallFrame {
        frame_id: "f0".into(),
        function_name: "main".into(),
        url: "app.js".into(),
        line: 42,
        column: 4,
    });
    assert_eq!(dt.debugger_state, DebuggerState::Paused);
    dt.dispatch_command("Debugger.resume", &json!({}), &mut js, 1002)
        .unwrap();
    assert_eq!(dt.debugger_state, DebuggerState::Running);

    // Performance & Emulation
    dt.dispatch_command("Performance.start", &json!({}), &mut js, 1003)
        .unwrap();
    dt.performance.record_marker("layout", "rendering", 0.0, 4.2);
    dt.performance.frame_times_ms.extend([16.0, 16.0, 16.0, 16.0]);
    let perf = dt
        .dispatch_command("Performance.stop", &json!({}), &mut js, 1004)
        .unwrap();
    assert_eq!(perf["markerCount"], 1);
    assert!((perf["averageFps"].as_f64().unwrap() - 62.5).abs() < 1e-6);

    let emu = dt
        .dispatch_command(
            "Emulation.setDeviceMetricsOverride",
            &json!({ "width": 1920, "height": 1080, "deviceScaleFactor": 1.5 }),
            &mut js,
            1005,
        )
        .unwrap();
    assert_eq!(emu["width"], 1920);
    assert_eq!(emu["height"], 1080);
}
