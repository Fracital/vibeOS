#![forbid(unsafe_code)]

//! 1:1 port of `dwm.exe` / `udwm.dll` window maximize/restore animation curves
//! and Aero Snap edge/corner awareness.
//!
//! Shared by both `vibe-box` (native desktop) and `vibe-wasm` (web) with zero
//! unsafe code and zero external crate dependencies.

pub mod anim;
pub mod dwm_core;
pub mod snap;

pub use anim::{
    dwm_ease_out, DwmAnimEra, Rect, TransitionKind, WindowTransition, DWM_BEZIER_X1,
    DWM_BEZIER_X2, DWM_BEZIER_Y1, DWM_BEZIER_Y2,
};
pub use dwm_core::{
    opaque_occluder_rects, rect_intersect, rect_subtract, region_subtract, CDesktopManager,
    CTopLevelWindow, CWindowData, CWindowList, ColorRef, DirtyRegion, DwmAttributeValue,
    DwmBlurBehind, DwmNcRenderingPolicy, DwmSystemBackdropType, DwmThumbnail,
    DwmThumbnailProperties, DwmWindowCornerPreference, HResult, HThumbnail, Hwnd, Margins,
    ThumbnailDrawCommand, WindowDwmAttributes, ZBand, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR,
    DWMWA_CLOAK, DWMWA_CLOAKED, DWMWA_COLOR_DEFAULT, DWMWA_COLOR_NONE,
    DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_NCRENDERING_ENABLED, DWMWA_NCRENDERING_POLICY,
    DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_TEXT_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED,
    DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWM_BB_BLURREGION,
    DWM_BB_ENABLE, DWM_BB_TRANSITIONONMAXIMIZED, DWM_CLOAKED_APP, DWM_CLOAKED_INHERITED,
    DWM_CLOAKED_SHELL, DWM_E_COMPOSITIONDISABLED, DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION,
    DWM_TNP_RECTSOURCE, DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE, E_HANDLE, E_INVALIDARG,
    S_OK,
};
pub use snap::{
    clamp_window_to_work_area, detect_snap_zone, handle_win_arrow_key, snap_preview_rect,
    snap_target_rect, tear_off_restore_rect, Rgba, SnapArrowKey, SnapPreviewOverlay,
    SnapPreviewStyle, SnapState, SnapZone, WinArrowOutcome, WindowSnapState, WindowsEdition,
    CORNER_SNAP_THRESHOLD, EDGE_SNAP_THRESHOLD, MIN_VISIBLE_TITLEBAR_X,
};

#[cfg(test)]
mod tests {
    use super::*;

    const WORK_AREA: Rect = Rect::new(0, 0, 1920, 1040);
    const FLOATING: Rect = Rect::new(120, 80, 800, 600);
    const TITLEBAR_H: i32 = 30;

    #[test]
    fn ease_out_curve_is_monotonic_and_never_overshoots() {
        assert_eq!(dwm_ease_out(-0.5), 0.0);
        assert_eq!(dwm_ease_out(0.0), 0.0);
        assert_eq!(dwm_ease_out(1.0), 1.0);
        assert_eq!(dwm_ease_out(1.5), 1.0);
        assert_eq!(dwm_ease_out(f32::NAN), 0.0);

        let steps = 1000;
        let mut prev = 0.0_f32;
        for i in 0..=steps {
            let t = i as f32 / steps as f32;
            let y = dwm_ease_out(t);
            assert!(
                (0.0..=1.0).contains(&y),
                "curve out of [0, 1] bounds at t={t}: y={y}"
            );
            assert!(
                y >= prev,
                "curve decreased at t={t}: prev={prev}, y={y}"
            );
            prev = y;
        }

        // cubic-bezier(0.1, 0.9, 0.2, 1.0) is a fast ease-out: at t=0.5 it is well above 0.5.
        let mid = dwm_ease_out(0.5);
        assert!(mid > 0.85 && mid < 1.0, "unexpected midpoint ease: {mid}");
    }

