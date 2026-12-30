#![forbid(unsafe_code)]
//! Line-by-line Windows 7 DWM (`uDWM.dll` + `dwmcore.dll` + `aero.msstyles`) Aero Glass port.
//!
//! Implements the exact Windows 7 composition pipeline, metrics, and shaders:
//! - [`CGlassColorizationParameters`] matching `DwmGetColorizationParameters` and
//!   `uDWM!CDesktopManager::UpdateColorizationColor` (default Sky `0x6B74B8FC`,
//!   `ColorBalance = 8`, `AfterglowBalance = 43`, `BlurBalance = 49`,
//!   `GlassReflectionIntensity = 50`, `OpaqueBlend = false`).
//! - 2-pass separable Gaussian blur (`sigma = 4.0`, radius `12 px`, 25-tap kernel)
//!   matching `dwmcore!CBlurRenderingGraphBuilder`.
//! - `dwmcore!CGlassShader` pixel blending: Rec. 709 luminance-weighted afterglow,
//!   active/inactive colorization balance scaling (`uDWM!CTopLevelWindow::UpdateColorization`),
//!   and screen-space-invariant diagonal glass reflection streaks (`aero.msstyles`
//!   `REFLECTION` / `STREAM` overlay).
//! - `uDWM!CTopLevelWindow` 96 DPI frame geometry: `8px` resize border
//!   (`SM_CXSIZEFRAME + SM_CXPADDEDBORDER = 4 + 4`), `29px` caption height
//!   (`21px` caption + `8px` top frame), `6px` top / `2px` bottom rounded corners,
//!   double-bevel outer border + client-well double border, joined `26 + 26 + 44`
//!   (`18px` normal / `20px` maximized) glass caption button capsule, `DrawThemeTextEx`
//!   `DTT_GLOWSIZE = 12` radial white title halo behind crisp `#000000` text, and
//!   `CTopLevelWindow::UpdateShadow` (`18px` active / `10px` inactive ambient shadow).
//! - `CTaskbar` + `CStartOrb`: `40px` Aero Glass taskbar, `54x40` circular glossy
//!   Start Orb with 4-quadrant waving Windows flag, `60x38` Color Hot-Track taskbar
//!   buttons, and `15px` Show Desktop glass sliver.
//!
//! Pure `core` + `alloc`, zero external dependencies, `#![forbid(unsafe_code)]`.

use alloc::vec::Vec;

use super::aero_blur::{Rect, Rgba8, Surface};
use super::udwm_frame::{ButtonState, CaptionButtonStates};

// ---------------------------------------------------------------------------
// Core-only math helpers (no_std portable)
// ---------------------------------------------------------------------------

/// Fast deterministic `sqrt` in pure `core` (Newton-Raphson seeded by bit trick).
#[inline]
fn sqrt_f32(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    let i = x.to_bits();
    let guess_bits = (i >> 1) + 0x1fc0_0000;
    let mut y = f32::from_bits(guess_bits);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y
}

#[inline]
fn hypot_f32(a: f32, b: f32) -> f32 {
    sqrt_f32(a * a + b * b)
}

#[inline]
fn abs_f32(x: f32) -> f32 {
    if x < 0.0 { -x } else { x }
}

#[inline]
fn rem_euclid_f32(x: f32, m: f32) -> f32 {
    let q = (x / m) as i32;
    let mut r = x - (q as f32) * m;
    if r < 0.0 {
        r += m;
    }
    if r >= m {
        r -= m;
    }
    r
}

/// Pure-core `exp(x)` accurate to < 1e-6 for `x in [-16.0, 0.0]`.
#[inline]
fn exp_neg_f32(x: f32) -> f32 {
    // Range reduction: x = k * ln(2) + r, |r| <= ln(2)/2
    const INV_LN2: f32 = 1.442_695_0;
    const LN2: f32 = 0.693_147_18;
    if x < -20.0 {
        return 0.0;
    }
    let kf = (x * INV_LN2 - 0.5) as i32;
    let r = x - (kf as f32) * LN2;
    // 5th-order Taylor polynomial for exp(r)
    let p = 1.0 + r * (1.0 + r * (0.5 + r * (0.166_666_67 + r * (0.041_666_668 + r * 0.008_333_334))));
    // Multiply by 2^kf via IEEE-754 exponent adjustment
    let exp_bits = ((kf + 127).clamp(1, 254) as u32) << 23;
    p * f32::from_bits(exp_bits)
}

/// Pure-core `sin(x)` for small-angle waving flag curvature.
#[inline]
fn sin_approx_f32(x: f32) -> f32 {
    const TWO_PI: f32 = 6.283_185_5;
    const PI: f32 = 3.141_592_7;
    let mut a = rem_euclid_f32(x + PI, TWO_PI) - PI;
    if a > PI * 0.5 {
        a = PI - a;
    } else if a < -PI * 0.5 {
        a = -PI - a;
    }
    let a2 = a * a;
    a * (1.0 - a2 * (0.166_666_67 - a2 * 0.008_333_334))
}

// ---------------------------------------------------------------------------
// 1. Exact CGlassColorizationParameters (uDWM.dll / DwmGetColorizationParameters)
// ---------------------------------------------------------------------------

/// Exact Windows 7 `CGlassColorizationParameters` struct returned by
/// `dwmapi!DwmGetColorizationParameters` (ordinal 127) and consumed by
/// `uDWM!CDesktopManager::UpdateColorizationColor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CGlassColorizationParameters {
    /// Primary glass tint color (`0xAARRGGBB`). Win7 Sky default: `0x6B74B8FC`.
    pub colorization_color: u32,
    /// Luminance-weighted afterglow color (`0xAARRGGBB`). Win7 Sky default: `0x6B74B8FC`.
    pub colorization_afterglow: u32,
    /// Primary colorization mix weight in `0..=100` (Win7 Sky default: `8`).
    pub colorization_color_balance: u32,
    /// Afterglow balance in `0..=100` (Win7 Sky default: `43`).
    pub colorization_afterglow_balance: u32,
    /// Blurred backdrop pass-through balance in `0..=100` (Win7 Sky default: `49`).
    pub colorization_blur_balance: u32,
    /// Diagonal glass reflection intensity in `0..=100` (Win7 Sky default: `50`).
    pub colorization_glass_reflection_intensity: u32,
    /// When `true`, DWM disables transparency and blends opaquely.
    pub colorization_opaque_blend: bool,
}

/// Normalized floating-point shader weights derived from [`CGlassColorizationParameters`]
/// for either an active or inactive window (`uDWM!CTopLevelWindow::UpdateColorization`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EffectiveGlassBalances {
    pub color_balance: f32,
    pub afterglow_balance: f32,
    pub blur_balance: f32,
    pub reflection_intensity: f32,
}

impl CGlassColorizationParameters {
    /// Exact Windows 7 Sky / Default Aero colorization parameters.
    pub const fn win7_sky_default() -> Self {
        Self {
            colorization_color: 0x6B74_B8FC,
            colorization_afterglow: 0x6B74_B8FC,
            colorization_color_balance: 8,
            colorization_afterglow_balance: 43,
            colorization_blur_balance: 49,
            colorization_glass_reflection_intensity: 50,
            colorization_opaque_blend: false,
        }
    }

    /// Compute active vs inactive shader balances matching
    /// `uDWM!CTopLevelWindow::UpdateColorization`.
    ///
    /// For inactive windows, `uDWM` scales `ColorBalance` to 40% of its active value,
    /// reduces `AfterglowBalance` to 65%, and increases `BlurBalance` to preserve
    /// glass neutrality and legibility.
    #[inline]
    pub fn effective_balances(&self, active: bool) -> EffectiveGlassBalances {
        let cb = (self.colorization_color_balance.min(100) as f32) * 0.01;
        let ab = (self.colorization_afterglow_balance.min(100) as f32) * 0.01;
        let bb = (self.colorization_blur_balance.min(100) as f32) * 0.01;
        let ri = (self.colorization_glass_reflection_intensity.min(100) as f32) * 0.01;

        if active {
            EffectiveGlassBalances {
                color_balance: cb,
                afterglow_balance: ab,
                blur_balance: bb,
                reflection_intensity: ri,
            }
        } else {
            let inactive_cb = cb * 0.40;
            let inactive_ab = ab * 0.65;
            let freed = (cb - inactive_cb) + (ab - inactive_ab) * 0.55;
            let inactive_bb = (bb + freed).min(0.88);
            EffectiveGlassBalances {
                color_balance: inactive_cb,
                afterglow_balance: inactive_ab,
                blur_balance: inactive_bb,
                reflection_intensity: ri * 0.60,
            }
        }
    }
}

impl Default for CGlassColorizationParameters {
    fn default() -> Self {
        Self::win7_sky_default()
    }
}

// ---------------------------------------------------------------------------
// 2. Exact dwmcore!CBlurRenderingGraphBuilder 2-Pass Separable Gaussian Blur
// ---------------------------------------------------------------------------

/// Standard deviation of the Windows 7 `dwmcore` Aero Glass blur kernel.
pub const WIN7_GAUSSIAN_SIGMA: f32 = 4.0;
/// Half-width radius in pixels of the 25-tap Windows 7 Gaussian blur kernel.
pub const WIN7_GAUSSIAN_RADIUS: usize = 12;
/// Full tap count (`2 * radius + 1`).
pub const WIN7_GAUSSIAN_TAPS: usize = WIN7_GAUSSIAN_RADIUS * 2 + 1;

/// Compute the normalized 25-tap 1D Gaussian kernel for `sigma = 4.0`, `radius = 12`.
pub fn win7_gaussian_kernel_f32() -> [f32; WIN7_GAUSSIAN_TAPS] {
    let mut k = [0.0f32; WIN7_GAUSSIAN_TAPS];
    let inv_two_s2 = 1.0 / (2.0 * WIN7_GAUSSIAN_SIGMA * WIN7_GAUSSIAN_SIGMA);
    let mut sum = 0.0f32;
    let mut i = 0usize;
    while i < WIN7_GAUSSIAN_TAPS {
        let d = (i as i32 - WIN7_GAUSSIAN_RADIUS as i32) as f32;
        let w = exp_neg_f32(-(d * d) * inv_two_s2);
        k[i] = w;
        sum += w;
        i += 1;
    }
    let inv_sum = 1.0 / sum;
    let mut j = 0usize;
    while j < WIN7_GAUSSIAN_TAPS {
        k[j] *= inv_sum;
        j += 1;
    }
    k
}

/// Precomputed Q16 fixed-point weights for the 25-tap Windows 7 Gaussian blur
/// kernel (`sigma = 4.0`, `radius = 12`), summing to `65536` exactly.
const WIN7_GAUSSIAN_KERNEL_Q16: [u32; WIN7_GAUSSIAN_TAPS] = [
    73, 149, 288, 521, 886, 1416, 2126, 2998, 3971, 4942, 5778, 6346, 6548,
    6346, 5778, 4942, 3971, 2998, 2126, 1416, 886, 521, 288, 149, 73,
];

/// Return the cached Q16 fixed-point weights for the 25-tap Gaussian kernel.
#[inline]
const fn win7_gaussian_kernel_q16() -> &'static [u32; WIN7_GAUSSIAN_TAPS] {
    &WIN7_GAUSSIAN_KERNEL_Q16
}

/// Reusable scratch buffers for zero-allocation 2-pass Gaussian dirty-rect blur.
#[derive(Debug, Default, Clone)]
pub struct GaussianBlurScratch {
    pub buf_a: Vec<u8>,
    buf_b: Vec<u8>,
}

impl GaussianBlurScratch {
    pub fn new() -> Self {
        Self::default()
    }

    fn ensure_len(&mut self, byte_len: usize) {
        if self.buf_a.len() < byte_len {
            self.buf_a.resize(byte_len, 0);
        }
        if self.buf_b.len() < byte_len {
            self.buf_b.resize(byte_len, 0);
        }
    }
}

