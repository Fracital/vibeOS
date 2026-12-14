#![forbid(unsafe_code)]

//! Windows 11, Windows 10, and Windows 7 DirectComposition elevation shadows.
//!
//! Renders subtle, diffused multi-layer shadows outside rounded rectangles
//! without darkening translucent Acrylic or Mica interiors, plus a separable
//! Gaussian alpha-mask shadow pass for desktop icon labels.
//!
//! PORT-REF: dcomp.dll:CDropShadow:Render
//! PORT-REF: dwmapi.dll:dwmcore:CProjectedShadowCaster

use alloc::vec;
use alloc::vec::Vec;

use super::sdf::{
    blend_pixel_rgba32, clamp_u8, rounded_rect_sdf, sdf_coverage, CornerRadii, Rect, Rgba,
};

const INV_SQRT_2: f32 = 0.707_106_77;

/// Single elevation shadow layer matching DirectComposition `DropShadow` inputs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ShadowLayer {
    pub offset_x: f32,
    pub offset_y: f32,
    pub blur_radius: f32,
    pub color: Rgba,
}

impl ShadowLayer {
    pub const fn new(offset_x: f32, offset_y: f32, blur_radius: f32, color: Rgba) -> Self {
        Self {
            offset_x,
            offset_y,
            blur_radius,
            color,
        }
    }

    /// Evaluates the analytic Gaussian shadow coverage in `[0.0, 1.0]` at signed
    /// distance `dist` (in pixels) from the shifted caster shape.
    #[inline]
    pub fn coverage_at_distance(self, dist: f32) -> f32 {
        if self.blur_radius <= 0.0 {
            return sdf_coverage(dist);
        }
        let sigma = self.blur_radius * 0.5;
        let z = dist * (INV_SQRT_2 / sigma);
        (0.5 * erfc_approx(z)).clamp(0.0, 1.0)
    }
}

/// Predefined Windows elevation shadow presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ElevationPreset {
    /// Win 11 context menu and Start/Search flyout:
    /// ambient `(0, 0)` blur `2px` alpha 20 (`0.08`) + key `(0, 4)` blur `8px` alpha 36 (`0.14`).
    Win11MenuFlyout,
    /// Win 11 active top-level window:
    /// key `(0, 8)` blur `16px` alpha 56 (`0.22`) + ambient `(0, 2)` blur `4px` alpha 30 (`0.12`).
    Win11WindowActive,
    /// Win 11 inactive top-level window:
    /// `(0, 4)` blur `10px` alpha 30 (`0.12`).
    Win11WindowInactive,
    /// Win 11 desktop icon label shadow:
    /// `(0, 1)` blur `2px` alpha 115 (`0.45`).
    Win11DesktopIconLabel,
    /// Win 10 Fluent context menu shadow:
    /// `(0, 2)` blur `6px` alpha 41 (`0.16`).
    Win10FluentMenu,
    /// Win 7 Aero DWM window frame shadow:
    /// key `(0, 6)` blur `14px` alpha 48 + ambient `(0, 0)` blur `3px` alpha 22.
    Win7AeroWindow,
}

const WIN11_MENU_LAYERS: &[ShadowLayer] = &[
    ShadowLayer::new(0.0, 0.0, 2.0, Rgba::new(0, 0, 0, 20)),
    ShadowLayer::new(0.0, 4.0, 8.0, Rgba::new(0, 0, 0, 36)),
];

const WIN11_WINDOW_ACTIVE_LAYERS: &[ShadowLayer] = &[
    ShadowLayer::new(0.0, 8.0, 16.0, Rgba::new(0, 0, 0, 56)),
    ShadowLayer::new(0.0, 2.0, 4.0, Rgba::new(0, 0, 0, 30)),
];

const WIN11_WINDOW_INACTIVE_LAYERS: &[ShadowLayer] = &[
    ShadowLayer::new(0.0, 4.0, 10.0, Rgba::new(0, 0, 0, 30)),
];

const WIN11_DESKTOP_LABEL_LAYERS: &[ShadowLayer] = &[
    ShadowLayer::new(0.0, 1.0, 2.0, Rgba::new(0, 0, 0, 115)),
];

const WIN10_FLUENT_MENU_LAYERS: &[ShadowLayer] = &[
    ShadowLayer::new(0.0, 2.0, 6.0, Rgba::new(0, 0, 0, 41)),
];

const WIN7_AERO_WINDOW_LAYERS: &[ShadowLayer] = &[
    ShadowLayer::new(0.0, 6.0, 14.0, Rgba::new(0, 0, 0, 48)),
    ShadowLayer::new(0.0, 0.0, 3.0, Rgba::new(0, 0, 0, 22)),
];

