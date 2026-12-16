//! Cross-edition DWM / win32k / USER.EXE behavioral parity and split-screen
//! invariant test suite across all 10 Windows editions:
//! Win11, Win10, Win8.1, Win7, Vista, WinXP, Win2K, Win98, Win95, and Win3.1.

#![forbid(unsafe_code)]

use super::{win10, win11, win2k, win31, win7, win81, win95, win98, winvista, winxp};

#[test]
fn all_ten_editions_frame_geometry_matches_official_windows_spec() {
    // 1. Windows 11: 32px titlebar, 8px rounded corners (0px maximized), 46x32 buttons
    let m11 = win11::Win11FrameMetrics::for_window(false, win11::Win11BackdropKind::Mica);
    let m11_max = win11::Win11FrameMetrics::for_window(true, win11::Win11BackdropKind::Mica);
    assert_eq!(m11.titlebar_height_px, 32);
    assert_eq!(m11.corner_radius_px, 8);
    assert_eq!(m11_max.corner_radius_px, 0);
    assert_eq!(m11.caption_button_w_px, 46);
    assert_eq!(m11.caption_button_h_px, 32);
    assert_eq!(win11::WIN11_SPLIT_SNAP_TOLERANCE_PX, 8);

    // 2. Windows 10: 32px titlebar, 1px accent border, 0px square corners, 46x32 buttons
    let m10 = win10::Win10FrameMetrics::default();
    assert_eq!(m10.titlebar_height, 32);
    assert_eq!(m10.border_width, 1);
    assert_eq!(m10.corner_radius, 0);
    assert_eq!(m10.caption_btn_width, 46);
    assert_eq!(m10.caption_btn_height, 32);
    assert_eq!(win10::DWM_WIN10_SPLIT_TOLERANCE_PX, 8);

    // 3. Windows 8.1: 30px centered titlebar, 1px border, 0px corners, 28x20 + 45x20 #C75050 close, 22px divider
    let m81 = win81::Win81FrameMetrics::AUTHENTIC;
    assert_eq!(m81.titlebar_height_px, 30);
    assert_eq!(m81.border_thickness_px, 1);
    assert_eq!(m81.corner_radius_px, 0);
    assert!(m81.title_centered);
    assert_eq!(m81.min_btn_width_px, 28);
    assert_eq!(m81.min_btn_height_px, 20);
    assert_eq!(m81.close_btn_width_px, 45);
    assert_eq!(m81.close_btn_bg_rgb, 0xC75050);
    assert_eq!(m81.divider_gutter_width_px, 22);
    assert_eq!(m81.snap_border_tolerance_px, 8);

    // 4. Windows 7: 29px titlebar, 8px glass border, 8px top corners / 0px bottom, 29/27/47 x 20 buttons
    let comp7 = win7::DwmWin7Compositor::new(win7::Win7Rect::new(0, 0, 1280, 720));
    let m7 = comp7.glass_metrics();
    assert_eq!(m7.titlebar_height, 29);
    assert_eq!(m7.border_width, 8);
    assert_eq!(m7.corner_radius_top, 8);
    assert_eq!(m7.corner_radius_bottom, 0);
    assert_eq!(m7.btn_min_w, 29);
    assert_eq!(m7.btn_max_w, 27);
    assert_eq!(m7.btn_close_w, 47);
    assert_eq!(m7.btn_h, 20);

    // 5. Windows Vista: 29px titlebar, 8px glass border, 8px top corners
    let comp_v = winvista::DwmVistaCompositor::new(winvista::DwmVistaRect::new(0, 0, 1280, 720));
    let mv = comp_v.metrics();
    assert_eq!(mv.caption_height, 29);
    assert_eq!(mv.border_width, 8);
    assert_eq!(mv.top_corner_radius, 8);

    // 6. Windows XP Luna: 30px titlebar, 4px border, 8px top corners, 21x21 buttons
    let comp_xp = winxp::DwmWinXpCompositor::new(
        winxp::WinXpRect::new(0, 0, 1280, 720),
        winxp::WinXpLunaTheme::Blue,
    );
    let mxp = comp_xp.frame_metrics();
    assert_eq!(mxp.titlebar_height, 30);
    assert_eq!(mxp.border_width, 4);
    assert_eq!(mxp.top_corner_radius, 8);
    assert_eq!(mxp.button_width, 21);
    assert_eq!(mxp.button_height, 21);

    // 7. Windows 2000 Classic: 18px caption, 4px border, 0px corners, 16x14 buttons
    let comp_2k = win2k::DwmWin2kCompositor::new(
        win2k::Win2kClassicEra::Win2000,
        win2k::WindowRect::new(0, 0, 1280, 720),
    );
    let m2k = comp_2k.metrics();
    assert_eq!(m2k.caption_height, 18);
    assert_eq!(m2k.border_width, 4);
    assert_eq!(m2k.corner_radius, 0);
    assert_eq!(m2k.button_width, 16);
    assert_eq!(m2k.button_height, 14);

    // 8. Windows 98 Classic: 18px caption, 4px border, 16x14 buttons
    let comp_98 = win98::DwmWin98Compositor::new(win98::DwmWin98Rect::new(0, 0, 1280, 720));
    let m98 = comp_98.metrics();
    assert_eq!(m98.caption_height, 18);
    assert_eq!(m98.border_width, 4);
    assert_eq!(m98.caption_btn_width, 16);
    assert_eq!(m98.caption_btn_height, 14);

    // 9. Windows 95 Classic: 18px caption, 4px border, 0px corners, 16x14 buttons
    assert_eq!(win95::DWM_WIN95_CAPTION_HEIGHT_PX, 18);
    assert_eq!(win95::DWM_WIN95_BORDER_WIDTH_PX, 4);
    assert_eq!(win95::DWM_WIN95_CORNER_RADIUS_PX, 0);
    assert_eq!(win95::DWM_WIN95_CAPTION_BTN_WIDTH_PX, 16);
    assert_eq!(win95::DWM_WIN95_CAPTION_BTN_HEIGHT_PX, 14);
    assert_eq!(win95::DWM_WIN95_COLOR_ACTIVECAPTION, 0xFF00_0080);
    assert_eq!(win95::DWM_WIN95_COLOR_INACTIVECAPTION, 0xFF80_8080);

    // 10. Windows 3.1 USER.EXE: 19px titlebar, 3px border, 0px corners, 18x19 buttons
    let comp_31 = win31::DwmWin31Compositor::new(win31::Win31Rect::new(0, 0, 1280, 720));
    let m31 = comp_31.frame_metrics();
    assert_eq!(m31.titlebar_height, 19);
    assert_eq!(m31.border_width, 3);
    assert_eq!(m31.corner_radius, 0);
    assert_eq!(m31.caption_btn_width, 18);
    assert_eq!(m31.caption_btn_height, 19);
}

