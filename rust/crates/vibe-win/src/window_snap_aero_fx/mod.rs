//! Windows Edge Snapping, Snap Layouts, Aero Shake, Aero Peek, Alt+Tab,
//! Win+Tab Virtual Desktops, and Window Animations across Windows 95 through 11.

#![forbid(unsafe_code)]

pub mod aero_peek;
pub mod aero_shake;
pub mod alt_tab;
pub mod animator;
pub mod snap;
pub mod snap_layouts;
pub mod types;
pub mod virtual_desktops;

pub use aero_peek::{
    AeroPeekController, AeroPeekWindowRender, AERO_PEEK_BORDER_ALPHA, AERO_PEEK_FILL_ALPHA,
};
pub use aero_shake::{AeroShakeDetector, AeroShakeEvent};
pub use alt_tab::{AltTabCard, AltTabRenderModel, AltTabSwitcher};
pub use animator::{cubic_ease_out, AnimationCompleted, AnimationKind, WindowAnimation, WindowAnimator};
pub use snap::{
    SharedEdgeDivider, SnapAssistCandidate, SnapAssistState, SnapEngine, SnapKeyCommand,
    SnapKeyOutcome, SnapPreviewOverlay,
};
pub use snap_layouts::{
    layout_slot_rects, layout_slot_rects_for_edition, render_snap_layouts_flyout_rgba32,
    SnapLayoutGrid, SnapLayoutSlot, SnapLayoutsFlyout, SNAP_LAYOUTS_CARD_RADIUS_PX,
    SNAP_LAYOUTS_SLOT_RADIUS_PX, WIN11_SNAP_ACCENT_DARK, WIN11_SNAP_ACCENT_LIGHT,
};
pub use types::{
    AltTabStyle, ManagedWindow, Point, Rect, SnapLayoutKind, SnapPreviewStyle, SnapZone,
    WinEdition, WindowId, WindowState,
};
pub use virtual_desktops::{
    TaskViewCard, VirtualDesktop, VirtualDesktopManager, VirtualDesktopShortcut,
};

/// Unified facade combining all snapping and desktop shell visual effect controllers
/// for a given Windows edition and desktop work area.
#[derive(Debug, Clone)]
pub struct DesktopShellFx {
    pub edition: WinEdition,
    pub snap: SnapEngine,
    pub snap_layouts: SnapLayoutsFlyout,
    pub aero_shake: AeroShakeDetector,
    pub aero_peek: AeroPeekController,
    pub alt_tab: AltTabSwitcher,
    pub virtual_desktops: VirtualDesktopManager,
    pub animator: WindowAnimator,
}

impl DesktopShellFx {
    pub fn new(edition: WinEdition, work_area: Rect) -> Self {
        Self {
            edition,
            snap: SnapEngine::new(edition, work_area),
            snap_layouts: SnapLayoutsFlyout::new(),
            aero_shake: AeroShakeDetector::new(edition),
            aero_peek: AeroPeekController::new(edition),
            alt_tab: AltTabSwitcher::new(edition),
            virtual_desktops: VirtualDesktopManager::new(edition),
            animator: WindowAnimator::new(edition),
        }
    }