    #[test]
    fn era_durations_match_exact_windows_timings() {
        assert_eq!(DwmAnimEra::ClassicXp.duration_ms(), 0);
        assert!(DwmAnimEra::ClassicXp.is_instant());
        assert_eq!(DwmAnimEra::Win7Aero.duration_ms(), 200);
        assert_eq!(DwmAnimEra::Win81.duration_ms(), 180);
        assert_eq!(DwmAnimEra::Win10Fluent.duration_ms(), 180);
        assert_eq!(DwmAnimEra::Win11Mica.duration_ms(), 167);
        assert!(!DwmAnimEra::Win11Mica.is_instant());

        let instant = WindowTransition::for_era(
            TransitionKind::Maximize,
            FLOATING,
            WORK_AREA,
            DwmAnimEra::ClassicXp,
        );
        assert!(instant.is_complete());
        assert_eq!(instant.sample(), (WORK_AREA, 255));
    }

    #[test]
    fn window_transition_interpolates_and_autocompletes_cleanly() {
        let mut tr = WindowTransition::for_era(
            TransitionKind::Minimize,
            FLOATING,
            Rect::new(40, 1040, 160, 40),
            DwmAnimEra::Win11Mica,
        );
        assert_eq!(tr.duration_ms, 167.0);
        assert!(!tr.is_complete());
        assert_eq!(tr.sample(), (FLOATING, 255));

        let (mid_rect, mid_alpha, done) = tr.step(50.0);
        assert!(!done);
        assert!(mid_rect.w < FLOATING.w && mid_rect.w > 160);
        assert!(mid_alpha < 255 && mid_alpha > 0);

        let (end_rect, end_alpha, done) = tr.step(200.0);
        assert!(done);
        assert_eq!(tr.elapsed_ms, 167.0);
        assert_eq!(end_rect, Rect::new(40, 1040, 160, 40));
        assert_eq!(end_alpha, 0);
    }

    #[test]
    fn left_half_maximize_restore_preserves_pre_snap_bounds() {
        let mut snap = WindowSnapState::new();

        // 1. Snap floating window to LeftHalf.
        let left_rect = snap.apply_snap(SnapZone::LeftHalf, FLOATING, WORK_AREA);
        assert_eq!(snap.state, SnapState::LeftHalf);
        assert_eq!(left_rect, Rect::new(0, 0, 960, 1040));
        assert_eq!(snap.pre_snap_bounds, Some(FLOATING));
        assert_eq!(snap.pre_max_bounds, None);

        // 2. Click Maximize on the half-snapped window: MUST maximize, NEVER restore.
        let max_rect = snap.toggle_maximize(left_rect, WORK_AREA, TITLEBAR_H);
        assert_eq!(snap.state, SnapState::Maximized);
        assert_eq!(max_rect, WORK_AREA);
        assert_eq!(snap.pre_max_bounds, Some(left_rect));
        assert_eq!(snap.pre_max_state, SnapState::LeftHalf);
        assert_eq!(snap.pre_snap_bounds, Some(FLOATING));

        // 3. Click Restore while maximized: returns to LeftHalf while preserving pre_snap_bounds.
        let after_restore = snap.toggle_maximize(max_rect, WORK_AREA, TITLEBAR_H);
        assert_eq!(snap.state, SnapState::LeftHalf);
        assert_eq!(after_restore, left_rect);
        assert_eq!(snap.pre_max_bounds, None);
        assert_eq!(snap.pre_snap_bounds, Some(FLOATING));

        // 4. Restore again (unsnap): recovers exact original floating bounds.
        let floating_again = snap.restore(WORK_AREA, TITLEBAR_H);
        assert_eq!(snap.state, SnapState::Restored);
        assert_eq!(floating_again, Some(FLOATING));
        assert_eq!(snap.pre_snap_bounds, None);
    }

