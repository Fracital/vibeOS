#![forbid(unsafe_code)]

//! Analytic signed-distance field (SDF) rounded rectangles, subpixel AA fills,
//! single-pass annulus strokes, and surface corner clipping matching Windows
//! DWM (`dwmapi.dll`) and DirectComposition (`dcomp.dll`).
//!
//! PORT-REF: dwmapi.dll:dwmcore:CRoundedRectangleGeometry
//! PORT-REF: dcomp.dll:CRoundedRectangleClip

/// Integer pixel rectangle in top-left screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x.saturating_add(self.w)
    }

    pub const fn bottom(self) -> i32 {
        self.y.saturating_add(self.h)
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }
}

/// Straight (non-premultiplied) 8-bit RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const TRANSPARENT: Self = Self {
        r: 0,
        g: 0,
        b: 0,
        a: 0,
    };

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }
}

/// Per-corner radii in pixels (top-left, top-right, bottom-right, bottom-left).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CornerRadii {
    pub tl: f32,
    pub tr: f32,
    pub br: f32,
    pub bl: f32,
}

impl CornerRadii {
    pub const ZERO: Self = Self {
        tl: 0.0,
        tr: 0.0,
        br: 0.0,
        bl: 0.0,
    };

    pub const fn uniform(r: f32) -> Self {
        Self {
            tl: r,
            tr: r,
            br: r,
            bl: r,
        }
    }

    pub const fn new(tl: f32, tr: f32, br: f32, bl: f32) -> Self {
        Self { tl, tr, br, bl }
    }

    pub const fn top_only(r: f32) -> Self {
        Self {
            tl: r,
            tr: r,
            br: 0.0,
            bl: 0.0,
        }
    }

    /// Clamps each corner radius to `[0.0, min(w, h) * 0.5]` so opposing corners
    /// never overlap and invert the SDF.
    pub fn clamped_to(self, width: f32, height: f32) -> Self {
        let max_r = (width.min(height) * 0.5).max(0.0);
        Self {
            tl: self.tl.clamp(0.0, max_r),
            tr: self.tr.clamp(0.0, max_r),
            br: self.br.clamp(0.0, max_r),
            bl: self.bl.clamp(0.0, max_r),
        }
    }

    pub fn max_radius(self) -> f32 {
        self.tl.max(self.tr).max(self.br).max(self.bl)
    }
}

/// Windows DWM corner rounding preference (`DWM_WINDOW_CORNER_PREFERENCE`) plus
/// Win 7 Aero frame and Win 11 pill geometry.
///
/// PORT-REF: dwmapi.h:DWM_WINDOW_CORNER_PREFERENCE
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CornerPreference {
    /// `DWMWCP_DONOTROUND`: 0px corners (Classic, XP, Win 8, Win 10).
    DwmwcpDoNotRound,
    /// `DWMWCP_ROUND`: 8px corners (Win 11 top-level windows, context menus, Start/Search flyouts).
    DwmwcpRound,
    /// `DWMWCP_ROUNDSMALL`: 4px corners (Win 11 tooltips, hover pills, buttons, inputs).
    DwmwcpRoundSmall,
    /// Win 7 Aero glass frame: 6px top corners, 0px bottom corners when maximized.
    Win7AeroFrame,
    /// Full pill capsule: radius = `height / 2` (Win 11 Search pill).
    Pill,
}

impl CornerPreference {
    /// Maps a Win32 `DWMWA_WINDOW_CORNER_PREFERENCE` integer attribute value.
    pub const fn from_dwm_attribute(value: u32) -> Self {
        match value {
            1 => Self::DwmwcpDoNotRound,
            3 => Self::DwmwcpRoundSmall,
            _ => Self::DwmwcpRound,
        }
    }

    /// Resolves pixel corner radii for a rectangle of size `(width, height)`.
    pub fn radii_for_size(self, width: i32, height: i32) -> CornerRadii {
        let w = width.max(0) as f32;
        let h = height.max(0) as f32;
        let raw = match self {
            Self::DwmwcpDoNotRound => CornerRadii::ZERO,
            Self::DwmwcpRound => CornerRadii::uniform(8.0),
            Self::DwmwcpRoundSmall => CornerRadii::uniform(4.0),
            Self::Win7AeroFrame => CornerRadii::top_only(6.0),
            Self::Pill => CornerRadii::uniform(h * 0.5),
        };
        raw.clamped_to(w, h)
    }

    /// Resolves pixel corner radii for `rect`.
    pub fn radii_for_rect(self, rect: Rect) -> CornerRadii {
        self.radii_for_size(rect.w, rect.h)
    }
}

/// Stroke alignment relative to the rounded rectangle boundary (`dist == 0.0`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StrokeAlign {
    /// Stroke sits inside the rectangle: `dist in [-thickness, 0.0]`.
    Inner,
    /// Stroke straddles the boundary: `dist in [-thickness * 0.5, thickness * 0.5]`.
    Center,
    /// Stroke sits outside the rectangle: `dist in [0.0, thickness]`.
    Outer,
}