    /// Switch the active Windows edition across all subsystems.
    pub fn set_edition(&mut self, edition: WinEdition) {
        self.edition = edition;
        self.snap.edition = edition;
        self.aero_shake.edition = edition;
        self.aero_peek.edition = edition;
        self.alt_tab.edition = edition;
        self.virtual_desktops.edition = edition;
        self.animator.edition = edition;
        if !edition.supports_snap_layouts() {
            self.snap_layouts.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK_AREA: Rect = Rect::new(0, 0, 1920, 1040);

    fn make_win(id: u64, title: &str, x: i32, y: i32, w: i32, h: i32) -> ManagedWindow {
        ManagedWindow::new(WindowId(id), title, Rect::new(x, y, w, h))
    }

    #[test]
    fn test_edge_and_corner_snap_zones_by_edition() {
        // Win95/XP: no Aero Snap
        let xp_snap = SnapEngine::new(WinEdition::WinXp, WORK_AREA);
        assert_eq!(xp_snap.detect_zone_at_cursor(Point::new(0, 500)), None);
        assert_eq!(xp_snap.detect_zone_at_cursor(Point::new(960, 0)), None);

        // Win7: left, right, top maximize, but no 25% corner quadrants
        let win7_snap = SnapEngine::new(WinEdition::Win7, WORK_AREA);
        assert_eq!(
            win7_snap.detect_zone_at_cursor(Point::new(2, 500)),
            Some(SnapZone::LeftHalf)
        );
        assert_eq!(
            win7_snap.detect_zone_at_cursor(Point::new(1918, 500)),
            Some(SnapZone::RightHalf)
        );
        assert_eq!(
            win7_snap.detect_zone_at_cursor(Point::new(960, 2)),
            Some(SnapZone::TopMaximize)
        );
        // Top-left corner on Win7 falls back to LeftHalf
        assert_eq!(
            win7_snap.detect_zone_at_cursor(Point::new(2, 10)),
            Some(SnapZone::LeftHalf)
        );

        // Win10 & Win11: all 4 corners + edges
        let win11_snap = SnapEngine::new(WinEdition::Win11, WORK_AREA);
        assert_eq!(
            win11_snap.detect_zone_at_cursor(Point::new(2, 10)),
            Some(SnapZone::TopLeftQuarter)
        );
        assert_eq!(
            win11_snap.detect_zone_at_cursor(Point::new(1918, 10)),
            Some(SnapZone::TopRightQuarter)
        );
        assert_eq!(
            win11_snap.detect_zone_at_cursor(Point::new(2, 1030)),
            Some(SnapZone::BottomLeftQuarter)
        );
        assert_eq!(
            win11_snap.detect_zone_at_cursor(Point::new(1918, 1030)),
            Some(SnapZone::BottomRightQuarter)
        );
        assert_eq!(
            win11_snap.zone_rect(SnapZone::TopLeftQuarter, Rect::default()),
            Rect::new(0, 0, 960, 520)
        );
        assert_eq!(
            win11_snap.zone_rect(SnapZone::BottomRightQuarter, Rect::default()),
            Rect::new(960, 520, 960, 520)
        );
    }

    #[test]
    fn test_vertical_maximize_preserves_x_and_width() {
        let mut engine = SnapEngine::new(WinEdition::Win10, WORK_AREA);
        let mut win = make_win(1, "Notepad", 320, 180, 640, 480);

        assert!(engine.toggle_vertical_maximize(&mut win));
        assert_eq!(win.state, WindowState::VerticalMaximized);
        assert_eq!(win.bounds, Rect::new(320, 0, 640, 1040));
        assert_eq!(win.restore_bounds, Rect::new(320, 180, 640, 480));

        // Double-click again restores original height and Y
        assert!(engine.toggle_vertical_maximize(&mut win));
        assert_eq!(win.state, WindowState::Normal);
        assert_eq!(win.bounds, Rect::new(320, 180, 640, 480));
    }

    #[test]
    fn test_restore_on_drag_off_centered_proportionally_under_cursor() {
        let mut engine = SnapEngine::new(WinEdition::Win11, WORK_AREA);
        let mut win = make_win(1, "Explorer", 200, 150, 800, 600);

        // Snap to top (maximize)
        assert!(engine.apply_snap(&mut win, SnapZone::TopMaximize));
        assert_eq!(win.state, WindowState::Maximized);
        assert_eq!(win.bounds, WORK_AREA);

        // Grab near 75% across the maximized title bar (x = 1440, y = 12) and drag down
        engine.begin_drag(&win, Point::new(1440, 12));
        engine.update_drag(&mut win, Point::new(1440, 40), 16);

        assert_eq!(win.state, WindowState::Normal);
        assert_eq!(win.bounds.width, 800);
        assert_eq!(win.bounds.height, 600);
        // 75% of 800 is 600, so x should be 1440 - 600 = 840
        assert_eq!(win.bounds.x, 840);
        assert_eq!(win.bounds.y, 40 - 12);
    }

    #[test]
    fn test_keyboard_snap_multi_step_cycle_win10_and_win7() {
        let mut engine = SnapEngine::new(WinEdition::Win10, WORK_AREA);
        let mut shake = AeroShakeDetector::new(WinEdition::Win10);
        let mut wins = vec![make_win(1, "Terminal", 100, 100, 700, 500)];

        // Normal -> Win+Left -> LeftHalf
        engine.handle_key_command(SnapKeyCommand::WinLeft, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Snapped(SnapZone::LeftHalf));
        assert_eq!(wins[0].bounds, Rect::new(0, 0, 960, 1040));

        // LeftHalf -> Win+Up -> TopLeftQuarter
        engine.handle_key_command(SnapKeyCommand::WinUp, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Snapped(SnapZone::TopLeftQuarter));
        assert_eq!(wins[0].bounds, Rect::new(0, 0, 960, 520));

        // TopLeftQuarter -> Win+Down -> LeftHalf
        engine.handle_key_command(SnapKeyCommand::WinDown, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Snapped(SnapZone::LeftHalf));

        // LeftHalf -> Win+Down -> BottomLeftQuarter
        engine.handle_key_command(SnapKeyCommand::WinDown, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Snapped(SnapZone::BottomLeftQuarter));

        // BottomLeftQuarter -> Win+Down -> Normal (unsnap restores original rect)
        engine.handle_key_command(SnapKeyCommand::WinDown, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Normal);
        assert_eq!(wins[0].bounds, Rect::new(100, 100, 700, 500));

        // Normal -> Win+Down -> Minimized
        engine.handle_key_command(SnapKeyCommand::WinDown, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Minimized);

        // Minimized -> Win+Up -> Normal
        engine.handle_key_command(SnapKeyCommand::WinUp, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Normal);

        // Win7: LeftHalf -> Win+Up goes straight to Maximized (no quarters)
        let mut engine7 = SnapEngine::new(WinEdition::Win7, WORK_AREA);
        engine7.handle_key_command(SnapKeyCommand::WinLeft, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Snapped(SnapZone::LeftHalf));
        engine7.handle_key_command(SnapKeyCommand::WinUp, Some(WindowId(1)), &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Maximized);
    }

    #[test]
    fn test_win_d_show_desktop_and_win_m_minimize_restore_all() {
        let mut engine = SnapEngine::new(WinEdition::Win11, WORK_AREA);
        let mut shake = AeroShakeDetector::new(WinEdition::Win11);
        let mut wins = vec![
            make_win(1, "A", 10, 10, 400, 300),
            make_win(2, "B", 60, 60, 400, 300),
        ];
        wins[1].state = WindowState::Maximized;

        // Win+D minimizes all
        let out = engine.handle_key_command(SnapKeyCommand::WinD, None, &mut wins, &mut shake);
        assert!(matches!(
            out,
            SnapKeyOutcome::ShowDesktopToggled { active: true, .. }
        ));
        assert!(engine.is_show_desktop_active());
        assert_eq!(wins[0].state, WindowState::Minimized);
        assert_eq!(wins[1].state, WindowState::Minimized);

        // Win+D again restores exact prior states
        engine.handle_key_command(SnapKeyCommand::WinD, None, &mut wins, &mut shake);
        assert!(!engine.is_show_desktop_active());
        assert_eq!(wins[0].state, WindowState::Normal);
        assert_eq!(wins[1].state, WindowState::Maximized);

        // Win+M / Win+Shift+M
        engine.handle_key_command(SnapKeyCommand::WinM, None, &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Minimized);
        assert_eq!(wins[1].state, WindowState::Minimized);
        engine.handle_key_command(SnapKeyCommand::WinShiftM, None, &mut wins, &mut shake);
        assert_eq!(wins[0].state, WindowState::Normal);
        assert_eq!(wins[1].state, WindowState::Maximized);
    }

    #[test]
    fn test_snap_preview_overlay_styles_and_ease_out_animation() {
        let mut engine7 = SnapEngine::new(WinEdition::Win7, WORK_AREA);
        let mut win = make_win(1, "Paint", 400, 300, 600, 400);
        engine7.begin_drag(&win, Point::new(500, 310));
        engine7.update_drag(&mut win, Point::new(2, 500), 60);
        let p7 = engine7.preview().expect("Win7 preview should exist");
        assert_eq!(p7.style, SnapPreviewStyle::AeroGlass7);
        assert_eq!(p7.corner_radius, 4);
        assert!(p7.current_rect.width > 32 && p7.current_rect.width < 960);

        let mut engine11 = SnapEngine::new(WinEdition::Win11, WORK_AREA);
        engine11.begin_drag(&win, Point::new(500, 310));
        engine11.update_drag(&mut win, Point::new(2, 500), 200);
        let p11 = engine11.preview().expect("Win11 preview should exist");
        assert_eq!(p11.style, SnapPreviewStyle::RoundedAcrylic11);
        assert_eq!(p11.corner_radius, 8);
        assert_eq!(p11.current_rect, Rect::new(0, 0, 960, 1040));
        assert!((p11.opacity - 0.48).abs() < 0.01);
    }

    #[test]
    fn test_snap_assist_and_shared_edge_divider_resize() {
        let mut engine = SnapEngine::new(WinEdition::Win11, WORK_AREA);
        let mut wins = vec![
            make_win(1, "Browser", 100, 100, 800, 600),
            make_win(2, "Editor", 200, 150, 800, 600),
            make_win(3, "Minimized", 50, 50, 400, 300),
        ];
        wins[2].state = WindowState::Minimized;

        // Drag window 1 to left edge and release
        let others = wins.clone();
        engine.begin_drag(&wins[0], Point::new(300, 115));
        engine.update_drag(&mut wins[0], Point::new(3, 400), 200);
        let snapped = engine.end_drag(&mut wins[0], &others);
        assert_eq!(snapped, Some(SnapZone::LeftHalf));

        // Snap Assist should appear in RightHalf with only Editor (not minimized window 3)
        let assist = engine.snap_assist().expect("Snap Assist should open");
        assert_eq!(assist.target_zone, SnapZone::RightHalf);
        assert_eq!(assist.target_rect, Rect::new(960, 0, 960, 1040));
        assert_eq!(assist.candidates.len(), 1);
        assert_eq!(assist.candidates[0].window_id, WindowId(2));

        // Pick Editor -> snaps to RightHalf and establishes SharedEdgeDivider at x=960
        let picked = engine.pick_snap_assist(0, &mut wins);
        assert_eq!(picked, Some(WindowId(2)));
        assert_eq!(wins[1].state, WindowState::Snapped(SnapZone::RightHalf));
        assert_eq!(wins[1].bounds, Rect::new(960, 0, 960, 1040));

        let div = engine.shared_divider().expect("Shared divider must be active");
        assert_eq!(div.divider_x, 960);
        assert!(div.hit_test(Point::new(962, 500)));

        // Drag shared divider to x = 1200 -> both windows resize simultaneously
        assert!(engine.resize_shared_divider(1200, &mut wins));
        assert_eq!(wins[0].bounds, Rect::new(0, 0, 1200, 1040));
        assert_eq!(wins[1].bounds, Rect::new(1200, 0, 720, 1040));

        // Clamp against right window's min_size (200px -> max_x = 1720)
        assert!(engine.resize_shared_divider(1900, &mut wins));
        assert_eq!(wins[0].bounds.width, 1720);
        assert_eq!(wins[1].bounds, Rect::new(1720, 0, 200, 1040));
    }

    #[test]
    fn test_win11_snap_layouts_all_six_grids_and_click_to_snap() {
        // Verify exact slot counts and coverage for all 6 Win 11 Snap Layout grids
        for &kind in &SnapLayoutKind::ALL {
            let rects = layout_slot_rects(kind, WORK_AREA);
            assert_eq!(rects.len(), kind.slot_count());
            let total_area: i64 = rects.iter().map(|r| r.width as i64 * r.height as i64).sum();
            assert_eq!(
                total_area,
                WORK_AREA.width as i64 * WORK_AREA.height as i64,
                "layout {:?} must tile work area without gaps or overlap",
                kind
            );
        }

        // Check specific proportions
        let asym = layout_slot_rects(SnapLayoutKind::TwoAsymmetric, WORK_AREA);
        assert_eq!(asym[0].width, 1280);
        assert_eq!(asym[1].width, 640);

        let center_wide = layout_slot_rects(SnapLayoutKind::ThreeCenterWide, WORK_AREA);
        assert_eq!(center_wide[0].width, 480);
        assert_eq!(center_wide[1].width, 960);
        assert_eq!(center_wide[2].width, 480);

        let mut flyout = SnapLayoutsFlyout::new();
        let max_btn = Rect::new(900, 100, 46, 30);

        // Disabled on Win10
        assert!(!flyout.on_maximize_hover(WindowId(1), max_btn, WORK_AREA, 600, WinEdition::Win10));
        assert!(!flyout.open);

        // Opens on Win11 after 500ms hover
        assert!(!flyout.on_maximize_hover(WindowId(1), max_btn, WORK_AREA, 300, WinEdition::Win11));
        assert!(!flyout.open);
        assert!(flyout.on_maximize_hover(WindowId(1), max_btn, WORK_AREA, 250, WinEdition::Win11));
        assert!(flyout.open);
        assert_eq!(flyout.grids.len(), 6);

        // Hover slot 1 (center 50%) of ThreeCenterWide and click to snap
        let target_slot = flyout
            .grids
            .iter()
            .find(|g| g.kind == SnapLayoutKind::ThreeCenterWide)
            .unwrap()
            .slots[1];
        let pt = Point::new(
            target_slot.preview_rect.x + 4,
            target_slot.preview_rect.y + 4,
        );
        assert_eq!(
            flyout.on_pointer_move(pt),
            Some((SnapLayoutKind::ThreeCenterWide, 1))
        );

        let mut win = make_win(1, "Mail", 100, 100, 700, 500);
        let applied = flyout.click_hovered(&mut win);
        assert_eq!(applied, Some(Rect::new(480, 0, 960, 1040)));
        assert_eq!(win.bounds, Rect::new(480, 0, 960, 1040));
        assert!(!flyout.open);
    }

    #[test]
    fn test_aero_shake_minimize_and_restore() {
        let mut detector = AeroShakeDetector::new(WinEdition::Win7);
        let mut wins = vec![
            make_win(1, "Active", 200, 200, 600, 400),
            make_win(2, "OtherNormal", 100, 100, 500, 400),
            make_win(3, "OtherMax", 0, 0, 1920, 1040),
        ];
        wins[2].state = WindowState::Maximized;

        detector.begin_drag(WindowId(1), 400);
        // 3 rapid reversals >= 24px within 650ms
        assert_eq!(detector.on_drag_move(440, 100, &mut wins), AeroShakeEvent::None);
        assert_eq!(detector.on_drag_move(400, 180, &mut wins), AeroShakeEvent::None); // rev 1
        assert_eq!(detector.on_drag_move(445, 260, &mut wins), AeroShakeEvent::None); // rev 2
        let ev = detector.on_drag_move(405, 340, &mut wins); // rev 3 -> trigger!
        assert_eq!(
            ev,
            AeroShakeEvent::MinimizedOthers(vec![WindowId(2), WindowId(3)])
        );
        assert!(detector.is_shaken());
        assert_eq!(wins[0].state, WindowState::Normal);
        assert_eq!(wins[1].state, WindowState::Minimized);
        assert_eq!(wins[2].state, WindowState::Minimized);

        // Shake again after cooldown -> restores exact pre-shake states
        assert_eq!(detector.on_drag_move(360, 900, &mut wins), AeroShakeEvent::None);
        assert_eq!(detector.on_drag_move(410, 980, &mut wins), AeroShakeEvent::None); // rev 1
        assert_eq!(detector.on_drag_move(365, 1060, &mut wins), AeroShakeEvent::None); // rev 2
        let ev2 = detector.on_drag_move(415, 1140, &mut wins); // rev 3 -> restore!
        assert_eq!(
            ev2,
            AeroShakeEvent::RestoredOthers(vec![WindowId(2), WindowId(3)])
        );
        assert!(!detector.is_shaken());
        assert_eq!(wins[1].state, WindowState::Normal);
        assert_eq!(wins[2].state, WindowState::Maximized);
    }

    #[test]
    fn test_aero_shake_ignores_small_or_slow_jiggles() {
        let mut detector = AeroShakeDetector::new(WinEdition::Win10);
        let mut wins = vec![
            make_win(1, "Active", 200, 200, 600, 400),
            make_win(2, "Other", 100, 100, 500, 400),
        ];
        detector.begin_drag(WindowId(1), 400);
        // Tiny 10px jiggles (< 24px threshold) must never trigger
        assert_eq!(detector.on_drag_move(410, 100, &mut wins), AeroShakeEvent::None);
        assert_eq!(detector.on_drag_move(400, 150, &mut wins), AeroShakeEvent::None);
        assert_eq!(detector.on_drag_move(410, 200, &mut wins), AeroShakeEvent::None);
        assert_eq!(detector.on_drag_move(400, 250, &mut wins), AeroShakeEvent::None);
        assert!(!detector.is_shaken());
    }

    #[test]
    fn test_aero_peek_sliver_hover_and_restore() {
        let mut peek = AeroPeekController::new(WinEdition::Win7);
        let wins = vec![make_win(1, "Calc", 100, 100, 400, 500)];

        peek.set_hovering_sliver(true);
        peek.tick(400);
        assert!(!peek.is_peeking());
        assert_eq!(peek.peek_amount(), 0.0);

        // Cross 500ms threshold + 200ms fade
        peek.tick(100);
        assert!(peek.is_peeking());
        peek.tick(200);
        assert!((peek.peek_amount() - 1.0).abs() < 0.001);

        let renders = peek.compute_window_renders(&wins);
        assert_eq!(renders.len(), 1);
        assert!((renders[0].fill_alpha - AERO_PEEK_FILL_ALPHA).abs() < 0.001);
        assert!((renders[0].glass_border_alpha - AERO_PEEK_BORDER_ALPHA).abs() < 0.001);
        assert_eq!(renders[0].border_thickness_px, 1);

        // Leaving sliver fades back to full opacity
        peek.set_hovering_sliver(false);
        peek.tick(200);
        assert!(!peek.is_peeking());
        let restored = peek.compute_window_renders(&wins);
        assert!((restored[0].fill_alpha - 1.0).abs() < 0.001);
        assert!((restored[0].glass_border_alpha - 0.0).abs() < 0.001);

        // Pre-Win7 editions ignore Aero Peek
        let mut xp_peek = AeroPeekController::new(WinEdition::WinXp);
        xp_peek.set_hovering_sliver(true);
        xp_peek.tick(1000);
        assert!(!xp_peek.is_peeking());
    }

    #[test]
    fn test_alt_tab_mru_cycling_and_commit() {
        let mut alt_tab = AltTabSwitcher::new(WinEdition::Win10);
        let wins = vec![
            make_win(1, "First", 0, 0, 400, 300),
            make_win(2, "Second", 10, 10, 400, 300),
            make_win(3, "Third", 20, 20, 400, 300),
        ];

        alt_tab.record_focus(WindowId(1));
        alt_tab.record_focus(WindowId(2));
        alt_tab.record_focus(WindowId(3));
        // MRU is [3, 2, 1]
        assert_eq!(alt_tab.mru_order(), &[WindowId(3), WindowId(2), WindowId(1)]);

        // Open Alt+Tab -> selects index 1 (WindowId(2))
        assert!(alt_tab.open(&wins, false));
        assert_eq!(alt_tab.selected_window(), Some(WindowId(2)));

        // Step forward -> WindowId(1)
        assert_eq!(alt_tab.step(false), Some(WindowId(1)));
        // Step reverse (Alt+Shift+Tab) -> back to WindowId(2)
        assert_eq!(alt_tab.step(true), Some(WindowId(2)));

        // Commit promotes WindowId(2) to MRU front: [2, 3, 1]
        assert_eq!(alt_tab.commit(), Some(WindowId(2)));
        assert!(!alt_tab.is_open());
        assert_eq!(alt_tab.mru_order(), &[WindowId(2), WindowId(3), WindowId(1)]);
    }

    #[test]
    fn test_alt_tab_edition_styles_and_close_button() {
        let wins = vec![
            make_win(1, "Notepad", 0, 0, 400, 300),
            make_win(2, "Paint", 10, 10, 400, 300),
        ];

        // Win95/XP classic icon grid
        let mut xp = AltTabSwitcher::new(WinEdition::Win95);
        xp.open(&wins, false);
        let m95 = xp.render_model(&wins).unwrap();
        assert_eq!(m95.style, AltTabStyle::Classic95Xp);
        assert!(!m95.cards[0].shows_live_thumbnail);
        assert!(!m95.cards[0].shows_close_button);
        assert_eq!(m95.active_title, "Paint");
        assert_eq!(xp.close_card(1), None);

        // Win7 Aero glass live thumbnails
        let mut w7 = AltTabSwitcher::new(WinEdition::Win7);
        w7.open(&wins, false);
        let m7 = w7.render_model(&wins).unwrap();
        assert_eq!(m7.style, AltTabStyle::AeroGlass7);
        assert!(m7.cards[0].shows_live_thumbnail);
        assert!(!m7.cards[0].shows_close_button);

        // Win11 Acrylic/Mica live thumbnails with Close X
        let mut w11 = AltTabSwitcher::new(WinEdition::Win11);
        w11.open(&wins, false);
        let m11 = w11.render_model(&wins).unwrap();
        assert_eq!(m11.style, AltTabStyle::AcrylicMica10_11);
        assert!(m11.cards[0].shows_live_thumbnail);
        assert!(m11.cards[0].shows_close_button);
        assert_eq!(w11.close_card(1), Some(WindowId(2)));
        assert_eq!(w11.selected_window(), Some(WindowId(1)));
    }

    #[test]
    fn test_virtual_desktops_lifecycle_and_shortcuts() {
        let mut vdm = VirtualDesktopManager::new(WinEdition::Win11);
        let mut wins = vec![
            make_win(1, "WorkApp", 100, 100, 600, 400),
            make_win(2, "Music", 200, 200, 500, 300),
        ];

        // Ctrl+Win+D creates Desktop 2 and switches to it
        assert!(vdm.handle_shortcut(VirtualDesktopShortcut::CtrlWinD, &mut wins));
        assert_eq!(vdm.desktops().len(), 2);
        let d2 = vdm.active_desktop_id();
        assert_eq!(d2, 2);

        // Rename and create Desktop 3, then reorder Desktop 3 to index 0
        assert!(vdm.rename_desktop(d2, "Coding"));
        let d3 = vdm.create_desktop(Some("Gaming".into())).unwrap();
        assert!(vdm.reorder_desktop(d3, 0));
        assert_eq!(vdm.desktops()[0].name, "Gaming");

        // Move window 1 to Gaming desktop and switch right
        assert!(vdm.move_window_to_desktop(&mut wins[0], d3));
        assert!(vdm.switch_to(d3));
        assert!(vdm.handle_shortcut(VirtualDesktopShortcut::CtrlWinRight, &mut wins));
        assert_eq!(vdm.active_desktop_id(), 1);

        // Switch left back to Gaming and close it with Ctrl+Win+F4 -> migrates window 1
        assert!(vdm.handle_shortcut(VirtualDesktopShortcut::CtrlWinLeft, &mut wins));
        assert_eq!(vdm.active_desktop_id(), d3);
        assert!(vdm.handle_shortcut(VirtualDesktopShortcut::CtrlWinF4, &mut wins));
        assert_eq!(vdm.desktops().len(), 2);
        assert_eq!(wins[0].desktop_id, 1);

        // Cannot close the last remaining desktop
        let active = vdm.active_desktop_id();
        assert!(vdm.close_desktop(active, &mut wins));
        assert_eq!(vdm.desktops().len(), 1);
        let last = vdm.active_desktop_id();
        assert!(!vdm.close_desktop(last, &mut wins));
    }

    #[test]
    fn test_virtual_desktop_pinning_and_task_view_grid() {
        let mut vdm = VirtualDesktopManager::new(WinEdition::Win10);
        let mut wins = vec![
            make_win(1, "Desktop1Only", 10, 10, 400, 300),
            make_win(2, "PinnedChat", 50, 50, 400, 300),
            make_win(3, "Desktop2App", 80, 80, 400, 300),
        ];

        let d2 = vdm.create_desktop(None).unwrap();
        vdm.set_pin_all_desktops(&mut wins[1], true);
        vdm.move_window_to_desktop(&mut wins[2], d2);

        // On Desktop 2, we see PinnedChat (2) and Desktop2App (3), not Desktop1Only (1)
        assert!(vdm.handle_shortcut(VirtualDesktopShortcut::WinTab, &mut wins));
        assert!(vdm.is_task_view_open());

        let cards = vdm.task_view_layout(WORK_AREA, &wins);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].window_id, WindowId(2));
        assert!(cards[0].pinned_all_desktops);
        assert_eq!(cards[1].window_id, WindowId(3));
        assert!(!cards[0].bounds.intersects(cards[1].bounds));
    }

