#![forbid(unsafe_code)]

//! Wave 144: Zero-dependency safe Rust rewrite of 14 Accessibility, IME,
//! Text Services, Input, and Language Windows binaries:
//! `oleacc.dll`, `uiautomationcore.dll`, `msctf.dll`, `imm32.dll`,
//! `textinputframework.dll`, `inputhost.dll`, `coremessaging.dll`,
//! `coreuicomponents.dll`, `msutb.dll`, `ctfmon.exe`, `tabtip.exe`,
//! `osk.exe`, `narrator.exe`, and `magnify.exe`.

pub mod a11y_apps;
pub mod langbar_daemons;
pub mod msaa_uia;
pub mod tsf_imm;
pub mod winrt_input_core;

pub use a11y_apps::*;
pub use langbar_daemons::*;
pub use msaa_uia::*;
pub use tsf_imm::*;
pub use winrt_input_core::*;

/// Unified facade owning all 14 Accessibility, IME, Input, and Language binaries.
#[derive(Debug, Clone)]
pub struct AccessibilityImeSuite {
    pub oleacc: OleAccDll,
    pub uia: UiAutomationCoreDll,
    pub msctf: MsCtfDll,
    pub imm32: Imm32Dll,
    pub text_input: TextInputFrameworkDll,
    pub input_host: InputHostDll,
    pub core_messaging: CoreMessagingDll,
    pub core_ui: CoreUiComponentsDll,
    pub msutb: MsUtbDll,
    pub ctfmon: CtfMonExe,
    pub tabtip: TabTipExe,
    pub osk: OskExe,
    pub narrator: NarratorExe,
    pub magnify: MagnifyExe,
}