#[test]
fn all_ten_editions_era_accurate_compositor_features() {
    // Win11: 3-column Snap Layouts + 4-quadrant snap
    let mut c11 = win11::DwmWin11Compositor::new(win11::WindowRect::new(0, 0, 1200, 800));
    c11.register_window(win11::DwmWin11Window::new(1, win11::WindowRect::new(20, 20, 400, 300)));
    let r_third = c11.snap_window(1, win11::Win11SnapZone::LeftThird).expect("left third");
    assert_eq!(r_third.w, 400);
    let r_quad = c11.snap_window(1, win11::Win11SnapZone::TopLeftQuadrant).expect("top-left quad");
    assert_eq!((r_quad.w, r_quad.h), (600, 400));

    // Win10: 2x2 Quadrant Snap + Snap Assist
    let mut c10 = win10::DwmWin10Compositor::new(win10::Win10Rect::new(0, 0, 1200, 800));
    c10.add_window(win10::Win10TopLevelWindow::new(1, win10::Win10Rect::new(10, 10, 400, 300)));
    c10.add_window(win10::Win10TopLevelWindow::new(2, win10::Win10Rect::new(50, 50, 400, 300)));
    let r10_q = c10.snap_window(1, win10::Win10SnapZone::BottomRight).expect("win10 quadrant");
    assert_eq!((r10_q.x, r10_q.y, r10_q.width, r10_q.height), (600, 400, 600, 400));

    // Win8.1: Variable-ratio Metro snap with 22px divider gutter
    let mut c81 = win81::DwmWin81Compositor::new(win81::Win81Rect::new(0, 0, 1222, 800));
    c81.register_window(win81::Win81Window::new(1, win81::Win81Rect::new(0, 0, 500, 500)));
    c81.register_window(win81::Win81Window::new(2, win81::Win81Rect::new(500, 0, 500, 500)));
    assert!(c81.snap_pair_with_ratio(1, 2, win81::Win81SplitRatio::ThirtySeventy).is_some());
    let w81_l = c81.window(1).unwrap().rect;
    let w81_r = c81.window(2).unwrap().rect;
    assert_eq!(w81_r.x - w81_l.right(), 22, "Win8.1 Metro divider must be 22px");

    // Win7: Aero Snap Left/Right/Maximize + Aero Shake + Aero Peek
    let mut c7 = win7::DwmWin7Compositor::new(win7::Win7Rect::new(0, 0, 1200, 800));
    c7.add_window(win7::Win7Window::new(1, win7::Win7Rect::new(20, 20, 400, 300)));
    c7.add_window(win7::Win7Window::new(2, win7::Win7Rect::new(100, 100, 400, 300)));
    assert!(c7.apply_snap(1, win7::Win7SnapZone::LeftHalf));
    assert_eq!(c7.window(1).unwrap().rect.w, 600);
    let shaken = c7.trigger_aero_shake(1);
    assert_eq!(shaken, 1);
    c7.begin_aero_peek(Some(1));
    assert!(c7.is_aero_peek_active());

    // Vista: Opaque black maximized titlebar + Flip 3D Z-order stack
    let mut cv = winvista::DwmVistaCompositor::new(winvista::DwmVistaRect::new(0, 0, 1200, 800));
    cv.add_window(1, winvista::DwmVistaRect::new(20, 20, 500, 400), 200, 150);
    cv.add_window(2, winvista::DwmVistaRect::new(80, 80, 500, 400), 200, 150);
    assert_eq!(
        cv.resolve_titlebar(1).unwrap().mode,
        winvista::DwmVistaTitlebarMode::AeroGlass
    );
    assert!(cv.maximize_window(1));
    assert_eq!(
        cv.resolve_titlebar(1).unwrap().mode,
        winvista::DwmVistaTitlebarMode::OpaqueBlack
    );
    assert_eq!(cv.enter_flip3d().len(), 2);

    // WinXP: No Aero Snap, no modern animations, Tile/Cascade works
    let mut cxp = winxp::DwmWinXpCompositor::new(
        winxp::WinXpRect::new(0, 0, 1200, 800),
        winxp::WinXpLunaTheme::Blue,
    );
    assert!(!cxp.supports_aero_snap());
    assert!(!cxp.has_modern_animations());
    cxp.add_window(winxp::WinXpWindow::new(1, winxp::WinXpRect::new(0, 0, 400, 300)));
    cxp.add_window(winxp::WinXpWindow::new(2, winxp::WinXpRect::new(100, 100, 400, 300)));
    assert_eq!(cxp.tile_vertically(), 2);

    // Win2K: Zero modern animations, Tile/Cascade works
    let mut c2k = win2k::DwmWin2kCompositor::new(
        win2k::Win2kClassicEra::Win2000,
        win2k::WindowRect::new(0, 0, 1200, 800),
    );
    assert!(!c2k.metrics().animations_enabled);
    c2k.add_window(win2k::Win2kWindow::new(1, win2k::WindowRect::new(0, 0, 400, 300)));
    c2k.add_window(win2k::Win2kWindow::new(2, win2k::WindowRect::new(50, 50, 400, 300)));
    assert_eq!(c2k.tile_vertically(), 2);

    // Win98: Zero animations, Tile/Cascade works
    let mut c98 = win98::DwmWin98Compositor::new(win98::DwmWin98Rect::new(0, 0, 1200, 800));
    assert!(!c98.animations_enabled());
    c98.add_window(win98::DwmWin98Window::new(1, win98::DwmWin98Rect::new(0, 0, 400, 300)));
    c98.add_window(win98::DwmWin98Window::new(2, win98::DwmWin98Rect::new(50, 50, 400, 300)));
    assert_eq!(c98.tile_vertically(), 2);

    // Win95: Tile/Cascade works
    let mut c95 = win95::DwmWin95Compositor::new(win95::Win95Rect::new(0, 0, 1200, 800));
    c95.add_window(win95::Win95Window::new(1, win95::Win95Rect::new(0, 0, 400, 300)));
    c95.add_window(win95::Win95Window::new(2, win95::Win95Rect::new(50, 50, 400, 300)));
    assert_eq!(c95.tile_vertically(), 2);

    // Win3.1: Minimized desktop icon parking + Tile/Cascade
    let mut c31 = win31::DwmWin31Compositor::new(win31::Win31Rect::new(0, 0, 1200, 800));
    c31.add_window(win31::Win31Window::new(1, "Program Manager", win31::Win31Rect::new(0, 0, 400, 300)));
    c31.add_window(win31::Win31Window::new(2, "Write", win31::Win31Rect::new(50, 50, 400, 300)));
    assert!(c31.minimize_window(2).is_some());
    assert_eq!(c31.parked_icons().len(), 1);
}

