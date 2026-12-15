//! 1:1 Pixel-Exact Windows Desktop Window Manager (`dwm.exe` / `uDWM.dll` / `dwmcore.dll`).
//!
//! Submodules:
//! - [`aero_blur`]: Fast O(1)-per-pixel 3-pass sliding-window separable box blur
//!   approximating Gaussian `sigma = 5.0` over dirty rectangles, Windows 7 `uDWM`
//!   colorization + afterglow + 125-degree diagonal glass reflection streaks,
//!   Windows 10 Acrylic luminosity + procedural grain, and Windows 11 Mica
//!   wallpaper-sampled tinting.
//! - [`udwm_frame`]: 1:1 pixel-exact `uDWM` window frame renderers for Windows 7
//!   Aero Glass, Windows 10 Acrylic, Windows 11 Mica, and Classic Win32, with
//!   bit-exact dirty-rect partial recomposition.
//!
//! Zero external crate dependencies; compiles cleanly on both native targets
//! and `wasm32-unknown-unknown`.

pub mod aero_blur;
pub mod udwm_frame;
pub mod win7_udwm_exact;

pub use aero_blur::{
    BlurScratch, ColorizationParams, Rect, Rgba8, Surface, acrylic_noise_grain,
    apply_win7_aero_glass_pixel, apply_win10_acrylic_pixel, apply_win11_mica_pixel,
    box_blur_3pass_dirty, box_radii_for_sigma, win7_glass_reflection_streak,
};
pub use udwm_frame::{
    ButtonState, CaptionButtonAction, CaptionButtonController, CaptionButtonId,
    CaptionButtonStates, DwmStyle, FrameMetrics, Win31FrameMetrics, WindowFrameSpec,
    render_acrylic_frame, render_aero_frame, render_classic_frame, render_mica_frame,
    render_win31_frame, render_window_frame,
};
pub use win7_udwm_exact::{
    CGlassColorizationParameters, EffectiveGlassBalances, GaussianBlurScratch,
    WIN7_BTN_CLOSE_W, WIN7_BTN_H_MAXIMIZED, WIN7_BTN_H_NORMAL, WIN7_BTN_MAX_W, WIN7_BTN_MIN_W,
    WIN7_CAPTION_INNER_H, WIN7_CAPTION_TOTAL_H, WIN7_DTT_GLOWSIZE, WIN7_GAUSSIAN_RADIUS,
    WIN7_GAUSSIAN_SIGMA, WIN7_OUTER_FRAME_PX, WIN7_SHADOW_RADIUS_ACTIVE,
    WIN7_SHADOW_RADIUS_INACTIVE, WIN7_SHOW_DESKTOP_W, WIN7_START_ORB_H, WIN7_START_ORB_SPRITE_H,
    WIN7_START_ORB_W, WIN7_TASKBAR_BTN_H, WIN7_TASKBAR_BTN_W, WIN7_TASKBAR_HEIGHT,
    WIN7_TOP_CORNER_RADIUS, Win7AeroSpriteAtlas, Win7FrameMetrics, Win7HitTest, Win7TaskbarButton,
    Win7TaskbarMetrics, Win7TaskbarSpec, Win7WindowSpec, compute_win7_taskbar_metrics,
    gaussian_blur_2pass_dirty, render_win7_drop_shadow, render_win7_taskbar,
    render_win7_taskbar_with_sprites, render_win7_udwm_window,
    render_win7_udwm_window_with_sprites, shade_win7_glass_pixel, win7_gaussian_kernel_f32,
    win7_screen_space_reflection_streak,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn box_radii_for_sigma_5_matches_gaussian_variance() {
        let radii = box_radii_for_sigma(5.0);
        assert_eq!(radii, [4, 4, 5]);
        // Combined variance of 3 box filters of widths w_i is sum((w_i^2 - 1) / 12).
        let variance: f32 = radii
            .iter()
            .map(|&r| {
                let w = (r * 2 + 1) as f32;
                (w * w - 1.0) / 12.0
            })
            .sum();
        let approx_sigma = variance.sqrt();
        assert!(
            (approx_sigma - 5.0).abs() < 0.20,
            "expected approx sigma near 5.0, got {approx_sigma}"
        );
    }

    #[test]
    fn dirty_rect_blur_is_bit_exact_against_full_surface_blur() {
        let src = Surface::win7_harmony_wallpaper(192, 128);
        let mut full = Surface::new(192, 128, Rgba8::default());
        let mut tiled = Surface::new(192, 128, Rgba8::default());
        let mut scratch = BlurScratch::new();

        box_blur_3pass_dirty(&src, &mut full, src.bounds(), 5.0, &mut scratch);

        // Render in 4 disjoint quadrant dirty rects.
        let tiles = [
            Rect::new(0, 0, 96, 64),
            Rect::new(96, 0, 96, 64),
            Rect::new(0, 64, 96, 64),
            Rect::new(96, 64, 96, 64),
        ];
        for tile in tiles {
            box_blur_3pass_dirty(&src, &mut tiled, tile, 5.0, &mut scratch);
        }

        assert_eq!(
            full.pixels, tiled.pixels,
            "tiled dirty-rect 3-pass blur must be bit-identical to full-surface blur"
        );
    }

    #[test]
    fn aero_frame_dirty_rect_recomposition_is_bit_exact() {
        let bg = Surface::win7_harmony_wallpaper(320, 220);
        let mut full_out = bg.clone();
        let mut tiled_out = bg.clone();
        let mut scratch = BlurScratch::new();

        let mut spec = WindowFrameSpec::win7_default(Rect::new(24, 18, 260, 170), true);
        spec.buttons.minimize = ButtonState::Hover;
        spec.buttons.close = ButtonState::Hover;

        render_aero_frame(&bg, &mut full_out, &spec, None, &mut scratch);

        let dirty_strips = [
            Rect::new(0, 0, 160, 110),
            Rect::new(160, 0, 160, 110),
            Rect::new(0, 110, 160, 110),
            Rect::new(160, 110, 160, 110),
        ];
        for dirty in dirty_strips {
            render_aero_frame(&bg, &mut tiled_out, &spec, Some(dirty), &mut scratch);
        }

        assert_eq!(
            full_out.pixels, tiled_out.pixels,
            "dirty-rect Aero frame recomposition must be bit-identical to full render"
        );
    }

    #[test]
    fn win7_aero_colorization_afterglow_and_125deg_reflection_math() {
        let params = ColorizationParams::win7_sky_active();
        let dark_bg = Rgba8::new(20, 20, 20, 255);
        let bright_bg = Rgba8::new(220, 220, 220, 255);

        let dark_glass = apply_win7_aero_glass_pixel(dark_bg, &params, 10, 10, 300);
        let bright_glass = apply_win7_aero_glass_pixel(bright_bg, &params, 10, 10, 300);
        assert!(
            bright_glass.b > dark_glass.b && bright_glass.g > dark_glass.g,
            "brighter backdrop must increase afterglow + blurred glass output"
        );

        // Along a 125-degree line (dx = -0.573576 * t, dy = 0.819152 * t),
        // u = x * 0.819152 + y * 0.573576 stays constant, so streak phase is invariant
        // modulo the gentle vertical fade.
        let s0 = win7_glass_reflection_streak(95, 10, 400);
        let s1 = win7_glass_reflection_streak(95 - 11, 10 + 16, 400);
        assert!(
            s0 > 0.05 && (s0 - s1).abs() < 0.08,
            "125deg streak should remain coherent along the diagonal: s0={s0}, s1={s1}"
        );

        // Across the perpendicular axis, streak intensity must vary (bands present).
        let mut min_s = 1.0_f32;
        let mut max_s = 0.0_f32;
        for x in 0..260 {
            let v = win7_glass_reflection_streak(x, 12, 300);
            min_s = min_s.min(v);
            max_s = max_s.max(v);
        }
        assert!(
            max_s - min_s > 0.35,
            "glass reflection bands must have clear contrast: min={min_s}, max={max_s}"
        );
    }

    #[test]
    fn win7_aero_frame_geometry_borders_halo_and_caption_pill() {
        let bg = Surface::new(360, 240, Rgba8::new(32, 80, 140, 255));
        let mut out = bg.clone();
        let mut scratch = BlurScratch::new();

        let bounds = Rect::new(20, 20, 300, 180);
        let mut spec = WindowFrameSpec::win7_default(bounds, true);
        spec.buttons.minimize = ButtonState::Hover;
        spec.buttons.close = ButtonState::Hover;

        let m = render_aero_frame(&bg, &mut out, &spec, None, &mut scratch);

        // Exact Win 7 Aero metrics.
        assert_eq!(m.corner_radius_top, 7);
        assert_eq!(m.min_btn.w, 29);
        assert_eq!(m.max_btn.w, 27);
        assert_eq!(m.close_btn.w, 49);
        assert_eq!(m.min_btn.h, 20);
        assert_eq!(m.max_btn.h, 20);
        assert_eq!(m.close_btn.h, 20);
        assert_eq!(m.caption_pill.w, 29 + 27 + 49);
        assert_eq!(m.min_btn.right(), m.max_btn.x);
        assert_eq!(m.max_btn.right(), m.close_btn.x);

        // Top-left pixel (20, 20) is outside the 7px rounded corner, so desktop bg is untouched.
        assert_eq!(out.get_pixel(bounds.x, bounds.y), bg.get_pixel(bounds.x, bounds.y));

        // 3-layer border check along top center:
        // y = bounds.y is darkened by outer hairline rgba(0,0,0,0.55),
        // y = bounds.y + 1 is brightened by middle specular rim rgba(255,255,255,0.65).
        let mid_x = bounds.x + 150;
        let outer_px = out.get_pixel(mid_x, bounds.y);
        let middle_px = out.get_pixel(mid_x, bounds.y + 1);
        assert!(
            middle_px.r > outer_px.r && middle_px.g > outer_px.g && middle_px.b > outer_px.b,
            "middle specular border ({middle_px:?}) must be brighter than outer dark hairline ({outer_px:?})"
        );

        // Inner client inset border at (client_rect.x - 1, client_rect.y + 20) is darkened.
        let inset_px = out.get_pixel(m.client_rect.x - 1, m.client_rect.y + 20);
        let adj_glass = out.get_pixel(m.client_rect.x - 3, m.client_rect.y + 20);
        assert!(
            inset_px.b < adj_glass.b,
            "inner client inset ({inset_px:?}) must darken adjacent glass ({adj_glass:?})"
        );

        // White caption text halo brightens title text zone compared to non-halo left glass.
        let halo_px = out.get_pixel(bounds.x + 60, bounds.y + 15);
        let non_halo_px = out.get_pixel(bounds.x + 12, bounds.y + 15);
        assert!(
            halo_px.r > non_halo_px.r + 30 && halo_px.g > non_halo_px.g + 30,
            "caption halo ({halo_px:?}) must brighten title area over plain glass ({non_halo_px:?})"
        );

        // Hover bloom: Minimize button has strong cyan bloom (high B & G),
        // Close button has strong crimson glow (high R > B).
        let min_px = out.get_pixel(m.min_btn.x + 6, m.min_btn.y + 14);
        let close_px = out.get_pixel(m.close_btn.x + 10, m.close_btn.y + 14);
        assert!(
            min_px.b > min_px.r && min_px.g > min_px.r,
            "hovered Minimize button must exhibit cyan bloom: {min_px:?}"
        );
        assert!(
            close_px.r > close_px.b + 80,
            "hovered Close button must exhibit crimson glow: {close_px:?}"
        );
    }

    #[test]
    fn win11_mica_frame_corners_rim_and_close_hover() {
        let wp = Surface::win7_harmony_wallpaper(360, 240);
        let mut out = wp.clone();
        let mut scratch = BlurScratch::new();

        let bounds = Rect::new(20, 20, 300, 180);
        let mut spec = WindowFrameSpec::win11_mica(bounds, true, false);
        spec.buttons.close = ButtonState::Hover;

        let m = render_mica_frame(&wp, &mut out, &spec, None, &mut scratch);

        assert_eq!(m.corner_radius_top, 8);
        assert_eq!(m.corner_radius_bottom, 8);
        assert_eq!(m.min_btn.w, 46);
        assert_eq!(m.min_btn.h, 31);
        assert_eq!(m.max_btn.w, 46);
        assert_eq!(m.close_btn.w, 46);
        assert_eq!(m.close_btn.h, 31);
        assert_eq!(m.close_btn.bottom(), m.client_rect.y);

        // Maximized Win 11 frame drops 1px border so caption buttons span the full 32px height.
        let m_max = FrameMetrics::for_style(DwmStyle::Mica11, bounds, true);
        assert_eq!(m_max.close_btn.h, 32);

        // Outside 8px rounded top-left corner stays untouched wallpaper.
        assert_eq!(out.get_pixel(bounds.x, bounds.y), wp.get_pixel(bounds.x, bounds.y));

        // Hovered Close button interior (away from X glyph) must be exact #e81123.
        let close_bg = out.get_pixel(m.close_btn.x + 6, m.close_btn.y + 16);
        assert_eq!(
            close_bg,
            Rgba8::new(0xe8, 0x11, 0x23, 255),
            "Win 11 Close hover must be exact #e81123"
        );
    }

    #[test]
    fn win10_acrylic_noise_grain_and_luminosity() {
        let bg = Surface::new(240, 160, Rgba8::new(18, 42, 96, 255));
        let mut out = bg.clone();
        let mut scratch = BlurScratch::new();

        let spec = WindowFrameSpec::win10_acrylic(Rect::new(10, 10, 200, 120), true, true);
        let m = render_acrylic_frame(&bg, &mut out, &spec, None, &mut scratch);
        assert_eq!(m.close_btn.w, 46);
        assert_eq!(m.close_btn.h, 31);
        assert_eq!(m.close_btn.bottom(), m.client_rect.y);

        // Procedural noise grain must produce subtle non-zero pixel-to-pixel variation.
        let mut distinct = 0u32;
        let first = out.get_pixel(20, 20);
        for x in 21..60 {
            if out.get_pixel(x, 20) != first {
                distinct += 1;
            }
        }
        assert!(distinct > 10, "Acrylic noise grain must vary across pixels");
    }

    #[test]
    fn dirty_rect_blur_1080p_performance_smoke() {
        // Validate O(1)-per-pixel 3-pass sliding-window blur on a 1080p surface dirty rect
        // (e.g. a 360x40 titlebar dirty rect during drag/hover).
        let src = Surface::new(1920, 1080, Rgba8::new(40, 110, 190, 255));
        let mut dst = Surface::new(1920, 1080, Rgba8::default());
        let mut scratch = BlurScratch::new();
        let dirty = Rect::new(200, 120, 360, 40);

        // Warm up scratch buffers.
        box_blur_3pass_dirty(&src, &mut dst, dirty, 5.0, &mut scratch);

        let rounds = 10u32;
        let t0 = Instant::now();
        for _ in 0..rounds {
            box_blur_3pass_dirty(&src, &mut dst, dirty, 5.0, &mut scratch);
        }
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0 / rounds as f64;
        // Even in unoptimized debug builds, a 360x40 dirty rect completes well under 25ms
        // (and <0.3ms in release builds, >3000 FPS).
        assert!(
            elapsed_ms < 25.0,
            "dirty-rect 3-pass blur took {elapsed_ms:.3} ms per frame"
        );
    }

    #[test]
    fn classic_win31_and_modern_exact_borders_icons_and_buttons() {
        let bounds = Rect::new(20, 20, 300, 180);

        // Win 3.1: 3px border, 18px caption, 18x18 system menu & min/max triangle buttons.
        let mut out31 = Surface::new(360, 240, Rgba8::new(0, 128, 128, 255));
        let spec31 = WindowFrameSpec::win7_default(bounds, true);
        let m31 = render_win31_frame(&mut out31, &spec31, None);
        assert_eq!(m31.border, 3);
        assert_eq!(m31.caption_height, 18);
        assert_eq!(m31.sysmenu_btn.w, 18);
        assert_eq!(m31.sysmenu_btn.h, 18);
        assert_eq!(m31.min_btn.w, 18);
        assert_eq!(m31.max_btn.w, 18);

        // Win 95/98/ME/NT4/2000 Classic: SM_CXSIZEFRAME=4, SM_CYCAPTION=19, 16x14 buttons,
        // 2px gap before Close, 0px between Min and Max, icon at (border+2, border+1).
        let mut out_cls = Surface::new(360, 240, Rgba8::new(0, 128, 128, 255));
        let m_cls = render_classic_frame(&mut out_cls, &spec31, None);
        assert_eq!(m_cls.border_left, 4);
        assert_eq!(m_cls.titlebar_height, 19);
        assert_eq!(m_cls.min_btn.w, 16);
        assert_eq!(m_cls.min_btn.h, 14);
        assert_eq!(m_cls.max_btn.w, 16);
        assert_eq!(m_cls.close_btn.w, 16);
        assert_eq!(m_cls.min_btn.right(), m_cls.max_btn.x);
        assert_eq!(m_cls.close_btn.x - m_cls.max_btn.right(), 2);
        assert_eq!(
            FrameMetrics::icon_rect(DwmStyle::Classic, bounds, false),
            Rect::new(bounds.x + 6, bounds.y + 5, 16, 16)
        );
        // Outer bottom-right bevel pixel is black (#000000); Close button has black Marlett glyph.
        assert_eq!(
            out_cls.get_pixel(bounds.right() - 1, bounds.bottom() - 1),
            Rgba8::new(0, 0, 0, 255)
        );
        let close_cx = m_cls.close_btn.x + m_cls.close_btn.w / 2;
        let close_cy = m_cls.close_btn.y + m_cls.close_btn.h / 2;
        assert_eq!(out_cls.get_pixel(close_cx, close_cy), Rgba8::new(0, 0, 0, 255));

        // Win 10 active border #1883D7, inactive #AAAAAA, 16x16 icon at (8, 8), 46x32 buttons.
        let bg = Surface::new(360, 240, Rgba8::new(40, 80, 120, 255));
        let mut out10 = bg.clone();
        let mut scratch = BlurScratch::new();
        let spec10_act = WindowFrameSpec::win10_acrylic(bounds, true, false);
        let m10 = render_acrylic_frame(&bg, &mut out10, &spec10_act, None, &mut scratch);
        assert_eq!(m10.border_left, 1);
        assert_eq!(m10.titlebar_height, 32);
        assert_eq!(m10.close_btn.w, 46);
        assert_eq!(m10.close_btn.h, 31);
        assert_eq!(m10.close_btn.bottom(), m10.client_rect.y);
        assert_eq!(
            FrameMetrics::icon_rect(DwmStyle::Acrylic10, bounds, false),
            Rect::new(bounds.x + 8, bounds.y + 8, 16, 16)
        );
        assert_eq!(out10.get_pixel(bounds.x, bounds.y), Rgba8::new(0x18, 0x83, 0xd7, 255));

        let mut out10_in = bg.clone();
        let spec10_in = WindowFrameSpec::win10_acrylic(bounds, false, false);
        render_acrylic_frame(&bg, &mut out10_in, &spec10_in, None, &mut scratch);
        assert_eq!(out10_in.get_pixel(bounds.x, bounds.y), Rgba8::new(0xaa, 0xaa, 0xaa, 255));
    }

    #[test]
    fn caption_buttons_mouseup_only_activation_and_drag_out_cancel_all_styles() {
        let bounds = Rect::new(20, 20, 320, 200);
        for style in [
            DwmStyle::Classic,
            DwmStyle::AeroGlass7,
            DwmStyle::Acrylic10,
            DwmStyle::Mica11,
        ] {
            let m = FrameMetrics::for_style(style, bounds, false);
            let min_pt = (m.min_btn.x + m.min_btn.w / 2, m.min_btn.y + m.min_btn.h / 2);
            let max_pt = (m.max_btn.x + m.max_btn.w / 2, m.max_btn.y + m.max_btn.h / 2);
            let close_pt = (
                m.close_btn.x + m.close_btn.w / 2,
                m.close_btn.y + m.close_btn.h / 2,
            );
            let outside_pt = (bounds.x + 12, bounds.y + 12);

            let hit = |pt: (i32, i32)| m.hit_test_caption_button(pt.0, pt.1, true, true);
            assert_eq!(hit(min_pt), Some(CaptionButtonId::Minimize));
            assert_eq!(hit(max_pt), Some(CaptionButtonId::Maximize));
            assert_eq!(hit(close_pt), Some(CaptionButtonId::Close));
            assert_eq!(hit(outside_pt), None);

            let mut ctrl = CaptionButtonController::new();

            // Hover Close -> Hover state, no capture.
            assert!(ctrl.on_mouse_move(hit(close_pt)));
            assert_eq!(ctrl.states.close, ButtonState::Hover);
            assert_eq!(ctrl.states.maximize, ButtonState::Normal);
            assert_eq!(ctrl.states.minimize, ButtonState::Normal);

            // Mousedown on Close -> Pressed state, NO action fired on mousedown.
            assert_eq!(ctrl.on_mouse_down(hit(close_pt)), None);
            assert_eq!(ctrl.states.close, ButtonState::Pressed);
            assert_eq!(ctrl.captured, Some(CaptionButtonId::Close));

            // Drag outside onto titlebar -> Pressed canceled, no sibling hovered.
            assert!(ctrl.on_mouse_move(hit(outside_pt)));
            assert_eq!(ctrl.states.close, ButtonState::Normal);
            assert_eq!(ctrl.states.maximize, ButtonState::Normal);

            // Drag onto Maximize while still holding Close -> Maximize does NOT hover.
            ctrl.on_mouse_move(hit(max_pt));
            assert_eq!(ctrl.states.close, ButtonState::Normal);
            assert_eq!(ctrl.states.maximize, ButtonState::Normal);

            // Release over Maximize (outside captured Close) -> NO action fired.
            assert_eq!(ctrl.on_mouse_up(hit(max_pt), false), None);
            assert_eq!(ctrl.captured, None);
            assert_eq!(ctrl.states.maximize, ButtonState::Hover);

            // Press Close, drag outside, drag back inside, release inside -> fires Close.
            assert_eq!(ctrl.on_mouse_down(hit(close_pt)), None);
            assert_eq!(ctrl.states.close, ButtonState::Pressed);
            ctrl.on_mouse_move(hit(outside_pt));
            assert_eq!(ctrl.states.close, ButtonState::Normal);
            ctrl.on_mouse_move(hit(close_pt));
            assert_eq!(ctrl.states.close, ButtonState::Pressed);
            assert_eq!(
                ctrl.on_mouse_up(hit(close_pt), false),
                Some(CaptionButtonAction::Close)
            );
            assert_eq!(ctrl.states.close, ButtonState::Hover);

            // Maximize vs Restore action based on maximized flag.
            assert_eq!(ctrl.on_mouse_down(hit(max_pt)), None);
            assert_eq!(
                ctrl.on_mouse_up(hit(max_pt), false),
                Some(CaptionButtonAction::Maximize)
            );
            assert_eq!(ctrl.on_mouse_down(hit(max_pt)), None);
            assert_eq!(
                ctrl.on_mouse_up(hit(max_pt), true),
                Some(CaptionButtonAction::Restore)
            );

            // Minimize mouseup activation.
            assert_eq!(ctrl.on_mouse_down(hit(min_pt)), None);
            assert_eq!(
                ctrl.on_mouse_up(hit(min_pt), false),
                Some(CaptionButtonAction::Minimize)
            );

            // Disabled button ignores hover, press, and release.
            ctrl.set_disabled(CaptionButtonId::Maximize, true);
            ctrl.on_mouse_move(hit(max_pt));
            assert_eq!(ctrl.states.maximize, ButtonState::Disabled);
            assert_eq!(ctrl.on_mouse_down(hit(max_pt)), None);
            assert_eq!(ctrl.states.maximize, ButtonState::Disabled);
            assert_eq!(ctrl.on_mouse_up(hit(max_pt), false), None);
            assert_eq!(ctrl.states.maximize, ButtonState::Disabled);
        }

        // Win 3.1 hit-testing and mouseup-only activation for min/max buttons.
        let m31 = Win31FrameMetrics::compute(bounds, false);
        let min31 = (m31.min_btn.x + 9, m31.min_btn.y + 9);
        let max31 = (m31.max_btn.x + 9, m31.max_btn.y + 9);
        assert_eq!(
            m31.hit_test_caption_button(min31.0, min31.1, true, true),
            Some(CaptionButtonId::Minimize)
        );
        assert_eq!(
            m31.hit_test_caption_button(max31.0, max31.1, true, true),
            Some(CaptionButtonId::Maximize)
        );
        let mut ctrl31 = CaptionButtonController::new();
        assert_eq!(
            ctrl31.on_mouse_down(m31.hit_test_caption_button(max31.0, max31.1, true, true)),
            None
        );
        assert_eq!(ctrl31.states.maximize, ButtonState::Pressed);
        ctrl31.on_mouse_move(None);
        assert_eq!(ctrl31.states.maximize, ButtonState::Normal);
        assert_eq!(ctrl31.on_mouse_up(None, false), None);
    }

    #[test]
    fn caption_glyphs_centered_zero_off_by_one_and_rgba32_state_diffs() {
        let bounds = Rect::new(20, 20, 320, 200);
        let bg = Surface::new(360, 240, Rgba8::new(36, 78, 128, 255));
        let mut scratch = BlurScratch::new();

        // Helper: find horizontal bounding box of pixels differing from a uniform background
        // inside a button interior (inset by `pad` pixels from edges).
        let glyph_x_bounds = |surf: &Surface, btn: Rect, pad: i32, predicate: &dyn Fn(Rgba8) -> bool| -> (i32, i32) {
            let mut min_x = i32::MAX;
            let mut max_x = i32::MIN;
            for y in (btn.y + pad)..(btn.bottom() - pad) {
                for x in (btn.x + pad)..(btn.right() - pad) {
                    if predicate(surf.get_pixel(x, y)) {
                        min_x = min_x.min(x);
                        max_x = max_x.max(x);
                    }
                }
            }
            (min_x, max_x)
        };

        // 1. Win10/11 Modern MDL2 glyphs on hovered Close (#E81123) and normal Min/Max/Restore.
        for (style, maximized) in [
            (DwmStyle::Acrylic10, false),
            (DwmStyle::Acrylic10, true),
            (DwmStyle::Mica11, false),
            (DwmStyle::Mica11, true),
        ] {
            let mut spec_norm = if style == DwmStyle::Mica11 {
                WindowFrameSpec::win11_mica(bounds, true, false)
            } else {
                WindowFrameSpec::win10_acrylic(bounds, true, false)
            };
            spec_norm.maximized = maximized;

            let mut spec_hover = spec_norm;
            spec_hover.buttons.close = ButtonState::Hover;
            spec_hover.buttons.minimize = ButtonState::Hover;

            let mut spec_press = spec_norm;
            spec_press.buttons.close = ButtonState::Pressed;

            let mut out_norm = bg.clone();
            let mut out_hover = bg.clone();
            let mut out_press = bg.clone();
            let m = render_window_frame(style, &bg, &mut out_norm, &spec_norm, None, &mut scratch);
            render_window_frame(style, &bg, &mut out_hover, &spec_hover, None, &mut scratch);
            render_window_frame(style, &bg, &mut out_press, &spec_press, None, &mut scratch);

            // Distinct RGBA32 buffers across Normal, Hover, Pressed.
            assert_ne!(out_norm.pixels, out_hover.pixels);
            assert_ne!(out_hover.pixels, out_press.pixels);
            assert_ne!(out_norm.pixels, out_press.pixels);

            // Exact #E81123 Close hover and #F1707A Close pressed interior pixels.
            assert_eq!(
                out_hover.get_pixel(m.close_btn.x + 6, m.close_btn.y + 15),
                Rgba8::new(0xe8, 0x11, 0x23, 255)
            );
            assert_eq!(
                out_press.get_pixel(m.close_btn.x + 6, m.close_btn.y + 15),
                Rgba8::new(0xf1, 0x70, 0x7a, 255)
            );

            // Close white X glyph centered horizontally inside 46px button (exact 0px skew).
            let (cx0, cx1) = glyph_x_bounds(&out_hover, m.close_btn, 2, &|px| {
                px.r > 240 && px.g > 240 && px.b > 240
            });
            let left_margin = cx0 - m.close_btn.x;
            let right_margin = (m.close_btn.right() - 1) - cx1;
            assert_eq!(
                left_margin, right_margin,
                "Modern Close X must be centered with 0px skew: left={left_margin}, right={right_margin}"
            );
        }

        // 2. Win7 Aero pill: Normal vs Hover vs Pressed + Restore double-box + symmetric Close X.
        let mut aero_norm = WindowFrameSpec::win7_default(bounds, true);
        let mut aero_hover = aero_norm;
        aero_hover.buttons.close = ButtonState::Hover;
        aero_hover.buttons.minimize = ButtonState::Hover;
        let mut aero_press = aero_norm;
        aero_press.buttons.close = ButtonState::Pressed;
        aero_norm.maximized = false;
        let mut aero_restore = aero_norm;
        aero_restore.maximized = true;

        let mut out_a_norm = bg.clone();
        let mut out_a_hover = bg.clone();
        let mut out_a_press = bg.clone();
        let mut out_a_rest = bg.clone();
        let ma = render_aero_frame(&bg, &mut out_a_norm, &aero_norm, None, &mut scratch);
        render_aero_frame(&bg, &mut out_a_hover, &aero_hover, None, &mut scratch);
        render_aero_frame(&bg, &mut out_a_press, &aero_press, None, &mut scratch);
        render_aero_frame(&bg, &mut out_a_rest, &aero_restore, None, &mut scratch);

        assert_ne!(out_a_norm.pixels, out_a_hover.pixels);
        assert_ne!(out_a_hover.pixels, out_a_press.pixels);
        assert_ne!(out_a_norm.pixels, out_a_rest.pixels);

        // Aero Close X (9px wide inside 49px button -> 20px left, 20px right: exact 0px skew).
        let (ax0, ax1) = glyph_x_bounds(&out_a_press, ma.close_btn, 2, &|px| {
            px.r > 235 && px.g > 235 && px.b > 235
        });
        let a_left = ax0 - ma.close_btn.x;
        let a_right = (ma.close_btn.right() - 1) - ax1;
        assert_eq!(
            a_left, a_right,
            "Win7 Aero Close X must be centered with 0px skew: left={a_left}, right={a_right}"
        );

        // 3. Classic Win95/98/ME/2K Marlett glyph centering for Min (`_`), Restore, and Close (`X`).
        let mut cls_norm = WindowFrameSpec::win7_default(bounds, true);
        let mut cls_max = cls_norm;
        cls_max.maximized = true;
        let mut cls_press = cls_norm;
        cls_press.buttons.close = ButtonState::Pressed;
        let mut cls_dis = cls_norm;
        cls_dis.buttons.maximize = ButtonState::Disabled;

        let mut out_c_norm = bg.clone();
        let mut out_c_max = bg.clone();
        let mut out_c_press = bg.clone();
        let mut out_c_dis = bg.clone();
        let mc = render_classic_frame(&mut out_c_norm, &cls_norm, None);
        let mc_max = render_classic_frame(&mut out_c_max, &cls_max, None);
        render_classic_frame(&mut out_c_press, &cls_press, None);
        render_classic_frame(&mut out_c_dis, &cls_dis, None);

        assert_ne!(out_c_norm.pixels, out_c_press.pixels);
        assert_ne!(out_c_norm.pixels, out_c_dis.pixels);
        assert_ne!(out_c_norm.pixels, out_c_max.pixels);

        let is_black = |px: Rgba8| px == Rgba8::new(0, 0, 0, 255);
        // Classic Minimize 6px bar inside 16px button -> 5px left, 5px right.
        let (mn0, mn1) = glyph_x_bounds(&out_c_norm, mc.min_btn, 2, &is_black);
        assert_eq!(mn0 - mc.min_btn.x, (mc.min_btn.right() - 1) - mn1);
        // Classic Restore 8px double-box inside 16px button -> 4px left, 4px right.
        let (rs0, rs1) = glyph_x_bounds(&out_c_max, mc_max.max_btn, 2, &is_black);
        assert_eq!(rs0 - mc_max.max_btn.x, (mc_max.max_btn.right() - 1) - rs1);

        // 4. Win 3.1: Normal vs Pressed vs Maximized (double-triangle Restore) RGBA32 diffs.
        let mut out_31_norm = bg.clone();
        let mut out_31_press = bg.clone();
        let mut out_31_rest = bg.clone();
        cls_norm.maximized = false;
        let mut w31_press = cls_norm;
        w31_press.buttons.maximize = ButtonState::Pressed;
        let mut w31_rest = cls_norm;
        w31_rest.maximized = true;
        render_win31_frame(&mut out_31_norm, &cls_norm, None);
        render_win31_frame(&mut out_31_press, &w31_press, None);
        render_win31_frame(&mut out_31_rest, &w31_rest, None);
        assert_ne!(out_31_norm.pixels, out_31_press.pixels);
        assert_ne!(out_31_norm.pixels, out_31_rest.pixels);
    }
}