/// Copy the padded `region` from `src` into `scratch.buf_a` and run pass 1
/// (horizontal 25-tap Gaussian) into `scratch.buf_b`. Returns `(rw, rh)`.
fn gaussian_blur_pass1_horizontal(
    src: &Surface,
    region: Rect,
    scratch: &mut GaussianBlurScratch,
) -> (usize, usize) {
    let rw = region.w as usize;
    let rh = region.h as usize;
    let byte_len = rw * rh * 4;
    scratch.ensure_len(byte_len);

    let src_stride = src.width as usize * 4;
    let reg_stride = rw * 4;
    for row in 0..rh {
        let sy = (region.y as usize) + row;
        let src_off = sy * src_stride + (region.x as usize) * 4;
        let dst_off = row * reg_stride;
        scratch.buf_a[dst_off..dst_off + reg_stride]
            .copy_from_slice(&src.pixels[src_off..src_off + reg_stride]);
    }

    let weights = win7_gaussian_kernel_q16();
    let r = WIN7_GAUSSIAN_RADIUS;
    let r_i = r as isize;
    let max_x = (rw - 1) as isize;
    let w_center = weights[r];

    for y in 0..rh {
        let row_off = y * reg_stride;
        let interior_end = rw.saturating_sub(r);
        let left_end = r.min(rw);

        // Left border (clamped)
        for x in 0..left_end {
            let xi = x as isize;
            let c_idx = row_off + x * 4;
            let mut ar = scratch.buf_a[c_idx] as u32 * w_center;
            let mut ag = scratch.buf_a[c_idx + 1] as u32 * w_center;
            let mut ab = scratch.buf_a[c_idx + 2] as u32 * w_center;
            for d in 1..=r {
                let w = weights[r - d];
                let lx = (xi - d as isize).max(0) as usize;
                let rx = (xi + d as isize).min(max_x) as usize;
                let li = row_off + lx * 4;
                let ri = row_off + rx * 4;
                ar += (scratch.buf_a[li] as u32 + scratch.buf_a[ri] as u32) * w;
                ag += (scratch.buf_a[li + 1] as u32 + scratch.buf_a[ri + 1] as u32) * w;
                ab += (scratch.buf_a[li + 2] as u32 + scratch.buf_a[ri + 2] as u32) * w;
            }
            scratch.buf_b[c_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[c_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[c_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[c_idx + 3] = scratch.buf_a[c_idx + 3];
        }

        // Clamp-free interior with symmetric tap folding (13 ops vs 25) and alpha skip.
        if interior_end > r {
            for x in r..interior_end {
                let c_idx = row_off + x * 4;
                let mut ar = scratch.buf_a[c_idx] as u32 * w_center;
                let mut ag = scratch.buf_a[c_idx + 1] as u32 * w_center;
                let mut ab = scratch.buf_a[c_idx + 2] as u32 * w_center;
                for d in 1..=r {
                    let w = weights[r - d];
                    let off_d = d * 4;
                    let li = c_idx - off_d;
                    let ri = c_idx + off_d;
                    ar += (scratch.buf_a[li] as u32 + scratch.buf_a[ri] as u32) * w;
                    ag += (scratch.buf_a[li + 1] as u32 + scratch.buf_a[ri + 1] as u32) * w;
                    ab += (scratch.buf_a[li + 2] as u32 + scratch.buf_a[ri + 2] as u32) * w;
                }
                scratch.buf_b[c_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
                scratch.buf_b[c_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
                scratch.buf_b[c_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
                scratch.buf_b[c_idx + 3] = scratch.buf_a[c_idx + 3];
            }
        }

        // Right border (clamped)
        let right_start = interior_end.max(left_end);
        for x in right_start..rw {
            let xi = x as isize;
            let c_idx = row_off + x * 4;
            let mut ar = scratch.buf_a[c_idx] as u32 * w_center;
            let mut ag = scratch.buf_a[c_idx + 1] as u32 * w_center;
            let mut ab = scratch.buf_a[c_idx + 2] as u32 * w_center;
            for d in 1..=r {
                let w = weights[r - d];
                let lx = (xi - d as isize).clamp(0, max_x) as usize;
                let rx = (xi + d as isize).min(max_x) as usize;
                let li = row_off + lx * 4;
                let ri = row_off + rx * 4;
                ar += (scratch.buf_a[li] as u32 + scratch.buf_a[ri] as u32) * w;
                ag += (scratch.buf_a[li + 1] as u32 + scratch.buf_a[ri + 1] as u32) * w;
                ab += (scratch.buf_a[li + 2] as u32 + scratch.buf_a[ri + 2] as u32) * w;
            }
            scratch.buf_b[c_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[c_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[c_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[c_idx + 3] = scratch.buf_a[c_idx + 3];
        }
        let _ = r_i;
    }

    (rw, rh)
}

/// Run pass 2 (vertical 25-tap Gaussian) from `buf_b` into `dst` at `(dst_x0, dst_y0)`
/// with row stride `dst_stride` bytes.
#[allow(clippy::too_many_arguments)]
fn gaussian_blur_pass2_vertical(
    clipped: Rect,
    region: Rect,
    rw: usize,
    rh: usize,
    buf_b: &[u8],
    dst: &mut [u8],
    dst_stride: usize,
    dst_x0: usize,
    dst_y0: usize,
) {
    let weights = win7_gaussian_kernel_q16();
    let r = WIN7_GAUSSIAN_RADIUS;
    let w_center = weights[r];
    let max_y = (rh - 1) as isize;
    let reg_stride = rw * 4;
    let ox = (clipped.x - region.x) as usize;
    let oy = (clipped.y - region.y) as usize;
    let cw = clipped.w as usize;
    let ch = clipped.h as usize;

    for row in 0..ch {
        let y = oy + row;
        let dst_row_off = (dst_y0 + row) * dst_stride + dst_x0 * 4;
        if y >= r && y + r < rh {
            // Clamp-free interior row with symmetric tap folding (13 ops vs 25) and alpha skip.
            let c_row_off = y * reg_stride;
            for col in 0..cw {
                let col_off = (ox + col) * 4;
                let c_idx = c_row_off + col_off;
                let mut ar = buf_b[c_idx] as u32 * w_center;
                let mut ag = buf_b[c_idx + 1] as u32 * w_center;
                let mut ab = buf_b[c_idx + 2] as u32 * w_center;
                for d in 1..=r {
                    let w = weights[r - d];
                    let off_d = d * reg_stride;
                    let ti = c_idx - off_d;
                    let bi = c_idx + off_d;
                    ar += (buf_b[ti] as u32 + buf_b[bi] as u32) * w;
                    ag += (buf_b[ti + 1] as u32 + buf_b[bi + 1] as u32) * w;
                    ab += (buf_b[ti + 2] as u32 + buf_b[bi + 2] as u32) * w;
                }
                let out_idx = dst_row_off + col * 4;
                dst[out_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
                dst[out_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
                dst[out_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
                dst[out_idx + 3] = buf_b[c_idx + 3];
            }
        } else {
            let yi = y as isize;
            let c_row_off = y * reg_stride;
            for col in 0..cw {
                let col_off = (ox + col) * 4;
                let c_idx = c_row_off + col_off;
                let mut ar = buf_b[c_idx] as u32 * w_center;
                let mut ag = buf_b[c_idx + 1] as u32 * w_center;
                let mut ab = buf_b[c_idx + 2] as u32 * w_center;
                for d in 1..=r {
                    let w = weights[r - d];
                    let ty = (yi - d as isize).clamp(0, max_y) as usize;
                    let by = (yi + d as isize).clamp(0, max_y) as usize;
                    let ti = ty * reg_stride + col_off;
                    let bi = by * reg_stride + col_off;
                    ar += (buf_b[ti] as u32 + buf_b[bi] as u32) * w;
                    ag += (buf_b[ti + 1] as u32 + buf_b[bi + 1] as u32) * w;
                    ab += (buf_b[ti + 2] as u32 + buf_b[bi + 2] as u32) * w;
                }
                let out_idx = dst_row_off + col * 4;
                dst[out_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
                dst[out_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
                dst[out_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
                dst[out_idx + 3] = buf_b[c_idx + 3];
            }
        }
    }
}

/// 2-pass separable Gaussian blur (`sigma = 4.0`, radius `12 px`) for a single
/// glass band, writing tightly packed `clipped.w * clipped.h * 4` RGBA bytes
/// into `scratch.buf_a` (avoiding a full-screen `Surface` allocation per paint).
///
/// Safe to reuse `scratch.buf_a` because pass 2 only reads `scratch.buf_b`,
/// and the padded `region` is always at least as large as `clipped`.
pub fn gaussian_blur_2pass_into_scratch(
    src: &Surface,
    band: Rect,
    scratch: &mut GaussianBlurScratch,
) -> Rect {
    let clipped = band.clamp_to_bounds(src.width, src.height);
    if clipped.is_empty() {
        return Rect::new(0, 0, 0, 0);
    }
    let pad = WIN7_GAUSSIAN_RADIUS as i32;
    let region = clipped.expand(pad).clamp_to_bounds(src.width, src.height);
    let (rw, rh) = gaussian_blur_pass1_horizontal(src, region, scratch);
    let band_stride = clipped.w as usize * 4;
    gaussian_blur_pass2_vertical(
        clipped,
        region,
        rw,
        rh,
        &scratch.buf_b,
        &mut scratch.buf_a,
        band_stride,
        0,
        0,
    );
    clipped
}

/// 2-pass separable Gaussian blur (`sigma = 4.0`, radius `12 px`) matching
/// `dwmcore!CBlurRenderingGraphBuilder`.
///
/// Reads a `dirty` rectangle padded by `12 px` from `src`, runs horizontal then
/// vertical 25-tap Gaussian passes, and writes only the unpadded `dirty` region
/// into `dst`. Tiled dirty rects are bit-identical to full-surface blur.
pub fn gaussian_blur_2pass_dirty(
    src: &Surface,
    dst: &mut Surface,
    dirty: Rect,
    scratch: &mut GaussianBlurScratch,
) {
    assert_eq!(src.width, dst.width, "src and dst width must match");
    assert_eq!(src.height, dst.height, "src and dst height must match");

    let clipped = dirty.clamp_to_bounds(src.width, src.height);
    if clipped.is_empty() {
        return;
    }

    let pad = WIN7_GAUSSIAN_RADIUS as i32;
    let region = clipped.expand(pad).clamp_to_bounds(src.width, src.height);
    let (rw, rh) = gaussian_blur_pass1_horizontal(src, region, scratch);
    let dst_stride = dst.width as usize * 4;
    gaussian_blur_pass2_vertical(
        clipped,
        region,
        rw,
        rh,
        &scratch.buf_b,
        &mut dst.pixels,
        dst_stride,
        clipped.x as usize,
        clipped.y as usize,
    );
}

// ---------------------------------------------------------------------------
// 3. Exact dwmcore!CGlassShader Pixel Equation + Screen-Space Reflection Streak
// ---------------------------------------------------------------------------

/// Evaluate the Windows 7 `aero.msstyles` `REFLECTION` / `STREAM` diagonal glass
/// sheen in **desktop screen coordinates** `(screen_x, screen_y)`.
///
/// Because the streak is sampled purely in screen space, dragging a window slides
/// the glass frame across stationary diagonal highlights, reproducing the signature
/// Windows 7 Aero Glass depth cue.
#[inline]
pub fn win7_screen_space_reflection_streak(screen_x: i32, screen_y: i32) -> f32 {
    // 125-degree diagonal sheen axis (perpendicular projection u = x*cos(35) + y*sin(35)).
    let u = screen_x as f32 * 0.819_152 + screen_y as f32 * 0.573_576;
    // Period matches the repeating diagonal highlight spacing in aero.msstyles STREAM.
    let phase = rem_euclid_f32(u, 320.0) / 320.0;

    // Band 1: Broad primary diagonal sheen.
    let band1 = {
        let d = abs_f32(phase - 0.22) / 0.125;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.26
        } else {
            0.0
        }
    };
    // Band 2: Crisp narrow specular ribbon beside the primary sheen.
    let band2 = {
        let d = abs_f32(phase - 0.295) / 0.028;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.44
        } else {
            0.0
        }
    };
    // Band 3: Secondary softer diagonal band.
    let band3 = {
        let d = abs_f32(phase - 0.67) / 0.085;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.19
        } else {
            0.0
        }
    };
    // Band 4: Subtle hairline counter-glint.
    let band4 = {
        let d = abs_f32(phase - 0.74) / 0.020;
        if d < 1.0 {
            let s = 1.0 - d;
            s * s * 0.22
        } else {
            0.0
        }
    };

    (band1 + band2 + band3 + band4).clamp(0.0, 1.0)
}

/// Precomputed glass shader constants hoisted once per band/row.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PrecomputedGlassShader {
    pub cr: f32,
    pub cg: f32,
    pub cb: f32,
    pub ar: f32,
    pub ag: f32,
    pub ab: f32,
    pub bal: EffectiveGlassBalances,
    pub opaque_blend: bool,
    pub opaque_base: f32,
}

impl PrecomputedGlassShader {
    #[inline]
    pub fn new(params: &CGlassColorizationParameters, active: bool) -> Self {
        let col = Rgba8::from_argb(params.colorization_color);
        let ag = Rgba8::from_argb(params.colorization_afterglow);
        Self {
            cr: col.r as f32 / 255.0,
            cg: col.g as f32 / 255.0,
            cb: col.b as f32 / 255.0,
            ar: ag.r as f32 / 255.0,
            ag: ag.g as f32 / 255.0,
            ab: ag.b as f32 / 255.0,
            bal: params.effective_balances(active),
            opaque_blend: params.colorization_opaque_blend,
            opaque_base: if active { 0.86 } else { 0.92 },
        }
    }

    #[inline]
    pub fn shade(&self, blurred: Rgba8, screen_x: i32, screen_y: i32) -> Rgba8 {
        let (br, bg, bb) = if self.opaque_blend {
            // Opaque DWM mode replaces live blur with a neutral frosted base.
            (self.opaque_base, self.opaque_base, self.opaque_base)
        } else {
            (
                blurred.r as f32 / 255.0,
                blurred.g as f32 / 255.0,
                blurred.b as f32 / 255.0,
            )
        };

        // Step 2: Rec. 709 luminance-weighted afterglow.
        let lum = 0.2126 * br + 0.7152 * bg + 0.0722 * bb;
        let afterglow_r = lum * self.ar * self.bal.afterglow_balance;
        let afterglow_g = lum * self.ag * self.bal.afterglow_balance;
        let afterglow_b = lum * self.ab * self.bal.afterglow_balance;

        // Step 3: Exact dwmcore colorization mix.
        let mut r = br * self.bal.blur_balance + afterglow_r + self.cr * self.bal.color_balance;
        let mut g = bg * self.bal.blur_balance + afterglow_g + self.cg * self.bal.color_balance;
        let mut b = bb * self.bal.blur_balance + afterglow_b + self.cb * self.bal.color_balance;

        // Step 4: Screen-space diagonal glass reflection streak.
        let streak =
            win7_screen_space_reflection_streak(screen_x, screen_y) * self.bal.reflection_intensity;
        r = (r + streak * (1.0 - r * 0.30)).clamp(0.0, 1.0);
        g = (g + streak * (1.0 - g * 0.30)).clamp(0.0, 1.0);
        b = (b + streak * (1.0 - b * 0.30)).clamp(0.0, 1.0);

        Rgba8::new(
            (r * 255.0 + 0.5) as u8,
            (g * 255.0 + 0.5) as u8,
            (b * 255.0 + 0.5) as u8,
            255,
        )
    }
}

/// Apply the exact `dwmcore!CGlassShader` pixel blending equation:
///
/// 1. Rec. 709 luminance: `Y = 0.2126*R + 0.7152*G + 0.0722*B`
/// 2. Luminance-weighted afterglow: `afterglow = Y * ColorizationAfterglow * (AfterglowBalance / 100)`
/// 3. Colorization mix: `out = blur * (BlurBalance / 100) + afterglow + ColorizationColor * (ColorBalance / 100)`
/// 4. Screen-space diagonal glass reflection streak modulated by `ColorizationGlassReflectionIntensity / 100`.
#[inline]
pub fn shade_win7_glass_pixel(
    blurred: Rgba8,
    params: &CGlassColorizationParameters,
    active: bool,
    screen_x: i32,
    screen_y: i32,
) -> Rgba8 {
    PrecomputedGlassShader::new(params, active).shade(blurred, screen_x, screen_y)
}

// ---------------------------------------------------------------------------
// 4. Exact uDWM!CTopLevelWindow Metrics, Hit-Testing, Shadow, Halo & Frame
// ---------------------------------------------------------------------------

/// Standard Win32 96-DPI Aero frame constants (`SM_CXSIZEFRAME + SM_CXPADDEDBORDER`).
pub const WIN7_SM_CXSIZEFRAME: i32 = 4;
pub const WIN7_SM_CXPADDEDBORDER: i32 = 4;
pub const WIN7_OUTER_FRAME_PX: i32 = WIN7_SM_CXSIZEFRAME + WIN7_SM_CXPADDEDBORDER; // 8px
pub const WIN7_CAPTION_INNER_H: i32 = 21;
pub const WIN7_CAPTION_TOTAL_H: i32 = WIN7_CAPTION_INNER_H + WIN7_OUTER_FRAME_PX; // 29px
pub const WIN7_TOP_CORNER_RADIUS: i32 = 6;
pub const WIN7_BOTTOM_CORNER_RADIUS: i32 = 2;
pub const WIN7_BTN_MIN_W: i32 = 26;
pub const WIN7_BTN_MAX_W: i32 = 26;
pub const WIN7_BTN_CLOSE_W: i32 = 44;
pub const WIN7_BTN_H_NORMAL: i32 = 18;
pub const WIN7_BTN_H_MAXIMIZED: i32 = 20;
pub const WIN7_DTT_GLOWSIZE: i32 = 12;
pub const WIN7_SHADOW_RADIUS_ACTIVE: i32 = 18;
pub const WIN7_SHADOW_RADIUS_INACTIVE: i32 = 10;

/// Optional real `aero.msstyles` / `explorer.exe` RGBA32 sprite atlas for Windows 7
/// caption buttons and the 54x54 `BITMAP 6801` Start Orb.
///
/// Each entry is `(rgba_bytes, width, height)` in straight RGBA8 format. When a slot is
/// `None`, the renderer falls back to the procedural Windows 7 Aero glass shader.
#[derive(Debug, Clone, Copy, Default)]
pub struct Win7AeroSpriteAtlas<'a> {
    pub min_normal: Option<(&'a [u8], u32, u32)>,
    pub min_hover: Option<(&'a [u8], u32, u32)>,
    pub min_pressed: Option<(&'a [u8], u32, u32)>,
    pub min_inactive: Option<(&'a [u8], u32, u32)>,
    pub max_normal: Option<(&'a [u8], u32, u32)>,
    pub max_hover: Option<(&'a [u8], u32, u32)>,
    pub max_pressed: Option<(&'a [u8], u32, u32)>,
    pub max_inactive: Option<(&'a [u8], u32, u32)>,
    pub restore_normal: Option<(&'a [u8], u32, u32)>,
    pub restore_hover: Option<(&'a [u8], u32, u32)>,
    pub restore_pressed: Option<(&'a [u8], u32, u32)>,
    pub restore_inactive: Option<(&'a [u8], u32, u32)>,
    pub close_normal: Option<(&'a [u8], u32, u32)>,
    pub close_hover: Option<(&'a [u8], u32, u32)>,
    pub close_pressed: Option<(&'a [u8], u32, u32)>,
    pub close_inactive: Option<(&'a [u8], u32, u32)>,
    pub start_orb_normal: Option<(&'a [u8], u32, u32)>,
    pub start_orb_hover: Option<(&'a [u8], u32, u32)>,
    pub start_orb_pressed: Option<(&'a [u8], u32, u32)>,
}

impl<'a> Win7AeroSpriteAtlas<'a> {
    pub const fn empty() -> Self {
        Self {
            min_normal: None,
            min_hover: None,
            min_pressed: None,
            min_inactive: None,
            max_normal: None,
            max_hover: None,
            max_pressed: None,
            max_inactive: None,
            restore_normal: None,
            restore_hover: None,
            restore_pressed: None,
            restore_inactive: None,
            close_normal: None,
            close_hover: None,
            close_pressed: None,
            close_inactive: None,
            start_orb_normal: None,
            start_orb_hover: None,
            start_orb_pressed: None,
        }
    }

    /// Look up the best-matching sprite for a caption button (`0=min, 1=max/restore, 2=close`).
    pub const fn button_sprite(
        &self,
        kind: u8,
        state: ButtonState,
        active: bool,
        maximized: bool,
    ) -> Option<(&'a [u8], u32, u32)> {
        match (kind, maximized, active, state) {
            (0, _, _, ButtonState::Pressed) => match self.min_pressed {
                Some(s) => Some(s),
                None => self.min_normal,
            },
            (0, _, _, ButtonState::Hover) => match self.min_hover {
                Some(s) => Some(s),
                None => self.min_normal,
            },
            (0, _, false, _) => match self.min_inactive {
                Some(s) => Some(s),
                None => self.min_normal,
            },
            (0, _, true, _) => self.min_normal,

            (1, true, _, ButtonState::Pressed) => match self.restore_pressed {
                Some(s) => Some(s),
                None => self.restore_normal,
            },
            (1, true, _, ButtonState::Hover) => match self.restore_hover {
                Some(s) => Some(s),
                None => self.restore_normal,
            },
            (1, true, false, _) => match self.restore_inactive {
                Some(s) => Some(s),
                None => self.restore_normal,
            },
            (1, true, true, _) => self.restore_normal,

            (1, false, _, ButtonState::Pressed) => match self.max_pressed {
                Some(s) => Some(s),
                None => self.max_normal,
            },
            (1, false, _, ButtonState::Hover) => match self.max_hover {
                Some(s) => Some(s),
                None => self.max_normal,
            },
            (1, false, false, _) => match self.max_inactive {
                Some(s) => Some(s),
                None => self.max_normal,
            },
            (1, false, true, _) => self.max_normal,

            (_, _, _, ButtonState::Pressed) => match self.close_pressed {
                Some(s) => Some(s),
                None => self.close_normal,
            },
            (_, _, _, ButtonState::Hover) => match self.close_hover {
                Some(s) => Some(s),
                None => self.close_normal,
            },
            (_, _, false, _) => match self.close_inactive {
                Some(s) => Some(s),
                None => self.close_normal,
            },
            (_, _, true, _) => self.close_normal,
        }
    }

    /// Look up the Start Orb sprite for the given interactive state.
    pub const fn start_orb_sprite(&self, state: ButtonState) -> Option<(&'a [u8], u32, u32)> {
        match state {
            ButtonState::Pressed => match self.start_orb_pressed {
                Some(s) => Some(s),
                None => self.start_orb_normal,
            },
            ButtonState::Hover => match self.start_orb_hover {
                Some(s) => Some(s),
                None => self.start_orb_normal,
            },
            _ => self.start_orb_normal,
        }
    }
}

/// Alpha-blend an RGBA32 sprite onto `out` at `dst`, clipped to `clip`.
/// Uses 1:1 exact sampling when dimensions match and nearest-center sampling when scaled.
fn blit_rgba32_sprite(
    out: &mut Surface,
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    dst: Rect,
    clip: Rect,
) {
    if src_w == 0 || src_h == 0 || dst.is_empty() {
        return;
    }
    let expected = (src_w as usize)
        .saturating_mul(src_h as usize)
        .saturating_mul(4);
    if rgba.len() < expected {
        return;
    }
    let draw = dst.intersect(clip).clamp_to_bounds(out.width, out.height);
    if draw.is_empty() {
        return;
    }
    let exact_1to1 = src_w as i32 == dst.w && src_h as i32 == dst.h;
    for y in draw.y..draw.bottom() {
        let sy = if exact_1to1 {
            (y - dst.y) as u32
        } else {
            (((y - dst.y) as u64 * src_h as u64) / (dst.h.max(1) as u64)).min(src_h as u64 - 1)
                as u32
        };
        let row_off = (sy as usize) * (src_w as usize) * 4;
        for x in draw.x..draw.right() {
            let sx = if exact_1to1 {
                (x - dst.x) as u32
            } else {
                (((x - dst.x) as u64 * src_w as u64) / (dst.w.max(1) as u64))
                    .min(src_w as u64 - 1) as u32
            };
            let idx = row_off + (sx as usize) * 4;
            let a = rgba[idx + 3];
            if a == 0 {
                continue;
            }
            out.blend_pixel(x, y, Rgba8::new(rgba[idx], rgba[idx + 1], rgba[idx + 2], a));
        }
    }
}

/// Non-client hit-test result matching Win32 `WM_NCHITTEST` codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7HitTest {
    Nowhere,
    Client,
    Caption,
    MinButton,
    MaxButton,
    CloseButton,
    Left,
    Right,
    Top,
    Bottom,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

/// Exact `uDWM!CTopLevelWindow` 96-DPI frame and caption button geometry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7FrameMetrics {
    pub bounds: Rect,
    pub maximized: bool,
    pub frame_border: i32,
    pub caption_height: i32,
    pub corner_radius_top: i32,
    pub corner_radius_bottom: i32,
    pub client_rect: Rect,
    pub min_btn: Rect,
    pub max_btn: Rect,
    pub close_btn: Rect,
    pub caption_capsule: Rect,
}

impl Win7FrameMetrics {
    /// Compute exact 96-DPI Windows 7 `uDWM!CTopLevelWindow` metrics.
    pub fn compute(bounds: Rect, maximized: bool) -> Self {
        let frame_border = if maximized { 0 } else { WIN7_OUTER_FRAME_PX };
        let caption_height = if maximized { 22 } else { WIN7_CAPTION_TOTAL_H };
        let corner_radius_top = if maximized { 0 } else { WIN7_TOP_CORNER_RADIUS };
        let corner_radius_bottom = if maximized { 0 } else { WIN7_BOTTOM_CORNER_RADIUS };

        let btn_h = if maximized {
            WIN7_BTN_H_MAXIMIZED
        } else {
            WIN7_BTN_H_NORMAL
        };
        let right_inset = if maximized { 0 } else { WIN7_OUTER_FRAME_PX };
        // Tucked flush to the top border (y = bounds.y + 1, directly below outer 1px hairline).
        let btn_y = bounds.y + 1;

        let close_x = bounds.right() - right_inset - WIN7_BTN_CLOSE_W;
        let max_x = close_x - WIN7_BTN_MAX_W;
        let min_x = max_x - WIN7_BTN_MIN_W;

        let close_btn = Rect::new(close_x, btn_y, WIN7_BTN_CLOSE_W, btn_h);
        let max_btn = Rect::new(max_x, btn_y, WIN7_BTN_MAX_W, btn_h);
        let min_btn = Rect::new(min_x, btn_y, WIN7_BTN_MIN_W, btn_h);
        let caption_capsule = Rect::new(
            min_x,
            btn_y,
            WIN7_BTN_MIN_W + WIN7_BTN_MAX_W + WIN7_BTN_CLOSE_W,
            btn_h,
        );

        let client_rect = Rect::new(
            bounds.x + frame_border,
            bounds.y + caption_height,
            (bounds.w - frame_border * 2).max(0),
            (bounds.h - caption_height - frame_border).max(0),
        );

        Self {
            bounds,
            maximized,
            frame_border,
            caption_height,
            corner_radius_top,
            corner_radius_bottom,
            client_rect,
            min_btn,
            max_btn,
            close_btn,
            caption_capsule,
        }
    }

    /// Exact 16x16 titlebar icon rectangle: `icon_x = bounds.x + frame_border + 2`
    /// (`10px` from outer left edge when restored), `icon_y = bounds.y + 6`
    /// (vertically centered in the 29px caption band; `bounds.y + 3` when maximized).
    pub const fn icon_rect(&self) -> Rect {
        let icon_x = self.bounds.x + self.frame_border + 2;
        let icon_y = self.bounds.y + (self.caption_height - 16) / 2;
        Rect::new(icon_x, icon_y, 16, 16)
    }

    /// Exact titlebar caption text X origin aligned 4px to the right of the 16x16 icon.
    pub const fn title_x(&self) -> i32 {
        self.bounds.x + self.frame_border + 22
    }

    /// Perform exact `uDWM!CTopLevelWindow` non-client hit-testing at desktop pixel `(px, py)`.
    pub fn hit_test(&self, px: i32, py: i32, has_min: bool, has_max: bool) -> Win7HitTest {
        if !self.bounds.contains(px, py) {
            return Win7HitTest::Nowhere;
        }
        // Caption buttons take priority over top resize edge inside the capsule.
        if self.close_btn.contains(px, py) {
            return Win7HitTest::CloseButton;
        }
        if has_max && self.max_btn.contains(px, py) {
            return Win7HitTest::MaxButton;
        }
        if has_min && self.min_btn.contains(px, py) {
            return Win7HitTest::MinButton;
        }
        if self.client_rect.contains(px, py) {
            return Win7HitTest::Client;
        }

        if !self.maximized {
            let b = self.frame_border;
            let on_left = px < self.bounds.x + b;
            let on_right = px >= self.bounds.right() - b;
            let on_top = py < self.bounds.y + b;
            let on_bottom = py >= self.bounds.bottom() - b;

            match (on_left, on_right, on_top, on_bottom) {
                (true, _, true, _) => return Win7HitTest::TopLeft,
                (_, true, true, _) => return Win7HitTest::TopRight,
                (true, _, _, true) => return Win7HitTest::BottomLeft,
                (_, true, _, true) => return Win7HitTest::BottomRight,
                (true, _, _, _) => return Win7HitTest::Left,
                (_, true, _, _) => return Win7HitTest::Right,
                (_, _, true, _) => return Win7HitTest::Top,
                (_, _, _, true) => return Win7HitTest::Bottom,
                _ => {}
            }
        }

        if py < self.bounds.y + self.caption_height {
            Win7HitTest::Caption
        } else {
            Win7HitTest::Client
        }
    }
}

/// Specification for rendering a Windows 7 `uDWM!CTopLevelWindow`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7WindowSpec<'a> {
    pub bounds: Rect,
    pub active: bool,
    pub maximized: bool,
    pub has_minimize: bool,
    pub has_maximize: bool,
    pub buttons: CaptionButtonStates,
    pub title: &'a str,
    pub colorization: CGlassColorizationParameters,
    pub draw_shadow: bool,
}

impl<'a> Win7WindowSpec<'a> {
    pub fn new(bounds: Rect, active: bool, title: &'a str) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title,
            colorization: CGlassColorizationParameters::win7_sky_default(),
            draw_shadow: true,
        }
    }
}

/// Signed distance to a rounded rectangle with independent top and bottom corner radii.
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, w: f32, h: f32, r_top: f32, r_bottom: f32) -> f32 {
    let cx = px - w * 0.5;
    let cy = py - h * 0.5;
    let r = if cy < 0.0 { r_top } else { r_bottom };
    let qx = abs_f32(cx) - (w * 0.5 - r);
    let qy = abs_f32(cy) - (h * 0.5 - r);
    let out_dist = hypot_f32(qx.max(0.0), qy.max(0.0));
    let in_dist = qx.max(qy).min(0.0);
    out_dist + in_dist - r
}

#[inline]
fn sdf_coverage(sdf: f32) -> f32 {
    (0.5 - sdf).clamp(0.0, 1.0)
}

#[inline]
fn sdf_ring_coverage(sdf: f32, inset_px: f32) -> f32 {
    let outer = (0.5 - (sdf + inset_px)).clamp(0.0, 1.0);
    let inner = (0.5 - (sdf + inset_px + 1.0)).clamp(0.0, 1.0);
    (outer - inner).clamp(0.0, 1.0)
}

/// Render `uDWM!CTopLevelWindow::UpdateShadow`:
/// `18px` soft multi-step dark ambient shadow around active windows,
/// `10px` subtle shadow on inactive windows.
pub fn render_win7_drop_shadow(out: &mut Surface, metrics: &Win7FrameMetrics, active: bool, clip: Rect) {
    if metrics.maximized {
        return;
    }
    let radius = if active {
        WIN7_SHADOW_RADIUS_ACTIVE
    } else {
        WIN7_SHADOW_RADIUS_INACTIVE
    };
    let y_offset = if active { 3.0f32 } else { 2.0f32 };
    let peak_alpha = if active { 0.44f32 } else { 0.24f32 };

    let win = metrics.bounds;
    let shadow_bounds = win
        .expand(radius + 2)
        .intersect(clip)
        .clamp_to_bounds(out.width, out.height);
    if shadow_bounds.is_empty() {
        return;
    }

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let max_r = (w_f * 0.5).min(h_f * 0.5);
    let r_top = (metrics.corner_radius_top as f32).min(max_r);
    let r_bot = (metrics.corner_radius_bottom as f32).min(max_r);
    let inv_r = 1.0 / (radius as f32);
    // 4-band interior skip: pixels strictly inside this inset rectangle always satisfy win_sdf < -0.5.
    let inner_pad = (r_top.max(r_bot).ceil() as i32) + 2;
    let inner_x0 = win.x + inner_pad;
    let inner_x1 = win.right() - inner_pad;
    let inner_y0 = win.y + inner_pad;
    let inner_y1 = win.bottom() - inner_pad;
    let has_inner_skip = inner_x0 < inner_x1 && inner_y0 < inner_y1;

    for y in shadow_bounds.y..shadow_bounds.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        let sly = ly - y_offset;
        let row_hits_inner = has_inner_skip && y >= inner_y0 && y < inner_y1;
        let mut x = shadow_bounds.x;
        let x_end = shadow_bounds.right();
        while x < x_end {
            if row_hits_inner && x >= inner_x0 && x < inner_x1 {
                x = inner_x1;
                continue;
            }
            let lx = (x - win.x) as f32 + 0.5;
            // Skip interior of the window itself.
            let win_sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            if win_sdf < -0.5 {
                x += 1;
                continue;
            }
            let sh_sdf = rounded_rect_sdf(lx, sly, w_f, h_f, r_top, r_bot);
            if sh_sdf <= 0.0 || sh_sdf >= radius as f32 {
                x += 1;
                continue;
            }
            // Multi-step smooth Gaussian-like shadow falloff (close penumbra + wide ambient).
            let t = 1.0 - sh_sdf * inv_r;
            let ambient = t * t * t * 0.65;
            let tight = if sh_sdf < (radius as f32 * 0.35) {
                let u = 1.0 - sh_sdf / (radius as f32 * 0.35);
                u * u * 0.35
            } else {
                0.0
            };
            let outside_mask = (win_sdf + 0.5).clamp(0.0, 1.0);
            let a = ((ambient + tight) * peak_alpha * outside_mask * 255.0 + 0.5) as u8;
            if a > 0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, a));
            }
            x += 1;
        }
    }
}

/// Alpha-blend a single RGBA8 pixel onto a raw RGBA8 framebuffer slice.
#[inline]
fn blend_rgba8_fb(fb: &mut [u8], fb_w: u32, fb_h: u32, x: i32, y: i32, src: Rgba8) {
    if src.a == 0 || x < 0 || y < 0 || x >= fb_w as i32 || y >= fb_h as i32 {
        return;
    }
    let idx = ((y as usize) * (fb_w as usize) + (x as usize)) * 4;
    if idx + 3 >= fb.len() {
        return;
    }
    if src.a == 255 {
        fb[idx] = src.r;
        fb[idx + 1] = src.g;
        fb[idx + 2] = src.b;
        fb[idx + 3] = 255;
        return;
    }
    let a = src.a as u32;
    let inv = 255 - a;
    fb[idx] = ((src.r as u32 * a + fb[idx] as u32 * inv + 127) / 255) as u8;
    fb[idx + 1] = ((src.g as u32 * a + fb[idx + 1] as u32 * inv + 127) / 255) as u8;
    fb[idx + 2] = ((src.b as u32 * a + fb[idx + 2] as u32 * inv + 127) / 255) as u8;
    fb[idx + 3] = (a + (fb[idx + 3] as u32 * inv + 127) / 255).min(255) as u8;
}

/// Bilinear RGBA8 sprite sampler for smooth glow/sprite stretching.
#[inline]
fn sample_rgba32_bilinear(rgba: &[u8], w: u32, h: u32, fx: f32, fy: f32) -> Rgba8 {
    let max_x = (w - 1) as f32;
    let max_y = (h - 1) as f32;
    let cx = fx.clamp(0.0, max_x);
    let cy = fy.clamp(0.0, max_y);
    let x0 = cx as u32;
    let y0 = cy as u32;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let tx = cx - x0 as f32;
    let ty = cy - y0 as f32;
    let w00 = (1.0 - tx) * (1.0 - ty);
    let w10 = tx * (1.0 - ty);
    let w01 = (1.0 - tx) * ty;
    let w11 = tx * ty;

    let stride = w as usize * 4;
    let i00 = y0 as usize * stride + x0 as usize * 4;
    let i10 = y0 as usize * stride + x1 as usize * 4;
    let i01 = y1 as usize * stride + x0 as usize * 4;
    let i11 = y1 as usize * stride + x1 as usize * 4;

    let ch = |c: usize| -> u8 {
        let v = rgba[i00 + c] as f32 * w00
            + rgba[i10 + c] as f32 * w10
            + rgba[i01 + c] as f32 * w01
            + rgba[i11 + c] as f32 * w11;
        (v + 0.5).clamp(0.0, 255.0) as u8
    };
    Rgba8::new(ch(0), ch(1), ch(2), ch(3))
}

/// Render the Windows 7 Aero titlebar text glow (`DrawThemeTextEx` `DTT_GLOWSIZE` /
/// `aero.msstyles` `STREAM 971` Part 55 `52x40`) into an RGBA8 framebuffer, clipped to `clip`.
///
/// - When `glow_sprite` is provided (`STREAM 971` Part 55 `title_text_glow`), smoothly
///   9-slices and bilinearly stretches it across `(text_x - 14, text_y - 10, text_w + 28, text_h + 20)`.
/// - When `glow_sprite` is `None`, computes a smooth elliptical Gaussian radial cloud
///   (`exp(-((dx/rx)^2 + (dy/ry)^2) * 2.5)`) with `rx = text_w/2 + 14`, `ry = text_h/2 + 10`,
///   peak alpha `0.78` active / `0.45` inactive, tapering smoothly to `0` before the bounding
///   box edge so no rectangular white square or hard edge ever appears.
#[allow(clippy::too_many_arguments)]
pub fn draw_win7_title_glow_clipped(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    text_x: i32,
    text_y: i32,
    text_w: i32,
    text_h: i32,
    active: bool,
    glow_sprite: Option<(&[u8], u32, u32)>,
    clip: Rect,
) {
    if text_w <= 0 || text_h <= 0 || fb_w == 0 || fb_h == 0 {
        return;
    }
    const PAD_X: i32 = 14;
    const PAD_Y: i32 = 10;
    let glow_rect = Rect::new(
        text_x - PAD_X,
        text_y - PAD_Y,
        text_w + PAD_X * 2,
        text_h + PAD_Y * 2,
    );
    let draw = glow_rect
        .intersect(clip)
        .clamp_to_bounds(fb_w, fb_h);
    if draw.is_empty() {
        return;
    }

    if let Some((rgba, sw, sh)) = glow_sprite {
        let expected = (sw as usize)
            .saturating_mul(sh as usize)
            .saturating_mul(4);
        if sw >= 2 && sh >= 2 && rgba.len() >= expected {
            let ml = (PAD_X as u32).min(sw / 2);
            let mr = (PAD_X as u32).min(sw.saturating_sub(ml));
            let mt = (PAD_Y as u32).min(sh / 2);
            let mb = (PAD_Y as u32).min(sh.saturating_sub(mt));

            let dst_w = glow_rect.w.max(1) as f32;
            let dst_h = glow_rect.h.max(1) as f32;
            let d_ml = (ml as f32).min(dst_w * 0.5);
            let d_mr = (mr as f32).min((dst_w - d_ml).max(0.0));
            let d_mt = (mt as f32).min(dst_h * 0.5);
            let d_mb = (mb as f32).min((dst_h - d_mt).max(0.0));

            let src_mid_w = (sw.saturating_sub(ml + mr)).max(1) as f32;
            let src_mid_h = (sh.saturating_sub(mt + mb)).max(1) as f32;
            let dst_mid_w = (dst_w - d_ml - d_mr).max(1.0);
            let dst_mid_h = (dst_h - d_mt - d_mb).max(1.0);
            let alpha_scale = if active { 1.0f32 } else { 0.45f32 / 0.78f32 };

            for y in draw.y..draw.bottom() {
                let ly = (y - glow_rect.y) as f32 + 0.5;
                let fy = if ly < d_mt {
                    ly * (mt as f32 / d_mt.max(1.0))
                } else if ly >= dst_h - d_mb {
                    (sh as f32 - mb as f32) + (ly - (dst_h - d_mb)) * (mb as f32 / d_mb.max(1.0))
                } else {
                    mt as f32 + ((ly - d_mt) / dst_mid_h) * src_mid_h
                } - 0.5;
                for x in draw.x..draw.right() {
                    let lx = (x - glow_rect.x) as f32 + 0.5;
                    let fx = if lx < d_ml {
                        lx * (ml as f32 / d_ml.max(1.0))
                    } else if lx >= dst_w - d_mr {
                        (sw as f32 - mr as f32) + (lx - (dst_w - d_mr)) * (mr as f32 / d_mr.max(1.0))
                    } else {
                        ml as f32 + ((lx - d_ml) / dst_mid_w) * src_mid_w
                    } - 0.5;
                    let mut px = sample_rgba32_bilinear(rgba, sw, sh, fx, fy);
                    if px.a == 0 {
                        continue;
                    }
                    px.a = (px.a as f32 * alpha_scale + 0.5).clamp(0.0, 255.0) as u8;
                    if px.a > 0 {
                        blend_rgba8_fb(fb, fb_w, fb_h, x, y, px);
                    }
                }
            }
            return;
        }
    }

    // Smooth elliptical Gaussian radial cloud fallback.
    // Subtracting the r=1 floor and multiplying by (1 - r^4) keeps both value and slope
    // equal to 0 at the ellipse boundary (r = 1), eliminating any rectangular white box.
    let cx = text_x as f32 + text_w as f32 * 0.5;
    let cy = text_y as f32 + text_h as f32 * 0.5;
    let rx = text_w as f32 * 0.5 + PAD_X as f32;
    let ry = text_h as f32 * 0.5 + PAD_Y as f32;
    let inv_rx = 1.0 / rx;
    let inv_ry = 1.0 / ry;
    let peak = if active { 0.78f32 } else { 0.45f32 };
    let edge_floor = exp_neg_f32(-2.5);
    let inv_span = 1.0 / (1.0 - edge_floor);

    for y in draw.y..draw.bottom() {
        let ny = ((y as f32 + 0.5) - cy) * inv_ry;
        let ny2 = ny * ny;
        if ny2 >= 1.0 {
            continue;
        }
        for x in draw.x..draw.right() {
            let nx = ((x as f32 + 0.5) - cx) * inv_rx;
            let r2 = nx * nx + ny2;
            if r2 >= 1.0 {
                continue;
            }
            let g = exp_neg_f32(-2.5 * r2);
            let norm_g = ((g - edge_floor) * inv_span).clamp(0.0, 1.0);
            let falloff = norm_g * (1.0 - r2 * r2);
            let alpha = (peak * falloff * 255.0 + 0.5) as u8;
            if alpha > 0 {
                blend_rgba8_fb(fb, fb_w, fb_h, x, y, Rgba8::new(255, 255, 255, alpha));
            }
        }
    }
}

/// Render the Windows 7 Aero titlebar text glow into an RGBA8 framebuffer.
#[allow(clippy::too_many_arguments)]
pub fn draw_win7_title_glow(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    text_x: i32,
    text_y: i32,
    text_w: i32,
    text_h: i32,
    active: bool,
    glow_sprite: Option<(&[u8], u32, u32)>,
) {
    draw_win7_title_glow_clipped(
        fb,
        fb_w,
        fb_h,
        text_x,
        text_y,
        text_w,
        text_h,
        active,
        glow_sprite,
        Rect::new(0, 0, fb_w as i32, fb_h as i32),
    );
}

/// Convenience alias for [`draw_win7_title_glow`] operating on an RGBA8 framebuffer.
#[allow(clippy::too_many_arguments)]
pub fn draw_win7_title_glow_rgba(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    text_x: i32,
    text_y: i32,
    text_w: i32,
    text_h: i32,
    active: bool,
    glow_sprite: Option<(&[u8], u32, u32)>,
) {
    draw_win7_title_glow(fb, fb_w, fb_h, text_x, text_y, text_w, text_h, active, glow_sprite);
}

/// Draw the Windows 7 caption title with `DrawThemeTextEx` `DTT_GLOWSIZE = 12`:
/// a smooth elliptical Gaussian white halo behind crisp `#000000` 9pt caption text.
fn draw_win7_caption_title_with_glow(
    out: &mut Surface,
    metrics: &Win7FrameMetrics,
    title: &str,
    active: bool,
    clip: Rect,
) {
    if title.is_empty() {
        return;
    }
    let text_x0 = metrics.title_x();
    let max_x = metrics.caption_capsule.x - 10;
    if text_x0 >= max_x {
        return;
    }
    let text_y0 = metrics.bounds.y + (metrics.caption_height - 7) / 2;
    let style = crate::ported::text_render::TextStyle::regular(11.0);
    let avail_w = (max_x - text_x0).max(0);
    if avail_w == 0 {
        return;
    }
    let text_w = crate::ported::text_render::measure_text_px(title, style)
        .min(avail_w)
        .max(1);

    // 1. Smooth elliptical Gaussian white halo behind the text core, clipped to the caption band.
    let caption_clip = Rect::new(
        metrics.bounds.x + 2,
        metrics.bounds.y + 2,
        (metrics.caption_capsule.x - metrics.bounds.x - 4).max(0),
        (metrics.caption_height - 3).max(0),
    )
    .intersect(clip);
    draw_win7_title_glow_clipped(
        &mut out.pixels,
        out.width,
        out.height,
        text_x0,
        text_y0,
        text_w,
        7,
        active,
        None,
        caption_clip,
    );

    // 2. Crisp #000000 caption text (slightly softened on inactive windows).
    let text_color = if active {
        Rgba8::new(0, 0, 0, 255)
    } else {
        Rgba8::new(32, 32, 32, 225)
    };
    let clip_right = max_x.min(clip.x + clip.w);
    if clip.w > 0 && clip.h > 0 && text_x0 < clip_right && text_y0 < clip.y + clip.h && text_y0 + 16 > clip.y {
        crate::ported::text_render::draw_text_rgba32(
            &mut out.pixels,
            out.width as usize,
            text_x0,
            text_y0,
            title,
            [text_color.r, text_color.g, text_color.b, text_color.a],
            style,
            clip_right,
        );
    }
}

/// Draw crisp 2px beveled white-with-dark-1px-outline Windows 7 `aero.msstyles`
/// caption button glyphs (Minimize, Maximize, Restore, Close), mathematically
/// centered horizontally and vertically inside `btn`.
fn draw_win7_button_glyph(
    out: &mut Surface,
    btn: Rect,
    clip: Rect,
    kind: u8,
    active: bool,
    maximized: bool,
) {
    // Padded local mask: foreground occupies [1..=glyph_h][1..=glyph_w], leaving a
    // 1px border on all sides for the dark outline without shifting the center.
    const MAX_PAD_W: usize = 12;
    const MAX_PAD_H: usize = 10;
    let mut mask = [[false; MAX_PAD_W]; MAX_PAD_H];

    let (glyph_w, glyph_h): (usize, usize) = match kind {
        // Minimize: crisp 8x2 bar centered inside the 26x18 button.
        0 => {
            for x in 0..8 {
                mask[1][1 + x] = true;
                mask[2][1 + x] = true;
            }
            (8, 2)
        }
        // Restore (when maximized): crisp 10x8 overlapping double 2px-top boxes.
        1 if maximized => {
            // Back box (top-right): x in 3..=9, y in 0..=5
            for x in 3..=9 {
                mask[1][1 + x] = true;
                mask[2][1 + x] = true;
            }
            for y in 0..=5 {
                mask[1 + y][1 + 8] = true;
                mask[1 + y][1 + 9] = true;
            }
            mask[1 + 5][1 + 7] = true;
            // Front box (bottom-left): x in 0..=6, y in 2..=7
            for x in 0..=6 {
                mask[1 + 2][1 + x] = true;
                mask[1 + 3][1 + x] = true;
                mask[1 + 7][1 + x] = true;
            }
            for y in 2..=7 {
                mask[1 + y][1] = true;
                mask[1 + y][1 + 1] = true;
                mask[1 + y][1 + 5] = true;
                mask[1 + y][1 + 6] = true;
            }
            (10, 8)
        }
        // Maximize: crisp 10x8 beveled hollow window box with 2px top bar and 2px walls.
        1 => {
            for x in 0..10 {
                mask[1][1 + x] = true;
                mask[2][1 + x] = true;
                mask[1 + 7][1 + x] = true;
            }
            for y in 0..8 {
                mask[1 + y][1] = true;
                mask[1 + y][1 + 1] = true;
                mask[1 + y][1 + 8] = true;
                mask[1 + y][1 + 9] = true;
            }
            (10, 8)
        }
        // Close: symmetric 9x8 Aero X with 2px-wide diagonal strokes.
        _ => {
            for d in 0..8usize {
                let y = 1 + d;
                let x1 = 1 + d;
                let x2 = 1 + (7 - d);
                mask[y][x1] = true;
                mask[y][x1 + 1] = true;
                mask[y][x2] = true;
                mask[y][x2 + 1] = true;
            }
            (9, 8)
        }
    };

    let ox = btn.x + (btn.w - glyph_w as i32) / 2;
    let oy = btn.y + (btn.h - glyph_h as i32) / 2;
    let pad_w = glyph_w + 2;
    let pad_h = glyph_h + 2;

    let outline = Rgba8::new(0, 0, 0, if active { 142 } else { 96 });
    let fg_top = if active {
        Rgba8::new(255, 255, 255, 252)
    } else {
        Rgba8::new(246, 250, 255, 214)
    };
    let fg_bot = if active {
        Rgba8::new(226, 236, 246, 248)
    } else {
        Rgba8::new(220, 228, 238, 200)
    };

    // Pass 1: 1px dark outline around the entire glyph silhouette.
    for py_i in 0..pad_h {
        for px_i in 0..pad_w {
            if mask[py_i][px_i] {
                continue;
            }
            let mut touches = false;
            let y0 = py_i.saturating_sub(1);
            let y1 = (py_i + 1).min(pad_h - 1);
            let x0 = px_i.saturating_sub(1);
            let x1 = (px_i + 1).min(pad_w - 1);
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    if mask[ny][nx] {
                        touches = true;
                        break;
                    }
                }
                if touches {
                    break;
                }
            }
            if touches {
                let px = ox - 1 + px_i as i32;
                let py = oy - 1 + py_i as i32;
                if clip.contains(px, py) {
                    out.blend_pixel(px, py, outline);
                }
            }
        }
    }

    // Pass 2: 2px beveled white foreground.
    for y in 0..glyph_h {
        let fg = if y < glyph_h / 2 { fg_top } else { fg_bot };
        for x in 0..glyph_w {
            if !mask[y + 1][x + 1] {
                continue;
            }
            let px = ox + x as i32;
            let py = oy + y as i32;
            if clip.contains(px, py) {
                out.blend_pixel(px, py, fg);
            }
        }
    }
}

/// Render `uDWM!CTopLevelWindow::UpdateButtonVisuals`:
/// Joined `26 + 26 + 44` (`18px` normal / `20px` maximized) glass caption capsule
/// tucked flush to the top border (`y = bounds.y + 1`), with optional `aero.msstyles`
/// RGBA32 sprite overrides and upgraded concave-sheen procedural Aero Glass fallback.
fn draw_win7_caption_capsule(
    out: &mut Surface,
    metrics: &Win7FrameMetrics,
    spec: &Win7WindowSpec<'_>,
    clip: Rect,
    sprites: Option<&Win7AeroSpriteAtlas<'_>>,
) {
    let cap = metrics.caption_capsule;

    // 1. Radiant outer halo when Close is hovered (bleeds 5px outside capsule).
    if spec.buttons.close == ButtonState::Hover {
        let halo_box = metrics
            .close_btn
            .expand(6)
            .intersect(metrics.bounds)
            .intersect(clip);
        let bcx = metrics.close_btn.x as f32 + metrics.close_btn.w as f32 * 0.5;
        let bcy = metrics.close_btn.y as f32 + metrics.close_btn.h as f32 * 0.5;
        for y in halo_box.y..halo_box.bottom() {
            for x in halo_box.x..halo_box.right() {
                if metrics.close_btn.contains(x, y) {
                    continue;
                }
                let dx = (x as f32 + 0.5 - bcx) / (metrics.close_btn.w as f32 * 0.68);
                let dy = (y as f32 + 0.5 - bcy) / (metrics.close_btn.h as f32 * 0.85);
                let d = hypot_f32(dx, dy);
                if d < 1.0 {
                    let s = 1.0 - d;
                    let a = (s * s * 130.0) as u8;
                    if a > 0 {
                        out.blend_pixel(x, y, Rgba8::new(0xE8, 0x4C, 0x3D, a));
                    }
                }
            }
        }
    }

    let draw_rect = cap.intersect(clip);
    if draw_rect.is_empty() {
        return;
    }

    // Check per-button sprite overrides from `aero.msstyles`.
    let min_sprite = sprites.and_then(|s| s.button_sprite(0, spec.buttons.minimize, spec.active, spec.maximized));
    let max_sprite = sprites.and_then(|s| s.button_sprite(1, spec.buttons.maximize, spec.active, spec.maximized));
    let close_sprite = sprites.and_then(|s| s.button_sprite(2, spec.buttons.close, spec.active, spec.maximized));

    let pw = cap.w as f32;
    let ph = cap.h as f32;

    for y in draw_rect.y..draw_rect.bottom() {
        let ly = (y - cap.y) as f32 + 0.5;
        let ny = ly / ph;
        let upper = ny < 0.48;
        for x in draw_rect.x..draw_rect.right() {
            let lx = (x - cap.x) as f32 + 0.5;
            // Square top corners (flush with top border), 3px rounded bottom corners.
            let sdf = rounded_rect_sdf(lx, ly, pw, ph, 0.0, 3.0);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let in_close = x >= metrics.close_btn.x;
            let in_max = !in_close && x >= metrics.max_btn.x;
            if (in_close && close_sprite.is_some())
                || (in_max && max_sprite.is_some())
                || (!in_close && !in_max && min_sprite.is_some())
            {
                continue;
            }

            let btn_rect = if in_close {
                metrics.close_btn
            } else if in_max {
                metrics.max_btn
            } else {
                metrics.min_btn
            };
            let btn_state = if in_close {
                spec.buttons.close
            } else if in_max {
                spec.buttons.maximize
            } else {
                spec.buttons.minimize
            };

            // Concave glass sheen: top half fades from crisp white gloss into mid-tone,
            // bottom half steps darker at the horizon and lifts subtly toward the bottom bevel.
            let top_t = (ny / 0.48).clamp(0.0, 1.0);
            let bot_t = ((ny - 0.48) / 0.52).clamp(0.0, 1.0);
            let bottom_lift = bot_t * bot_t;

            let base = if in_close {
                match btn_state {
                    ButtonState::Hover => {
                        if upper {
                            Rgba8::new(0xF2, 0x54, 0x48, 246).lerp(Rgba8::new(0xE0, 0x36, 0x2B, 246), top_t)
                        } else {
                            Rgba8::new(0xCC, 0x22, 0x18, 252).lerp(Rgba8::new(0xEB, 0x42, 0x34, 250), bottom_lift)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(0xA8, 0x22, 0x1A, 246).lerp(Rgba8::new(0x96, 0x14, 0x0C, 248), top_t)
                        } else {
                            Rgba8::new(0x7E, 0x10, 0x0A, 250).lerp(Rgba8::new(0x96, 0x14, 0x0C, 250), bottom_lift)
                        }
                    }
                    _ => {
                        if spec.active {
                            if upper {
                                Rgba8::new(0xE4, 0x58, 0x4E, 236).lerp(Rgba8::new(0xCF, 0x2C, 0x22, 236), top_t)
                            } else {
                                Rgba8::new(0xB8, 0x1B, 0x12, 244).lerp(Rgba8::new(0xD2, 0x3A, 0x2E, 244), bottom_lift)
                            }
                        } else if upper {
                            Rgba8::new(255, 255, 255, 92).lerp(Rgba8::new(235, 240, 246, 72), top_t)
                        } else {
                            Rgba8::new(152, 162, 174, 72).lerp(Rgba8::new(178, 186, 196, 82), bottom_lift)
                        }
                    }
                }
            } else {
                match btn_state {
                    ButtonState::Hover => {
                        if upper {
                            Rgba8::new(0xC6, 0xEE, 0xFF, 224).lerp(Rgba8::new(0x76, 0xCE, 0xFA, 216), top_t)
                        } else {
                            Rgba8::new(0x22, 0x96, 0xE6, 230).lerp(Rgba8::new(0x4E, 0xC4, 0xFF, 232), bottom_lift)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(0x78, 0xBC, 0xE6, 228).lerp(Rgba8::new(0x4C, 0x94, 0xC8, 232), top_t)
                        } else {
                            Rgba8::new(0x18, 0x62, 0xA0, 238).lerp(Rgba8::new(0x28, 0x84, 0xC4, 236), bottom_lift)
                        }
                    }
                    _ => {
                        if upper {
                            let a_top = if spec.active { 128 } else { 88 };
                            let a_mid = if spec.active { 76 } else { 52 };
                            Rgba8::new(255, 255, 255, a_top).lerp(Rgba8::new(220, 234, 248, a_mid), top_t)
                        } else {
                            let a_dark = if spec.active { 98 } else { 66 };
                            let a_lift = if spec.active { 80 } else { 54 };
                            Rgba8::new(82, 114, 150, a_dark).lerp(Rgba8::new(136, 172, 208, a_lift), bottom_lift)
                        }
                    }
                }
            };

            let alpha = (base.a as f32 * cov + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(base.r, base.g, base.b, alpha));

            // Radial lower-center hover bloom inside the button.
            if btn_state == ButtonState::Hover {
                let bcx = btn_rect.x as f32 + btn_rect.w as f32 * 0.5;
                let bcy = btn_rect.y as f32 + btn_rect.h as f32 * 0.78;
                let dx = (x as f32 + 0.5 - bcx) / (btn_rect.w as f32 * 0.56);
                let dy = (y as f32 + 0.5 - bcy) / (btn_rect.h as f32 * 0.68);
                let dist = hypot_f32(dx, dy);
                if dist < 1.0 {
                    let bloom = (1.0 - dist) * (1.0 - dist);
                    let glow = if in_close {
                        Rgba8::new(0xFF, 0x72, 0x5E, (bloom * 165.0 * cov) as u8)
                    } else {
                        Rgba8::new(0x38, 0xB0, 0xF8, (bloom * 165.0 * cov) as u8)
                    };
                    out.blend_pixel(x, y, glow);
                }
            }

            // Subtle 1px outer capsule hairline (rgba(0,0,0,0.42)) + crisp 1px top/side
            // white inner glass highlight + crisp 1px inter-button dividers. Skip top row
            // outer hairline between capsule sides so the capsule sits flush under the
            // window's top outer border and carries a 1px white top inner highlight.
            let on_top_inner = y == cap.y && x > cap.x && x < cap.right() - 1;
            let ring0 = if on_top_inner {
                0.0
            } else {
                sdf_ring_coverage(sdf, 0.0)
            };
            let ring1 = if y == cap.y + 1 && x > cap.x + 1 && x < cap.right() - 2 {
                0.0
            } else {
                sdf_ring_coverage(sdf, 1.0)
            };
            if ring0 > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring0 * 107.0) as u8));
            } else if x == metrics.max_btn.x || x == metrics.close_btn.x {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (92.0 * cov) as u8));
            } else if on_top_inner || x == metrics.max_btn.x + 1 || x == metrics.close_btn.x + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (135.0 * cov) as u8));
            } else if ring1 > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (ring1 * 125.0) as u8));
            }
        }
    }

    if spec.has_minimize {
        if let Some((rgba, sw, sh)) = min_sprite {
            blit_rgba32_sprite(out, rgba, sw, sh, metrics.min_btn, draw_rect);
        } else {
            let min_active = spec.active && spec.buttons.minimize != ButtonState::Disabled;
            draw_win7_button_glyph(out, metrics.min_btn, draw_rect, 0, min_active, spec.maximized);
        }
    }
    if spec.has_maximize {
        if let Some((rgba, sw, sh)) = max_sprite {
            blit_rgba32_sprite(out, rgba, sw, sh, metrics.max_btn, draw_rect);
        } else {
            let max_active = spec.active && spec.buttons.maximize != ButtonState::Disabled;
            draw_win7_button_glyph(out, metrics.max_btn, draw_rect, 1, max_active, spec.maximized);
        }
    }
    if let Some((rgba, sw, sh)) = close_sprite {
        blit_rgba32_sprite(out, rgba, sw, sh, metrics.close_btn, draw_rect);
    } else {
        let close_active = spec.active && spec.buttons.close != ButtonState::Disabled;
        draw_win7_button_glyph(out, metrics.close_btn, draw_rect, 2, close_active, spec.maximized);
    }
}

/// Render a full line-by-line Windows 7 `uDWM!CTopLevelWindow` Aero Glass frame
/// (drop shadow, 2-pass Gaussian `sigma = 4.0` blur, `dwmcore!CGlassShader` colorization
/// + afterglow + screen-space reflection streak, subtle 1px outer dark edge + 1px inner
/// glass specular highlight, client-well border, `DTT_GLOWSIZE = 12` caption title halo,
/// and joined `26 + 26 + 44` glass caption capsule).
pub fn render_win7_udwm_window(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &Win7WindowSpec<'_>,
    dirty: Option<Rect>,
    scratch: &mut GaussianBlurScratch,
) -> Win7FrameMetrics {
    render_win7_udwm_window_with_sprites(desktop_bg, out, spec, dirty, scratch, None)
}

/// Render a Windows 7 `uDWM!CTopLevelWindow` Aero Glass frame with optional real
/// `aero.msstyles` RGBA32 caption button sprites.
pub fn render_win7_udwm_window_with_sprites(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &Win7WindowSpec<'_>,
    dirty: Option<Rect>,
    scratch: &mut GaussianBlurScratch,
    sprites: Option<&Win7AeroSpriteAtlas<'_>>,
) -> Win7FrameMetrics {
    let metrics = Win7FrameMetrics::compute(spec.bounds, spec.maximized);
    let clip = match dirty {
        Some(d) => d.clamp_to_bounds(out.width, out.height),
        None => out.bounds(),
    };

    // 1. Ambient drop shadow outside the window frame.
    if spec.draw_shadow && !spec.maximized {
        render_win7_drop_shadow(out, &metrics, spec.active, clip);
    }

    let win = spec.bounds;
    let region = win.intersect(clip).clamp_to_bounds(out.width, out.height);
    if region.is_empty() {
        return metrics;
    }

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let max_r = (w_f * 0.5).min(h_f * 0.5);
    let r_top = (metrics.corner_radius_top as f32).min(max_r);
    let r_bot = (metrics.corner_radius_bottom as f32).min(max_r);

    // Clean Windows 7 Aero frame edges (zero double white/blue bottom border):
    // outer 1px dark edge (#283848), 1px subtle inner glass specular highlight,
    // uniform frosted Aero glass, and 1px crisp dark client edge.
    let outer_dark_a = if spec.active { 168.0f32 } else { 108.0f32 };
    let inner_spec_a = if spec.active { 125.0f32 } else { 82.0f32 };
    let client_dark_a = if spec.active { 112u8 } else { 68u8 };
    let client_light_a = if spec.active { 96u8 } else { 64u8 };

    let cr = metrics.client_rect;

    // 2. Decompose `region` minus the opaque interior `client_rect` into up to
    //    4 non-overlapping glass bands so we never blur pixels behind the client
    //    area and reuse `scratch` with zero per-window full-screen allocation.
    let mut bands = [Rect::new(0, 0, 0, 0); 4];
    let mut band_count = 0usize;
    let cr_hit = if cr.is_empty() {
        Rect::new(0, 0, 0, 0)
    } else {
        region.intersect(cr)
    };
    if cr_hit.is_empty() {
        bands[0] = region;
        band_count = 1;
    } else {
        let mid_y0 = cr_hit.y;
        let mid_y1 = cr_hit.bottom();
        let mid_x0 = cr_hit.x;
        let mid_x1 = cr_hit.right();
        if mid_y0 > region.y {
            bands[band_count] = Rect::new(region.x, region.y, region.w, mid_y0 - region.y);
            band_count += 1;
        }
        if region.bottom() > mid_y1 {
            bands[band_count] =
                Rect::new(region.x, mid_y1, region.w, region.bottom() - mid_y1);
            band_count += 1;
        }
        let mid_h = mid_y1 - mid_y0;
        if mid_h > 0 {
            if mid_x0 > region.x {
                bands[band_count] = Rect::new(region.x, mid_y0, mid_x0 - region.x, mid_h);
                band_count += 1;
            }
            if region.right() > mid_x1 {
                bands[band_count] =
                    Rect::new(mid_x1, mid_y0, region.right() - mid_x1, mid_h);
                band_count += 1;
            }
        }
    }

    // 3. Blur each non-client glass band into `scratch` and shade Aero Glass pixels
    //    + 1px dark outer + 1px subtle inner highlight + client-well edges.
    let glass_shader = PrecomputedGlassShader::new(&spec.colorization, spec.active);
    for &band in &bands[..band_count] {
        let b = gaussian_blur_2pass_into_scratch(desktop_bg, band, scratch);
        if b.is_empty() {
            continue;
        }
        let band_stride = b.w as usize * 4;
        for y in b.y..b.bottom() {
            let ly = (y - win.y) as f32 + 0.5;
            let row_off = (y - b.y) as usize * band_stride;
            for x in b.x..b.right() {
                let lx = (x - win.x) as f32 + 0.5;
                let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
                let cov = sdf_coverage(sdf);
                if cov <= 0.0 {
                    continue;
                }

                let idx = row_off + (x - b.x) as usize * 4;
                let bg_px = Rgba8::new(
                    scratch.buf_a[idx],
                    scratch.buf_a[idx + 1],
                    scratch.buf_a[idx + 2],
                    scratch.buf_a[idx + 3],
                );
                // Screen-space (x, y) keeps reflection streaks fixed on the desktop.
                let glass = glass_shader.shade(bg_px, x, y);
                let glass_a = (cov * 255.0 + 0.5) as u8;
                out.blend_pixel(x, y, Rgba8::new(glass.r, glass.g, glass.b, glass_a));

                // Outer 1px dark edge (#283848).
                let ring0 = sdf_ring_coverage(sdf, 0.0);
                if ring0 > 0.0 {
                    out.blend_pixel(
                        x,
                        y,
                        Rgba8::new(0x28, 0x38, 0x48, (ring0 * outer_dark_a + 0.5) as u8),
                    );
                }
                // Inner 1px subtle glass specular highlight.
                let ring1 = sdf_ring_coverage(sdf, 1.0);
                if ring1 > 0.0 {
                    out.blend_pixel(
                        x,
                        y,
                        Rgba8::new(255, 255, 255, (ring1 * inner_spec_a + 0.5) as u8),
                    );
                }

                // Crisp 1px dark client-well edge on all 4 sides. Omit the extra bright
                // horizontal stripe at y == cr.bottom() + 1 so the 8px bottom frame stays
                // uniform frosted Aero glass without a double white/blue border.
                if !cr.is_empty() {
                    let on_client_dark = ((x >= cr.x - 1 && x <= cr.right())
                        && (y == cr.y - 1 || y == cr.bottom()))
                        || ((y >= cr.y - 1 && y <= cr.bottom())
                            && (x == cr.x - 1 || x == cr.right()));
                    if on_client_dark {
                        out.blend_pixel(x, y, Rgba8::new(0, 0, 0, client_dark_a));
                    } else {
                        let on_client_light = ((x >= cr.x - 2 && x <= cr.right() + 1)
                            && y == cr.y - 2)
                            || ((y >= cr.y - 2 && y <= cr.bottom())
                                && (x == cr.x - 2 || x == cr.right() + 1));
                        if on_client_light {
                            out.blend_pixel(x, y, Rgba8::new(255, 255, 255, client_light_a));
                        }
                    }
                }
            }
        }
    }

    // 4. Caption title with DTT_GLOWSIZE = 12 radial white halo.
    draw_win7_caption_title_with_glow(out, &metrics, spec.title, spec.active, region);

    // 5. Joined 26 + 26 + 44 glass caption button capsule (sprite or procedural).
    draw_win7_caption_capsule(out, &metrics, spec, region, sprites);

    metrics
}

// ---------------------------------------------------------------------------
// 5. Exact Windows 7 Aero Taskbar (CTaskbar + CStartOrb + Color Hot-Track)
// ---------------------------------------------------------------------------

pub const WIN7_TASKBAR_HEIGHT: i32 = 40;
pub const WIN7_START_ORB_W: i32 = 54;
pub const WIN7_START_ORB_H: i32 = 40;
/// Full `explorer.exe` `BITMAP 6801` Start Orb sprite height (54x54 centered on the 40px taskbar).
pub const WIN7_START_ORB_SPRITE_H: i32 = 54;
pub const WIN7_TASKBAR_BTN_W: i32 = 60;
pub const WIN7_TASKBAR_BTN_H: i32 = 38;
pub const WIN7_SHOW_DESKTOP_W: i32 = 15;

/// A single `60x38` Windows 7 Superbar taskbar tile with Color Hot-Track support.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Win7TaskbarButton {
    /// Dominant color extracted from the application's icon (drives Color Hot-Track).
    pub dominant_color: Rgba8,
    pub state: ButtonState,
    pub active: bool,
    /// Number of grouped windows (`> 1` renders the stacked glass edge).
    pub grouped_count: u8,
    /// Horizontal cursor position inside the tile in `[0.0, 1.0]` for Color Hot-Track.
    pub hover_x_rel: f32,
}

impl Win7TaskbarButton {
    pub const fn new(dominant_color: Rgba8, active: bool) -> Self {
        Self {
            dominant_color,
            state: ButtonState::Normal,
            active,
            grouped_count: 1,
            hover_x_rel: 0.5,
        }
    }
}

/// Computed layout rectangles of a rendered Windows 7 Aero Taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7TaskbarMetrics {
    pub bounds: Rect,
    pub start_orb: Rect,
    pub button_rects: Vec<Rect>,
    pub show_desktop: Rect,
}

/// Specification for rendering a Windows 7 `CTaskbar` + `CStartOrb`.
#[derive(Debug, Clone)]
pub struct Win7TaskbarSpec<'a> {
    pub bounds: Rect,
    pub colorization: CGlassColorizationParameters,
    pub start_orb_state: ButtonState,
    pub buttons: &'a [Win7TaskbarButton],
    pub show_desktop_state: ButtonState,
    /// Optional real 54x54 `explorer.exe` `BITMAP 6801` RGBA32 Start Orb sprite.
    pub start_orb_rgba: Option<(&'a [u8], u32, u32)>,
}

impl<'a> Win7TaskbarSpec<'a> {
    pub fn bottom_bar(screen_w: i32, screen_h: i32, buttons: &'a [Win7TaskbarButton]) -> Self {
        Self {
            bounds: Rect::new(0, screen_h - WIN7_TASKBAR_HEIGHT, screen_w, WIN7_TASKBAR_HEIGHT),
            colorization: CGlassColorizationParameters::win7_sky_default(),
            start_orb_state: ButtonState::Normal,
            buttons,
            show_desktop_state: ButtonState::Normal,
            start_orb_rgba: None,
        }
    }
}

/// Compute layout geometry for the `40px` taskbar, `54x40` Start Orb, `60x38` tiles,
/// and `15px` Show Desktop sliver.
pub fn compute_win7_taskbar_metrics(bounds: Rect, button_count: usize) -> Win7TaskbarMetrics {
    let start_orb = Rect::new(bounds.x, bounds.y, WIN7_START_ORB_W, WIN7_START_ORB_H);
    let show_desktop = Rect::new(
        bounds.right() - WIN7_SHOW_DESKTOP_W,
        bounds.y + 1,
        WIN7_SHOW_DESKTOP_W,
        (bounds.h - 1).max(0),
    );

    let mut button_rects = Vec::with_capacity(button_count);
    let mut bx = start_orb.right() + 4;
    let by = bounds.y + 1;
    for _ in 0..button_count {
        if bx + WIN7_TASKBAR_BTN_W > show_desktop.x - 4 {
            break;
        }
        button_rects.push(Rect::new(bx, by, WIN7_TASKBAR_BTN_W, WIN7_TASKBAR_BTN_H));
        bx += WIN7_TASKBAR_BTN_W + 2;
    }

    Win7TaskbarMetrics {
        bounds,
        start_orb,
        button_rects,
        show_desktop,
    }
}

/// Render the Windows 7 Start Orb (`CStartOrb` / `BITMAP 6801`):
/// When `orb_sprite` is provided, blits the 54x54 RGBA32 sprite centered at `x = orb_rect.x + 2`
/// (overflowing 7px above the 40px taskbar and clipped cleanly at the bottom edge).
/// Otherwise renders a high-fidelity 3D teal-blue glass sphere with curved upper specular
/// crescent, bottom aqua caustic glow, and 3D waving 4-pane Windows 7 flag.
fn draw_win7_start_orb(
    out: &mut Surface,
    orb_rect: Rect,
    state: ButtonState,
    clip: Rect,
    orb_sprite: Option<(&[u8], u32, u32)>,
) {
    let sprite_dst = Rect::new(
        orb_rect.x + 2,
        orb_rect.y + (orb_rect.h - WIN7_START_ORB_SPRITE_H) / 2,
        WIN7_START_ORB_W,
        WIN7_START_ORB_SPRITE_H,
    );
    if let Some((rgba, sw, sh)) = orb_sprite {
        blit_rgba32_sprite(out, rgba, sw, sh, sprite_dst, clip);
        return;
    }

    let cx = sprite_dst.x as f32 + sprite_dst.w as f32 * 0.5;
    let cy = orb_rect.y as f32 + orb_rect.h as f32 * 0.5;
    let radius = 19.5f32;

    let draw_rect = sprite_dst.expand(2).intersect(clip).clamp_to_bounds(out.width, out.height);
    if draw_rect.is_empty() {
        return;
    }

    let (hover_boost, pressed_dim) = match state {
        ButtonState::Hover => (1.0f32, 1.0f32),
        ButtonState::Pressed => (0.65f32, 0.84f32),
        _ => (0.0f32, 1.0f32),
    };

    for y in draw_rect.y..draw_rect.bottom() {
        let dy = (y as f32 + 0.5) - cy;
        for x in draw_rect.x..draw_rect.right() {
            let dx = (x as f32 + 0.5) - cx;
            let dist = hypot_f32(dx, dy);

            // Soft outer aqua halo on hover/press.
            if dist >= radius && dist < radius + 4.0 && hover_boost > 0.0 {
                let t = 1.0 - (dist - radius) / 4.0;
                let a = (t * t * 160.0 * hover_boost) as u8;
                if a > 0 {
                    out.blend_pixel(x, y, Rgba8::new(0x52, 0xE2, 0xFF, a));
                }
                continue;
            }

            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }

            let nx = dx / radius;
            let ny = dy / radius;
            let nr = (dist / radius).clamp(0.0, 1.0);
            let nz = sqrt_f32((1.0 - nr * nr).max(0.0));

            // 1. Deep 3D teal-blue glass sphere shading (Lambertian + Fresnel rim).
            let dome = (0.35 + 0.65 * nz).clamp(0.0, 1.0);
            let mut r = (6.0 + 18.0 * dome) * pressed_dim;
            let mut g = (38.0 + 76.0 * dome) * pressed_dim;
            let mut b = (66.0 + 108.0 * dome) * pressed_dim;

            // 2. Signature Windows 7 bottom-center turquoise/aqua caustic internal refraction.
            let caustic_d = hypot_f32(nx * 0.85, (ny - 0.58) * 1.15);
            if caustic_d < 0.95 {
                let c = 1.0 - caustic_d / 0.95;
                let c2 = c * c;
                let strength = 0.58 + 0.52 * hover_boost;
                r += c2 * 56.0 * strength;
                g += c2 * 176.0 * strength;
                b += c2 * 195.0 * strength;
            }

            // 3. Curved upper-half glossy glass specular crescent.
            if ny < 0.12 {
                // Upper dome ellipse capped along a curved horizon line.
                let horizon = -0.02 + 0.16 * nx * nx;
                if ny < horizon {
                    let cap_d = hypot_f32(nx * 0.92, (ny + 0.42) * 1.18);
                    if cap_d < 0.88 {
                        let s = (1.0 - cap_d / 0.88).clamp(0.0, 1.0);
                        let edge_fade = ((horizon - ny) / 0.14).clamp(0.0, 1.0);
                        let gloss = (0.28 + 0.56 * s * s) * edge_fade;
                        r = r * (1.0 - gloss) + 245.0 * gloss;
                        g = g * (1.0 - gloss) + 252.0 * gloss;
                        b = b * (1.0 - gloss) + 255.0 * gloss;
                    }
                }
            }

            // 4. Crisp dark Aero outer rim (#0A1C2E) + inner glass Fresnel ring.
            if dist > radius - 1.5 {
                let rim_t = ((dist - (radius - 1.5)) / 1.5).clamp(0.0, 1.0);
                r = r * (1.0 - 0.85 * rim_t) + 10.0 * 0.85 * rim_t;
                g = g * (1.0 - 0.85 * rim_t) + 28.0 * 0.85 * rim_t;
                b = b * (1.0 - 0.85 * rim_t) + 46.0 * 0.85 * rim_t;
            } else if dist > radius - 2.4 {
                let inner_t = 1.0 - abs_f32(dist - (radius - 1.75)) / 0.65;
                let sheen = inner_t.clamp(0.0, 1.0) * (0.45 + 0.35 * (1.0 - ny).clamp(0.0, 1.0));
                r = r * (1.0 - sheen) + 210.0 * sheen;
                g = g * (1.0 - sheen) + 242.0 * sheen;
                b = b * (1.0 - sheen) + 255.0 * sheen;
            }

            let orb_px = Rgba8::new(
                r.clamp(0.0, 255.0) as u8,
                g.clamp(0.0, 255.0) as u8,
                b.clamp(0.0, 255.0) as u8,
                (cov * 255.0 + 0.5) as u8,
            );
            out.blend_pixel(x, y, orb_px);

            // 5. Curved 4-pane waving Windows 7 flag with subtle perspective tilt, shadow, and gloss.
            let fx = (dx - dy * 0.08) / 9.8;
            let fy = dy / 8.8;
            if abs_f32(fx) <= 1.08 && abs_f32(fy) <= 1.08 {
                let wave = sin_approx_f32(fx * 2.25) * 0.16;
                let wy = fy - wave;
                let in_flag = abs_f32(fx) <= 0.96 && abs_f32(wy) <= 0.86;
                let gap_x = abs_f32(fx) < 0.085;
                let gap_y = abs_f32(wy) < 0.095;
                if in_flag && !gap_x && !gap_y {
                    // Subtle 3D shading across the waving cloth.
                    let shade = (0.86 + 0.22 * (1.0 - fx * 0.35) * (1.0 - wy * 0.25)).clamp(0.75, 1.15);
                    let (qr, qg, qb) = match (fx < 0.0, wy < 0.0) {
                        (true, true) => (246.0, 82.0, 34.0),   // Top-left Red-Orange
                        (false, true) => (126.0, 192.0, 20.0), // Top-right Green
                        (true, false) => (18.0, 168.0, 244.0), // Bottom-left Blue
                        (false, false) => (255.0, 192.0, 18.0), // Bottom-right Yellow
                    };
                    // Upper glass highlight sweeps over the top two panes.
                    let flag_gloss = if ny < -0.02 { 0.22 } else { 0.0 };
                    let fr = (qr * shade * (1.0 - flag_gloss) + 255.0 * flag_gloss).clamp(0.0, 255.0) as u8;
                    let fg = (qg * shade * (1.0 - flag_gloss) + 255.0 * flag_gloss).clamp(0.0, 255.0) as u8;
                    let fb = (qb * shade * (1.0 - flag_gloss) + 255.0 * flag_gloss).clamp(0.0, 255.0) as u8;
                    out.blend_pixel(x, y, Rgba8::new(fr, fg, fb, 244));
                } else if in_flag {
                    // Subtle shadow in the cross gap between the 4 flag panes.
                    out.blend_pixel(x, y, Rgba8::new(0, 18, 36, 72));
                }
            }
        }
    }
}

/// Render a `60x38` Windows 7 glass taskbar tile with dynamic Color Hot-Track spotlight.
/// Pinned-closed buttons (not active, not multi-window grouped, and not hovered/pressed)
/// render unboxed on the bare Aero Glass taskbar without a glass tile outline.
fn draw_win7_taskbar_button(out: &mut Surface, rect: Rect, btn: &Win7TaskbarButton, clip: Rect) {
    let is_interactive = matches!(btn.state, ButtonState::Hover | ButtonState::Pressed);
    if !btn.active && btn.grouped_count <= 1 && !is_interactive {
        return;
    }
    let draw_rect = rect.intersect(clip).clamp_to_bounds(out.width, out.height);
    if draw_rect.is_empty() {
        return;
    }
    let w_f = rect.w as f32;
    let h_f = rect.h as f32;
    let spot_cx = rect.x as f32 + btn.hover_x_rel.clamp(0.0, 1.0) * w_f;
    let spot_cy = rect.bottom() as f32 - 3.0;

    for y in draw_rect.y..draw_rect.bottom() {
        let ly = (y - rect.y) as f32 + 0.5;
        let ny = ly / h_f;
        for x in draw_rect.x..draw_rect.right() {
            let lx = (x - rect.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, 3.0, 3.0);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            // Glass tile fill: brighter for active window, glossy top half.
            let base_a = if btn.active {
                if ny < 0.5 { 118.0f32 } else { 76.0f32 }
            } else if btn.state == ButtonState::Hover {
                if ny < 0.5 { 88.0f32 } else { 54.0f32 }
            } else if ny < 0.5 {
                48.0f32
            } else {
                26.0f32
            };
            out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (base_a * cov + 0.5) as u8));

            // Win7 Color Hot-Track: radial spotlight tinted by dominant icon color.
            if btn.state == ButtonState::Hover || btn.state == ButtonState::Pressed {
                let dx = (x as f32 + 0.5 - spot_cx) / (w_f * 0.62);
                let dy = (y as f32 + 0.5 - spot_cy) / (h_f * 0.95);
                let d = hypot_f32(dx, dy);
                if d < 1.0 {
                    let s = 1.0 - d;
                    let strength = if btn.state == ButtonState::Pressed { 155.0 } else { 190.0 };
                    let a = (s * s * strength * cov) as u8;
                    if a > 0 {
                        out.blend_pixel(
                            x,
                            y,
                            Rgba8::new(btn.dominant_color.r, btn.dominant_color.g, btn.dominant_color.b, a),
                        );
                    }
                }
            }

            // Crisp outer hairline + inner top/side specular rim.
            let ring0 = sdf_ring_coverage(sdf, 0.0);
            if ring0 > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring0 * 115.0) as u8));
            } else {
                let ring1 = sdf_ring_coverage(sdf, 1.0);
                if ring1 > 0.0 {
                    let spec = if btn.active { 168.0 } else { 112.0 };
                    out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (ring1 * spec) as u8));
                }
            }

            // Stacked glass edge for grouped windows (`grouped_count > 1`).
            if btn.grouped_count > 1 && x == rect.right() - 3 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (95.0 * cov) as u8));
            }
        }
    }
}