/// Analytic signed distance from pixel-center point `(px, py)` to a rounded
/// rectangle with independent per-corner radii.
///
/// Negative values are inside the shape, `0.0` is on the boundary, and positive
/// values are outside.
pub fn rounded_rect_sdf(
    px: f32,
    py: f32,
    rect: Rect,
    r_tl: f32,
    r_tr: f32,
    r_br: f32,
    r_bl: f32,
) -> f32 {
    if rect.is_empty() {
        return f32::INFINITY;
    }

    let half_w = rect.w as f32 * 0.5;
    let half_h = rect.h as f32 * 0.5;
    let cx = rect.x as f32 + half_w;
    let cy = rect.y as f32 + half_h;

    let lx = px - cx;
    let ly = py - cy;

    let raw_r = if lx < 0.0 {
        if ly < 0.0 {
            r_tl
        } else {
            r_bl
        }
    } else if ly < 0.0 {
        r_tr
    } else {
        r_br
    };
    let r = raw_r.clamp(0.0, half_w.min(half_h));

    let qx = lx.abs() - (half_w - r);
    let qy = ly.abs() - (half_h - r);

    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    let outside = (ox * ox + oy * oy).sqrt();
    let inside = qx.max(qy).min(0.0);

    outside + inside - r
}

/// Converts a signed distance in pixels to subpixel AA coverage in `[0.0, 1.0]`.
#[inline]
pub fn sdf_coverage(dist: f32) -> f32 {
    (0.5 - dist).clamp(0.0, 1.0)
}

/// Porter-Duff source-over blend of `src` with coverage `cov` onto `dst`.
///
/// Never reduces or overwrites destination alpha: when `dst[3] == 255`, the
/// output alpha stays `255`.
#[inline]
pub(crate) fn blend_pixel_rgba32(dst: &mut [u8], src: Rgba, cov: f32) {
    let sa = (src.a as f32 * (1.0 / 255.0)) * cov.clamp(0.0, 1.0);
    if sa <= 0.0 {
        return;
    }

    let dst_a = dst[3];
    if dst_a == 255 {
        if sa >= 1.0 {
            dst[0] = src.r;
            dst[1] = src.g;
            dst[2] = src.b;
            return;
        }
        let inv = 1.0 - sa;
        dst[0] = clamp_u8(src.r as f32 * sa + dst[0] as f32 * inv);
        dst[1] = clamp_u8(src.g as f32 * sa + dst[1] as f32 * inv);
        dst[2] = clamp_u8(src.b as f32 * sa + dst[2] as f32 * inv);
        return;
    }

    let da = dst_a as f32 * (1.0 / 255.0);
    let inv_sa = 1.0 - sa;
    let out_a = sa + da * inv_sa;
    if out_a <= 0.0 {
        return;
    }

    let inv_out = 1.0 / out_a;
    dst[0] = clamp_u8((src.r as f32 * sa + dst[0] as f32 * da * inv_sa) * inv_out);
    dst[1] = clamp_u8((src.g as f32 * sa + dst[1] as f32 * da * inv_sa) * inv_out);
    dst[2] = clamp_u8((src.b as f32 * sa + dst[2] as f32 * da * inv_sa) * inv_out);
    dst[3] = clamp_u8(out_a * 255.0);
}

#[inline]
pub(crate) fn clamp_u8(v: f32) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        (v + 0.5) as u8
    }
}

/// Fills a rounded rectangle with subpixel-antialiased alpha blending.
///
/// Destination alpha is preserved via source-over compositing.
pub fn fill_rounded_rect_sdf_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radii: CornerRadii,
    color: Rgba,
) {
    if rect.is_empty() || width == 0 || height == 0 || color.a == 0 {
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
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w_i32);
    let y1 = rect.bottom().min(h_i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let clamped = radii.clamped_to(rect.w as f32, rect.h as f32);
    let max_r = clamped.max_radius().ceil() as i32;
    let fast_y0 = rect.y.saturating_add(max_r);
    let fast_y1 = rect.bottom().saturating_sub(max_r);

    let stride = (width as usize) * 4;
    for y in y0..y1 {
        let row_offset = (y as usize) * stride;
        let in_flat_band = y >= fast_y0 && y < fast_y1;
        let py = y as f32 + 0.5;

        for x in x0..x1 {
            let cov = if in_flat_band {
                1.0
            } else {
                let px = x as f32 + 0.5;
                let dist = rounded_rect_sdf(
                    px, py, rect, clamped.tl, clamped.tr, clamped.br, clamped.bl,
                );
                sdf_coverage(dist)
            };
            if cov > 0.0 {
                let idx = row_offset + (x as usize) * 4;
                blend_pixel_rgba32(&mut pixels[idx..idx + 4], color, cov);
            }
        }
    }
}

/// Renders a single-pass analytic hairline stroke around a rounded rectangle
/// (`StrokeAlign::Inner`) with zero double-blended corner pixels.
pub fn stroke_rounded_rect_sdf_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radii: CornerRadii,
    thickness: f32,
    color: Rgba,
) {
    stroke_rounded_rect_aligned_sdf_rgba32(
        pixels,
        width,
        height,
        rect,
        radii,
        thickness,
        StrokeAlign::Inner,
        color,
    );
}

