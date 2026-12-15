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
    dwm_ease_out, dwm_win11_decelerate, render_draw_animated_rects_rgba32, DwmAnimEra, Rect,
    TransitionKind, WindowAnimMode, WindowTransition, DWM_BEZIER_X1, DWM_BEZIER_X2, DWM_BEZIER_Y1,
    DWM_BEZIER_Y2,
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
    clamp_window_to_work_area, detect_snap_zone, handle_win_arrow_key, snap_preview_for_edition,
    snap_preview_rect, snap_target_rect, tear_off_restore_rect, Rgba, SnapArrowKey, SnapCapability,
    SnapPreviewOverlay, SnapPreviewStyle, SnapState, SnapZone, WinArrowOutcome, WindowSnapState,
    WindowsEdition, CORNER_SNAP_THRESHOLD, EDGE_SNAP_THRESHOLD, MIN_VISIBLE_TITLEBAR_X,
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
        assert_eq!(DwmAnimEra::Win31Instant.duration_ms(), 0);
        assert!(DwmAnimEra::Win31Instant.is_instant());
        assert_eq!(DwmAnimEra::Win31Instant.anim_mode(), WindowAnimMode::None);

        assert_eq!(DwmAnimEra::ClassicXp.duration_ms(), 150);
        assert!(!DwmAnimEra::ClassicXp.is_instant());
        assert_eq!(
            DwmAnimEra::ClassicXp.anim_mode(),
            WindowAnimMode::DrawAnimatedRectsWireframe
        );

        assert_eq!(DwmAnimEra::Win7Aero.duration_ms(), 200);
        assert_eq!(DwmAnimEra::Win7Aero.anim_mode(), WindowAnimMode::DwmAeroGlassZoom);

        assert_eq!(DwmAnimEra::Win81.duration_ms(), 160);
        assert_eq!(DwmAnimEra::Win81.anim_mode(), WindowAnimMode::DwmMetroFlatZoom);

        assert_eq!(DwmAnimEra::Win10Fluent.duration_ms(), 150);
        assert_eq!(DwmAnimEra::Win10Fluent.anim_mode(), WindowAnimMode::DwmFluentZoom);

        assert_eq!(DwmAnimEra::Win11Mica.duration_ms(), 160);
        assert_eq!(DwmAnimEra::Win11Mica.anim_mode(), WindowAnimMode::DwmWin11Spring);
        assert!(!DwmAnimEra::Win11Mica.is_instant());

        let instant = WindowTransition::for_edition(
            TransitionKind::Maximize,
            FLOATING,
            WORK_AREA,
            WindowsEdition::Win31,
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
        assert_eq!(tr.duration_ms, 160.0);
        assert_eq!(tr.mode, WindowAnimMode::DwmWin11Spring);
        assert!(!tr.is_complete());
        assert_eq!(tr.sample(), (FLOATING, 255));

        let (mid_rect, mid_alpha, done) = tr.step(50.0);
        assert!(!done);
        assert!(mid_rect.w < FLOATING.w && mid_rect.w > 160);
        assert!(mid_alpha < 255 && mid_alpha > 0);

        let (end_rect, end_alpha, done) = tr.step(200.0);
        assert!(done);
        assert_eq!(tr.elapsed_ms, 160.0);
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
        // Win 1.0 through XP: ZERO Aero Snap on edges or corners.
        for edition in [
            WindowsEdition::Win1,
            WindowsEdition::Win2,
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
        ] {
            assert_eq!(edition.snap_mode(), SnapCapability::None);
            assert!(!edition.supports_aero_snap());
            assert!(!edition.supports_quadrant_snap());
            assert_eq!(detect_snap_zone(0, 500, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(1919, 500, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(960, 0, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(0, 0, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(1919, 1039, WORK_AREA, edition), None);
        }

        // Vista, Win7, Win8: Left, Right, Top edges ONLY (NEVER 4-corner quarter snap).
        for edition in [
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
        ] {
            assert_eq!(edition.snap_mode(), SnapCapability::EdgeHalfAndMaximize);
            assert!(edition.supports_aero_snap());
            assert!(!edition.supports_quadrant_snap());
            assert_eq!(detect_snap_zone(0, 500, WORK_AREA, edition), Some(SnapZone::LeftHalf));
            assert_eq!(detect_snap_zone(1, 500, WORK_AREA, edition), Some(SnapZone::LeftHalf));
            assert_eq!(detect_snap_zone(1918, 500, WORK_AREA, edition), Some(SnapZone::RightHalf));
            assert_eq!(detect_snap_zone(1919, 500, WORK_AREA, edition), Some(SnapZone::RightHalf));
            assert_eq!(detect_snap_zone(960, 0, WORK_AREA, edition), Some(SnapZone::Maximized));
            assert_eq!(detect_snap_zone(960, 1, WORK_AREA, edition), Some(SnapZone::Maximized));
            // Interior corner hitbox (inside 24x24 but off 1 px edge) must NOT trigger quarter snap.
            assert_eq!(detect_snap_zone(15, 15, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(1900, 15, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(15, 1025, WORK_AREA, edition), None);
            assert_eq!(detect_snap_zone(1900, 1025, WORK_AREA, edition), None);
            // Exact corner pixels fall back to edge snap, never a quarter zone.
            assert_eq!(detect_snap_zone(0, 0, WORK_AREA, edition), Some(SnapZone::LeftHalf));
            assert_eq!(detect_snap_zone(1919, 0, WORK_AREA, edition), Some(SnapZone::RightHalf));
            assert_eq!(detect_snap_zone(0, 1039, WORK_AREA, edition), Some(SnapZone::LeftHalf));
            assert_eq!(detect_snap_zone(1919, 1039, WORK_AREA, edition), Some(SnapZone::RightHalf));
        }

        // Win8.1, Win10, and Win11: full 24x24 4-corner quadrant hitboxes + Left/Right/Top edges.
        for edition in [
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ] {
            assert!(edition.supports_aero_snap());
            assert!(edition.supports_quadrant_snap());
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
        for ed in [WindowsEdition::WinVista, WindowsEdition::Win7] {
            let glass = snap_preview_rect(SnapZone::LeftHalf, WORK_AREA, ed);
            assert_eq!(glass.style, SnapPreviewStyle::AeroGlass);
            assert_eq!(glass.target_rect, Rect::new(0, 0, 960, 1040));
            assert_eq!(glass.visual_rect, glass.target_rect);
            assert!(glass.inner_highlight.is_some());
            assert!(snap_preview_for_edition(SnapZone::TopLeftQuarter, WORK_AREA, ed).is_none());
        }

        let w8 = snap_preview_rect(SnapZone::LeftHalf, WORK_AREA, WindowsEdition::Win8);
        assert_eq!(w8.style, SnapPreviewStyle::MetroFlatOutline);
        assert_eq!(w8.corner_radius, 0);
        assert_eq!(w8.inset_px, 0);
        assert_eq!(w8.blur_radius, 0);

        for ed in [WindowsEdition::Win81, WindowsEdition::Win10] {
            let fluent = snap_preview_rect(SnapZone::RightHalf, WORK_AREA, ed);
            assert_eq!(fluent.style, SnapPreviewStyle::FluentFrosted);
            assert_eq!(fluent.border_width, 1);
            assert_eq!(fluent.corner_radius, 0);
            assert_eq!(fluent.inset_px, 0);
            assert!(snap_preview_for_edition(SnapZone::BottomRightQuarter, WORK_AREA, ed).is_some());
        }

        let w11 = snap_preview_rect(SnapZone::TopRightQuarter, WORK_AREA, WindowsEdition::Win11);
        assert_eq!(w11.style, SnapPreviewStyle::MicaCard);
        assert_eq!(w11.target_rect, Rect::new(960, 0, 960, 520));
        assert_eq!(w11.visual_rect, Rect::new(966, 6, 948, 508));
        assert_eq!(w11.corner_radius, 8);
        assert_eq!(w11.inset_px, 6);

        // Pre-Vista editions never produce a snap preview overlay.
        for ed in [
            WindowsEdition::Win1,
            WindowsEdition::Win2,
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
        ] {
            assert!(snap_preview_for_edition(SnapZone::LeftHalf, WORK_AREA, ed).is_none());
        }
    }

    #[test]
    fn win1_win2_win31_have_zero_ms_instant_animation_and_no_snap() {
        for ed in [WindowsEdition::Win1, WindowsEdition::Win2, WindowsEdition::Win31] {
            assert_eq!(ed.anim_mode(), WindowAnimMode::None);
            assert_eq!(ed.anim_mode().duration_ms(), 0);
            assert!(ed.anim_mode().is_instant());
            assert!(!ed.anim_mode().uses_dwm_compositor());
            assert!(!ed.anim_mode().is_wireframe());
            assert_eq!(ed.snap_mode(), SnapCapability::None);
            assert!(!ed.supports_aero_snap());
            assert!(!ed.supports_quadrant_snap());
            assert!(!ed.supports_snap_layouts());

            for kind in [
                TransitionKind::Minimize,
                TransitionKind::Maximize,
                TransitionKind::Restore,
                TransitionKind::Unminimize,
            ] {
                let tr = WindowTransition::for_edition(kind, FLOATING, WORK_AREA, ed);
                assert_eq!(tr.duration_ms, 0.0);
                assert!(tr.is_complete());
                assert_eq!(tr.sample().0, WORK_AREA);
            }

            let mut snap = WindowSnapState::new();
            for arrow in [
                SnapArrowKey::Left,
                SnapArrowKey::Right,
                SnapArrowKey::Up,
                SnapArrowKey::Down,
            ] {
                assert_eq!(
                    handle_win_arrow_key(&mut snap, arrow, FLOATING, WORK_AREA, ed),
                    WinArrowOutcome::NoOp
                );
            }
        }
    }

    #[test]
    fn classic_95_through_xp_use_wireframe_and_never_snap() {
        let classic_editions = [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
        ];

        for ed in classic_editions {
            assert_eq!(ed.anim_mode(), WindowAnimMode::DrawAnimatedRectsWireframe);
            assert_eq!(ed.anim_mode().duration_ms(), 150);
            assert!(ed.anim_mode().is_wireframe());
            assert!(!ed.anim_mode().uses_dwm_compositor());
            assert_eq!(ed.snap_mode(), SnapCapability::None);
            assert!(!ed.supports_aero_snap());
            assert!(!ed.supports_quadrant_snap());
            assert!(!ed.supports_snap_layouts());

            // Wireframe minimize stays opaque 255 and interpolates linearly (no DWM translucent fade).
            let mut tr = WindowTransition::for_edition(
                TransitionKind::Minimize,
                Rect::new(100, 100, 400, 300),
                Rect::new(0, 1000, 100, 24),
                ed,
            );
            assert_eq!(tr.duration_ms, 150.0);
            let (mid_rect, mid_alpha, done) = tr.step(75.0);
            assert!(!done);
            assert_eq!(mid_alpha, 255);
            assert_eq!(mid_rect, Rect::new(50, 550, 250, 162));

            let (end_rect, end_alpha, done) = tr.step(75.0);
            assert!(done);
            assert_eq!(end_alpha, 255);
            assert_eq!(end_rect, Rect::new(0, 1000, 100, 24));

            // Never activates Aero Snap on any edge, corner, or Win+Arrow key.
            for (cx, cy) in [
                (0, 0),
                (15, 15),
                (0, 500),
                (1919, 500),
                (960, 0),
                (1919, 0),
                (0, 1039),
                (1919, 1039),
            ] {
                assert_eq!(detect_snap_zone(cx, cy, WORK_AREA, ed), None);
            }
            let mut snap = WindowSnapState::new();
            for arrow in [
                SnapArrowKey::Left,
                SnapArrowKey::Right,
                SnapArrowKey::Up,
                SnapArrowKey::Down,
            ] {
                assert_eq!(
                    handle_win_arrow_key(&mut snap, arrow, FLOATING, WORK_AREA, ed),
                    WinArrowOutcome::NoOp
                );
            }
        }
    }

    #[test]
    fn vista_win7_win8_edge_snap_only_and_win81_quarter_snap() {
        for ed in [
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
        ] {
            assert_eq!(ed.snap_mode(), SnapCapability::EdgeHalfAndMaximize);
            assert!(!ed.supports_quadrant_snap());
            assert!(!ed.supports_snap_layouts());

            // Win+Left -> LeftHalf, then Win+Up MUST maximize (never TopLeftQuarter).
            let mut snap = WindowSnapState::new();
            let left = handle_win_arrow_key(&mut snap, SnapArrowKey::Left, FLOATING, WORK_AREA, ed);
            assert_eq!(
                left,
                WinArrowOutcome::Transition {
                    new_state: SnapState::LeftHalf,
                    target_rect: Rect::new(0, 0, 960, 1040),
                    kind: TransitionKind::Snap,
                }
            );
            let up = handle_win_arrow_key(
                &mut snap,
                SnapArrowKey::Up,
                Rect::new(0, 0, 960, 1040),
                WORK_AREA,
                ed,
            );
            assert_eq!(
                up,
                WinArrowOutcome::Transition {
                    new_state: SnapState::Maximized,
                    target_rect: WORK_AREA,
                    kind: TransitionKind::Maximize,
                }
            );

            // Win+Right -> RightHalf, then Win+Down MUST restore (never BottomRightQuarter).
            let mut snap2 = WindowSnapState::new();
            let _ = handle_win_arrow_key(&mut snap2, SnapArrowKey::Right, FLOATING, WORK_AREA, ed);
            let down = handle_win_arrow_key(
                &mut snap2,
                SnapArrowKey::Down,
                Rect::new(960, 0, 960, 1040),
                WORK_AREA,
                ed,
            );
            assert_eq!(
                down,
                WinArrowOutcome::Transition {
                    new_state: SnapState::Restored,
                    target_rect: FLOATING,
                    kind: TransitionKind::Restore,
                }
            );
        }

        // Win 8.1 supports 4-corner quarter snap via Win+Arrow.
        let mut w81 = WindowSnapState::new();
        let _ = handle_win_arrow_key(&mut w81, SnapArrowKey::Left, FLOATING, WORK_AREA, WindowsEdition::Win81);
        let w81_up = handle_win_arrow_key(
            &mut w81,
            SnapArrowKey::Up,
            Rect::new(0, 0, 960, 1040),
            WORK_AREA,
            WindowsEdition::Win81,
        );
        assert_eq!(
            w81_up,
            WinArrowOutcome::Transition {
                new_state: SnapState::TopLeftQuarter,
                target_rect: Rect::new(0, 0, 960, 520),
                kind: TransitionKind::Snap,
            }
        );

        // Verify Win 8 / 8.1 Metro animation mode has 160 ms flat zoom and 0 px corners.
        for ed in [WindowsEdition::Win8, WindowsEdition::Win81] {
            assert_eq!(ed.anim_mode(), WindowAnimMode::DwmMetroFlatZoom);
            assert_eq!(ed.anim_mode().duration_ms(), 160);
            assert_eq!(ed.anim_mode().corner_radius_px(), 0);
        }
    }

    #[test]
    fn win10_and_win11_capabilities_and_win11_decelerate_curve() {
        assert_eq!(WindowsEdition::Win10.anim_mode(), WindowAnimMode::DwmFluentZoom);
        assert_eq!(WindowsEdition::Win10.anim_mode().duration_ms(), 150);
        assert_eq!(
            WindowsEdition::Win10.snap_mode(),
            SnapCapability::EdgeAndQuarterCorners
        );
        assert!(!WindowsEdition::Win10.supports_snap_layouts());

        assert_eq!(WindowsEdition::Win11.anim_mode(), WindowAnimMode::DwmWin11Spring);
        assert_eq!(WindowsEdition::Win11.anim_mode().duration_ms(), 160);
        assert_eq!(WindowsEdition::Win11.anim_mode().corner_radius_px(), 8);
        assert_eq!(
            WindowsEdition::Win11.snap_mode(),
            SnapCapability::EdgeQuarterAndSnapLayouts
        );
        assert!(WindowsEdition::Win11.supports_snap_layouts());

        // WinUI 3 decelerate curve must be strictly monotonic on [0, 1] with zero overshoot.
        assert_eq!(dwm_win11_decelerate(-1.0), 0.0);
        assert_eq!(dwm_win11_decelerate(0.0), 0.0);
        assert_eq!(dwm_win11_decelerate(1.0), 1.0);
        assert_eq!(dwm_win11_decelerate(2.0), 1.0);
        assert_eq!(dwm_win11_decelerate(f32::NAN), 0.0);

        let mut prev = 0.0_f32;
        for i in 0..=500 {
            let t = i as f32 / 500.0;
            let y = dwm_win11_decelerate(t);
            assert!((0.0..=1.0).contains(&y));
            assert!(y >= prev);
            prev = y;
        }
        assert!(dwm_win11_decelerate(0.5) > 0.8);
    }

    #[test]
    fn render_draw_animated_rects_draws_hollow_1px_xor_titlebar_band() {
        let width = 120u32;
        let height = 100u32;
        let bg = [0x00u8, 0x80, 0x80, 0xFF]; // Classic Win95/98 teal desktop.
        let mut fb = vec![0u8; (width * height * 4) as usize];
        for px in fb.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }
        let original = fb.clone();

        let from = Rect::new(10, 10, 80, 60);
        let to = Rect::new(30, 50, 40, 20);
        let band = render_draw_animated_rects_rgba32(&mut fb, width, height, from, to, 0.5, 18);
        // Linear midpoint: x=20, y=30, w=60, h=40; titlebar band clamps h to 18.
        assert_eq!(band, Rect::new(20, 30, 60, 18));

        let pixel_at = |buf: &[u8], x: i32, y: i32| -> [u8; 4] {
            let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
            [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
        };
        let inverted = [0xFF, 0x7F, 0x7F, 0xFF];

        // All four corners and perimeter pixels are XOR-inverted exactly once.
        assert_eq!(pixel_at(&fb, 20, 30), inverted);
        assert_eq!(pixel_at(&fb, 79, 30), inverted);
        assert_eq!(pixel_at(&fb, 20, 47), inverted);
        assert_eq!(pixel_at(&fb, 79, 47), inverted);
        assert_eq!(pixel_at(&fb, 50, 30), inverted);
        assert_eq!(pixel_at(&fb, 20, 38), inverted);

        // Interior pixels and exterior pixels remain completely untouched (no translucent fill).
        assert_eq!(pixel_at(&fb, 21, 31), bg);
        assert_eq!(pixel_at(&fb, 50, 38), bg);
        assert_eq!(pixel_at(&fb, 19, 30), bg);
        assert_eq!(pixel_at(&fb, 80, 47), bg);

        // Calling a second time with identical parameters restores the framebuffer bit-for-bit.
        let band2 = render_draw_animated_rects_rgba32(&mut fb, width, height, from, to, 0.5, 18);
        assert_eq!(band2, band);
        assert_eq!(fb, original);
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

    #[test]
    fn all_seven_snap_zones_respect_taskbar_work_areas_and_tear_off_restores_dimensions() {
        let work_areas = [
            Rect::new(0, 0, 1920, 1040),   // bottom taskbar (40 px)
            Rect::new(0, 40, 1920, 1040),  // top taskbar (40 px)
            Rect::new(64, 0, 1856, 1080),  // left taskbar (64 px)
            Rect::new(0, 0, 1856, 1080),   // right taskbar (64 px)
            Rect::new(0, 0, 1365, 727),    // odd dimensions
        ];
        let all_zones = [
            SnapZone::LeftHalf,
            SnapZone::RightHalf,
            SnapZone::Maximized,
            SnapZone::TopLeftQuarter,
            SnapZone::TopRightQuarter,
            SnapZone::BottomLeftQuarter,
            SnapZone::BottomRightQuarter,
        ];

        for wa in work_areas {
            for zone in all_zones {
                let r = snap_target_rect(zone, wa);
                assert!(r.x >= wa.x, "zone {:?} leaked left of work_area {:?}", zone, wa);
                assert!(r.y >= wa.y, "zone {:?} leaked above work_area {:?}", zone, wa);
                assert!(r.right() <= wa.right(), "zone {:?} leaked right of work_area {:?}", zone, wa);
                assert!(r.bottom() <= wa.bottom(), "zone {:?} leaked below work_area {:?}", zone, wa);
                assert!(r.w > 0 && r.h > 0);
            }
            // Four quarters tile work_area exactly with zero gap and zero overlap.
            let tl = snap_target_rect(SnapZone::TopLeftQuarter, wa);
            let tr = snap_target_rect(SnapZone::TopRightQuarter, wa);
            let bl = snap_target_rect(SnapZone::BottomLeftQuarter, wa);
            let br = snap_target_rect(SnapZone::BottomRightQuarter, wa);
            assert_eq!(tl.w + tr.w, wa.w);
            assert_eq!(bl.w + br.w, wa.w);
            assert_eq!(tl.h + bl.h, wa.h);
            assert_eq!(tr.h + br.h, wa.h);
            assert_eq!(tr.x, tl.right());
            assert_eq!(bl.y, tl.bottom());
            assert_eq!(br.x, bl.right());
            assert_eq!(br.y, tr.bottom());

            // Tear-off from a quarter-snapped window restores exact pre-snap width and height.
            let mut st = WindowSnapState::new();
            let snapped = st.apply_snap(SnapZone::TopLeftQuarter, FLOATING, wa);
            let torn = st.tear_off(snapped.x + 120, snapped.y + 12, snapped, TITLEBAR_H, wa);
            assert_eq!(st.state, SnapState::Restored);
            assert_eq!(torn.w, FLOATING.w);
            assert_eq!(torn.h, FLOATING.h);
            assert!(torn.y >= wa.y && torn.y <= wa.bottom() - TITLEBAR_H);
        }
    }

    #[test]
    fn all_15_editions_animation_gating_and_final_rect_clamping() {
        for ed in WindowsEdition::ALL {
            let mode = ed.anim_mode();
            let uses_dwm = mode.uses_dwm_compositor();
            match ed {
                WindowsEdition::Win1
                | WindowsEdition::Win2
                | WindowsEdition::Win31
                | WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp => {
                    assert!(!uses_dwm, "{:?} must NOT use DWM zoom/fade animations", ed);
                    assert!(!ed.supports_aero_snap(), "{:?} must NOT support Aero Snap", ed);
                }
                WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 => {
                    assert!(uses_dwm);
                    assert!((150..=200).contains(&mode.duration_ms()));
                    assert!(ed.supports_aero_snap());
                    assert!(!ed.supports_quadrant_snap());
                }
                WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11 => {
                    assert!(uses_dwm);
                    assert!((150..=200).contains(&mode.duration_ms()));
                    assert!(ed.supports_aero_snap());
                    assert!(ed.supports_quadrant_snap());
                }
            }

            // Every edition's transition clamps cleanly to exact final target rect.
            let mut tr = WindowTransition::for_edition(TransitionKind::Maximize, FLOATING, WORK_AREA, ed);
            let (final_rect, _, done) = tr.step(500.0);
            assert!(done);
            assert_eq!(final_rect, WORK_AREA);
        }
    }
}