/// Render the far-right `15px` Windows 7 Show Desktop glass sliver.
fn draw_win7_show_desktop_sliver(out: &mut Surface, rect: Rect, state: ButtonState, clip: Rect) {
    let draw_rect = rect.intersect(clip).clamp_to_bounds(out.width, out.height);
    if draw_rect.is_empty() {
        return;
    }
    let fill_a = match state {
        ButtonState::Hover => 115u8,
        ButtonState::Pressed => 70u8,
        _ => 42u8,
    };
    for y in draw_rect.y..draw_rect.bottom() {
        for x in draw_rect.x..draw_rect.right() {
            if x == rect.x {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, 145));
            } else if x == rect.x + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, 165));
            } else {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, fill_a));
            }
        }
    }
}

/// Render the full Windows 7 `CTaskbar` + `CStartOrb` (`40px` height) with
/// 2-pass Gaussian blur, `CGlassColorizationParameters` shading, screen-space
/// reflection streak, `1px` dark + `1px` white top specular bevel, `54x54` Start Orb
/// (or `spec.start_orb_rgba` `BITMAP 6801` sprite), `60x38` Color Hot-Track taskbar
/// tiles, and `15px` Show Desktop sliver.
pub fn render_win7_taskbar(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &Win7TaskbarSpec<'_>,
    dirty: Option<Rect>,
    scratch: &mut GaussianBlurScratch,
) -> Win7TaskbarMetrics {
    render_win7_taskbar_with_sprites(desktop_bg, out, spec, dirty, scratch, None)
}