    #[test]
    fn test_window_animator_cubic_ease_out_60fps() {
        let mut anim = WindowAnimator::new(WinEdition::Win11);
        let mut wins = vec![make_win(1, "App", 100, 100, 800, 600)];

        let started = anim.start_open(&mut wins[0], Rect::new(100, 100, 800, 600));
        assert!(started);
        assert_eq!(wins[0].opacity, 0.0);

        // Advance halfway (80ms of 160ms): authentic DWM cubic-bezier(0.1, 0.9, 0.2, 1.0).
        let done_mid = anim.tick(80, &mut wins);
        assert!(done_mid.is_empty());
        let expected_mid = cubic_ease_out(0.5);
        assert!((wins[0].opacity - expected_mid).abs() < 0.01);
        assert!(wins[0].opacity > 0.85 && wins[0].opacity < 1.0);

        // Finish remaining 80ms: clamps cleanly to exact final rect and opacity.
        let done_end = anim.tick(80, &mut wins);
        assert_eq!(
            done_end,
            vec![AnimationCompleted {
                window_id: WindowId(1),
                kind: AnimationKind::Open
            }]
        );
        assert_eq!(wins[0].bounds, Rect::new(100, 100, 800, 600));
        assert_eq!(wins[0].opacity, 1.0);
        assert!(anim.active().is_empty());
    }