    #[test]
    fn win_arrow_full_cycle_win10_and_win7() {
        // Full Win+Left -> Win+Right -> Win+Up -> Win+Down cycle on Win10.
        let mut snap = WindowSnapState::new();
        let mut rect = FLOATING;

        let r1 = handle_win_arrow_key(&mut snap, SnapArrowKey::Left, rect, WORK_AREA, WindowsEdition::Win10);
        assert_eq!(
            r1,
            WinArrowOutcome::Transition {
                new_state: SnapState::LeftHalf,
                target_rect: Rect::new(0, 0, 960, 1040),
                kind: TransitionKind::Snap,
            }
        );
        rect = Rect::new(0, 0, 960, 1040);

        let r2 = handle_win_arrow_key(&mut snap, SnapArrowKey::Right, rect, WORK_AREA, WindowsEdition::Win10);
        assert_eq!(
            r2,
            WinArrowOutcome::Transition {
                new_state: SnapState::Restored,
                target_rect: FLOATING,
                kind: TransitionKind::Restore,
            }
        );
        rect = FLOATING;

        let r3 = handle_win_arrow_key(&mut snap, SnapArrowKey::Up, rect, WORK_AREA, WindowsEdition::Win10);
        assert_eq!(
            r3,
            WinArrowOutcome::Transition {
                new_state: SnapState::Maximized,
                target_rect: WORK_AREA,
                kind: TransitionKind::Maximize,
            }
        );
        rect = WORK_AREA;

        let r4 = handle_win_arrow_key(&mut snap, SnapArrowKey::Down, rect, WORK_AREA, WindowsEdition::Win10);
        assert_eq!(
            r4,
            WinArrowOutcome::Transition {
                new_state: SnapState::Restored,
                target_rect: FLOATING,
                kind: TransitionKind::Restore,
            }
        );
        rect = FLOATING;

        let r5 = handle_win_arrow_key(&mut snap, SnapArrowKey::Down, rect, WORK_AREA, WindowsEdition::Win10);
        assert_eq!(r5, WinArrowOutcome::Minimize);

        // Quadrant cycle on Win11: LeftHalf -> Win+Up -> TopLeftQuarter -> Win+Down -> LeftHalf -> Win+Down -> BottomLeftQuarter.
        let mut qsnap = WindowSnapState::new();
        let _ = handle_win_arrow_key(&mut qsnap, SnapArrowKey::Left, FLOATING, WORK_AREA, WindowsEdition::Win11);
        let q1 = handle_win_arrow_key(
            &mut qsnap,
            SnapArrowKey::Up,
            Rect::new(0, 0, 960, 1040),
            WORK_AREA,
            WindowsEdition::Win11,
        );
        assert_eq!(
            q1,
            WinArrowOutcome::Transition {
                new_state: SnapState::TopLeftQuarter,
                target_rect: Rect::new(0, 0, 960, 520),
                kind: TransitionKind::Snap,
            }
        );
        let q2 = handle_win_arrow_key(
            &mut qsnap,
            SnapArrowKey::Down,
            Rect::new(0, 0, 960, 520),
            WORK_AREA,
            WindowsEdition::Win11,
        );
        assert_eq!(
            q2,
            WinArrowOutcome::Transition {
                new_state: SnapState::LeftHalf,
                target_rect: Rect::new(0, 0, 960, 1040),
                kind: TransitionKind::Snap,
            }
        );
        let q3 = handle_win_arrow_key(
            &mut qsnap,
            SnapArrowKey::Down,
            Rect::new(0, 0, 960, 1040),
            WORK_AREA,
            WindowsEdition::Win11,
        );
        assert_eq!(
            q3,
            WinArrowOutcome::Transition {
                new_state: SnapState::BottomLeftQuarter,
                target_rect: Rect::new(0, 520, 960, 520),
                kind: TransitionKind::Snap,
            }
        );
        assert_eq!(qsnap.pre_snap_bounds, Some(FLOATING));

        // Win7 has no quadrants: LeftHalf + Win+Up maximizes directly.
        let mut w7 = WindowSnapState::new();
        let _ = handle_win_arrow_key(&mut w7, SnapArrowKey::Left, FLOATING, WORK_AREA, WindowsEdition::Win7);
        let w7_up = handle_win_arrow_key(
            &mut w7,
            SnapArrowKey::Up,
            Rect::new(0, 0, 960, 1040),
            WORK_AREA,
            WindowsEdition::Win7,
        );
        assert_eq!(
            w7_up,
            WinArrowOutcome::Transition {
                new_state: SnapState::Maximized,
                target_rect: WORK_AREA,
                kind: TransitionKind::Maximize,
            }
        );
    }