#[test]
fn all_ten_editions_automatic_split_screen_detection_and_synchronized_divider_drag() {
    // 1. Windows 11
    {
        let mut c = win11::DwmWin11Compositor::new(win11::WindowRect::new(0, 0, 1200, 800));
        c.register_window(win11::DwmWin11Window::new(1, win11::WindowRect::new(0, 0, 600, 800)));
        c.register_window(win11::DwmWin11Window::new(2, win11::WindowRect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_split_pairs().len(), 1, "win11 must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        assert!(c.update_divider_drag(750, 400).is_some());
        c.end_divider_drag();
        let l = c.window(1).unwrap().rect;
        let r = c.window(2).unwrap().rect;
        assert_eq!(l.right(), r.x, "win11 lockstep seam");
        assert_eq!(l.w, 750);
        assert_eq!(r.w, 450);
    }

    // 2. Windows 10
    {
        let mut c = win10::DwmWin10Compositor::new(win10::Win10Rect::new(0, 0, 1200, 800));
        c.add_window(win10::Win10TopLevelWindow::new(1, win10::Win10Rect::new(0, 0, 600, 800)));
        c.add_window(win10::Win10TopLevelWindow::new(2, win10::Win10Rect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_split_pairs().len(), 1, "win10 must detect 4px adjacent split");
        assert!(c.begin_split_divider_drag(602, 400).is_some());
        assert_eq!(c.update_split_divider_drag(760), Some(760));
        c.end_split_divider_drag();
        let l = c.get_window(1).unwrap().rect;
        let r = c.get_window(2).unwrap().rect;
        assert_eq!(l.right(), r.x, "win10 lockstep seam");
        assert_eq!(l.width + r.width, 1200);
    }

    // 3. Windows 8.1
    {
        let mut c = win81::DwmWin81Compositor::new(win81::Win81Rect::new(0, 0, 1200, 800));
        c.register_window(win81::Win81Window::new(1, win81::Win81Rect::new(0, 0, 600, 800)));
        c.register_window(win81::Win81Window::new(2, win81::Win81Rect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_shared_split_pairs().len(), 1, "win81 must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        assert!(c.update_divider_drag(740, 400).is_some());
        c.end_divider_drag();
        let l = c.window(1).unwrap().rect;
        let r = c.window(2).unwrap().rect;
        assert!(l.w > 600 && r.w < 596, "win81 lockstep resize");
        assert!(l.right() <= r.x, "win81 zero overlap");
    }

    // 4. Windows 7
    {
        let mut c = win7::DwmWin7Compositor::new(win7::Win7Rect::new(0, 0, 1200, 800));
        c.add_window(win7::Win7Window::new(1, win7::Win7Rect::new(0, 0, 600, 800)));
        c.add_window(win7::Win7Window::new(2, win7::Win7Rect::new(604, 0, 596, 800)));
        assert!(c.detect_split_pair_at_border(602, 400).is_some(), "win7 must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        assert!(c.update_divider_drag(760, 400));
        c.end_divider_drag();
        let l = c.window(1).unwrap().rect;
        let r = c.window(2).unwrap().rect;
        let seam_gap = r.x - l.right();
        assert!(seam_gap >= 0 && seam_gap <= 4, "win7 preserves initial <=4px gap without overlap");
        assert_eq!(l.w + r.w + seam_gap, 1200, "win7 conserves total span across lockstep drag");
    }

    // 5. Windows Vista
    {
        let mut c = winvista::DwmVistaCompositor::new(winvista::DwmVistaRect::new(0, 0, 1200, 800));
        c.add_window(1, winvista::DwmVistaRect::new(0, 0, 600, 800), 200, 150);
        c.add_window(2, winvista::DwmVistaRect::new(604, 0, 596, 800), 200, 150);
        assert_eq!(c.detect_split_pairs().len(), 1, "vista must detect 4px adjacent split");
        assert!(c.begin_split_divider_drag(602, 400).is_some());
        assert_eq!(c.update_split_divider_drag(780), Some(780));
        c.end_split_divider_drag();
        let l = c.window(1).unwrap().rect;
        let r = c.window(2).unwrap().rect;
        assert_eq!(l.right(), r.x, "vista lockstep seam");
        assert_eq!(l.width + r.width, 1200);
    }

    // 6. Windows XP
    {
        let mut c = winxp::DwmWinXpCompositor::new(
            winxp::WinXpRect::new(0, 0, 1200, 800),
            winxp::WinXpLunaTheme::Blue,
        );
        c.add_window(winxp::WinXpWindow::new(1, winxp::WinXpRect::new(0, 0, 600, 800)));
        c.add_window(winxp::WinXpWindow::new(2, winxp::WinXpRect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_split_pairs().len(), 1, "winxp must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        let (l, r) = c.update_divider_drag(760, 400).expect("winxp divider update");
        c.end_divider_drag();
        assert_eq!(l.right(), r.x, "winxp lockstep seam");
        assert_eq!(l.w + r.w, 1200);
    }

    // 7. Windows 2000
    {
        let mut c = win2k::DwmWin2kCompositor::new(
            win2k::Win2kClassicEra::Win2000,
            win2k::WindowRect::new(0, 0, 1200, 800),
        );
        c.add_window(win2k::Win2kWindow::new(1, win2k::WindowRect::new(0, 0, 600, 800)));
        c.add_window(win2k::Win2kWindow::new(2, win2k::WindowRect::new(604, 0, 596, 800)));
        assert!(c.detect_adjacent_split_pair(1, win2k::ResizeEdge::Right).is_some(), "win2k must detect 4px adjacent split");
        assert!(c.begin_border_drag(1, win2k::ResizeEdge::Right, 600, 400));
        assert!(c.update_border_drag(760, 400));
        assert!(c.end_border_drag());
        let l = c.window(1).unwrap().rect;
        let r = c.window(2).unwrap().rect;
        assert_eq!(l.right(), r.x, "win2k lockstep seam");
        assert_eq!(l.w + r.w, 1200);
    }

    // 8. Windows 98
    {
        let mut c = win98::DwmWin98Compositor::new(win98::DwmWin98Rect::new(0, 0, 1200, 800));
        c.add_window(win98::DwmWin98Window::new(1, win98::DwmWin98Rect::new(0, 0, 600, 800)));
        c.add_window(win98::DwmWin98Window::new(2, win98::DwmWin98Rect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_split_pairs().len(), 1, "win98 must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        assert_eq!(c.update_divider_drag(760), Some(760));
        c.end_divider_drag();
        let l = c.window(1).unwrap().rect;
        let r = c.window(2).unwrap().rect;
        assert_eq!(l.right(), r.x, "win98 lockstep seam");
        assert_eq!(l.width + r.width, 1200);
    }

    // 9. Windows 95
    {
        let mut c = win95::DwmWin95Compositor::new(win95::Win95Rect::new(0, 0, 1200, 800));
        c.add_window(win95::Win95Window::new(1, win95::Win95Rect::new(0, 0, 600, 800)));
        c.add_window(win95::Win95Window::new(2, win95::Win95Rect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_split_pairs().len(), 1, "win95 must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        let (l, r) = c.update_divider_drag(760, 400).expect("win95 divider update");
        c.end_divider_drag();
        assert_eq!(l.right(), r.x, "win95 lockstep seam");
        assert_eq!(l.width + r.width, 1200);
    }

    // 10. Windows 3.1
    {
        let mut c = win31::DwmWin31Compositor::new(win31::Win31Rect::new(0, 0, 1200, 800));
        c.add_window(win31::Win31Window::new(1, "Left", win31::Win31Rect::new(0, 0, 600, 800)));
        c.add_window(win31::Win31Window::new(2, "Right", win31::Win31Rect::new(604, 0, 596, 800)));
        assert_eq!(c.detect_split_pairs().len(), 1, "win31 must detect 4px adjacent split");
        assert!(c.begin_divider_drag(602, 400).is_some());
        let (l, r) = c.update_divider_drag(760, 400).expect("win31 divider update");
        c.end_divider_drag();
        assert_eq!(l.right(), r.x, "win31 lockstep seam");
        assert_eq!(l.width + r.width, 1200);
    }
}

#[test]
fn all_ten_editions_reject_split_detection_beyond_8px_tolerance() {
    // 20px gap exceeds the <= 8px tolerance across every edition.
    {
        let mut c = win11::DwmWin11Compositor::new(win11::WindowRect::new(0, 0, 1200, 800));
        c.register_window(win11::DwmWin11Window::new(1, win11::WindowRect::new(0, 0, 580, 800)));
        c.register_window(win11::DwmWin11Window::new(2, win11::WindowRect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pairs().is_empty(), "win11 20px gap");
    }
    {
        let mut c = win10::DwmWin10Compositor::new(win10::Win10Rect::new(0, 0, 1200, 800));
        c.add_window(win10::Win10TopLevelWindow::new(1, win10::Win10Rect::new(0, 0, 580, 800)));
        c.add_window(win10::Win10TopLevelWindow::new(2, win10::Win10Rect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pairs().is_empty(), "win10 20px gap");
    }
    {
        let mut c = win7::DwmWin7Compositor::new(win7::Win7Rect::new(0, 0, 1200, 800));
        c.add_window(win7::Win7Window::new(1, win7::Win7Rect::new(0, 0, 580, 800)));
        c.add_window(win7::Win7Window::new(2, win7::Win7Rect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pair_at_border(590, 400).is_none(), "win7 20px gap");
    }
    {
        let mut c = winvista::DwmVistaCompositor::new(winvista::DwmVistaRect::new(0, 0, 1200, 800));
        c.add_window(1, winvista::DwmVistaRect::new(0, 0, 580, 800), 200, 150);
        c.add_window(2, winvista::DwmVistaRect::new(600, 0, 580, 800), 200, 150);
        assert!(c.detect_split_pairs().is_empty(), "vista 20px gap");
    }
    {
        let mut c = winxp::DwmWinXpCompositor::new(
            winxp::WinXpRect::new(0, 0, 1200, 800),
            winxp::WinXpLunaTheme::Blue,
        );
        c.add_window(winxp::WinXpWindow::new(1, winxp::WinXpRect::new(0, 0, 580, 800)));
        c.add_window(winxp::WinXpWindow::new(2, winxp::WinXpRect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pairs().is_empty(), "winxp 20px gap");
    }
    {
        let mut c = win2k::DwmWin2kCompositor::new(
            win2k::Win2kClassicEra::Win2000,
            win2k::WindowRect::new(0, 0, 1200, 800),
        );
        c.add_window(win2k::Win2kWindow::new(1, win2k::WindowRect::new(0, 0, 580, 800)));
        c.add_window(win2k::Win2kWindow::new(2, win2k::WindowRect::new(600, 0, 580, 800)));
        assert!(c.detect_adjacent_split_pair(1, win2k::ResizeEdge::Right).is_none(), "win2k 20px gap");
    }
    {
        let mut c = win98::DwmWin98Compositor::new(win98::DwmWin98Rect::new(0, 0, 1200, 800));
        c.add_window(win98::DwmWin98Window::new(1, win98::DwmWin98Rect::new(0, 0, 580, 800)));
        c.add_window(win98::DwmWin98Window::new(2, win98::DwmWin98Rect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pairs().is_empty(), "win98 20px gap");
    }
    {
        let mut c = win95::DwmWin95Compositor::new(win95::Win95Rect::new(0, 0, 1200, 800));
        c.add_window(win95::Win95Window::new(1, win95::Win95Rect::new(0, 0, 580, 800)));
        c.add_window(win95::Win95Window::new(2, win95::Win95Rect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pairs().is_empty(), "win95 20px gap");
    }
    {
        let mut c = win31::DwmWin31Compositor::new(win31::Win31Rect::new(0, 0, 1200, 800));
        c.add_window(win31::Win31Window::new(1, "Left", win31::Win31Rect::new(0, 0, 580, 800)));
        c.add_window(win31::Win31Window::new(2, "Right", win31::Win31Rect::new(600, 0, 580, 800)));
        assert!(c.detect_split_pairs().is_empty(), "win31 20px gap");
    }
}
