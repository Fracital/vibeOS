#![forbid(unsafe_code)]

//! Reverse-engineered Windows DWM rounded corners, DirectComposition elevation
//! shadows, and subpixel-antialiased SDF primitives.
//!
//! PORT-REF: dwmapi.dll:dwmcore:CRoundedRectangleGeometry
//! PORT-REF: dcomp.dll:CDropShadow:Render

pub mod elevation;
pub mod sdf;

pub use elevation::{
    blur_alpha_mask_separable, draw_alpha_mask_shadow_rgba32, draw_elevation_layers_rgba32,
    draw_elevation_shadow_rgba32, ElevationPreset, ShadowLayer,
};
pub use sdf::{
    clip_surface_rounded_corners_rgba32, fill_rounded_rect_sdf_rgba32, rounded_rect_sdf,
    sdf_coverage, stroke_rounded_rect_aligned_sdf_rgba32, stroke_rounded_rect_sdf_rgba32,
    CornerPreference, CornerRadii, Rect, Rgba, StrokeAlign,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn pixel_at(buf: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * width + x) * 4) as usize;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn corner_preferences_match_windows_specs() {
        assert_eq!(
            CornerPreference::DwmwcpDoNotRound.radii_for_size(200, 100),
            CornerRadii::ZERO
        );
        assert_eq!(
            CornerPreference::DwmwcpRound.radii_for_size(200, 100),
            CornerRadii::uniform(8.0)
        );
        assert_eq!(
            CornerPreference::DwmwcpRoundSmall.radii_for_size(200, 100),
            CornerRadii::uniform(4.0)
        );
        assert_eq!(
            CornerPreference::Win7AeroFrame.radii_for_size(200, 100),
            CornerRadii::new(6.0, 6.0, 0.0, 0.0)
        );
        assert_eq!(
            CornerPreference::Pill.radii_for_size(200, 32),
            CornerRadii::uniform(16.0)
        );
        assert_eq!(
            CornerPreference::from_dwm_attribute(1),
            CornerPreference::DwmwcpDoNotRound
        );
        assert_eq!(
            CornerPreference::from_dwm_attribute(2),
            CornerPreference::DwmwcpRound
        );
        assert_eq!(
            CornerPreference::from_dwm_attribute(3),
            CornerPreference::DwmwcpRoundSmall
        );
    }

    #[test]
    fn sdf_corner_coverage_and_monotonic_aa_ramp() {
        let w = 64u32;
        let h = 64u32;
        let rect = Rect::new(0, 0, w as i32, h as i32);
        let radii = CornerPreference::DwmwcpRound.radii_for_rect(rect);

        let mut buf = vec![0u8; (w * h * 4) as usize];
        fill_rounded_rect_sdf_rgba32(&mut buf, w, h, rect, radii, Rgba::new(255, 255, 255, 255));

        // Top-left (0, 0) must be completely outside for r=8.
        assert_eq!(pixel_at(&buf, w, 0, 0)[3], 0);
        assert_eq!(pixel_at(&buf, w, 1, 0)[3], 0);
        assert_eq!(pixel_at(&buf, w, 0, 1)[3], 0);

        // Interior pixel must be fully opaque.
        assert_eq!(pixel_at(&buf, w, 32, 32)[3], 255);

        // Straight edge midpoint on row 0 must be fully opaque.
        assert_eq!(pixel_at(&buf, w, 32, 0)[3], 255);

        // Diagonal from (0, 0) to (8, 8) must ramp monotonically from 0 to 255
        // and include at least one partial AA value in (0, 255).
        let mut prev = 0u8;
        let mut saw_partial = false;
        for d in 0..=8 {
            let a = pixel_at(&buf, w, d, d)[3];
            assert!(
                a >= prev,
                "alpha must increase monotonically along corner diagonal at ({d},{d}): {a} < {prev}"
            );
            if a > 0 && a < 255 {
                saw_partial = true;
            }
            prev = a;
        }
        assert_eq!(prev, 255);
        assert!(saw_partial, "expected smooth subpixel AA coverage on r=8 arc");
    }

    #[test]
    fn fill_never_overwrites_destination_alpha() {
        let w = 32u32;
        let h = 32u32;
        let rect = Rect::new(0, 0, w as i32, h as i32);
        let radii = CornerRadii::uniform(6.0);

        // Opaque blue destination framebuffer.
        let mut buf = vec![0u8; (w * h * 4) as usize];
        for px in buf.chunks_exact_mut(4) {
            px[0] = 20;
            px[1] = 80;
            px[2] = 200;
            px[3] = 255;
        }

        // Translucent white fill on top must keep dst alpha == 255 everywhere.
        fill_rounded_rect_sdf_rgba32(&mut buf, w, h, rect, radii, Rgba::new(255, 255, 255, 64));
        for px in buf.chunks_exact(4) {
            assert_eq!(px[3], 255, "destination alpha must never be reduced");
        }
    }

    #[test]
    fn stroke_has_zero_double_blended_corner_pixels() {
        let w = 48u32;
        let h = 48u32;
        let rect = Rect::new(4, 4, 40, 40);
        let stroke = Rgba::new(0, 0, 0, 128);

        // Case 1: sharp corners (r = 0) where naive 4-line stroke_rect double-blends all 4 corners.
        let mut sharp = vec![255u8; (w * h * 4) as usize];
        stroke_rounded_rect_sdf_rgba32(&mut sharp, w, h, rect, CornerRadii::ZERO, 1.0, stroke);

        let edge_r = pixel_at(&sharp, w, 24, 4)[0];
        let tl_r = pixel_at(&sharp, w, 4, 4)[0];
        let tr_r = pixel_at(&sharp, w, 43, 4)[0];
        let bl_r = pixel_at(&sharp, w, 4, 43)[0];
        let br_r = pixel_at(&sharp, w, 43, 43)[0];

        assert!(edge_r < 200 && edge_r > 100, "unexpected edge intensity: {edge_r}");
        assert_eq!(tl_r, edge_r, "top-left corner double-blended");
        assert_eq!(tr_r, edge_r, "top-right corner double-blended");
        assert_eq!(bl_r, edge_r, "bottom-left corner double-blended");
        assert_eq!(br_r, edge_r, "bottom-right corner double-blended");

        // Interior pixel inside the 1px border must be completely untouched white.
        assert_eq!(pixel_at(&sharp, w, 5, 5), [255, 255, 255, 255]);

        // Case 2: rounded corners (r = 8): no pixel anywhere may be darker than a 100% single-pass stroke pixel.
        let mut rounded = vec![255u8; (w * h * 4) as usize];
        stroke_rounded_rect_sdf_rgba32(
            &mut rounded,
            w,
            h,
            rect,
            CornerRadii::uniform(8.0),
            1.0,
            stroke,
        );
        let rounded_edge_r = pixel_at(&rounded, w, 24, 4)[0];
        for y in 0..h {
            for x in 0..w {
                let r = pixel_at(&rounded, w, x, y)[0];
                assert!(
                    r >= rounded_edge_r,
                    "pixel ({x},{y}) darker than single-pass stroke ({r} < {rounded_edge_r})"
                );
            }
        }
    }

    #[test]
    fn clip_surface_masks_corners_and_adds_clean_border() {
        let w = 40u32;
        let h = 40u32;
        let rect = Rect::new(0, 0, w as i32, h as i32);
        let radii = CornerPreference::DwmwcpRound.radii_for_rect(rect);

        // Start with an opaque light-gray window surface.
        let mut buf = vec![0u8; (w * h * 4) as usize];
        for px in buf.chunks_exact_mut(4) {
            px[0] = 240;
            px[1] = 240;
            px[2] = 240;
            px[3] = 255;
        }

        clip_surface_rounded_corners_rgba32(
            &mut buf,
            w,
            h,
            rect,
            radii,
            Some(Rgba::new(0, 0, 0, 64)),
        );

        // Outside top-left corner cleared to transparent.
        assert_eq!(pixel_at(&buf, w, 0, 0), [0, 0, 0, 0]);
        // Interior untouched.
        assert_eq!(pixel_at(&buf, w, 20, 20), [240, 240, 240, 255]);
        // Straight top border darkened subtly by the 1px border, still fully opaque.
        let top_border = pixel_at(&buf, w, 20, 0);
        assert_eq!(top_border[3], 255);
        assert!(top_border[0] < 240 && top_border[0] > 160);
    }

    #[test]
    fn win11_menu_shadow_is_subtle_and_skips_interior() {
        let w = 120u32;
        let h = 120u32;
        let rect = Rect::new(24, 24, 72, 72);
        let radii = CornerPreference::DwmwcpRound.radii_for_rect(rect);

        // Transparent canvas so pixel alpha directly equals rendered shadow alpha.
        let mut buf = vec![0u8; (w * h * 4) as usize];
        draw_elevation_shadow_rgba32(
            &mut buf,
            w,
            h,
            rect,
            radii,
            ElevationPreset::Win11MenuFlyout,
        );

        let mut peak_alpha = 0u8;
        for y in 0..h {
            for x in 0..w {
                let a = pixel_at(&buf, w, x, y)[3];
                if a > peak_alpha {
                    peak_alpha = a;
                }
            }
        }

        assert!(peak_alpha > 0, "Win 11 menu shadow should be visible");
        assert!(
            peak_alpha <= 64,
            "Win 11 menu shadow too intense: peak alpha {peak_alpha} > 64"
        );

        // Interior pixels inside the rounded rect must remain completely untouched.
        assert_eq!(pixel_at(&buf, w, 60, 60)[3], 0);
        assert_eq!(pixel_at(&buf, w, 34, 34)[3], 0);
        assert_eq!(pixel_at(&buf, w, 86, 86)[3], 0);
    }

    #[test]
    fn win11_window_active_stronger_than_inactive_and_preserves_dst_alpha() {
        let w = 140u32;
        let h = 140u32;
        let rect = Rect::new(30, 30, 80, 80);
        let radii = CornerPreference::DwmwcpRound.radii_for_rect(rect);

        let mut active_buf = vec![0u8; (w * h * 4) as usize];
        draw_elevation_shadow_rgba32(
            &mut active_buf,
            w,
            h,
            rect,
            radii,
            ElevationPreset::Win11WindowActive,
        );

        let mut inactive_buf = vec![0u8; (w * h * 4) as usize];
        draw_elevation_shadow_rgba32(
            &mut inactive_buf,
            w,
            h,
            rect,
            radii,
            ElevationPreset::Win11WindowInactive,
        );

        // Directly below the bottom center of the window.
        let active_below = pixel_at(&active_buf, w, 70, 112)[3];
        let inactive_below = pixel_at(&inactive_buf, w, 70, 112)[3];
        assert!(active_below > inactive_below);
        assert!(inactive_below > 0);
        assert!(active_below <= 96);

        // Interior untouched on both.
        assert_eq!(pixel_at(&active_buf, w, 70, 70)[3], 0);
        assert_eq!(pixel_at(&inactive_buf, w, 70, 70)[3], 0);

        // Opaque destination keeps alpha == 255 everywhere.
        let mut opaque = vec![255u8; (w * h * 4) as usize];
        draw_elevation_shadow_rgba32(
            &mut opaque,
            w,
            h,
            rect,
            radii,
            ElevationPreset::Win10FluentMenu,
        );
        for px in opaque.chunks_exact(4) {
            assert_eq!(px[3], 255);
        }
    }

    #[test]
    fn win11_desktop_icon_label_shadow_peak_alpha_subtle() {
        let w = 40u32;
        let h = 24u32;
        let mut buf = vec![0u8; (w * h * 4) as usize];

        // Simulated 24x8 text glyph mask.
        let mask = vec![255u8; 24 * 8];
        draw_alpha_mask_shadow_rgba32(
            &mut buf,
            w,
            h,
            &mask,
            8,
            6,
            24,
            8,
            ElevationPreset::Win11DesktopIconLabel,
        );

        let mut peak_alpha = 0u8;
        for y in 0..h {
            for x in 0..w {
                peak_alpha = peak_alpha.max(pixel_at(&buf, w, x, y)[3]);
            }
        }

        assert!(peak_alpha > 0, "desktop icon label shadow should be visible");
        assert!(
            peak_alpha <= 120,
            "desktop icon label shadow too intense: peak alpha {peak_alpha} > 120"
        );
    }
}