impl ElevationPreset {
    /// Returns the static layer slice for this elevation preset.
    pub const fn layers(self) -> &'static [ShadowLayer] {
        match self {
            Self::Win11MenuFlyout => WIN11_MENU_LAYERS,
            Self::Win11WindowActive => WIN11_WINDOW_ACTIVE_LAYERS,
            Self::Win11WindowInactive => WIN11_WINDOW_INACTIVE_LAYERS,
            Self::Win11DesktopIconLabel => WIN11_DESKTOP_LABEL_LAYERS,
            Self::Win10FluentMenu => WIN10_FLUENT_MENU_LAYERS,
            Self::Win7AeroWindow => WIN7_AERO_WINDOW_LAYERS,
        }
    }
}

/// Abramowitz and Stegun 7.1.26 approximation for `erfc(x)` (max error 1.5e-7).
#[inline]
fn erfc_approx(x: f32) -> f32 {
    let abs_x = x.abs();
    let t = 1.0 / (1.0 + 0.327_591_1 * abs_x);
    let poly = t
        * (0.254_829_59
            + t * (-0.284_496_74
                + t * (1.421_413_7 + t * (-1.453_152 + t * 1.061_405_4))));
    let erfc_pos = poly * (-abs_x * abs_x).exp();
    if x >= 0.0 {
        erfc_pos
    } else {
        2.0 - erfc_pos
    }
}

/// Draws a preset elevation shadow outside `rect` with corner radii `radii`.
///
/// Interior pixels inside the rounded rectangle are skipped so translucent
/// Acrylic and Mica surfaces are never darkened.
pub fn draw_elevation_shadow_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radii: CornerRadii,
    preset: ElevationPreset,
) {
    draw_elevation_layers_rgba32(pixels, width, height, rect, radii, preset.layers());
}

/// Draws custom [`ShadowLayer`] slices outside `rect` with corner radii `radii`,
/// skipping all interior pixels of the rounded rectangle.
pub fn draw_elevation_layers_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radii: CornerRadii,
    layers: &[ShadowLayer],
) {
    if rect.is_empty() || width == 0 || height == 0 || layers.is_empty() {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if pixels.len() < expected {
        return;
    }

    let w_i32 = width as i32;
    let h_i32 = height as i32;
    let clamped = radii.clamped_to(rect.w as f32, rect.h as f32);

    // Inscribed rectangle strictly inside the rounded rect where window_cov == 1.0.
    let inset = (clamped.max_radius().ceil() as i32).saturating_add(1);
    let skip_x0 = rect.x.saturating_add(inset);
    let skip_x1 = rect.right().saturating_sub(inset);
    let skip_y0 = rect.y.saturating_add(inset);
    let skip_y1 = rect.bottom().saturating_sub(inset);

    // Union bounding box across all active shadow layers.
    let mut bx0 = w_i32;
    let mut by0 = h_i32;
    let mut bx1 = 0i32;
    let mut by1 = 0i32;
    let mut any_visible = false;

    for layer in layers {
        if layer.color.a == 0 {
            continue;
        }
        any_visible = true;
        let support = (layer.blur_radius.max(0.0) * 1.5 + 1.0).ceil() as i32;
        let ox_lo = layer.offset_x.floor() as i32;
        let oy_lo = layer.offset_y.floor() as i32;
        let ox_hi = layer.offset_x.ceil() as i32;
        let oy_hi = layer.offset_y.ceil() as i32;

        bx0 = bx0.min(rect.x.saturating_add(ox_lo).saturating_sub(support));
        by0 = by0.min(rect.y.saturating_add(oy_lo).saturating_sub(support));
        bx1 = bx1.max(rect.right().saturating_add(ox_hi).saturating_add(support));
        by1 = by1.max(rect.bottom().saturating_add(oy_hi).saturating_add(support));
    }

    if !any_visible {
        return;
    }

    let x0 = bx0.max(0);
    let y0 = by0.max(0);
    let x1 = bx1.min(w_i32);
    let y1 = by1.min(h_i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let stride = (width as usize) * 4;
    for y in y0..y1 {
        let row_offset = (y as usize) * stride;
        let py = y as f32 + 0.5;
        let can_skip_mid = y >= skip_y0 && y < skip_y1 && skip_x0 < skip_x1;

        let mut x = x0;
        while x < x1 {
            if can_skip_mid && x >= skip_x0 && x < skip_x1 {
                x = skip_x1;
                continue;
            }

            let px = x as f32 + 0.5;
            let win_dist = rounded_rect_sdf(
                px, py, rect, clamped.tl, clamped.tr, clamped.br, clamped.bl,
            );
            let outside_mask = 1.0 - sdf_coverage(win_dist);
            if outside_mask <= 0.0 {
                x += 1;
                continue;
            }

            let idx = row_offset + (x as usize) * 4;
            for layer in layers {
                if layer.color.a == 0 {
                    continue;
                }
                let sdist = rounded_rect_sdf(
                    px - layer.offset_x,
                    py - layer.offset_y,
                    rect,
                    clamped.tl,
                    clamped.tr,
                    clamped.br,
                    clamped.bl,
                );
                let cov = layer.coverage_at_distance(sdist) * outside_mask;
                if cov > 0.001 {
                    blend_pixel_rgba32(&mut pixels[idx..idx + 4], layer.color, cov);
                }
            }

            x += 1;
        }
    }
}

/// Fast 2-pass separable Gaussian blur over an 8-bit alpha mask.
///
/// Used for desktop icon label text shadows and non-rectangular glyph masks.
pub fn blur_alpha_mask_separable(
    src: &[u8],
    width: u32,
    height: u32,
    blur_radius: f32,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let len = w.saturating_mul(h);
    if len == 0 || src.len() < len {
        return Vec::new();
    }
    if blur_radius <= 0.0 {
        return src[..len].to_vec();
    }

    let sigma = (blur_radius * 0.5).max(0.25);
    let radius = (sigma * 3.0).ceil() as usize;
    let mut kernel = Vec::with_capacity(radius * 2 + 1);
    let inv_2s2 = 1.0 / (2.0 * sigma * sigma);
    let mut sum = 0.0f32;
    for i in 0..=(radius * 2) {
        let d = i as f32 - radius as f32;
        let k = (-d * d * inv_2s2).exp();
        kernel.push(k);
        sum += k;
    }
    if sum > 0.0 {
        for k in &mut kernel {
            *k /= sum;
        }
    }

    let mut temp = vec![0.0f32; len];
    let r_i32 = radius as i32;
    let w_i32 = w as i32;
    let h_i32 = h as i32;

    // Horizontal pass.
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = 0.0f32;
            for (ki, &weight) in kernel.iter().enumerate() {
                let sx = x as i32 + ki as i32 - r_i32;
                if sx >= 0 && sx < w_i32 {
                    acc += src[row + sx as usize] as f32 * weight;
                }
            }
            temp[row + x] = acc;
        }
    }

    // Vertical pass.
    let mut out = vec![0u8; len];
    for y in 0..h {
        for x in 0..w {
            let mut acc = 0.0f32;
            for (ki, &weight) in kernel.iter().enumerate() {
                let sy = y as i32 + ki as i32 - r_i32;
                if sy >= 0 && sy < h_i32 {
                    acc += temp[(sy as usize) * w + x] * weight;
                }
            }
            out[y * w + x] = clamp_u8(acc);
        }
    }

    out
}