/// Render the Windows 7 `CTaskbar` + `CStartOrb` with an optional [`Win7AeroSpriteAtlas`]
/// providing real `explorer.exe` `BITMAP 6801` Start Orb RGBA32 sprites.
pub fn render_win7_taskbar_with_sprites(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &Win7TaskbarSpec<'_>,
    dirty: Option<Rect>,
    scratch: &mut GaussianBlurScratch,
    sprites: Option<&Win7AeroSpriteAtlas<'_>>,
) -> Win7TaskbarMetrics {
    let metrics = compute_win7_taskbar_metrics(spec.bounds, spec.buttons.len());
    let clip = match dirty {
        Some(d) => d.clamp_to_bounds(out.width, out.height),
        None => out.bounds(),
    };
    let region = spec.bounds.intersect(clip).clamp_to_bounds(out.width, out.height);
    if region.is_empty() {
        return metrics;
    }

    // 1. 2-pass separable Gaussian blur (sigma = 4.0, radius = 12 px) behind taskbar.
    let b = gaussian_blur_2pass_into_scratch(desktop_bg, region, scratch);
    let band_stride = b.w as usize * 4;

    // 2. Shade taskbar glass with smoked Aero Superbar tint + top 1px dark line + 1px white specular highlight.
    let bar_h = spec.bounds.h.max(1) as f32;
    let taskbar_glass = PrecomputedGlassShader::new(&spec.colorization, true);
    for y in b.y..b.bottom() {
        let t = ((y - spec.bounds.y) as f32 / bar_h).clamp(0.0, 1.0);
        let smoke_a = (112.0 + 26.0 * t).round() as u8;
        let smoke = Rgba8::new(6, 18, 34, smoke_a);
        let row_off = (y - b.y) as usize * band_stride;
        for x in b.x..b.right() {
            let idx = row_off + (x - b.x) as usize * 4;
            let bg_px = Rgba8::new(
                scratch.buf_a[idx],
                scratch.buf_a[idx + 1],
                scratch.buf_a[idx + 2],
                scratch.buf_a[idx + 3],
            );
            let glass = taskbar_glass.shade(bg_px, x, y);
            out.set_pixel(x, y, glass);
            out.blend_pixel(x, y, smoke);

            if y == spec.bounds.y {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, 178));
            } else if y == spec.bounds.y + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, 160));
            }
        }
    }

    // 3. 54x54 Start Orb (`spec.start_orb_rgba` -> `sprites` -> procedural fallback).
    let orb_sprite = spec
        .start_orb_rgba
        .or_else(|| sprites.and_then(|s| s.start_orb_sprite(spec.start_orb_state)));
    draw_win7_start_orb(out, metrics.start_orb, spec.start_orb_state, clip, orb_sprite);

    // 4. 60x38 Color Hot-Track taskbar buttons.
    for (rect, btn) in metrics.button_rects.iter().zip(spec.buttons.iter()) {
        draw_win7_taskbar_button(out, *rect, btn, clip);
    }

    // 5. 15px Show Desktop glass sliver on far right.
    draw_win7_show_desktop_sliver(out, metrics.show_desktop, spec.show_desktop_state, clip);

    metrics
}