    #[test]
    fn test_window_animator_respects_spi_and_reduced_motion() {
        let mut anim = WindowAnimator::new(WinEdition::Win10);
        let mut wins = vec![make_win(1, "Instant", 100, 100, 500, 400)];

        // SPI_SETCLIENTAREAANIMATION = false -> snaps immediately
        anim.set_client_area_animation(false);
        assert!(!anim.start_maximize(&mut wins[0], WORK_AREA));
        assert_eq!(wins[0].bounds, WORK_AREA);
        assert_eq!(wins[0].opacity, 1.0);
        assert!(anim.active().is_empty());

        // Re-enable SPI, enable reduced motion -> also snaps immediately
        anim.set_client_area_animation(true);
        anim.set_reduced_motion(true);
        let taskbar_btn = Rect::new(120, 1040, 160, 40);
        assert!(!anim.start_minimize(&mut wins[0], taskbar_btn));
        assert_eq!(wins[0].bounds, taskbar_btn);
        assert_eq!(wins[0].opacity, 0.0);
    }

    #[test]
    fn test_desktop_shell_fx_facade_edition_switching() {
        let mut fx = DesktopShellFx::new(WinEdition::Win11, WORK_AREA);
        assert_eq!(fx.alt_tab.style(), AltTabStyle::AcrylicMica10_11);
        assert!(fx.edition.supports_snap_layouts());

        fx.snap_layouts
            .open_at(WindowId(1), Rect::new(800, 40, 40, 28), WORK_AREA);
        assert!(fx.snap_layouts.open);

        // Downgrading to Win7 closes Win11 Snap Layouts and switches Alt+Tab style
        fx.set_edition(WinEdition::Win7);
        assert!(!fx.snap_layouts.open);
        assert_eq!(fx.alt_tab.style(), AltTabStyle::AeroGlass7);
        assert!(fx.edition.supports_aero_peek());
        assert!(!fx.edition.supports_virtual_desktops());
    }