/// Renders a preset shadow for an 8-bit glyph/icon alpha mask onto an RGBA32 buffer.
///
/// Intended for [`ElevationPreset::Win11DesktopIconLabel`] text shadows over
/// bright wallpapers.
#[allow(clippy::too_many_arguments)]
pub fn draw_alpha_mask_shadow_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    mask: &[u8],
    mask_x: i32,
    mask_y: i32,
    mask_w: u32,
    mask_h: u32,
    preset: ElevationPreset,
) {
    if width == 0 || height == 0 || mask_w == 0 || mask_h == 0 {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    let mask_len = (mask_w as usize).saturating_mul(mask_h as usize);
    if pixels.len() < expected || mask.len() < mask_len {
        return;
    }

    let w_i32 = width as i32;
    let h_i32 = height as i32;
    let stride = (width as usize) * 4;

    for layer in preset.layers() {
        if layer.color.a == 0 {
            continue;
        }
        let pad = (layer.blur_radius.max(0.0) * 1.5).ceil() as u32;
        let pw = mask_w.saturating_add(pad.saturating_mul(2));
        let ph = mask_h.saturating_add(pad.saturating_mul(2));
        let mut padded = vec![0u8; (pw as usize).saturating_mul(ph as usize)];

        for my in 0..mask_h as usize {
            let src_row = my * (mask_w as usize);
            let dst_row = (my + pad as usize) * (pw as usize) + (pad as usize);
            padded[dst_row..dst_row + mask_w as usize]
                .copy_from_slice(&mask[src_row..src_row + mask_w as usize]);
        }

        let blurred = blur_alpha_mask_separable(&padded, pw, ph, layer.blur_radius);
        let ox = mask_x
            .saturating_add(layer.offset_x.round() as i32)
            .saturating_sub(pad as i32);
        let oy = mask_y
            .saturating_add(layer.offset_y.round() as i32)
            .saturating_sub(pad as i32);

        for by in 0..ph as i32 {
            let dy = oy.saturating_add(by);
            if dy < 0 || dy >= h_i32 {
                continue;
            }
            let dst_row = (dy as usize) * stride;
            let src_row = (by as usize) * (pw as usize);
            for bx in 0..pw as i32 {
                let dx = ox.saturating_add(bx);
                if dx < 0 || dx >= w_i32 {
                    continue;
                }
                let m = blurred[src_row + bx as usize];
                if m > 0 {
                    let cov = m as f32 * (1.0 / 255.0);
                    let idx = dst_row + (dx as usize) * 4;
                    blend_pixel_rgba32(&mut pixels[idx..idx + 4], layer.color, cov);
                }
            }
        }
    }
}