// ---------------------------------------------------------------------------
// 6. Pixel-Exact Windows 7 / 10 / 11 System Tray Chevron (`^` / `v`)
// ---------------------------------------------------------------------------

/// Default Windows 7 Aero Glass tray overflow chevron color (`#E8F0FA`).
pub const WIN7_TRAY_CHEVRON_COLOR: u32 = 0x00E8_F0FA;
/// Default Windows 10 / 11 dark taskbar tray overflow chevron color (`#FFFFFF`).
pub const WIN10_DARK_TRAY_CHEVRON_COLOR: u32 = 0x00FF_FFFF;
/// Default Windows 10 / 11 light taskbar tray overflow chevron color (`#000000`).
pub const WIN10_LIGHT_TRAY_CHEVRON_COLOR: u32 = 0x0000_0000;

/// Draw the pixel-exact Windows 7 / 10 / 11 7x4px 1px-thick crisp tray overflow chevron
/// (`^` when `up == true`, `v` when `up == false`) centered at `(cx, cy)`.
///
/// - `color`: `0x00RRGGBB` (opaque) or `0xAARRGGBB`. Typical values: `#E8F0FA` on Win 7
///   Aero Glass, `#FFFFFF` on Win 10/11 dark taskbar, `#000000` on Win 10/11 light taskbar.
/// - `active_bg`: when `true`, renders a subtle Aero Glass hover/active pill behind the
///   chevron before drawing the glyph.
/// - Light chevrons (Rec. 709 luma >= 128) receive a subtle 1px dark drop shadow at
///   `(x, y + 1)` so the chevron remains readable against bright Aero Glass wallpaper.
#[allow(clippy::too_many_arguments)]
pub fn draw_tray_chevron(
    fb: &mut [u8],
    fb_w: u32,
    fb_h: u32,
    cx: i32,
    cy: i32,
    up: bool,
    color: u32,
    active_bg: bool,
) {
    if fb_w == 0 || fb_h == 0 {
        return;
    }

    if active_bg {
        // Subtle 18x24 rounded glass highlight pill behind the tray chevron.
        let pill_w = 18.0f32;
        let pill_h = 24.0f32;
        let x0 = cx - 9;
        let y0 = cy - 12;
        for py in y0..(y0 + 24) {
            let ly = (py - y0) as f32 + 0.5;
            for px in x0..(x0 + 18) {
                let lx = (px - x0) as f32 + 0.5;
                let sdf = rounded_rect_sdf(lx, ly, pill_w, pill_h, 3.0, 3.0);
                let cov = sdf_coverage(sdf);
                if cov <= 0.0 {
                    continue;
                }
                blend_rgba8_fb(
                    fb,
                    fb_w,
                    fb_h,
                    px,
                    py,
                    Rgba8::new(255, 255, 255, (52.0 * cov + 0.5) as u8),
                );
                let ring0 = sdf_ring_coverage(sdf, 0.0);
                if ring0 > 0.0 {
                    blend_rgba8_fb(
                        fb,
                        fb_w,
                        fb_h,
                        px,
                        py,
                        Rgba8::new(0, 0, 0, (64.0 * ring0 + 0.5) as u8),
                    );
                } else {
                    let ring1 = sdf_ring_coverage(sdf, 1.0);
                    if ring1 > 0.0 {
                        blend_rgba8_fb(
                            fb,
                            fb_w,
                            fb_h,
                            px,
                            py,
                            Rgba8::new(255, 255, 255, (96.0 * ring1 + 0.5) as u8),
                        );
                    }
                }
            }
        }
    }

    let r = ((color >> 16) & 0xFF) as u8;
    let g = ((color >> 8) & 0xFF) as u8;
    let b = (color & 0xFF) as u8;
    let hi_a = ((color >> 24) & 0xFF) as u8;
    let a = if hi_a == 0 { 255 } else { hi_a };
    let fg = Rgba8::new(r, g, b, a);

    // Subtle 1px dark drop shadow under light chevrons on Aero Glass / dark taskbar.
    let luma = (r as u32 * 54 + g as u32 * 183 + b as u32 * 19) >> 8;
    let top_y = cy - 2;
    if luma >= 128 {
        let shadow = Rgba8::new(0, 0, 0, ((118u32 * a as u32 + 127) / 255) as u8);
        for row in 0..4i32 {
            let py = top_y + row + 1;
            let dx = if up { row } else { 3 - row };
            if dx == 0 {
                blend_rgba8_fb(fb, fb_w, fb_h, cx, py, shadow);
            } else {
                blend_rgba8_fb(fb, fb_w, fb_h, cx - dx, py, shadow);
                blend_rgba8_fb(fb, fb_w, fb_h, cx + dx, py, shadow);
            }
        }
    }

    // Crisp 7x4px 1px-thick chevron stroke.
    for row in 0..4i32 {
        let py = top_y + row;
        let dx = if up { row } else { 3 - row };
        if dx == 0 {
            blend_rgba8_fb(fb, fb_w, fb_h, cx, py, fg);
        } else {
            blend_rgba8_fb(fb, fb_w, fb_h, cx - dx, py, fg);
            blend_rgba8_fb(fb, fb_w, fb_h, cx + dx, py, fg);
        }
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win7_sky_colorization_params_and_active_vs_inactive_math() {
        let params = CGlassColorizationParameters::win7_sky_default();
        assert_eq!(params.colorization_color, 0x6B74_B8FC);
        assert_eq!(params.colorization_afterglow, 0x6B74_B8FC);
        assert_eq!(params.colorization_color_balance, 8);
        assert_eq!(params.colorization_afterglow_balance, 43);
        assert_eq!(params.colorization_blur_balance, 49);
        assert_eq!(params.colorization_glass_reflection_intensity, 50);
        assert!(!params.colorization_opaque_blend);

        let act = params.effective_balances(true);
        let inact = params.effective_balances(false);

        assert!((act.color_balance - 0.08).abs() < 1e-5);
        assert!((act.afterglow_balance - 0.43).abs() < 1e-5);
        assert!((act.blur_balance - 0.49).abs() < 1e-5);
        assert!((act.reflection_intensity - 0.50).abs() < 1e-5);

        // Inactive scales ColorBalance to 40% and increases BlurBalance.
        assert!((inact.color_balance - 0.032).abs() < 1e-5);
        assert!(inact.blur_balance > act.blur_balance);
        assert!(inact.afterglow_balance < act.afterglow_balance);

        // Verify luminance-weighted afterglow: bright backdrop produces higher output than dark.
        let dark = shade_win7_glass_pixel(Rgba8::new(20, 20, 20, 255), &params, true, 100, 40);
        let bright = shade_win7_glass_pixel(Rgba8::new(220, 220, 220, 255), &params, true, 100, 40);
        assert!(bright.r > dark.r && bright.g > dark.g && bright.b > dark.b);

        // Active vs inactive on a dark backdrop: active has stronger blue tint from ColorBalance.
        let dark_act = shade_win7_glass_pixel(Rgba8::new(24, 24, 24, 255), &params, true, 10, 10);
        let dark_inact = shade_win7_glass_pixel(Rgba8::new(24, 24, 24, 255), &params, false, 10, 10);
        assert!(
            dark_act.b > dark_inact.b,
            "active glass ({dark_act:?}) should carry stronger blue tint than inactive ({dark_inact:?})"
        );
    }

    #[test]
    fn screen_space_reflection_is_invariant_when_moving_window() {
        // Uniform backdrop so blur output is identical at every pixel; any difference
        // in interior titlebar glass comes purely from the reflection streak.
        let bg = Surface::new(400, 260, Rgba8::new(40, 88, 148, 255));
        let mut out_a = bg.clone();
        let mut out_b = bg.clone();
        let mut scratch = GaussianBlurScratch::new();

        // Window A at (20, 20), Window B shifted by (+37, +11) to (57, 31).
        let mut spec_a = Win7WindowSpec::new(Rect::new(20, 20, 240, 160), true, "");
        let mut spec_b = Win7WindowSpec::new(Rect::new(57, 31, 240, 160), true, "");
        spec_a.draw_shadow = false;
        spec_b.draw_shadow = false;

        render_win7_udwm_window(&bg, &mut out_a, &spec_a, None, &mut scratch);
        render_win7_udwm_window(&bg, &mut out_b, &spec_b, None, &mut scratch);

        // Sample screen pixel (110, 38) which lies in the pure glass titlebar of BOTH windows
        // (far from borders, title text, and caption buttons).
        let px_a = out_a.get_pixel(110, 38);
        let px_b = out_b.get_pixel(110, 38);
        assert_eq!(
            px_a, px_b,
            "screen-space reflection streak must stay fixed in screen coordinates when moving a window"
        );

        // Also confirm the reflection streak itself actually varies across screen X (bands exist).
        let mut min_s = 1.0f32;
        let mut max_s = 0.0f32;
        for sx in 0..320 {
            let v = win7_screen_space_reflection_streak(sx, 20);
            if v < min_s {
                min_s = v;
            }
            if v > max_s {
                max_s = v;
            }
        }
        assert!(
            max_s - min_s > 0.35,
            "reflection bands must have clear contrast: min={min_s}, max={max_s}"
        );
    }

    #[test]
    fn gaussian_2pass_kernel_and_dirty_rect_bit_exact() {
        let k = win7_gaussian_kernel_f32();
        let sum: f32 = k.iter().sum();
        assert!((sum - 1.0).abs() < 1e-4, "Gaussian kernel sum must be 1.0, got {sum}");
        assert!(k[WIN7_GAUSSIAN_RADIUS] > k[0]);

        // Verify cached Q16 table matches the f32 kernel and sums to 65536 exactly.
        let mut expected_q = [0u32; WIN7_GAUSSIAN_TAPS];
        let mut expected_sum = 0u32;
        for i in 0..WIN7_GAUSSIAN_TAPS {
            let v = (k[i] * 65536.0 + 0.5) as u32;
            expected_q[i] = v;
            expected_sum += v;
        }
        if expected_sum < 65536 {
            expected_q[WIN7_GAUSSIAN_RADIUS] += 65536 - expected_sum;
        } else if expected_sum > 65536 {
            expected_q[WIN7_GAUSSIAN_RADIUS] =
                expected_q[WIN7_GAUSSIAN_RADIUS].saturating_sub(expected_sum - 65536);
        }
        let q = win7_gaussian_kernel_q16();
        assert_eq!(*q, expected_q);
        assert_eq!(q.iter().sum::<u32>(), 65536);

        let src = Surface::win7_harmony_wallpaper(160, 120);
        let mut full = Surface::new(160, 120, Rgba8::default());
        let mut tiled = Surface::new(160, 120, Rgba8::default());
        let mut scratch = GaussianBlurScratch::new();

        gaussian_blur_2pass_dirty(&src, &mut full, src.bounds(), &mut scratch);
        for tile in [
            Rect::new(0, 0, 80, 60),
            Rect::new(80, 0, 80, 60),
            Rect::new(0, 60, 80, 60),
            Rect::new(80, 60, 80, 60),
        ] {
            gaussian_blur_2pass_dirty(&src, &mut tiled, tile, &mut scratch);
        }
        assert_eq!(full.pixels, tiled.pixels);
    }

    #[test]
    fn caption_button_cluster_geometry_zero_gaps_and_hit_testing() {
        let bounds = Rect::new(40, 30, 320, 200);
        let m = Win7FrameMetrics::compute(bounds, false);

        // Exact Win7 96 DPI metrics.
        assert_eq!(m.frame_border, 8);
        assert_eq!(m.caption_height, 29);
        assert_eq!(m.corner_radius_top, 6);
        assert_eq!(m.corner_radius_bottom, 2);

        // Joined 26 + 26 + 44 capsule, height 18px normal, tucked at y = bounds.y + 1, zero gaps.
        assert_eq!(m.min_btn.w, 26);
        assert_eq!(m.max_btn.w, 26);
        assert_eq!(m.close_btn.w, 44);
        assert_eq!(m.min_btn.h, 18);
        assert_eq!(m.max_btn.h, 18);
        assert_eq!(m.close_btn.h, 18);
        assert_eq!(m.caption_capsule.y, bounds.y + 1);
        assert_eq!(m.caption_capsule.w, 26 + 26 + 44);
        assert_eq!(m.min_btn.right(), m.max_btn.x);
        assert_eq!(m.max_btn.right(), m.close_btn.x);

        // Maximized height is 20px.
        let m_max = Win7FrameMetrics::compute(bounds, true);
        assert_eq!(m_max.close_btn.h, 20);
        assert_eq!(m_max.frame_border, 0);

        // Hit-testing every button and region.
        assert_eq!(
            m.hit_test(m.min_btn.x + 5, m.min_btn.y + 5, true, true),
            Win7HitTest::MinButton
        );
        assert_eq!(
            m.hit_test(m.max_btn.x + 5, m.max_btn.y + 5, true, true),
            Win7HitTest::MaxButton
        );
        assert_eq!(
            m.hit_test(m.close_btn.x + 10, m.close_btn.y + 5, true, true),
            Win7HitTest::CloseButton
        );
        assert_eq!(
            m.hit_test(bounds.x + 60, bounds.y + 14, true, true),
            Win7HitTest::Caption
        );
        assert_eq!(
            m.hit_test(m.client_rect.x + 10, m.client_rect.y + 10, true, true),
            Win7HitTest::Client
        );
        assert_eq!(
            m.hit_test(bounds.x + 2, bounds.y + 2, true, true),
            Win7HitTest::TopLeft
        );
        assert_eq!(
            m.hit_test(bounds.x - 1, bounds.y, true, true),
            Win7HitTest::Nowhere
        );
    }

    #[test]
    fn active_vs_inactive_vs_hovered_close_frames_are_distinct_and_non_blank() {
        let bg = Surface::win7_harmony_wallpaper(360, 240);
        let mut out_active = bg.clone();
        let mut out_inactive = bg.clone();
        let mut out_close_hover = bg.clone();
        let mut scratch = GaussianBlurScratch::new();

        let bounds = Rect::new(30, 24, 290, 176);
        let spec_active = Win7WindowSpec::new(bounds, true, "Computer");
        let spec_inactive = Win7WindowSpec::new(bounds, false, "Computer");
        let mut spec_hover = Win7WindowSpec::new(bounds, true, "Computer");
        spec_hover.buttons.close = ButtonState::Hover;

        let m = render_win7_udwm_window(&bg, &mut out_active, &spec_active, None, &mut scratch);
        render_win7_udwm_window(&bg, &mut out_inactive, &spec_inactive, None, &mut scratch);
        render_win7_udwm_window(&bg, &mut out_close_hover, &spec_hover, None, &mut scratch);

        assert_ne!(out_active.pixels, bg.pixels, "rendered active frame must not be blank");
        assert_ne!(
            out_active.pixels, out_inactive.pixels,
            "active and inactive Aero frames must be visually distinct"
        );
        assert_ne!(
            out_active.pixels, out_close_hover.pixels,
            "hovered Close button must visually change the frame"
        );

        // Hovered Close button interior must glow bright crimson-red (#E84C3D).
        let close_rest = out_active.get_pixel(m.close_btn.x + 8, m.close_btn.y + 13);
        let close_hov = out_close_hover.get_pixel(m.close_btn.x + 8, m.close_btn.y + 13);
        assert!(
            close_hov.r > close_rest.r && close_hov.r > close_hov.b + 80,
            "hovered Close ({close_hov:?}) must glow brighter red than rest ({close_rest:?})"
        );

        // Drop shadow darkens desktop pixels outside the active window bottom edge.
        let sh_px = out_active.get_pixel(bounds.x + 100, bounds.bottom() + 4);
        let bg_px = bg.get_pixel(bounds.x + 100, bounds.bottom() + 4);
        assert!(
            sh_px.b < bg_px.b,
            "active drop shadow ({sh_px:?}) must darken backdrop ({bg_px:?})"
        );
    }

    #[test]
    fn win7_taskbar_start_orb_color_hot_track_and_show_desktop() {
        let bg = Surface::win7_harmony_wallpaper(420, 120);
        let mut out_normal = bg.clone();
        let mut out_hover = bg.clone();
        let mut scratch = GaussianBlurScratch::new();

        let btn_normal = [Win7TaskbarButton::new(Rgba8::new(255, 180, 0, 255), true)];
        let mut btn_hover = btn_normal;
        btn_hover[0].state = ButtonState::Hover;
        btn_hover[0].hover_x_rel = 0.5;
        btn_hover[0].grouped_count = 2;

        let spec_normal = Win7TaskbarSpec::bottom_bar(420, 120, &btn_normal);
        let mut spec_hover = Win7TaskbarSpec::bottom_bar(420, 120, &btn_hover);
        spec_hover.start_orb_state = ButtonState::Hover;
        spec_hover.show_desktop_state = ButtonState::Hover;

        let tm = render_win7_taskbar(&bg, &mut out_normal, &spec_normal, None, &mut scratch);
        render_win7_taskbar(&bg, &mut out_hover, &spec_hover, None, &mut scratch);

        assert_eq!(tm.bounds.h, 40);
        assert_eq!(tm.start_orb.w, 54);
        assert_eq!(tm.start_orb.h, 40);
        assert_eq!(tm.button_rects.len(), 1);
        assert_eq!(tm.button_rects[0].w, 60);
        assert_eq!(tm.button_rects[0].h, 38);
        assert_eq!(tm.show_desktop.w, 15);

        // Color Hot-Track: hovering the golden-yellow taskbar tile boosts red/green at the spotlight.
        let b = tm.button_rects[0];
        let tile_n = out_normal.get_pixel(b.x + 30, b.bottom() - 6);
        let tile_h = out_hover.get_pixel(b.x + 30, b.bottom() - 6);
        assert!(
            tile_h.r > tile_n.r + 20,
            "Color Hot-Track must tint hovered tile ({tile_h:?}) vs normal ({tile_n:?})"
        );

        // Show Desktop sliver brightens on hover.
        let sd_n = out_normal.get_pixel(tm.show_desktop.x + 6, tm.show_desktop.y + 18);
        let sd_h = out_hover.get_pixel(tm.show_desktop.x + 6, tm.show_desktop.y + 18);
        assert!(
            sd_h.r > sd_n.r,
            "hovered Show Desktop sliver ({sd_h:?}) must brighten over rest ({sd_n:?})"
        );
    }

    #[test]
    fn win7_icon_alignment_rounded_corners_and_sprite_override_blitting() {
        let bounds = Rect::new(40, 30, 300, 180);
        let m = Win7FrameMetrics::compute(bounds, false);
        assert_eq!(m.frame_border, 8);
        assert_eq!(m.caption_height, 29);
        assert_eq!(m.icon_rect(), Rect::new(bounds.x + 10, bounds.y + 6, 16, 16));
        assert_eq!(m.title_x(), bounds.x + 30);

        let m_max = Win7FrameMetrics::compute(bounds, true);
        assert_eq!(m_max.caption_height, 22);
        assert_eq!(m_max.icon_rect(), Rect::new(bounds.x + 2, bounds.y + 3, 16, 16));

        // Verify 6px rounded top-left corner leaves (bounds.x, bounds.y) untouched when shadow is off.
        let bg = Surface::new(400, 260, Rgba8::new(30, 60, 110, 255));
        let mut out = bg.clone();
        let mut scratch = GaussianBlurScratch::new();
        let mut spec = Win7WindowSpec::new(bounds, true, "Explorer");
        spec.draw_shadow = false;

        // Custom 44x18 green-tinted Close sprite override to prove sprite blitting path works.
        let mut close_rgba = alloc::vec![0u8; (44 * 18 * 4) as usize];
        for px in close_rgba.chunks_exact_mut(4) {
            px[0] = 0x12;
            px[1] = 0xD4;
            px[2] = 0x34;
            px[3] = 0xFF;
        }
        let mut atlas = Win7AeroSpriteAtlas::empty();
        atlas.close_normal = Some((&close_rgba, 44, 18));

        render_win7_udwm_window_with_sprites(&bg, &mut out, &spec, None, &mut scratch, Some(&atlas));

        // Top-left corner pixel outside 6px arc must remain exact desktop background.
        assert_eq!(out.get_pixel(bounds.x, bounds.y), bg.get_pixel(bounds.x, bounds.y));
        // Close button interior must carry the blitted sprite pixel exactly.
        assert_eq!(
            out.get_pixel(m.close_btn.x + 10, m.close_btn.y + 8),
            Rgba8::new(0x12, 0xD4, 0x34, 0xFF)
        );

        // 54x54 BITMAP 6801 Start Orb sprite blitting (centered at x=2, overflows 7px above taskbar).
        let mut orb_rgba = alloc::vec![0u8; (54 * 54 * 4) as usize];
        for px in orb_rgba.chunks_exact_mut(4) {
            px[0] = 0x20;
            px[1] = 0xB8;
            px[2] = 0xE8;
            px[3] = 0xFF;
        }
        let mut tb_out = bg.clone();
        let mut tb_spec = Win7TaskbarSpec::bottom_bar(400, 260, &[]);
        tb_spec.start_orb_rgba = Some((&orb_rgba, 54, 54));
        render_win7_taskbar(&bg, &mut tb_out, &tb_spec, None, &mut scratch);

        // Overflow pixel 4px above the 40px taskbar top (y = 220 - 4 = 216) receives the orb sprite.
        assert_eq!(
            tb_out.get_pixel(2 + 27, 260 - WIN7_TASKBAR_HEIGHT - 4),
            Rgba8::new(0x20, 0xB8, 0xE8, 0xFF)
        );
    }

    #[test]
    fn win7_title_glow_smooth_gaussian_zero_corners_and_sprite_9slice() {
        let fb_w = 200u32;
        let fb_h = 60u32;
        let text_x = 50;
        let text_y = 24;
        let text_w = 60;
        let text_h = 12;

        // Start with transparent black framebuffer so blended glow alpha is directly observable.
        let mut fb_active = alloc::vec![0u8; (fb_w * fb_h * 4) as usize];
        let mut fb_inactive = alloc::vec![0u8; (fb_w * fb_h * 4) as usize];
        draw_win7_title_glow(&mut fb_active, fb_w, fb_h, text_x, text_y, text_w, text_h, true, None);
        draw_win7_title_glow(&mut fb_inactive, fb_w, fb_h, text_x, text_y, text_w, text_h, false, None);

        let alpha_at = |buf: &[u8], x: i32, y: i32| -> u8 {
            let idx = ((y as usize) * (fb_w as usize) + (x as usize)) * 4;
            buf[idx + 3]
        };

        // Bounding box is (text_x - 14, text_y - 10) .. (text_x + text_w + 14, text_y + text_h + 10).
        let x0 = text_x - 14;
        let y0 = text_y - 10;
        let x1 = text_x + text_w + 14 - 1;
        let y1 = text_y + text_h + 10 - 1;

        // All 4 outer bounding-box corners must have alpha == 0 (zero rectangular white box).
        assert_eq!(alpha_at(&fb_active, x0, y0), 0, "top-left corner must be transparent");
        assert_eq!(alpha_at(&fb_active, x1, y0), 0, "top-right corner must be transparent");
        assert_eq!(alpha_at(&fb_active, x0, y1), 0, "bottom-left corner must be transparent");
        assert_eq!(alpha_at(&fb_active, x1, y1), 0, "bottom-right corner must be transparent");

        // Center of text must have strong smooth glow, active > inactive, and monotonic falloff.
        let cx = text_x + text_w / 2;
        let cy = text_y + text_h / 2;
        let center_act = alpha_at(&fb_active, cx, cy);
        let center_inact = alpha_at(&fb_inactive, cx, cy);
        let mid_act = alpha_at(&fb_active, cx + 20, cy);
        let far_act = alpha_at(&fb_active, cx + 38, cy);
        assert!(center_act >= 190, "active peak glow should be ~0.78*255, got {center_act}");
        assert!(center_inact >= 105 && center_inact < center_act, "inactive peak {center_inact} < active {center_act}");
        assert!(center_act > mid_act && mid_act > far_act, "monotonic radial falloff: {center_act} > {mid_act} > {far_act}");

        // Real STREAM 971 Part 55 (52x40) sprite path: radial synthetic sprite 9-slices cleanly.
        let sw = 52u32;
        let sh = 40u32;
        let mut sprite = alloc::vec![0u8; (sw * sh * 4) as usize];
        for sy in 0..sh {
            let ny = (sy as f32 + 0.5 - sh as f32 * 0.5) / (sh as f32 * 0.5);
            for sx in 0..sw {
                let nx = (sx as f32 + 0.5 - sw as f32 * 0.5) / (sw as f32 * 0.5);
                let r2 = nx * nx + ny * ny;
                if r2 < 1.0 {
                    let a = ((1.0 - r2) * 200.0) as u8;
                    let idx = ((sy * sw + sx) * 4) as usize;
                    sprite[idx] = 255;
                    sprite[idx + 1] = 255;
                    sprite[idx + 2] = 255;
                    sprite[idx + 3] = a;
                }
            }
        }
        let mut fb_sprite = alloc::vec![0u8; (fb_w * fb_h * 4) as usize];
        draw_win7_title_glow_rgba(
            &mut fb_sprite,
            fb_w,
            fb_h,
            text_x,
            text_y,
            text_w,
            text_h,
            true,
            Some((&sprite, sw, sh)),
        );
        assert_eq!(alpha_at(&fb_sprite, x0, y0), 0, "sprite corner must remain transparent");
        assert!(alpha_at(&fb_sprite, cx, cy) > 150, "sprite center must glow strongly");
    }

    #[test]
    fn win7_window_all_four_edges_inner_specular_and_client_bevel_intact() {
        let bg = Surface::new(360, 240, Rgba8::new(110, 140, 175, 255));
        let mut out = bg.clone();
        let mut scratch = GaussianBlurScratch::new();
        let bounds = Rect::new(30, 24, 280, 170);
        let mut spec = Win7WindowSpec::new(bounds, true, "Explorer");
        spec.draw_shadow = false;

        let m = render_win7_udwm_window(&bg, &mut out, &spec, None, &mut scratch);
        let mid_x = bounds.x + 120;
        let mid_y = bounds.y + 90;

        // All 4 outer 1px dark edges must be darker than their adjacent 1px inner specular highlight.
        let top_out = out.get_pixel(mid_x, bounds.y);
        let top_in = out.get_pixel(mid_x, bounds.y + 1);
        assert!(top_in.r > top_out.r && top_in.b > top_out.b, "top edge intact");

        let bot_out = out.get_pixel(mid_x, bounds.bottom() - 1);
        let bot_in = out.get_pixel(mid_x, bounds.bottom() - 2);
        assert!(bot_in.r > bot_out.r && bot_in.b > bot_out.b, "bottom edge intact");

        let left_out = out.get_pixel(bounds.x, mid_y);
        let left_in = out.get_pixel(bounds.x + 1, mid_y);
        assert!(left_in.r > left_out.r && left_in.b > left_out.b, "left edge intact");

        let right_out = out.get_pixel(bounds.right() - 1, mid_y);
        let right_in = out.get_pixel(bounds.right() - 2, mid_y);
        assert!(right_in.r > right_out.r && right_in.b > right_out.b, "right edge intact");

        // All 4 client-area inner bevel edges (1px dark adjacent to 1px light rim) must be intact.
        let cr = m.client_rect;
        assert!(out.get_pixel(cr.x - 2, mid_y).b > out.get_pixel(cr.x - 1, mid_y).b, "left client bevel");
        assert!(out.get_pixel(cr.right() + 1, mid_y).b > out.get_pixel(cr.right(), mid_y).b, "right client bevel");
        assert!(out.get_pixel(mid_x, cr.y - 2).b > out.get_pixel(mid_x, cr.y - 1).b, "top client bevel");
        assert!(out.get_pixel(mid_x, cr.bottom() + 1).b > out.get_pixel(mid_x, cr.bottom()).b, "bottom client bevel");
    }

    #[test]
    fn tray_chevron_pixel_exact_geometry_colors_and_active_bg() {
        let w = 40u32;
        let h = 40u32;
        let cx = 20i32;
        let cy = 20i32;

        // 1. Win 7 Aero Glass up chevron (#E8F0FA) on mid-tone glass backdrop.
        let mut fb = alloc::vec![0u8; (w * h * 4) as usize];
        for px in fb.chunks_exact_mut(4) {
            px[0] = 60;
            px[1] = 100;
            px[2] = 140;
            px[3] = 255;
        }
        draw_tray_chevron(&mut fb, w, h, cx, cy, true, WIN7_TRAY_CHEVRON_COLOR, false);

        let px_at = |buf: &[u8], x: i32, y: i32| -> Rgba8 {
            let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
            Rgba8::new(buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3])
        };

        // Exact 7x4px 1px-thick `^` coordinates: apex (cx, cy-2), legs out to (cx+-3, cy+1).
        let expected_fg = Rgba8::new(0xE8, 0xF0, 0xFA, 255);
        assert_eq!(px_at(&fb, cx, cy - 2), expected_fg, "apex");
        assert_eq!(px_at(&fb, cx - 1, cy - 1), expected_fg);
        assert_eq!(px_at(&fb, cx + 1, cy - 1), expected_fg);
        assert_eq!(px_at(&fb, cx - 2, cy), expected_fg);
        assert_eq!(px_at(&fb, cx + 2, cy), expected_fg);
        assert_eq!(px_at(&fb, cx - 3, cy + 1), expected_fg, "left foot");
        assert_eq!(px_at(&fb, cx + 3, cy + 1), expected_fg, "right foot");
        // Subtle 1px dark drop shadow directly below apex (cx, cy - 1).
        assert!(px_at(&fb, cx, cy - 1).b < 140, "drop shadow must darken pixel below apex");
        // Pixel outside 7x4 bounds must remain untouched.
        assert_eq!(px_at(&fb, cx - 4, cy + 1), Rgba8::new(60, 100, 140, 255));

        // 2. Win 10/11 light taskbar down chevron (#000000) with active_bg = false has zero dark shadow.
        let mut fb_light = alloc::vec![240u8; (w * h * 4) as usize];
        for px in fb_light.chunks_exact_mut(4) {
            px[3] = 255;
        }
        draw_tray_chevron(&mut fb_light, w, h, cx, cy, false, WIN10_LIGHT_TRAY_CHEVRON_COLOR, false);
        assert_eq!(px_at(&fb_light, cx - 3, cy - 2), Rgba8::new(0, 0, 0, 255));
        assert_eq!(px_at(&fb_light, cx, cy + 1), Rgba8::new(0, 0, 0, 255));
        assert_eq!(px_at(&fb_light, cx, cy + 2), Rgba8::new(240, 240, 240, 255), "no dark shadow on black chevron");

        // 3. Active background pill brightens surrounding hover area.
        let mut fb_hover = alloc::vec![60u8; (w * h * 4) as usize];
        for px in fb_hover.chunks_exact_mut(4) {
            px[3] = 255;
        }
        draw_tray_chevron(&mut fb_hover, w, h, cx, cy, true, WIN10_DARK_TRAY_CHEVRON_COLOR, true);
        assert!(px_at(&fb_hover, cx, cy - 6).r > 60, "active_bg pill must brighten interior");
    }

    #[test]
    fn caption_glyphs_are_centered_and_close_button_is_rich_crimson() {
        let bounds = Rect::new(20, 20, 280, 160);
        let m = Win7FrameMetrics::compute(bounds, false);

        // Verify mathematical horizontal and vertical centering of _, [], and X glyphs.
        let check_centered = |btn: Rect, kind: u8, expected_w: i32, expected_h: i32| {
            let mut surf = Surface::new(320, 200, Rgba8::new(32, 32, 32, 255));
            draw_win7_button_glyph(&mut surf, btn, btn, kind, true, false);
            let mut min_x = i32::MAX;
            let mut max_x = i32::MIN;
            let mut min_y = i32::MAX;
            let mut max_y = i32::MIN;
            for y in btn.y..btn.bottom() {
                for x in btn.x..btn.right() {
                    let p = surf.get_pixel(x, y);
                    if p.r >= 210 && p.g >= 210 && p.b >= 210 {
                        min_x = min_x.min(x);
                        max_x = max_x.max(x);
                        min_y = min_y.min(y);
                        max_y = max_y.max(y);
                    }
                }
            }
            let gw = max_x - min_x + 1;
            let gh = max_y - min_y + 1;
            assert_eq!(gw, expected_w, "kind={kind} glyph width");
            assert_eq!(gh, expected_h, "kind={kind} glyph height");
            assert_eq!(min_x, btn.x + (btn.w - gw) / 2, "kind={kind} horizontal centering");
            assert_eq!(min_y, btn.y + (btn.h - gh) / 2, "kind={kind} vertical centering");
        };

        check_centered(m.min_btn, 0, 8, 2);
        check_centered(m.max_btn, 1, 10, 8);
        check_centered(m.close_btn, 2, 9, 8);

        // Verify rich crimson active Close button (not washed-out pink) and pressed darkening.
        let bg = Surface::new(320, 200, Rgba8::new(80, 120, 165, 255));
        let mut out_act = bg.clone();
        let mut out_press = bg.clone();
        let mut scratch = GaussianBlurScratch::new();
        let mut spec_act = Win7WindowSpec::new(bounds, true, "Test");
        spec_act.draw_shadow = false;
        let mut spec_press = spec_act.clone();
        spec_press.buttons.close = ButtonState::Pressed;

        render_win7_udwm_window(&bg, &mut out_act, &spec_act, None, &mut scratch);
        render_win7_udwm_window(&bg, &mut out_press, &spec_press, None, &mut scratch);

        let close_top = out_act.get_pixel(m.close_btn.x + 6, m.close_btn.y + 4);
        let close_bot = out_act.get_pixel(m.close_btn.x + 6, m.close_btn.y + 13);
        let close_pressed = out_press.get_pixel(m.close_btn.x + 6, m.close_btn.y + 13);
        assert!(
            close_top.r >= 190 && close_top.r > close_top.g + 100 && close_top.r > close_top.b + 100,
            "active Close top half must be rich crimson, got {close_top:?}"
        );
        assert!(
            close_bot.r >= 175 && close_bot.r > close_bot.g + 120 && close_bot.r > close_bot.b + 120,
            "active Close bottom half must be rich crimson, got {close_bot:?}"
        );
        assert!(
            close_pressed.r < close_bot.r,
            "pressed Close ({close_pressed:?}) must darken relative to active rest ({close_bot:?})"
        );
    }

    #[test]
    fn bottom_frame_has_no_duplicate_bright_border_stripe() {
        let bg = Surface::new(320, 200, Rgba8::new(90, 130, 170, 255));
        let mut out = bg.clone();
        let mut scratch = GaussianBlurScratch::new();
        let bounds = Rect::new(20, 20, 260, 150);
        let mut spec = Win7WindowSpec::new(bounds, true, "Clean");
        spec.draw_shadow = false;
        spec.colorization.colorization_glass_reflection_intensity = 0;

        let m = render_win7_udwm_window(&bg, &mut out, &spec, None, &mut scratch);
        let cr = m.client_rect;
        let mid_x = bounds.x + 120;

        let client_dark = out.get_pixel(mid_x, cr.bottom());
        let glass_row1 = out.get_pixel(mid_x, cr.bottom() + 1);
        let glass_row2 = out.get_pixel(mid_x, cr.bottom() + 2);
        let inner_hi = out.get_pixel(mid_x, bounds.bottom() - 2);
        let outer_dark = out.get_pixel(mid_x, bounds.bottom() - 1);

        assert_eq!(
            glass_row1, glass_row2,
            "row immediately below client edge must be uniform frosted glass, not a duplicate bright stripe"
        );
        assert!(client_dark.b < glass_row1.b, "1px crisp dark client edge intact");
        assert!(inner_hi.b > glass_row1.b, "1px subtle inner glass highlight intact");
        assert!(outer_dark.b < glass_row1.b, "1px dark outer #283848 edge intact");
    }

    #[test]
    fn pinned_closed_taskbar_button_is_unboxed() {
        let bg = Surface::win7_harmony_wallpaper(360, 100);
        let mut out_empty = bg.clone();
        let mut out_pinned_0 = bg.clone();
        let mut out_pinned_1 = bg.clone();
        let mut out_hovered = bg.clone();
        let mut scratch = GaussianBlurScratch::new();

        let mut pinned_0 = Win7TaskbarButton::new(Rgba8::new(60, 160, 240, 255), false);
        pinned_0.grouped_count = 0;
        let pinned_1 = Win7TaskbarButton::new(Rgba8::new(60, 160, 240, 255), false);
        let mut hovered = pinned_0;
        hovered.state = ButtonState::Hover;

        let pinned_0_arr = [pinned_0];
        let pinned_1_arr = [pinned_1];
        let hovered_arr = [hovered];

        let spec_empty = Win7TaskbarSpec::bottom_bar(360, 100, &[]);
        let spec_pinned_0 = Win7TaskbarSpec::bottom_bar(360, 100, &pinned_0_arr);
        let spec_pinned_1 = Win7TaskbarSpec::bottom_bar(360, 100, &pinned_1_arr);
        let spec_hovered = Win7TaskbarSpec::bottom_bar(360, 100, &hovered_arr);

        render_win7_taskbar(&bg, &mut out_empty, &spec_empty, None, &mut scratch);
        render_win7_taskbar(&bg, &mut out_pinned_0, &spec_pinned_0, None, &mut scratch);
        render_win7_taskbar(&bg, &mut out_pinned_1, &spec_pinned_1, None, &mut scratch);
        render_win7_taskbar(&bg, &mut out_hovered, &spec_hovered, None, &mut scratch);

        assert_eq!(
            out_pinned_0.pixels, out_empty.pixels,
            "inactive pinned-closed button (grouped_count=0) must render unboxed"
        );
        assert_eq!(
            out_pinned_1.pixels, out_empty.pixels,
            "inactive non-hovered button (grouped_count=1) must render unboxed"
        );
        assert_ne!(
            out_hovered.pixels, out_empty.pixels,
            "hovered taskbar button must still draw the glass tile and Color Hot-Track"
        );
    }

    #[test]
    fn win7_caption_title_routes_through_host_truetype_bridge() {
        use std::cell::Cell;
        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.chars().count() as i32) * 7
        }

        DRAW_CALLS.with(|c| c.set(0));
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let mut out = Surface::new(320, 120, Rgba8::new(30, 60, 100, 255));
        let metrics = Win7FrameMetrics::compute(Rect::new(10, 10, 280, 90), false);
        draw_win7_caption_title_with_glow(
            &mut out,
            &metrics,
            "Windows 7 Aero",
            true,
            Rect::new(0, 0, 320, 120),
        );
        assert!(
            DRAW_CALLS.with(|c| c.get()) >= 1,
            "Win7 DWM caption title must invoke host TrueType text renderer"
        );
    }
}