    #[test]
    fn test_all_editions_snap_and_dwm_animation_gating() {
        // Win 1.0 through XP: zero Aero Snap and zero DWM zoom/fade animations.
        for ed in [
            WinEdition::Win1,
            WinEdition::Win2,
            WinEdition::Win31,
            WinEdition::Win95,
            WinEdition::Win98,
            WinEdition::WinMe,
            WinEdition::Win2000,
            WinEdition::WinXp,
        ] {
            assert!(!ed.supports_aero_snap(), "{:?} must not support Aero Snap", ed);
            assert!(!ed.supports_corner_snap(), "{:?} must not support corner snap", ed);
            assert!(!ed.supports_dwm_animations(), "{:?} must not use DWM animations", ed);
            assert_eq!(ed.default_animation_duration_ms(), 0);

            let snap = SnapEngine::new(ed, WORK_AREA);
            for pt in [
                Point::new(0, 500),
                Point::new(1919, 500),
                Point::new(960, 0),
                Point::new(0, 0),
                Point::new(1919, 0),
                Point::new(0, 1039),
                Point::new(1919, 1039),
            ] {
                assert_eq!(snap.detect_zone_at_cursor(pt), None);
            }

            let mut anim = WindowAnimator::new(ed);
            assert!(!anim.animations_enabled());
            let mut win = make_win(1, "Classic", 100, 100, 500, 400);
            assert!(!anim.start_open(&mut win, Rect::new(100, 100, 500, 400)));
            assert_eq!(win.bounds, Rect::new(100, 100, 500, 400));
            assert_eq!(win.opacity, 1.0);
            assert!(anim.active().is_empty());
        }

        // Vista and Win 7: edge half-snap + top maximize ONLY, Aero glass preview, 200ms DWM anim.
        for ed in [WinEdition::WinVista, WinEdition::Win7] {
            assert!(ed.supports_aero_snap());
            assert!(!ed.supports_corner_snap());
            assert!(ed.supports_dwm_animations());
            assert_eq!(ed.default_preview_style(), SnapPreviewStyle::AeroGlass7);
            assert_eq!(ed.default_animation_duration_ms(), 200);

            let snap = SnapEngine::new(ed, WORK_AREA);
            assert_eq!(snap.detect_zone_at_cursor(Point::new(2, 500)), Some(SnapZone::LeftHalf));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(1918, 500)), Some(SnapZone::RightHalf));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(960, 2)), Some(SnapZone::TopMaximize));
            // Corners fall back to left/right half, never quarter zones.
            assert_eq!(snap.detect_zone_at_cursor(Point::new(2, 10)), Some(SnapZone::LeftHalf));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(1918, 1030)), Some(SnapZone::RightHalf));
        }

        // Win 8.1, Win 10, Win 11: all 7 snap zones (edges + 4 corners), Fluent/Acrylic preview, 150-160ms DWM anim.
        for ed in [WinEdition::Win81, WinEdition::Win10, WinEdition::Win11] {
            assert!(ed.supports_aero_snap());
            assert!(ed.supports_corner_snap());
            assert!(ed.supports_dwm_animations());
            assert!((150..=200).contains(&ed.default_animation_duration_ms()));
            if ed == WinEdition::Win11 {
                assert_eq!(ed.default_preview_style(), SnapPreviewStyle::RoundedAcrylic11);
            } else {
                assert_eq!(ed.default_preview_style(), SnapPreviewStyle::Frosted10);
            }

            let snap = SnapEngine::new(ed, WORK_AREA);
            assert_eq!(snap.detect_zone_at_cursor(Point::new(2, 500)), Some(SnapZone::LeftHalf));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(1918, 500)), Some(SnapZone::RightHalf));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(960, 2)), Some(SnapZone::TopMaximize));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(4, 4)), Some(SnapZone::TopLeftQuarter));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(1915, 4)), Some(SnapZone::TopRightQuarter));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(20, 1036)), Some(SnapZone::BottomLeftQuarter));
            assert_eq!(snap.detect_zone_at_cursor(Point::new(1900, 1036)), Some(SnapZone::BottomRightQuarter));
        }
    }

    #[test]
    fn test_all_seven_snap_zones_work_area_clamping_across_taskbar_positions() {
        let work_areas = [
            Rect::new(0, 0, 1920, 1040),   // bottom taskbar
            Rect::new(0, 40, 1920, 1040),  // top taskbar
            Rect::new(60, 0, 1860, 1080),  // left taskbar
            Rect::new(0, 0, 1860, 1080),   // right taskbar
        ];
        let zones = [
            SnapZone::LeftHalf,
            SnapZone::RightHalf,
            SnapZone::TopMaximize,
            SnapZone::TopLeftQuarter,
            SnapZone::TopRightQuarter,
            SnapZone::BottomLeftQuarter,
            SnapZone::BottomRightQuarter,
        ];

        for wa in work_areas {
            let engine = SnapEngine::new(WinEdition::Win10, wa);
            for zone in zones {
                let r = engine.zone_rect(zone, Rect::default());
                assert!(r.x >= wa.x && r.y >= wa.y);
                assert!(r.right() <= wa.right() && r.bottom() <= wa.bottom());
                assert!(r.width > 0 && r.height > 0);
            }
        }
    }

    #[test]
    fn test_win11_snap_layouts_strict_edition_gating_all_editions() {
        let max_btn = Rect::new(1100, 10, 46, 30);
        for edition in WinEdition::ALL {
            let mut flyout = SnapLayoutsFlyout::new();
            let slots = layout_slot_rects_for_edition(edition, SnapLayoutKind::TwoEqual, WORK_AREA);
            let opened = flyout.open_for_edition(WindowId(1), max_btn, WORK_AREA, edition);

            if edition == WinEdition::Win11 {
                assert!(edition.supports_snap_layouts());
                assert_eq!(slots.as_ref().map(Vec::len), Some(2));
                assert!(opened.is_some());
                assert!(flyout.open);
                assert_eq!(flyout.grids.len(), 6);
            } else {
                assert!(!edition.supports_snap_layouts());
                assert!(slots.is_none());
                assert!(opened.is_none());
                assert!(!flyout.open);
                assert!(!flyout.on_maximize_hover(WindowId(1), max_btn, WORK_AREA, 1000, edition));
                assert!(!flyout.open);
            }
        }
    }

    #[test]
    fn test_win11_snap_layouts_every_zone_hit_test_target_rect_and_taskbar_clamping() {
        let work_areas = [
            Rect::new(0, 0, 1920, 1040),   // bottom taskbar (40 px)
            Rect::new(0, 48, 1920, 1032),  // top taskbar (48 px)
            Rect::new(64, 0, 1856, 1080),  // left taskbar (64 px)
            Rect::new(0, 0, 1856, 1080),   // right taskbar (64 px)
            Rect::new(0, 0, 1365, 727),    // odd dimensions
        ];

        for wa in work_areas {
            // Anchor near bottom-right corner of work area to exercise clamping.
            let max_btn = Rect::new(wa.right() - 20, wa.bottom() - 20, 46, 30);
            let mut flyout = SnapLayoutsFlyout::new();
            let popup = flyout
                .open_for_edition(WindowId(7), max_btn, wa, WinEdition::Win11)
                .expect("Win11 must open Snap Layouts flyout");

            // Popup card itself must stay strictly inside work_area (never overlapping taskbar).
            assert!(popup.x >= wa.x);
            assert!(popup.y >= wa.y);
            assert!(popup.right() <= wa.right());
            assert!(popup.bottom() <= wa.bottom());

            // Outside popup returns None.
            assert_eq!(flyout.hit_test(Point::new(popup.x - 1, popup.y - 1)), None);

            for &kind in &SnapLayoutKind::ALL {
                let expected = layout_slot_rects(kind, wa);
                assert_eq!(expected.len(), kind.slot_count());

                let mut area_sum: i64 = 0;
                for (i, &rect) in expected.iter().enumerate() {
                    assert!(rect.x >= wa.x && rect.y >= wa.y);
                    assert!(rect.right() <= wa.right() && rect.bottom() <= wa.bottom());
                    assert!(rect.width > 0 && rect.height > 0);
                    area_sum += (rect.width as i64) * (rect.height as i64);

                    // Pairwise non-overlap check.
                    for (j, &other) in expected.iter().enumerate() {
                        if i != j {
                            assert!(!rect.intersects(other), "slots {i} and {j} overlapped in {kind:?}");
                        }
                    }

                    // Hit-testing each preview slot center must match (kind, i) and exact target rect.
                    let slot = flyout
                        .grids
                        .iter()
                        .find(|g| g.kind == kind)
                        .and_then(|g| g.slots.get(i))
                        .copied()
                        .expect("slot present");
                    let center = Point::new(
                        slot.preview_rect.x + slot.preview_rect.width / 2,
                        slot.preview_rect.y + slot.preview_rect.height / 2,
                    );
                    let hit = flyout.hit_test(center).expect("center must hit slot");
                    assert_eq!(hit.layout, kind);
                    assert_eq!(hit.slot_index, i);
                    assert_eq!(hit.work_area_rect, rect);
                    assert_eq!(flyout.target_rect_for_slot(kind, i), Some(rect));
                    assert_eq!(flyout.on_pointer_move(center), Some((kind, i)));
                }
                assert_eq!(area_sum, (wa.width as i64) * (wa.height as i64));
            }
        }
    }

    #[test]
    fn test_win11_snap_layouts_rgba32_mica_card_and_hover_frame_diff() {
        let width = 640u32;
        let height = 360u32;
        let wa = Rect::new(0, 0, width as i32, height as i32 - 40);
        let max_btn = Rect::new(500, 10, 46, 30);

        let mut flyout = SnapLayoutsFlyout::new();
        let popup = flyout
            .open_for_edition(WindowId(1), max_btn, wa, WinEdition::Win11)
            .expect("Win11 opens flyout");

        let bg = [0x18u8, 0x24, 0x38, 0xFF];
        let make_fb = || {
            let mut buf = vec![0u8; (width * height * 4) as usize];
            for px in buf.chunks_exact_mut(4) {
                px.copy_from_slice(&bg);
            }
            buf
        };
        let px_at = |buf: &[u8], x: i32, y: i32| -> [u8; 4] {
            let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
            [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
        };

        // Win10 and earlier must NEVER render pixels even if passed an open flyout.
        for edition in WinEdition::ALL {
            if edition == WinEdition::Win11 {
                continue;
            }
            let mut fb = make_fb();
            let orig = fb.clone();
            assert_eq!(flyout.render_rgba32(&mut fb, width, height, edition, false), None);
            assert_eq!(fb, orig);
        }

        // Light mode: base frame (no hover) vs hovered zone frame.
        let mut fb_base = make_fb();
        assert_eq!(
            flyout.render_rgba32(&mut fb_base, width, height, WinEdition::Win11, false),
            Some(popup)
        );
        // 8 px rounded corner: exact bounding-box corner pixel remains untouched background.
        assert_eq!(px_at(&fb_base, popup.x, popup.y), bg);
        // Top-edge 1 px border pixel differs from card interior.
        let border_px = px_at(&fb_base, popup.x + popup.width / 2, popup.y);
        let interior_px = px_at(&fb_base, popup.x + 6, popup.y + 6);
        assert_ne!(border_px, bg);
        assert_ne!(interior_px, bg);
        assert_ne!(border_px, interior_px);

        // Hover slot 0 of FourQuadrants and check exact #0067C0 accent fill & frame diff.
        let quad_slot = flyout
            .grids
            .iter()
            .find(|g| g.kind == SnapLayoutKind::FourQuadrants)
            .unwrap()
            .slots[0];
        let quad_center = Point::new(
            quad_slot.preview_rect.x + quad_slot.preview_rect.width / 2,
            quad_slot.preview_rect.y + quad_slot.preview_rect.height / 2,
        );
        assert_eq!(
            flyout.on_pointer_move(quad_center),
            Some((SnapLayoutKind::FourQuadrants, 0))
        );

        let mut fb_hover_light = make_fb();
        assert_eq!(
            flyout.render_rgba32(&mut fb_hover_light, width, height, WinEdition::Win11, false),
            Some(popup)
        );
        assert_ne!(fb_hover_light, fb_base);
        assert_eq!(
            px_at(&fb_hover_light, quad_center.x, quad_center.y),
            WIN11_SNAP_ACCENT_LIGHT
        );

        // Dark mode: hovered zone uses #60CDFF accent fill.
        let mut fb_hover_dark = make_fb();
        assert_eq!(
            flyout.render_rgba32(&mut fb_hover_dark, width, height, WinEdition::Win11, true),
            Some(popup)
        );
        assert_eq!(
            px_at(&fb_hover_dark, quad_center.x, quad_center.y),
            WIN11_SNAP_ACCENT_DARK
        );
        assert_ne!(fb_hover_dark, fb_hover_light);
    }
}