/// Renders a single-pass analytic annulus stroke (`outer_cov - inner_cov`) with
/// configurable [`StrokeAlign`] and zero double-blended corner pixels.
#[allow(clippy::too_many_arguments)]
pub fn stroke_rounded_rect_aligned_sdf_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radii: CornerRadii,
    thickness: f32,
    align: StrokeAlign,
    color: Rgba,
) {
    if rect.is_empty() || width == 0 || height == 0 || thickness <= 0.0 || color.a == 0 {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if pixels.len() < expected {
        return;
    }

    let (outer_edge, inner_edge) = match align {
        StrokeAlign::Inner => (0.0, -thickness),
        StrokeAlign::Center => (thickness * 0.5, -thickness * 0.5),
        StrokeAlign::Outer => (thickness, 0.0),
    };

    let pad = (outer_edge.max(0.0) + 1.0).ceil() as i32;
    let w_i32 = width as i32;
    let h_i32 = height as i32;
    let x0 = rect.x.saturating_sub(pad).max(0);
    let y0 = rect.y.saturating_sub(pad).max(0);
    let x1 = rect.right().saturating_add(pad).min(w_i32);
    let y1 = rect.bottom().saturating_add(pad).min(h_i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let clamped = radii.clamped_to(rect.w as f32, rect.h as f32);
    let inset = (clamped.max_radius().max(thickness) + 1.0).ceil() as i32;
    let skip_x0 = rect.x.saturating_add(inset);
    let skip_x1 = rect.right().saturating_sub(inset);
    let skip_y0 = rect.y.saturating_add(inset);
    let skip_y1 = rect.bottom().saturating_sub(inset);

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
            let dist = rounded_rect_sdf(
                px, py, rect, clamped.tl, clamped.tr, clamped.br, clamped.bl,
            );
            let outer_cov = (0.5 + outer_edge - dist).clamp(0.0, 1.0);
            let inner_cov = (0.5 + inner_edge - dist).clamp(0.0, 1.0);
            let ring_cov = (outer_cov - inner_cov).clamp(0.0, 1.0);
            if ring_cov > 0.0 {
                let idx = row_offset + (x as usize) * 4;
                blend_pixel_rgba32(&mut pixels[idx..idx + 4], color, ring_cov);
            }
            x += 1;
        }
    }
}

/// Masks an existing window or menu RGBA32 surface to rounded corners with
/// smooth subpixel AA fringe and an optional 1px inner border.
///
/// Pixels outside the rounded shape are cleared to transparent `[0, 0, 0, 0]`.
/// Interior pixels are untouched except where the optional 1px border falls.
pub fn clip_surface_rounded_corners_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radii: CornerRadii,
    border_color: Option<Rgba>,
) {
    if rect.is_empty() || width == 0 || height == 0 {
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
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w_i32);
    let y1 = rect.bottom().min(h_i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let clamped = radii.clamped_to(rect.w as f32, rect.h as f32);
    let inset = (clamped.max_radius().max(1.0) + 1.0).ceil() as i32;
    let skip_x0 = rect.x.saturating_add(inset);
    let skip_x1 = rect.right().saturating_sub(inset);
    let skip_y0 = rect.y.saturating_add(inset);
    let skip_y1 = rect.bottom().saturating_sub(inset);
    let border = border_color.filter(|c| c.a > 0);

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
            let dist = rounded_rect_sdf(
                px, py, rect, clamped.tl, clamped.tr, clamped.br, clamped.bl,
            );
            let outer_cov = sdf_coverage(dist);
            let idx = row_offset + (x as usize) * 4;

            if outer_cov <= 0.0 {
                pixels[idx] = 0;
                pixels[idx + 1] = 0;
                pixels[idx + 2] = 0;
                pixels[idx + 3] = 0;
                x += 1;
                continue;
            }

            if let Some(bc) = border {
                let inner_cov = (0.5 - 1.0 - dist).clamp(0.0, 1.0);
                let ring_cov = (outer_cov - inner_cov).clamp(0.0, 1.0);
                if ring_cov > 0.0 {
                    // Normalize border fraction inside the clipped pixel so the
                    // outer AA fringe inherits clean border color before alpha scaling.
                    let local_border_cov = (ring_cov / outer_cov).clamp(0.0, 1.0);
                    blend_pixel_rgba32(&mut pixels[idx..idx + 4], bc, local_border_cov);
                }
            }

            if outer_cov < 1.0 {
                pixels[idx + 3] = clamp_u8(pixels[idx + 3] as f32 * outer_cov);
            }

            x += 1;
        }
    }
}