impl Default for AccessibilityImeSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl AccessibilityImeSuite {
    pub const COVERED_BINARIES: &'static [&'static str] = &[
        "oleacc.dll",
        "uiautomationcore.dll",
        "msctf.dll",
        "imm32.dll",
        "textinputframework.dll",
        "inputhost.dll",
        "coremessaging.dll",
        "coreuicomponents.dll",
        "msutb.dll",
        "ctfmon.exe",
        "tabtip.exe",
        "osk.exe",
        "narrator.exe",
        "magnify.exe",
    ];

    pub fn new() -> Self {
        Self {
            oleacc: OleAccDll::new(),
            uia: UiAutomationCoreDll::new(),
            msctf: MsCtfDll::new(),
            imm32: Imm32Dll::new(),
            text_input: TextInputFrameworkDll::new(),
            input_host: InputHostDll::new(),
            core_messaging: CoreMessagingDll::new(),
            core_ui: CoreUiComponentsDll::new(),
            msutb: MsUtbDll::new(),
            ctfmon: CtfMonExe::new(),
            tabtip: TabTipExe::new(),
            osk: OskExe::new(),
            narrator: NarratorExe::new(),
            magnify: MagnifyExe::default(),
        }
    }

    pub fn covered_binaries() -> &'static [&'static str] {
        Self::COVERED_BINARIES
    }

    pub fn has_binary(name: &str) -> bool {
        Self::COVERED_BINARIES
            .iter()
            .any(|b| b.eq_ignore_ascii_case(name))
    }

    /// Raises a UIA event and forwards it to Narrator if Narrator is running.
    pub fn raise_uia_and_narrate(&mut self, node_id: u64, event_id: i32) -> Result<usize, i32> {
        let count = self.uia.uia_raise_automation_event(node_id, event_id)?;
        if let (Some(last_event), Some(node)) =
            (self.uia.event_log().last().cloned(), self.uia.node(node_id).cloned())
        {
            self.narrator.handle_uia_event(&last_event, &node);
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_suite_covers_all_14_binaries() {
        let _suite = AccessibilityImeSuite::new();
        assert_eq!(AccessibilityImeSuite::covered_binaries().len(), 14);
        for bin in [
            "oleacc.dll",
            "uiautomationcore.dll",
            "msctf.dll",
            "imm32.dll",
            "textinputframework.dll",
            "inputhost.dll",
            "coremessaging.dll",
            "coreuicomponents.dll",
            "msutb.dll",
            "ctfmon.exe",
            "tabtip.exe",
            "osk.exe",
            "narrator.exe",
            "magnify.exe",
        ] {
            assert!(AccessibilityImeSuite::has_binary(bin), "missing {bin}");
            assert!(AccessibilityImeSuite::has_binary(&bin.to_ascii_uppercase()));
        }
        assert!(!AccessibilityImeSuite::has_binary("nonexistent.dll"));
    }

    // 1. oleacc.dll
    #[test]
    fn test_oleacc_msaa_lifecycle_and_marshaling() {
        let mut oleacc = OleAccDll::new();
        let win_id = oleacc
            .create_std_accessible_object(0x1001, OBJID_WINDOW, "Notepad", Rect::new(0, 0, 800, 600))
            .unwrap();
        let btn_id = oleacc.register_object(AccessibleObject {
            object_id: 0,
            hwnd: 0x1001,
            obj_id: OBJID_CLIENT,
            child_id: 1,
            name: "Save".to_string(),
            value: String::new(),
            description: "Save document".to_string(),
            role: ROLE_SYSTEM_PUSHBUTTON,
            state: STATE_SYSTEM_FOCUSABLE | STATE_SYSTEM_FOCUSED,
            bounds: Rect::new(20, 20, 120, 50),
            default_action: "Press".to_string(),
            children: Vec::new(),
        });

        assert_eq!(oleacc.object_count(), 2);
        assert_eq!(oleacc.window_from_accessible_object(win_id), Ok(0x1001));
        assert_eq!(
            oleacc
                .accessible_object_from_window(0x1001, OBJID_WINDOW)
                .unwrap()
                .name,
            "Notepad"
        );

        let (hit, child_id) = oleacc
            .accessible_object_from_point(Point { x: 50, y: 30 })
            .unwrap();
        assert_eq!(hit.name, "Save");
        assert_eq!(child_id, 1);

        let (ev_obj, ev_child) = oleacc
            .accessible_object_from_event(0x1001, OBJID_CLIENT, 1)
            .unwrap();
        assert_eq!(ev_obj.role, ROLE_SYSTEM_PUSHBUTTON);
        assert_eq!(ev_child, 1);

        let riid = "{618736E0-3C3D-11CF-810C-00AA00389B71}";
        let lres = oleacc.lresult_from_object(riid, 0, btn_id).unwrap();
        let unmarshaled = oleacc.object_from_lresult(lres, riid).unwrap();
        assert_eq!(unmarshaled.name, "Save");
        // Single-use unmarshal check
        assert_eq!(oleacc.object_from_lresult(lres, riid), Err(E_INVALIDARG));

        assert_eq!(OleAccDll::get_role_text_w(ROLE_SYSTEM_PUSHBUTTON), "push button");
        assert_eq!(OleAccDll::get_state_text_w(STATE_SYSTEM_FOCUSED), "focused");
    }

    // 2. uiautomationcore.dll
    #[test]
    fn test_uiautomationcore_providers_patterns_and_events() {
        let mut uia = UiAutomationCoreDll::new();
        assert!(!uia.uia_clients_are_listening());

        let root = uia.uia_host_provider_from_hwnd(0x2001, "Settings").unwrap();
        assert_eq!(uia.uia_node_from_handle(0x2001), Ok(root));
        assert_eq!(uia.supports_pattern(root, UIA_WINDOW_PATTERN_ID), Ok(true));

        let ok_btn = uia
            .add_child_provider(
                root,
                "Apply",
                UIA_BUTTON_CONTROL_TYPE_ID,
                &[UIA_INVOKE_PATTERN_ID],
            )
            .unwrap();
        assert_eq!(uia.supports_pattern(ok_btn, UIA_INVOKE_PATTERN_ID), Ok(true));
        assert_eq!(uia.pattern_name(UIA_INVOKE_PATTERN_ID), Some("InvokePattern"));

        let lres = uia
            .uia_return_raw_element_provider(0x2001, 0, OBJID_CLIENT as isize, root)
            .unwrap();
        assert!(lres >= 0x2000);

        let listener = uia.add_client_listener(
            &[UIA_INVOKE_INVOKED_EVENT_ID],
            &[UIA_NAME_PROPERTY_ID],
        );
        assert!(uia.uia_clients_are_listening());

        assert_eq!(
            uia.uia_raise_automation_event(ok_btn, UIA_INVOKE_INVOKED_EVENT_ID),
            Ok(1)
        );
        assert_eq!(
            uia.uia_raise_automation_property_changed_event(
                ok_btn,
                UIA_NAME_PROPERTY_ID,
                UiaVariant::String("Apply".to_string()),
                UiaVariant::String("Applied".to_string()),
            ),
            Ok(1)
        );
        assert_eq!(
            uia.uia_get_property_value(ok_btn, UIA_NAME_PROPERTY_ID),
            Ok(UiaVariant::String("Applied".to_string()))
        );
        assert_eq!(uia.event_log().len(), 2);

        assert!(uia.remove_client_listener(listener));
        assert!(!uia.uia_clients_are_listening());
    }

    // 3. msctf.dll
    #[test]
    fn test_msctf_tsf_thread_mgr_and_composition() {
        let mut tsf = MsCtfDll::new();
        let tm = tsf.tf_create_thread_mgr(404).unwrap();
        assert_eq!(tsf.tf_get_thread_mgr(404), Ok(tm));
        let client_id = tsf.activate_thread_mgr(tm).unwrap();
        assert!(client_id >= 100);

        let doc = tsf.create_document_mgr(tm).unwrap();
        tsf.set_focus(tm, Some(doc)).unwrap();
        assert_eq!(tsf.thread_mgr(tm).unwrap().focus_doc_mgr, Some(doc));

        let ctx = tsf.create_and_push_context(doc).unwrap();
        let attr_guid = TfGuid::new("{00000001-0000-0000-0000-000000000001}");
        let comp = tsf
            .start_composition(ctx, "nihon", Some(attr_guid.clone()))
            .unwrap();
        assert_eq!(tsf.context(ctx).unwrap().text, "nihon");

        tsf.end_composition(ctx, comp, "日本").unwrap();
        assert_eq!(tsf.context(ctx).unwrap().text, "日本");

        let profiles = tsf.tf_create_input_processor_profiles();
        assert_eq!(profiles.current_lang_id, 0x0409);
        profiles.change_current_language(0x0411).unwrap();
        assert_eq!(profiles.active_profile().unwrap().lang_id, 0x0411);

        let disp = tsf.tf_create_display_attribute_mgr();
        assert!(disp.get_display_attribute_info(&attr_guid).is_some());

        let cat = tsf.tf_create_category_mgr();
        let clsid = TfGuid::new("{AAAA}");
        let cat_guid = TfGuid::new("{BBBB}");
        cat.register_category(clsid.clone(), cat_guid.clone());
        assert!(cat.is_in_category(&clsid, &cat_guid));
        let atom = cat.register_guid(clsid.clone());
        assert_eq!(cat.get_guid(atom), Some(&clsid));
    }

    // 4. imm32.dll
    #[test]
    fn test_imm32_context_composition_and_candidates() {
        let mut imm = Imm32Dll::new();
        let himc = imm.imm_create_context();
        assert_eq!(imm.imm_associate_context(0x3001, himc), 0);
        assert_eq!(imm.imm_get_context(0x3001), himc);

        assert!(!imm.imm_get_open_status(himc));
        assert!(imm.imm_set_open_status(himc, true));
        assert!(imm.imm_get_open_status(himc));

        assert!(imm.imm_set_composition_window(
            himc,
            CompositionForm {
                style: 2,
                current_pos: Point { x: 100, y: 200 },
                area: Rect::new(0, 0, 500, 400),
            },
        ));
        assert!(imm.imm_set_candidate_window(
            himc,
            CandidateForm {
                index: 0,
                style: 0x40,
                current_pos: Point { x: 100, y: 220 },
                area: Rect::new(100, 220, 300, 340),
            },
        ));

        assert!(imm.imm_set_composition_string_w(
            himc,
            SCS_SETSTR,
            Some("kanji"),
            Some("かんじ"),
        ));
        assert_eq!(
            imm.imm_get_composition_string_w(himc, GCS_COMPSTR),
            Some("kanji".to_string())
        );

        imm.set_candidates(himc, vec!["漢字".to_string(), "幹事".to_string()]);
        assert!(imm.imm_notify_ime(himc, NI_OPENCANDIDATE, 0, 0));
        assert!(imm.imm_notify_ime(himc, NI_SELECTCANDIDATESTR, 0, 0));
        assert!(imm.imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_COMPLETE, 0));
        assert_eq!(
            imm.imm_get_composition_string_w(himc, GCS_RESULTSTR),
            Some("漢字".to_string())
        );
        assert_eq!(
            imm.imm_get_composition_string_w(himc, GCS_COMPSTR),
            Some(String::new())
        );

        assert!(imm.imm_release_context(0x3001, himc));
        assert!(imm.imm_destroy_context(himc));
    }

    // 5. textinputframework.dll
    #[test]
    fn test_textinputframework_session_prediction_and_panels() {
        let mut tif = TextInputFrameworkDll::new();
        let sid = tif.create_text_input_session(0x4001, "Default");
        let preds = tif
            .update_composition(sid, "hel", vec!["hello".to_string(), "help".to_string()])
            .unwrap();
        assert_eq!(preds, vec!["hello".to_string(), "help".to_string()]);

        let committed = tif.commit_candidate(sid, Some(0)).unwrap();
        assert_eq!(committed, "hello");
        assert_eq!(tif.session(sid).unwrap().buffer, "hello");

        tif.set_touch_keyboard_state(TouchKeyboardState::DockedBottom);
        assert_eq!(tif.touch_keyboard_state(), TouchKeyboardState::DockedBottom);

        tif.trigger_expressive_panel(ExpressivePanelKind::Emoji);
        assert_eq!(tif.expressive_panel(), ExpressivePanelKind::Emoji);
        tif.trigger_expressive_panel(ExpressivePanelKind::Emoji);
        assert_eq!(tif.expressive_panel(), ExpressivePanelKind::None);
        tif.trigger_expressive_panel(ExpressivePanelKind::ClipboardHistory);
        assert_eq!(tif.expressive_panel(), ExpressivePanelKind::ClipboardHistory);
    }

    // 6. inputhost.dll
    #[test]
    fn test_inputhost_xaml_islands_site_and_pointer_dispatch() {
        let mut ih = InputHostDll::new();
        let site = ih
            .create_input_site(0x5001, 77, Rect::new(10, 10, 410, 310))
            .unwrap();
        ih.set_site_focus(site).unwrap();
        assert_eq!(ih.focused_site(), Some(site));

        let routed = ih
            .dispatch_pointer_frame(
                0x5001,
                1,
                PointerDeviceKind::Pen,
                Point { x: 50, y: 60 },
                512,
                true,
            )
            .unwrap();
        assert_eq!(routed, site);
        assert_eq!(ih.site(site).unwrap().received_frames.len(), 1);
        assert_eq!(ih.site(site).unwrap().received_frames[0].pressure, 512);

        // Outside bounds fails routing
        assert_eq!(
            ih.dispatch_pointer_frame(
                0x5001,
                2,
                PointerDeviceKind::Touch,
                Point { x: 999, y: 999 },
                100,
                true,
            ),
            Err(E_FAIL)
        );
    }

    // 7. coremessaging.dll
    #[test]
    fn test_coremessaging_dispatcher_queue_and_alpc() {
        let mut cm = CoreMessagingDll::new();
        let ctrl = cm
            .create_dispatcher_queue_controller(
                9001,
                DispatcherQueueThreadType::Dedicated,
                DispatcherQueueApartmentType::Sta,
            )
            .unwrap();
        cm.register_endpoint("CoreUI.Input.9001", ctrl).unwrap();
        assert_eq!(cm.lookup_endpoint("CoreUI.Input.9001"), Some(ctrl));

        cm.try_enqueue_with_priority(ctrl, 10, DispatcherQueuePriority::Low, "low", vec![1])
            .unwrap();
        cm.try_enqueue_with_priority(ctrl, 11, DispatcherQueuePriority::High, "high", vec![2])
            .unwrap();
        cm.try_enqueue_with_priority(
            ctrl,
            12,
            DispatcherQueuePriority::Normal,
            "normal",
            vec![3],
        )
        .unwrap();

        assert_eq!(cm.pump_next(ctrl).unwrap().unwrap().label, "high");
        assert_eq!(cm.pump_next(ctrl).unwrap().unwrap().label, "normal");
        assert_eq!(cm.pump_next(ctrl).unwrap().unwrap().label, "low");
        assert_eq!(cm.controller(ctrl).unwrap().processed_count, 3);

        cm.post_alpc_message("CoreUI.Input.9001", 444, 0x10, vec![0xDE, 0xAD])
            .unwrap();
        let msg = cm.pump_alpc_message("CoreUI.Input.9001").unwrap().unwrap();
        assert_eq!(msg.sender_pid, 444);
        assert_eq!(msg.body, vec![0xDE, 0xAD]);

        cm.shutdown_controller(ctrl).unwrap();
        assert_eq!(
            cm.try_enqueue_with_priority(ctrl, 1, DispatcherQueuePriority::Normal, "late", vec![]),
            Err(E_FAIL)
        );
    }

    // 8. coreuicomponents.dll
    #[test]
    fn test_coreuicomponents_visual_tree_routing_and_backdrop() {
        let mut cui = CoreUiComponentsDll::new();
        let ctx_id = cui.core_ui_create_ex(0, Rect::new(0, 0, 1280, 720));
        let root = cui.context(ctx_id).unwrap().root_visual;

        let panel = cui
            .add_visual(ctx_id, root, "SearchBox", Rect::new(100, 100, 500, 160), true)
            .unwrap();
        assert_eq!(
            cui.route_input_hit_test(ctx_id, Point { x: 200, y: 120 }),
            Ok(panel)
        );
        assert_eq!(
            cui.route_input_hit_test(ctx_id, Point { x: 10, y: 10 }),
            Ok(root)
        );

        cui.set_focus(ctx_id, panel).unwrap();
        assert_eq!(cui.context(ctx_id).unwrap().focused_visual, Some(panel));

        cui.set_system_backdrop(ctx_id, SystemBackdropKind::Acrylic)
            .unwrap();
        assert_eq!(
            cui.context(ctx_id).unwrap().backdrop,
            SystemBackdropKind::Acrylic
        );
    }

    // 9. msutb.dll
    #[test]
    fn test_msutb_language_bar_tls_and_buttons() {
        let mut utb = MsUtbDll::new();
        assert_eq!(utb.dock_mode(), LangBarDockMode::DockedInTaskbar);
        assert_eq!(utb.button_count(), 1);

        utb.open_popup_tipbar(501, 0x7001);
        assert!(utb.is_popup_open());
        assert_eq!(utb.get_lib_tls(501).active_tipbar_hwnd, 0x7001);
        assert!(utb.close_popup_tipbar());
        assert!(!utb.is_popup_open());

        utb.set_dock_mode(LangBarDockMode::Floating);
        utb.set_floating_position(Point { x: 800, y: 40 });
        utb.set_transparency(200);
        assert_eq!(utb.dock_mode(), LangBarDockMode::Floating);
        assert_eq!(utb.floating_position(), Point { x: 800, y: 40 });
        assert_eq!(utb.transparency(), 200);

        let ime_btn = utb.register_tip_button("{GUID_IME}", "A", "IME mode");
        assert!(utb.set_button_text(ime_btn, "あ"));
        assert_eq!(utb.button(ime_btn).unwrap().text, "あ");
    }

    // 10. ctfmon.exe
    #[test]
    fn test_ctfmon_session_monitor_and_layout_broadcast() {
        let mut ctfmon = CtfMonExe::new();
        assert!(!ctfmon.is_running());
        ctfmon.start_session(1);
        assert!(ctfmon.is_running());

        ctfmon.attach_window(1, 0x8001).unwrap();
        ctfmon.attach_window(1, 0x8002).unwrap();

        let b1 = ctfmon.cycle_keyboard_layout(1).unwrap();
        assert_eq!(b1.old_hkl, 0x0409_0409);
        assert_eq!(b1.new_hkl, 0x0411_0411);
        assert_eq!(b1.lang_tag, "ja-JP");
        assert_eq!(b1.target_hwnds, vec![0x8001, 0x8002]);
        assert_eq!(ctfmon.broadcast_history().len(), 1);

        assert!(ctfmon.stop_session(1));
        assert!(!ctfmon.is_running());
    }

    // 11. tabtip.exe
    #[test]
    fn test_tabtip_invocation_toggle_and_layouts() {
        let mut tabtip = TabTipExe::new();
        assert!(!tabtip.is_visible());
        assert!(tabtip.toggle(0x9001));
        assert!(tabtip.is_visible());
        assert_eq!(tabtip.target_hwnd(), 0x9001);
        assert_eq!(tabtip.toggle_count(), 1);

        tabtip.set_dock_mode(TabTipDockMode::Floating);
        tabtip.set_layout(TabTipLayout::Handwriting);
        assert_eq!(tabtip.dock_mode(), TabTipDockMode::Floating);
        assert_eq!(tabtip.layout(), TabTipLayout::Handwriting);

        assert!(!tabtip.toggle(0x9001));
        assert!(!tabtip.is_visible());
    }

    // 12. osk.exe
    #[test]
    fn test_osk_sticky_modifiers_scan_mode_and_injection() {
        let mut osk = OskExe::new();
        osk.set_visible(true);
        osk.set_mode(OskInputMode::Scan { interval_ms: 800 });

        // Press Shift (sticky) then 'a' -> 'A', then Shift auto-releases
        assert!(osk.press_key(0x10).is_none());
        assert!(osk.modifiers().shift);
        let ev1 = osk.press_key(0x41).unwrap();
        assert_eq!(ev1.output_char, Some('A'));
        assert!(!osk.modifiers().shift);

        let ev2 = osk.press_key(0x41).unwrap();
        assert_eq!(ev2.output_char, Some('a'));

        // Scan mode stepping
        assert!(osk.scan_step().is_some());
        assert_eq!(osk.injected_events().len(), 2);
    }

    // 13. narrator.exe + UIA integration
    #[test]
    fn test_narrator_speech_queue_scan_mode_and_uia_reader() {
        let mut suite = AccessibilityImeSuite::new();
        suite.narrator.start();
        suite
            .narrator
            .set_verbosity(NarratorVerbosity::AllControlDetails);
        assert_eq!(
            suite.narrator.speak_next(),
            Some("Starting Narrator".to_string())
        );

        let win = suite
            .uia
            .uia_host_provider_from_hwnd(0xA001, "Explorer")
            .unwrap();
        let btn = suite
            .uia
            .add_child_provider(
                win,
                "Back",
                UIA_BUTTON_CONTROL_TYPE_ID,
                &[UIA_INVOKE_PATTERN_ID],
            )
            .unwrap();
        suite
            .uia
            .add_client_listener(&[UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID], &[]);

        suite
            .raise_uia_and_narrate(btn, UIA_AUTOMATION_FOCUS_CHANGED_EVENT_ID)
            .unwrap();
        let spoken = suite.narrator.speak_next().unwrap();
        assert!(spoken.contains("Back"));
        assert!(spoken.contains("focused"));

        suite.narrator.set_scan_mode(true);
        assert_eq!(suite.narrator.speak_next(), Some("Scan on".to_string()));
        let scanned = suite.narrator.scan_next(&["Address bar", "Search"]).unwrap();
        assert_eq!(scanned, "Address bar");
        assert_eq!(suite.narrator.speak_next(), Some("Address bar".to_string()));
    }

    // 14. magnify.exe
    #[test]
    fn test_magnify_zoom_modes_inversion_and_viewport() {
        let mut mag = MagnifyExe::new(1920, 1080);
        mag.start();
        assert!(mag.is_running());

        assert_eq!(mag.set_zoom_percent(50), 100);
        assert_eq!(mag.set_zoom_percent(3000), 1600);
        assert_eq!(mag.set_zoom_percent(200), 200);
        assert_eq!(mag.zoom_in(), 300);
        assert_eq!(mag.zoom_out(), 200);

        mag.track_mouse(Point { x: 960, y: 540 });
        let vp = mag.source_viewport();
        assert_eq!(vp.width(), 960);
        assert_eq!(vp.height(), 540);

        mag.set_mode(MagnifierMode::Lens);
        mag.set_lens_size(400, 200);
        let lens_vp = mag.source_viewport();
        assert_eq!(lens_vp.width(), 200);
        assert_eq!(lens_vp.height(), 100);

        mag.set_mode(MagnifierMode::Docked);
        mag.set_dock_edge(MagnifierDockEdge::Top);
        let dock_vp = mag.source_viewport();
        assert_eq!(dock_vp.width(), 960);
        assert_eq!(dock_vp.height(), 135);

        assert!(mag.toggle_color_inversion());
        assert_eq!(mag.transform_pixel(0xFF_102030), 0xFF_EFDFCF);
    }
}