    #[test]
    fn detect_snap_zone_respects_editions_and_corner_hitboxes() {
        // No Aero Snap before Windows 7.
        for edition in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
            WindowsEdition::WinVista,
        ] {
            assert_eq!(detect_snap_zone(0, 500, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(1919, 500, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(960, 0, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(0, 0, WORK_AREA, edition), None);
        }

        // Win7: left, right, top edges only (no corners).
        assert_eq!(detect_snap_zone(0, 500, WORK_AREA, WindowsEdition::Win7), Some(SnapZone::LeftHalf));
        assert_eq!(detect_snap_zone(1, 500, WORK_AREA, WindowsEdition::Win7), Some(SnapZone::LeftHalf));
        assert_eq!(detect_snap_zone(1918, 500, WORK_AREA, WindowsEdition::Win7), Some(SnapZone::RightHalf));
        assert_eq!(detect_snap_zone(1919, 500, WORK_AREA, WindowsEdition::Win7), Some(SnapZone::RightHalf));
        assert_eq!(detect_snap_zone(960, 0, WORK_AREA, WindowsEdition::Win7), Some(SnapZone::Maximized));
        assert_eq!(detect_snap_zone(960, 1, WORK_AREA, WindowsEdition::Win7), Some(SnapZone::Maximized));
        assert_eq!(detect_snap_zone(15, 15, WORK_AREA, WindowsEdition::Win7), None);

        // Win10 / Win11: 24x24 corner quadrant hitboxes + edges.
        for edition in [WindowsEdition::Win81, WindowsEdition::Win10, WindowsEdition::Win11] {
            assert_eq!(detect_snap_zone(0, 0, WORK_AREA, edition), Some(SnapZone::TopLeftQuarter));
            assert_eq!(detect_snap_zone(23, 23, WORK_AREA, edition), Some(SnapZone::TopLeftQuarter));
            assert_eq!(detect_snap_zone(1896, 0, WORK_AREA, edition), Some(SnapZone::TopRightQuarter));
            assert_eq!(detect_snap_zone(1919, 23, WORK_AREA, edition), Some(SnapZone::TopRightQuarter));
            assert_eq!(detect_snap_zone(0, 1016, WORK_AREA, edition), Some(SnapZone::BottomLeftQuarter));
            assert_eq!(detect_snap_zone(23, 1039, WORK_AREA, edition), Some(SnapZone::BottomLeftQuarter));
            assert_eq!(detect_snap_zone(1896, 1016, WORK_AREA, edition), Some(SnapZone::BottomRightQuarter));
            assert_eq!(detect_snap_zone(1919, 1039, WORK_AREA, edition), Some(SnapZone::BottomRightQuarter));

            assert_eq!(detect_snap_zone(0, 500, WORK_AREA, edition), Some(SnapZone::LeftHalf));
            assert_eq!(detect_snap_zone(1919, 500, WORK_AREA, edition), Some(SnapZone::RightHalf));
            assert_eq!(detect_snap_zone(960, 0, WORK_AREA, edition), Some(SnapZone::Maximized));
            assert_eq!(detect_snap_zone(500, 500, WORK_AREA, edition), None);
        }
    }

    #[test]
    fn snap_preview_overlay_matches_era_visuals() {
        let w7 = snap_preview_rect(SnapZone::LeftHalf, WORK_AREA, WindowsEdition::Win7);
        assert_eq!(w7.style, SnapPreviewStyle::AeroGlass);
        assert_eq!(w7.target_rect, Rect::new(0, 0, 960, 1040));
        assert_eq!(w7.visual_rect, w7.target_rect);
        assert!(w7.inner_highlight.is_some());

        let w10 = snap_preview_rect(SnapZone::RightHalf, WORK_AREA, WindowsEdition::Win10);
        assert_eq!(w10.style, SnapPreviewStyle::FluentFrosted);
        assert_eq!(w10.border_width, 1);
        assert_eq!(w10.corner_radius, 0);
        assert_eq!(w10.inset_px, 0);

        let w11 = snap_preview_rect(SnapZone::TopRightQuarter, WORK_AREA, WindowsEdition::Win11);
        assert_eq!(w11.style, SnapPreviewStyle::MicaCard);
        assert_eq!(w11.target_rect, Rect::new(960, 0, 960, 520));
        assert_eq!(w11.visual_rect, Rect::new(966, 6, 948, 508));
        assert_eq!(w11.corner_radius, 8);
        assert_eq!(w11.inset_px, 6);
    }

    #[test]
    fn tear_off_restore_rect_uses_proportional_anchor_and_clamps() {
        // Center of maximized 1920px window -> cursor stays at 50% of 800px restored window.
        let center = tear_off_restore_rect(960, 15, WORK_AREA, FLOATING, TITLEBAR_H, WORK_AREA);
        assert_eq!(center.x, 560);
        assert_eq!(center.y, 0);
        assert_eq!(center.w, 800);
        assert_eq!(center.h, 600);

        // 25% across maximized window -> cursor stays at 25% of 800px restored window (480 - 200 = 280).
        let quarter = tear_off_restore_rect(480, 10, WORK_AREA, FLOATING, TITLEBAR_H, WORK_AREA);
        assert_eq!(quarter.x, 280);

        // Near far right edge inside work_area: exact proportional 1910 - (1910 * 800 / 1920) = 1115.
        let near_right = tear_off_restore_rect(1910, 15, WORK_AREA, FLOATING, TITLEBAR_H, WORK_AREA);
        assert_eq!(near_right.x, 1115);
        assert!(near_right.right() <= WORK_AREA.right());

        // Past far right edge: clamped cleanly inside work_area.
        let past_right = tear_off_restore_rect(1950, 15, WORK_AREA, FLOATING, TITLEBAR_H, WORK_AREA);
        assert_eq!(past_right.x, 1920 - 800);
        assert_eq!(past_right.right(), WORK_AREA.right());

        // Past far left edge: clamped cleanly to work_area.x.
        let past_left = tear_off_restore_rect(-30, 15, WORK_AREA, FLOATING, TITLEBAR_H, WORK_AREA);
        assert_eq!(past_left.x, WORK_AREA.x);
    }

    #[test]
    fn clamp_window_to_work_area_keeps_titlebar_reachable() {
        // Below taskbar: clamped so full titlebar stays above work_area.bottom().
        let under_taskbar = clamp_window_to_work_area(
            Rect::new(200, 1500, 600, 400),
            WORK_AREA,
            TITLEBAR_H,
        );
        assert_eq!(under_taskbar.y, WORK_AREA.bottom() - TITLEBAR_H);

        // Above top edge: clamped to work_area.y.
        let above_top = clamp_window_to_work_area(
            Rect::new(200, -120, 600, 400),
            WORK_AREA,
            TITLEBAR_H,
        );
        assert_eq!(above_top.y, WORK_AREA.y);

        // Far offscreen left/right: at least MIN_VISIBLE_TITLEBAR_X remains inside work_area.
        let far_left = clamp_window_to_work_area(
            Rect::new(-2000, 100, 600, 400),
            WORK_AREA,
            TITLEBAR_H,
        );
        assert_eq!(far_left.right(), WORK_AREA.x + MIN_VISIBLE_TITLEBAR_X);

        let far_right = clamp_window_to_work_area(
            Rect::new(3000, 100, 600, 400),
            WORK_AREA,
            TITLEBAR_H,
        );
        assert_eq!(far_right.x, WORK_AREA.right() - MIN_VISIBLE_TITLEBAR_X);
    }
}
