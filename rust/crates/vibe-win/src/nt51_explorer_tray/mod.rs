#![forbid(unsafe_code)]

//! Wave 212: Clean, independent 1:1 Rust implementation of NT 5.1 non-client
//! drawing (`ntuser`) and Explorer taskbar, tray, and Start Menu layout
//! (`shell/explorer`).
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.
//!
//! Submodules:
//! - [`nc_draw`]: RGBA32 `draw_edge`, `draw_frame_control`, `draw_caption`,
//!   `nc_hit_test`, `SystemMetrics`, and `SysColors`.
//! - [`tray_layout`]: `TrayState`, `TaskBandLayout`, `TrayClockTime`,
//!   `ClockLayout`, and `BalloonSuppressionState`.
//! - [`start_menu`]: `StartMenuLayout` for Classic single-column and Windows XP
//!   two-column (`CDesktopHost`) Start Menus.

extern crate alloc;

pub mod nc_draw;
pub mod start_menu;
pub mod tray_layout;

pub use nc_draw::{
    BDR_INNER, BDR_OUTER, BDR_RAISEDINNER, BDR_RAISEDOUTER, BDR_SUNKENINNER, BDR_SUNKENOUTER,
    BF_ADJUST, BF_BOTTOM, BF_FLAT, BF_LEFT, BF_MIDDLE, BF_MONO, BF_RECT, BF_RIGHT, BF_SOFT,
    BF_TOP, CaptionButtons, DC_ACTIVE, DC_BUTTONS, DC_GRADIENT, DC_ICON, DC_INBUTTON, DC_SMALLCAP,
    DC_TEXT, DFC_BUTTON, DFC_CAPTION, DFC_MENU, DFC_POPUPMENU, DFC_SCROLL, DFCS_ADJUSTRECT,
    DFCS_BUTTON3STATE, DFCS_BUTTONCHECK, DFCS_BUTTONPUSH, DFCS_BUTTONRADIO, DFCS_CAPTIONCLOSE,
    DFCS_CAPTIONHELP, DFCS_CAPTIONMAX, DFCS_CAPTIONMIN, DFCS_CAPTIONRESTORE, DFCS_CHECKED,
    DFCS_FLAT, DFCS_HOT, DFCS_INACTIVE, DFCS_MENUARROW, DFCS_MENUARROWRIGHT, DFCS_MENUBULLET,
    DFCS_MENUCHECK, DFCS_MONO, DFCS_PUSHED, DFCS_SCROLLDOWN, DFCS_SCROLLLEFT, DFCS_SCROLLRIGHT,
    DFCS_SCROLLSIZEGRIP, DFCS_SCROLLSIZEGRIPRIGHT, DFCS_SCROLLUP, EDGE_BUMP, EDGE_ETCHED,
    EDGE_RAISED, EDGE_SUNKEN, HTBORDER, HTBOTTOM, HTBOTTOMLEFT, HTBOTTOMRIGHT, HTCAPTION,
    HTCLIENT, HTCLOSE, HTGROWBOX, HTHELP, HTHSCROLL, HTLEFT, HTMAXBUTTON, HTMENU, HTMINBUTTON,
    HTNOWHERE, HTRIGHT, HTSYSMENU, HTTOP, HTTOPLEFT, HTTOPRIGHT, HTVSCROLL, NcWindowInfo, Rect,
    RgbaSurface, SM_CXBORDER, SM_CXEDGE, SM_CXFIXEDFRAME, SM_CXFRAME, SM_CXHSCROLL, SM_CXICON,
    SM_CXMENUSIZE, SM_CXMINIMIZED, SM_CXSIZE, SM_CXSMICON, SM_CXSMSIZE, SM_CXVSCROLL, SM_CYBORDER,
    SM_CYCAPTION, SM_CYEDGE, SM_CYFIXEDFRAME, SM_CYFRAME, SM_CYHSCROLL, SM_CYICON, SM_CYMENU,
    SM_CYMENUSIZE, SM_CYMINIMIZED, SM_CYSIZE, SM_CYSMCAPTION, SM_CYSMICON, SM_CYSMSIZE,
    SM_CYVSCROLL, SysColors, SystemMetrics, WS_BORDER, WS_CAPTION, WS_DLGFRAME, WS_EX_CLIENTEDGE,
    WS_EX_CONTEXTHELP, WS_EX_DLGMODALFRAME, WS_EX_STATICEDGE, WS_EX_TOOLWINDOW, WS_EX_WINDOWEDGE,
    WS_HSCROLL, WS_MAXIMIZEBOX, WS_MINIMIZE, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME,
    WS_VSCROLL, draw_ascii_text, draw_caption, draw_edge, draw_frame_control, draw_push_button,
    get_window_borders, nc_hit_test, rgb, rgba, rgba_a, rgba_b, rgba_g, rgba_r,
};
pub use start_menu::{
    CLASSIC_BANNER_WIDTH, CLASSIC_ITEM_HEIGHT_LARGE, CLASSIC_ITEM_HEIGHT_SMALL, CLASSIC_MENU_WIDTH,
    CLASSIC_SEPARATOR_HEIGHT, PositionedMenuItem, StartMenuHit, StartMenuItem, StartMenuLayout,
    StartMenuStyle, XP_LOGOFF_HEIGHT, XP_LOGOFF_WIDTH, XP_MOREPROG_HEIGHT, XP_MOREPROG_WIDTH,
    XP_PLACES_DEFAULT_HEIGHT, XP_PLACES_WIDTH, XP_PROGLIST_DEFAULT_HEIGHT, XP_PROGLIST_WIDTH,
    XP_USER_PANE_HEIGHT, XP_USER_PANE_WIDTH,
};
pub use tray_layout::{
    BALLOON_SOUND_THROTTLE_MS, BalloonDecision, BalloonRequest, BalloonSuppressionState,
    ClockLayout, GLOM_SIZE, NIIF_NOSOUND, NotifyIcon, NotifyIconPref, StartButtonState,
    TASKBAND_BUTTON_SPACING, TaskBandButtonLayout, TaskBandItem, TaskBandLayout, TrayClockTime,
    TrayEdge, TrayGeometry, TrayState,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::String;
    use alloc::vec;

    #[test]
    fn system_metrics_nt51_exact_values() {
        let m = SystemMetrics::nt51_default_96dpi();
        assert_eq!(m.get_system_metrics(SM_CYCAPTION), 19);
        assert_eq!(m.get_system_metrics(SM_CXSIZE), 18);
        assert_eq!(m.get_system_metrics(SM_CYMENU), 19);
        assert_eq!(m.get_system_metrics(SM_CXVSCROLL), 16);
        assert_eq!(m.get_system_metrics(SM_CXFRAME), 4);
        assert_eq!(m.get_system_metrics(SM_CYFRAME), 4);
        assert_eq!(m.get_system_metrics(SM_CXICON), 32);
        assert_eq!(m.get_system_metrics(SM_CYICON), 32);
        assert_eq!(m.get_system_metrics(SM_CXSMICON), 16);
        assert_eq!(m.get_system_metrics(SM_CYSMICON), 16);
        assert_eq!(m.get_system_metrics(SM_CYMINIMIZED), 24);
    }

    #[test]
    fn draw_edge_raised_soft_and_sunken_exact_bevel_pixels() {
        let colors = SysColors::nt51_classic();
        let metrics = SystemMetrics::nt51_default_96dpi();
        let mut surf = RgbaSurface::new(20, 20, rgb(0, 0, 0));

        // Raised + soft + middle + adjust.
        let mut rc = Rect::new(2, 2, 18, 18);
        assert!(draw_edge(
            &mut surf,
            &mut rc,
            EDGE_RAISED,
            BF_RECT | BF_SOFT | BF_MIDDLE | BF_ADJUST,
            &colors,
            &metrics,
        ));
        assert_eq!(rc, Rect::new(4, 4, 16, 16));
        // Outer top-left with BF_SOFT is 3DHILIGHT; outer bottom-right is 3DDKSHADOW.
        assert_eq!(surf.get_pixel(2, 2), Some(colors.btn_hilight));
        assert_eq!(surf.get_pixel(17, 17), Some(colors.btn_dk_shadow));
        // Inner top-left with BF_SOFT is 3DLIGHT; inner bottom-right is 3DSHADOW.
        assert_eq!(surf.get_pixel(3, 3), Some(colors.btn_light));
        assert_eq!(surf.get_pixel(16, 16), Some(colors.btn_shadow));
        // Middle fill is 3DFACE.
        assert_eq!(surf.get_pixel(10, 10), Some(colors.btn_face));

        // Flat edge uses 3DSHADOW outer and 3DFACE inner.
        let mut flat_rc = Rect::new(0, 0, 10, 10);
        assert!(draw_edge(
            &mut surf,
            &mut flat_rc,
            EDGE_SUNKEN,
            BF_RECT | BF_FLAT,
            &colors,
            &metrics,
        ));
        assert_eq!(surf.get_pixel(0, 0), Some(colors.btn_shadow));
        assert_eq!(surf.get_pixel(1, 1), Some(colors.btn_face));
    }

    #[test]
    fn draw_frame_control_caption_scroll_button_menu() {
        let colors = SysColors::nt51_classic();
        let metrics = SystemMetrics::nt51_default_96dpi();
        let mut surf = RgbaSurface::new(80, 40, rgb(0, 0, 0));

        let mut close_rc = Rect::from_xywh(2, 2, 16, 14);
        assert!(draw_frame_control(
            &mut surf,
            &mut close_rc,
            DFC_CAPTION,
            DFCS_CAPTIONCLOSE | DFCS_ADJUSTRECT,
            &colors,
            &metrics,
        ));
        assert_eq!(close_rc, Rect::new(4, 4, 16, 14));

        let mut scroll_rc = Rect::from_xywh(22, 2, 16, 16);
        assert!(draw_frame_control(
            &mut surf,
            &mut scroll_rc,
            DFC_SCROLL,
            DFCS_SCROLLDOWN,
            &colors,
            &metrics,
        ));

        let mut check_rc = Rect::from_xywh(42, 2, 13, 13);
        assert!(draw_frame_control(
            &mut surf,
            &mut check_rc,
            DFC_BUTTON,
            DFCS_BUTTONCHECK | DFCS_CHECKED,
            &colors,
            &metrics,
        ));

        let mut menu_rc = Rect::from_xywh(60, 2, 14, 14);
        assert!(draw_frame_control(
            &mut surf,
            &mut menu_rc,
            DFC_MENU,
            DFCS_MENUCHECK,
            &colors,
            &metrics,
        ));

        let mut grip_rc = Rect::from_xywh(60, 20, 16, 16);
        assert!(draw_frame_control(
            &mut surf,
            &mut grip_rc,
            DFC_SCROLL,
            DFCS_SCROLLSIZEGRIP,
            &colors,
            &metrics,
        ));
    }

    #[test]
    fn draw_caption_horizontal_gradient_and_buttons() {
        let colors = SysColors::nt51_classic();
        let metrics = SystemMetrics::nt51_default_96dpi();
        let mut surf = RgbaSurface::new(200, 24, rgb(0, 0, 0));

        let cap_rc = Rect::new(4, 4, 196, 22);
        assert!(draw_caption(
            &mut surf,
            cap_rc,
            "NOTEPAD",
            DC_ACTIVE | DC_GRADIENT | DC_ICON | DC_TEXT | DC_BUTTONS,
            Some(CaptionButtons::standard_window()),
            Some(rgb(255, 220, 0)),
            &colors,
            &metrics,
        ));

        // Leftmost gradient edge (row 4, col 4) matches COLOR_ACTIVECAPTION.
        assert_eq!(surf.get_pixel(4, 4), Some(colors.active_caption));
        // Mid-gradient pixel (col 100, top row 4) is strictly between active and gradient active.
        let mid = surf.get_pixel(100, 4).unwrap();
        assert!(rgba_r(mid) > rgba_r(colors.active_caption));
        assert!(rgba_r(mid) < rgba_r(colors.gradient_active_caption));
        // Rightmost pixel (col 195, row 4) matches COLOR_GRADIENTACTIVECAPTION.
        assert_eq!(surf.get_pixel(195, 4), Some(colors.gradient_active_caption));
    }

    #[test]
    fn nc_hit_test_all_regions() {
        let metrics = SystemMetrics::nt51_default_96dpi();
        let info = NcWindowInfo {
            window_rect: Rect::new(100, 100, 400, 300),
            client_rect: Rect::new(104, 142, 380, 280),
            style: WS_CAPTION
                | WS_SYSMENU
                | WS_THICKFRAME
                | WS_MINIMIZEBOX
                | WS_MAXIMIZEBOX
                | WS_VSCROLL
                | WS_HSCROLL,
            ex_style: WS_EX_WINDOWEDGE,
            has_menu: true,
            has_icon: true,
            has_sizebox: true,
        };

        assert_eq!(nc_hit_test(&info, 50, 50, &metrics), HTNOWHERE);
        assert_eq!(nc_hit_test(&info, 200, 200, &metrics), HTCLIENT);
        assert_eq!(nc_hit_test(&info, 101, 101, &metrics), HTTOPLEFT);
        assert_eq!(nc_hit_test(&info, 398, 298, &metrics), HTBOTTOMRIGHT);
        assert_eq!(nc_hit_test(&info, 250, 101, &metrics), HTTOP);
        assert_eq!(nc_hit_test(&info, 101, 200, &metrics), HTLEFT);
        // Caption buttons (inner right = 396, dx_button = 18).
        assert_eq!(nc_hit_test(&info, 110, 110, &metrics), HTSYSMENU);
        assert_eq!(nc_hit_test(&info, 200, 110, &metrics), HTCAPTION);
        assert_eq!(nc_hit_test(&info, 390, 110, &metrics), HTCLOSE);
        assert_eq!(nc_hit_test(&info, 370, 110, &metrics), HTMAXBUTTON);
        assert_eq!(nc_hit_test(&info, 350, 110, &metrics), HTMINBUTTON);
        // Menu bar below caption (104 + 19 = 123 .. 142).
        assert_eq!(nc_hit_test(&info, 150, 130, &metrics), HTMENU);
        // Scrollbars and bottom-right sizebox.
        assert_eq!(nc_hit_test(&info, 388, 200, &metrics), HTVSCROLL);
        assert_eq!(nc_hit_test(&info, 200, 288, &metrics), HTHSCROLL);
        assert_eq!(nc_hit_test(&info, 388, 288, &metrics), HTBOTTOMRIGHT);
    }

    #[test]
    fn tray_clock_formatting_and_multiline_sizing() {
        let metrics = SystemMetrics::nt51_default_96dpi();
        let t = TrayClockTime {
            year: 2001,
            month: 10,
            day: 25,
            day_of_week: 4,
            hour: 15,
            minute: 7,
            second: 42,
        };
        assert_eq!(t.format_time(false), "3:07 PM");
        assert_eq!(t.format_time(true), "15:07");
        assert_eq!(t.day_name(), "Thursday");
        assert_eq!(t.format_short_date(), "10/25/2001");
        assert_eq!(t.ms_until_next_tick(), 18_000);

        let one_row = ClockLayout::calc_min_size(120, 24, false, &metrics);
        assert!(!one_row.show_day);
        assert!(!one_row.show_date);

        let three_row = ClockLayout::calc_min_size(120, 72, false, &metrics);
        assert!(three_row.show_day);
        assert!(three_row.show_date);
    }

    #[test]
    fn tray_balloon_suppression_and_sound_throttle() {
        let mut sup = BalloonSuppressionState::default();
        let icon = NotifyIcon {
            hwnd: 1,
            uid: 10,
            tooltip: String::from("Network"),
            hidden: false,
            pref: NotifyIconPref::Promoted,
            icon_color: rgb(0, 128, 255),
        };
        let req = BalloonRequest {
            hwnd: 1,
            uid: 10,
            title: String::from("Connected"),
            body: String::from("100 Mbps"),
            info_flags: 0,
            timeout_ms: 10_000,
        };

        assert_eq!(
            sup.evaluate(&req, Some(&icon), 6000),
            BalloonDecision::Show { play_sound: true }
        );
        // Within 5 seconds, balloon shows without replaying sound.
        assert_eq!(
            sup.evaluate(&req, Some(&icon), 8000),
            BalloonDecision::Show { play_sound: false }
        );
        // DirectX fullscreen suppresses balloon.
        sup.directx_fullscreen = true;
        assert_eq!(
            sup.evaluate(&req, Some(&icon), 15_000),
            BalloonDecision::SuppressedEnvironment
        );
        sup.directx_fullscreen = false;

        // Demoted icon suppresses balloon (`traynot.cpp:635-645`).
        let mut demoted = icon.clone();
        demoted.pref = NotifyIconPref::Demoted;
        assert_eq!(
            sup.evaluate(&req, Some(&demoted), 15_000),
            BalloonDecision::SuppressedIconHiddenOrDemoted
        );

        // Policy disable suppresses balloon.
        sup.enable_balloon_tips = false;
        assert_eq!(
            sup.evaluate(&req, Some(&icon), 15_000),
            BalloonDecision::SuppressedPolicy
        );
    }

    #[test]
    fn taskband_button_width_and_glomming() {
        let metrics = SystemMetrics::nt51_default_96dpi();
        let bounds = Rect::new(0, 0, 260, 24);
        let items = vec![
            TaskBandItem {
                hwnd: 1,
                group_key: String::from("notepad.exe"),
                title: String::from("a.txt"),
                active: true,
                flashing: false,
            },
            TaskBandItem {
                hwnd: 2,
                group_key: String::from("notepad.exe"),
                title: String::from("b.txt"),
                active: false,
                flashing: false,
            },
            TaskBandItem {
                hwnd: 3,
                group_key: String::from("notepad.exe"),
                title: String::from("c.txt"),
                active: false,
                flashing: false,
            },
            TaskBandItem {
                hwnd: 4,
                group_key: String::from("calc.exe"),
                title: String::from("Calculator"),
                active: false,
                flashing: false,
            },
        ];

        // With glom_enabled and narrow bounds (260px / 4 = 62px < 39+48=87px trigger), notepad gloms.
        let glommed = TaskBandLayout::compute(bounds, &items, true, true, 0, &metrics);
        assert!(glommed.glommed);
        assert_eq!(glommed.buttons.len(), 2);
        assert_eq!(glommed.buttons[0].grouped_count, 3);
        assert!(glommed.buttons[0].active);
        assert_eq!(glommed.buttons[0].label, "3 notepad.exe");

        // With glom disabled, all 4 buttons stay separate.
        let unglommed = TaskBandLayout::compute(bounds, &items, true, false, 0, &metrics);
        assert!(!unglommed.glommed);
        assert_eq!(unglommed.buttons.len(), 4);
    }

    #[test]
    fn tray_state_edges_start_state_machine_and_classic_render() {
        let metrics = SystemMetrics::nt51_default_96dpi();
        let colors = SysColors::nt51_classic();
        let mut tray = TrayState::new(800, 600);
        tray.tasks.push(TaskBandItem {
            hwnd: 100,
            group_key: String::from("explorer.exe"),
            title: String::from("My Computer"),
            active: true,
            flashing: false,
        });
        tray.notify_icons.push(NotifyIcon {
            hwnd: 10,
            uid: 1,
            tooltip: String::from("Volume"),
            hidden: false,
            pref: NotifyIconPref::Promoted,
            icon_color: rgb(255, 255, 0),
        });

        let mut surf = RgbaSurface::new(800, 600, colors.desktop);
        let geom = tray.render_classic(&mut surf, &colors, &metrics);
        assert_eq!(geom.taskbar_rect.bottom, 600);
        assert_eq!(geom.work_area.bottom, geom.taskbar_rect.top);
        assert_eq!(geom.icon_rects.len(), 1);
        assert!(!geom.clock_rect.is_empty());

        // Start button 3-state machine (`SBSM_NORMAL` -> `SBSM_SPACTIVE` -> `SBSM_EATING` -> `SBSM_NORMAL`).
        assert!(tray.on_start_button_click());
        assert_eq!(tray.start_button_state, StartButtonState::StartPaneActive);
        assert!(!tray.on_start_button_click());
        assert_eq!(tray.start_button_state, StartButtonState::EatingClick);
        assert!(!tray.on_start_button_click());
        assert_eq!(tray.start_button_state, StartButtonState::Normal);

        // Vertical edge layout.
        tray.edge = TrayEdge::Left;
        let vgeom = tray.compute_layout(&metrics);
        assert_eq!(vgeom.taskbar_rect.left, 0);
        assert_eq!(vgeom.work_area.left, vgeom.taskbar_rect.right);
    }

    #[test]
    fn start_menu_xp_two_column_and_classic_layout() {
        let monitor = Rect::from_xywh(0, 0, 1024, 768);
        let start_btn = Rect::from_xywh(2, 740, 98, 26);

        let mfu = vec![
            StartMenuItem::item(1, "Internet Explorer", false),
            StartMenuItem::item(2, "Outlook Express", false),
            StartMenuItem::separator(),
            StartMenuItem::item(3, "Notepad", false),
        ];
        let places = vec![
            StartMenuItem::item(10, "My Documents", false),
            StartMenuItem::item(11, "My Computer", false),
            StartMenuItem::item(12, "Control Panel", false),
        ];

        let xp = StartMenuLayout::compute_xp_two_column(
            monitor,
            start_btn,
            TrayEdge::Bottom,
            &mfu,
            &places,
        );
        assert!(!xp.clipped);
        assert_eq!(xp.window_rect.width(), XP_USER_PANE_WIDTH);
        assert_eq!(xp.window_rect.bottom, start_btn.top);
        // Column height balance invariant: places_h == prog_list_h + more_programs_h.
        assert_eq!(
            xp.places_list_rect.height(),
            xp.prog_list_rect.height() + xp.more_programs_rect.height()
        );
        assert_eq!(
            xp.hit_test(xp.user_pane_rect.left + 10, xp.user_pane_rect.top + 10),
            Some(StartMenuHit::UserPane)
        );
        assert_eq!(
            xp.hit_test(
                xp.more_programs_rect.left + 10,
                xp.more_programs_rect.top + 10
            ),
            Some(StartMenuHit::AllPrograms)
        );
        assert_eq!(
            xp.hit_test(
                xp.turnoff_button_rect.left + 10,
                xp.turnoff_button_rect.top + 10
            ),
            Some(StartMenuHit::TurnOffComputer)
        );

        let classic = StartMenuLayout::compute_classic(
            monitor,
            start_btn,
            TrayEdge::Bottom,
            false,
            &mfu,
        );
        assert_eq!(classic.classic_banner_rect.width(), CLASSIC_BANNER_WIDTH);
        assert_eq!(classic.window_rect.bottom, start_btn.top);
        assert_eq!(
            classic.hit_test(
                classic.classic_banner_rect.left + 5,
                classic.classic_banner_rect.top + 10
            ),
            Some(StartMenuHit::ClassicBanner)
        );
    }
}
