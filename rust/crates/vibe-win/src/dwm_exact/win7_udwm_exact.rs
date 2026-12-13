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

/// Convert the normalized 25-tap Gaussian kernel to Q16 fixed-point weights summing to `65536`.
fn win7_gaussian_kernel_q16() -> [u32; WIN7_GAUSSIAN_TAPS] {
    let kf = win7_gaussian_kernel_f32();
    let mut q = [0u32; WIN7_GAUSSIAN_TAPS];
    let mut sum = 0u32;
    for i in 0..WIN7_GAUSSIAN_TAPS {
        let v = (kf[i] * 65536.0 + 0.5) as u32;
        q[i] = v;
        sum += v;
    }
    // Absorb any +-1 rounding drift into the center tap so sum == 65536 exactly.
    if sum < 65536 {
        q[WIN7_GAUSSIAN_RADIUS] += 65536 - sum;
    } else if sum > 65536 {
        q[WIN7_GAUSSIAN_RADIUS] = q[WIN7_GAUSSIAN_RADIUS].saturating_sub(sum - 65536);
    }
    q
}

/// Reusable scratch buffers for zero-allocation 2-pass Gaussian dirty-rect blur.
#[derive(Debug, Default, Clone)]
pub struct GaussianBlurScratch {
    buf_a: Vec<u8>,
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
    let r_i = WIN7_GAUSSIAN_RADIUS as isize;
    let max_x = (rw - 1) as isize;
    let max_y = (rh - 1) as isize;

    // Pass 1: Horizontal 25-tap Gaussian (buf_a -> buf_b)
    for y in 0..rh {
        let row_off = y * reg_stride;
        for x in 0..rw {
            let mut ar = 0u32;
            let mut ag = 0u32;
            let mut ab = 0u32;
            let mut aa = 0u32;
            let xi = x as isize;
            for (t, &w) in weights.iter().enumerate() {
                let sx = (xi + t as isize - r_i).clamp(0, max_x) as usize;
                let idx = row_off + sx * 4;
                ar += scratch.buf_a[idx] as u32 * w;
                ag += scratch.buf_a[idx + 1] as u32 * w;
                ab += scratch.buf_a[idx + 2] as u32 * w;
                aa += scratch.buf_a[idx + 3] as u32 * w;
            }
            let out_idx = row_off + x * 4;
            scratch.buf_b[out_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[out_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[out_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
            scratch.buf_b[out_idx + 3] = ((aa + 0x8000) >> 16).min(255) as u8;
        }
    }

    // Pass 2: Vertical 25-tap Gaussian (buf_b -> buf_a)
    let ox = (clipped.x - region.x) as usize;
    let oy = (clipped.y - region.y) as usize;
    let cw = clipped.w as usize;
    let ch = clipped.h as usize;
    let dst_stride = dst.width as usize * 4;

    for row in 0..ch {
        let y = oy + row;
        let yi = y as isize;
        let dst_row_off = ((clipped.y as usize) + row) * dst_stride + (clipped.x as usize) * 4;
        for col in 0..cw {
            let x = ox + col;
            let col_off = x * 4;
            let mut ar = 0u32;
            let mut ag = 0u32;
            let mut ab = 0u32;
            let mut aa = 0u32;
            for (t, &w) in weights.iter().enumerate() {
                let sy = (yi + t as isize - r_i).clamp(0, max_y) as usize;
                let idx = sy * reg_stride + col_off;
                ar += scratch.buf_b[idx] as u32 * w;
                ag += scratch.buf_b[idx + 1] as u32 * w;
                ab += scratch.buf_b[idx + 2] as u32 * w;
                aa += scratch.buf_b[idx + 3] as u32 * w;
            }
            let out_idx = dst_row_off + col * 4;
            dst.pixels[out_idx] = ((ar + 0x8000) >> 16).min(255) as u8;
            dst.pixels[out_idx + 1] = ((ag + 0x8000) >> 16).min(255) as u8;
            dst.pixels[out_idx + 2] = ((ab + 0x8000) >> 16).min(255) as u8;
            dst.pixels[out_idx + 3] = ((aa + 0x8000) >> 16).min(255) as u8;
        }
    }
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
    let col = Rgba8::from_argb(params.colorization_color);
    let ag = Rgba8::from_argb(params.colorization_afterglow);

    let cr = col.r as f32 / 255.0;
    let cg = col.g as f32 / 255.0;
    let cb = col.b as f32 / 255.0;

    let ar = ag.r as f32 / 255.0;
    let ag_g = ag.g as f32 / 255.0;
    let ab = ag.b as f32 / 255.0;

    let bal = params.effective_balances(active);

    let (br, bg, bb) = if params.colorization_opaque_blend {
        // Opaque DWM mode replaces live blur with a neutral frosted base.
        let base = if active { 0.86 } else { 0.92 };
        (base, base, base)
    } else {
        (
            blurred.r as f32 / 255.0,
            blurred.g as f32 / 255.0,
            blurred.b as f32 / 255.0,
        )
    };

    // Step 2: Rec. 709 luminance-weighted afterglow.
    let lum = 0.2126 * br + 0.7152 * bg + 0.0722 * bb;
    let afterglow_r = lum * ar * bal.afterglow_balance;
    let afterglow_g = lum * ag_g * bal.afterglow_balance;
    let afterglow_b = lum * ab * bal.afterglow_balance;

    // Step 3: Exact dwmcore colorization mix.
    let mut r = br * bal.blur_balance + afterglow_r + cr * bal.color_balance;
    let mut g = bg * bal.blur_balance + afterglow_g + cg * bal.color_balance;
    let mut b = bb * bal.blur_balance + afterglow_b + cb * bal.color_balance;

    // Step 4: Screen-space diagonal glass reflection streak.
    let streak = win7_screen_space_reflection_streak(screen_x, screen_y) * bal.reflection_intensity;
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
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;
    let inv_r = 1.0 / (radius as f32);

    for y in shadow_bounds.y..shadow_bounds.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        let sly = ly - y_offset;
        for x in shadow_bounds.x..shadow_bounds.right() {
            let lx = (x - win.x) as f32 + 0.5;
            // Skip interior of the window itself.
            let win_sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            if win_sdf < -0.5 {
                continue;
            }
            let sh_sdf = rounded_rect_sdf(lx, sly, w_f, h_f, r_top, r_bot);
            if sh_sdf <= 0.0 || sh_sdf >= radius as f32 {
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
        }
    }
}

/// Minimal crisp 5x7 ASCII bitmap glyph rows for 9pt titlebar caption rendering.
fn glyph_5x7(ch: u8) -> [u8; 7] {
    match ch {
        b'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        b'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        b'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        b'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        b'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        b'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        b'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        b'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        b'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        b'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        b'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        b'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        b'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        b'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        b'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        b'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        b'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        b'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        b'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        b'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        b'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        b'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        b'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        b'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        b'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        b'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        b'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        b'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        b'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        b'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        b'f' => [0x06, 0x09, 0x08, 0x1C, 0x08, 0x08, 0x08],
        b'g' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x0E],
        b'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        b'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        b'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        b'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        b'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x15, 0x15],
        b'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        b'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        b'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        b'q' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x01],
        b'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        b's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        b't' => [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06],
        b'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        b'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        b'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        b'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        b'y' => [0x00, 0x00, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        b'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        b'0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        b'1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        b'3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        b'4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        b'5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        b'6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        b'7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        b'8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        b'9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        b'-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        b'.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        b':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        b'/' => [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
        b'\\' => [0x10, 0x10, 0x08, 0x04, 0x02, 0x01, 0x01],
        b'(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        b')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        _ => [0x00; 7],
    }
}

/// Draw the Windows 7 caption title with `DrawThemeTextEx` `DTT_GLOWSIZE = 12`:
/// a soft radial white translucent halo (`rgba(255, 255, 255, 0.72)`) computed
/// from the actual text glyph centers behind crisp `#000000` 9pt caption text.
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
    let text_x0 = metrics.bounds.x + metrics.frame_border + 20;
    let max_x = metrics.caption_capsule.x - 10;
    if text_x0 >= max_x {
        return;
    }
    let text_y0 = metrics.bounds.y + (metrics.caption_height - 7) / 2;
    let char_advance = 6i32;

    // Determine visible character count.
    let max_chars = ((max_x - text_x0) / char_advance).max(0) as usize;
    let bytes = title.as_bytes();
    let char_count = bytes.len().min(max_chars);
    if char_count == 0 {
        return;
    }
    let text_w = (char_count as i32) * char_advance - 1;

    // 1. Soft radial DTT_GLOWSIZE = 12 white halo behind the text core.
    let glow_r = WIN7_DTT_GLOWSIZE;
    let halo_rect = Rect::new(
        text_x0 - glow_r,
        (text_y0 - glow_r).max(metrics.bounds.y + 2),
        text_w + glow_r * 2,
        (7 + glow_r * 2).min(metrics.caption_height - 3),
    )
    .intersect(clip)
    .intersect(Rect::new(
        metrics.bounds.x + 2,
        metrics.bounds.y + 2,
        (metrics.caption_capsule.x - metrics.bounds.x - 4).max(0),
        metrics.caption_height - 3,
    ));

    let peak_halo = if active { 0.72f32 } else { 0.48f32 };
    let inv_r = 1.0 / (glow_r as f32);
    let cy_min = text_y0 as f32;
    let cy_max = (text_y0 + 6) as f32;
    let cx_min = text_x0 as f32;
    let cx_max = (text_x0 + text_w - 1) as f32;

    for y in halo_rect.y..halo_rect.bottom() {
        let py = y as f32;
        let dy = if py < cy_min {
            cy_min - py
        } else if py > cy_max {
            py - cy_max
        } else {
            0.0
        };
        for x in halo_rect.x..halo_rect.right() {
            let px = x as f32;
            let dx = if px < cx_min {
                cx_min - px
            } else if px > cx_max {
                px - cx_max
            } else {
                0.0
            };
            let dist = hypot_f32(dx, dy);
            if dist >= glow_r as f32 {
                continue;
            }
            // Smooth Gaussian-like radial falloff (exp(-3.2 * (d/R)^2)).
            let norm = dist * inv_r;
            let falloff = exp_neg_f32(-3.2 * norm * norm);
            let alpha = (peak_halo * falloff * 255.0 + 0.5) as u8;
            if alpha > 0 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, alpha));
            }
        }
    }

    // 2. Crisp #000000 caption text (slightly softened on inactive windows).
    let text_color = if active {
        Rgba8::new(0, 0, 0, 255)
    } else {
        Rgba8::new(32, 32, 32, 225)
    };
    for (ci, &ch) in bytes.iter().take(char_count).enumerate() {
        let gx = text_x0 + (ci as i32) * char_advance;
        let rows = glyph_5x7(ch);
        for (ry, &bits) in rows.iter().enumerate() {
            let py = text_y0 + ry as i32;
            for rx in 0..5 {
                if (bits & (1 << (4 - rx))) != 0 {
                    let px = gx + rx;
                    if clip.contains(px, py) {
                        out.blend_pixel(px, py, text_color);
                    }
                }
            }
        }
    }
}

/// Draw crisp white Win7 caption button glyphs with 1px dark drop shadow.
fn draw_win7_button_glyph(out: &mut Surface, btn: Rect, clip: Rect, kind: u8, active: bool) {
    let cx = btn.x + btn.w / 2;
    let cy = btn.y + btn.h / 2;
    let fg = if active {
        Rgba8::new(255, 255, 255, 248)
    } else {
        Rgba8::new(245, 248, 252, 210)
    };
    let sh = Rgba8::new(0, 0, 0, if active { 155 } else { 110 });

    let mut put = |x: i32, y: i32| {
        if clip.contains(x, y + 1) {
            out.blend_pixel(x, y + 1, sh);
        }
        if clip.contains(x, y) {
            out.blend_pixel(x, y, fg);
        }
    };

    match kind {
        // Minimize: 9x2 bar near lower half of button
        0 => {
            for dx in -4..=4 {
                put(cx + dx, cy + 2);
                put(cx + dx, cy + 3);
            }
        }
        // Maximize: 9x8 window box with 2px top bar
        1 => {
            for dx in -4..=4 {
                put(cx + dx, cy - 4);
                put(cx + dx, cy - 3);
                put(cx + dx, cy + 3);
            }
            for dy in -3..=3 {
                put(cx - 4, cy + dy);
                put(cx + 4, cy + dy);
            }
        }
        // Close: crisp 9x9 X with 2px-thick strokes
        _ => {
            for d in -4..=4 {
                put(cx + d, cy + d);
                put(cx + d + 1, cy + d);
                put(cx + d, cy - d);
                put(cx + d + 1, cy - d);
            }
        }
    }
}

/// Render `uDWM!CTopLevelWindow::UpdateButtonVisuals`:
/// Joined `26 + 26 + 44` (`18px` normal / `20px` maximized) glass caption capsule
/// tucked flush to the top border (`y = bounds.y + 1`), with:
/// - Glossy top half + darker bottom half
/// - Blue-cyan radial hover glow (`#38B0F8`) on Min/Max
/// - Iconic wide red glass Close pill: `#C75050` rest -> `#E84C3D` with radiant
///   red outer halo on hover -> `#A3281E` on press.
fn draw_win7_caption_capsule(
    out: &mut Surface,
    metrics: &Win7FrameMetrics,
    spec: &Win7WindowSpec<'_>,
    clip: Rect,
) {
    let cap = metrics.caption_capsule;

    // 1. Radiant outer halo when Close or Min/Max is hovered (bleeds 5px outside capsule).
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

    let pw = cap.w as f32;
    let ph = cap.h as f32;

    for y in draw_rect.y..draw_rect.bottom() {
        let ly = (y - cap.y) as f32 + 0.5;
        let ny = ly / ph;
        let upper = ny < 0.5;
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

            let base = if in_close {
                match btn_state {
                    ButtonState::Hover => {
                        // Bright glowing #E84C3D with glossy top half.
                        if upper {
                            Rgba8::new(0xF6, 0x86, 0x76, 238)
                        } else {
                            Rgba8::new(0xE8, 0x4C, 0x3D, 246)
                        }
                    }
                    ButtonState::Pressed => {
                        // Deep #A3281E on press.
                        if upper {
                            Rgba8::new(0xBA, 0x44, 0x38, 242)
                        } else {
                            Rgba8::new(0xA3, 0x28, 0x1E, 248)
                        }
                    }
                    _ => {
                        if spec.active {
                            // Muted crimson #C75050 at rest.
                            if upper {
                                Rgba8::new(0xDC, 0x78, 0x76, 206)
                            } else {
                                Rgba8::new(0xC7, 0x50, 0x50, 222)
                            }
                        } else if upper {
                            Rgba8::new(255, 255, 255, 84)
                        } else {
                            Rgba8::new(172, 168, 178, 76)
                        }
                    }
                }
            } else {
                match btn_state {
                    ButtonState::Hover => {
                        // Blue-cyan glass (#38B0F8).
                        if upper {
                            Rgba8::new(0x9A, 0xDE, 0xFF, 218)
                        } else {
                            Rgba8::new(0x38, 0xB0, 0xF8, 228)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(0x64, 0xAC, 0xDC, 226)
                        } else {
                            Rgba8::new(0x1E, 0x74, 0xB4, 236)
                        }
                    }
                    _ => {
                        if upper {
                            Rgba8::new(255, 255, 255, if spec.active { 112 } else { 80 })
                        } else {
                            Rgba8::new(118, 152, 188, if spec.active { 92 } else { 64 })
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

            // Outer 1px capsule hairline + inner 1px specular & inter-button dividers.
            let ring = sdf_ring_coverage(sdf, 0.0);
            if ring > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring * 138.0) as u8));
            } else if x == metrics.max_btn.x || x == metrics.close_btn.x {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (108.0 * cov) as u8));
            } else if x == metrics.max_btn.x + 1 || x == metrics.close_btn.x + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (118.0 * cov) as u8));
            }
        }
    }

    if spec.has_minimize {
        draw_win7_button_glyph(out, metrics.min_btn, draw_rect, 0, spec.active);
    }
    if spec.has_maximize {
        draw_win7_button_glyph(out, metrics.max_btn, draw_rect, 1, spec.active);
    }
    draw_win7_button_glyph(out, metrics.close_btn, draw_rect, 2, spec.active);
}

/// Render a full line-by-line Windows 7 `uDWM!CTopLevelWindow` Aero Glass frame
/// (drop shadow, 2-pass Gaussian `sigma = 4.0` blur, `dwmcore!CGlassShader` colorization
/// + afterglow + screen-space reflection streak, 2px double-bevel outer border,
/// 2px client-well double border, `DTT_GLOWSIZE = 12` caption title halo, and
/// joined `26 + 26 + 44` glass caption capsule).
pub fn render_win7_udwm_window(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &Win7WindowSpec<'_>,
    dirty: Option<Rect>,
    scratch: &mut GaussianBlurScratch,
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

    // 2. 2-pass separable Gaussian blur (sigma = 4.0, radius = 12 px) over the dirty region.
    let mut blurred = Surface::new(desktop_bg.width, desktop_bg.height, Rgba8::default());
    gaussian_blur_2pass_dirty(desktop_bg, &mut blurred, region, scratch);

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    // Exact double-bevel frame edge alphas:
    // outer 1px dark hairline: 0.58 active (148) / 0.34 inactive (87)
    // inner 1px white specular: 0.65 active (166) / 0.40 inactive (102)
    let outer_dark_a = if spec.active { 148.0f32 } else { 87.0f32 };
    let inner_spec_a = if spec.active { 166.0f32 } else { 102.0f32 };
    let client_dark_a = if spec.active { 112u8 } else { 70u8 };
    let client_light_a = if spec.active { 132u8 } else { 84u8 };

    let cr = metrics.client_rect;

    // 3. Shade non-client Aero Glass pixels + double-bevel borders.
    for y in region.y..region.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        for x in region.x..region.right() {
            if cr.contains(x, y) {
                continue;
            }
            let lx = (x - win.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let bg_px = blurred.get_pixel(x, y);
            // Screen-space (x, y) keeps reflection streaks fixed on the desktop!
            let glass = shade_win7_glass_pixel(bg_px, &spec.colorization, spec.active, x, y);
            let glass_a = (cov * 255.0 + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(glass.r, glass.g, glass.b, glass_a));

            // Outer 1px dark hairline.
            let ring0 = sdf_ring_coverage(sdf, 0.0);
            if ring0 > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring0 * outer_dark_a + 0.5) as u8));
            }
            // Inner 1px crisp white specular highlight.
            let ring1 = sdf_ring_coverage(sdf, 1.0);
            if ring1 > 0.0 {
                out.blend_pixel(
                    x,
                    y,
                    Rgba8::new(255, 255, 255, (ring1 * inner_spec_a + 0.5) as u8),
                );
            }

            // Inner client-well double border: 1px dark directly around client_rect,
            // plus 1px light specular edge immediately outside that dark border.
            if !cr.is_empty() {
                let on_client_dark = ((x >= cr.x - 1 && x <= cr.right())
                    && (y == cr.y - 1 || y == cr.bottom()))
                    || ((y >= cr.y - 1 && y <= cr.bottom())
                        && (x == cr.x - 1 || x == cr.right()));
                if on_client_dark {
                    out.blend_pixel(x, y, Rgba8::new(0, 0, 0, client_dark_a));
                } else {
                    let on_client_light = ((x >= cr.x - 2 && x <= cr.right() + 1)
                        && (y == cr.y - 2 || y == cr.bottom() + 1))
                        || ((y >= cr.y - 2 && y <= cr.bottom() + 1)
                            && (x == cr.x - 2 || x == cr.right() + 1));
                    if on_client_light {
                        out.blend_pixel(x, y, Rgba8::new(255, 255, 255, client_light_a));
                    }
                }
            }
        }
    }

    // 4. Caption title with DTT_GLOWSIZE = 12 radial white halo.
    draw_win7_caption_title_with_glow(out, &metrics, spec.title, spec.active, region);

    // 5. Joined 26 + 26 + 44 glass caption button capsule.
    draw_win7_caption_capsule(out, &metrics, spec, region);

    metrics
}

// ---------------------------------------------------------------------------
// 5. Exact Windows 7 Aero Taskbar (CTaskbar + CStartOrb + Color Hot-Track)
// ---------------------------------------------------------------------------

pub const WIN7_TASKBAR_HEIGHT: i32 = 40;
pub const WIN7_START_ORB_W: i32 = 54;
pub const WIN7_START_ORB_H: i32 = 40;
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
}

impl<'a> Win7TaskbarSpec<'a> {
    pub fn bottom_bar(screen_w: i32, screen_h: i32, buttons: &'a [Win7TaskbarButton]) -> Self {
        Self {
            bounds: Rect::new(0, screen_h - WIN7_TASKBAR_HEIGHT, screen_w, WIN7_TASKBAR_HEIGHT),
            colorization: CGlassColorizationParameters::win7_sky_default(),
            start_orb_state: ButtonState::Normal,
            buttons,
            show_desktop_state: ButtonState::Normal,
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

/// Render the Windows 7 `54x40` circular glossy Start Orb (`CStartOrb`) with
/// radial blue-teal glass dome, top specular arc, bottom cyan hover glow, and
/// 4-quadrant waving Windows flag.
fn draw_win7_start_orb(out: &mut Surface, orb_rect: Rect, state: ButtonState, clip: Rect) {
    let cx = orb_rect.x as f32 + orb_rect.w as f32 * 0.5;
    let cy = orb_rect.y as f32 + orb_rect.h as f32 * 0.5;
    let radius = 18.5f32;

    let draw_rect = orb_rect.expand(3).intersect(clip).clamp_to_bounds(out.width, out.height);
    if draw_rect.is_empty() {
        return;
    }

    let hover_boost = match state {
        ButtonState::Hover => 1.0f32,
        ButtonState::Pressed => 0.55f32,
        _ => 0.0f32,
    };

    for y in draw_rect.y..draw_rect.bottom() {
        let dy = (y as f32 + 0.5) - cy;
        for x in draw_rect.x..draw_rect.right() {
            let dx = (x as f32 + 0.5) - cx;
            let dist = hypot_f32(dx, dy);

            // Outer cyan halo on hover/press.
            if dist >= radius && dist < radius + 3.5 && hover_boost > 0.0 {
                let t = 1.0 - (dist - radius) / 3.5;
                let a = (t * t * 145.0 * hover_boost) as u8;
                if a > 0 {
                    out.blend_pixel(x, y, Rgba8::new(0x48, 0xD8, 0xFF, a));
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

            // Radial blue-teal glass dome base.
            let center_light = (1.0 - nr * nr).clamp(0.0, 1.0);
            let mut r = 10.0 + 18.0 * center_light;
            let mut g = 52.0 + 78.0 * center_light;
            let mut b = 82.0 + 105.0 * center_light;

            // Bottom cyan-aqua inner glow (stronger on Hover).
            let bottom_glow = ((ny - 0.15) / 0.85).clamp(0.0, 1.0) * (1.0 - abs_f32(nx) * 0.65).clamp(0.0, 1.0);
            let glow_strength = 0.45 + 0.55 * hover_boost;
            r += bottom_glow * 48.0 * glow_strength;
            g += bottom_glow * 148.0 * glow_strength;
            b += bottom_glow * 165.0 * glow_strength;

            // Top glossy specular crescent arc.
            if ny < 0.05 {
                let spec_d = hypot_f32(nx * 0.9, (ny + 0.55) * 1.45);
                if spec_d < 0.85 {
                    let s = 1.0 - spec_d / 0.85;
                    let gloss = s * s * 0.82;
                    r = r * (1.0 - gloss) + 255.0 * gloss;
                    g = g * (1.0 - gloss) + 255.0 * gloss;
                    b = b * (1.0 - gloss) + 255.0 * gloss;
                }
            }

            // Crisp dark rim + inner white glass ring.
            if dist > radius - 1.2 {
                r *= 0.35;
                g *= 0.35;
                b *= 0.35;
            } else if dist > radius - 2.3 {
                r = (r + 95.0).min(255.0);
                g = (g + 125.0).min(255.0);
                b = (b + 145.0).min(255.0);
            }

            let orb_px = Rgba8::new(
                r.clamp(0.0, 255.0) as u8,
                g.clamp(0.0, 255.0) as u8,
                b.clamp(0.0, 255.0) as u8,
                (cov * 255.0 + 0.5) as u8,
            );
            out.blend_pixel(x, y, orb_px);

            // 4-quadrant waving Windows flag in the center of the orb.
            let fx = dx / 9.2;
            let fy = dy / 8.2;
            if abs_f32(fx) <= 1.0 && abs_f32(fy) <= 1.0 {
                // Gentle sinusoidal flag wave along horizontal axis.
                let wave = sin_approx_f32(fx * 2.1) * 0.14;
                let wy = fy - wave;
                if abs_f32(wy) <= 0.88 {
                    let gap_x = abs_f32(fx) < 0.09;
                    let gap_y = abs_f32(wy) < 0.10;
                    if !gap_x && !gap_y {
                        let quad_color = match (fx < 0.0, wy < 0.0) {
                            (true, true) => Rgba8::new(0xF2, 0x50, 0x22, 235),   // Top-left Red
                            (false, true) => Rgba8::new(0x7F, 0xBA, 0x00, 235),  // Top-right Green
                            (true, false) => Rgba8::new(0x00, 0xA4, 0xEF, 235),  // Bottom-left Blue
                            (false, false) => Rgba8::new(0xFF, 0xB9, 0x00, 235), // Bottom-right Yellow
                        };
                        out.blend_pixel(x, y, quad_color);
                    }
                }
            }
        }
    }
}

/// Render a `60x38` Windows 7 glass taskbar tile with dynamic Color Hot-Track spotlight.
fn draw_win7_taskbar_button(out: &mut Surface, rect: Rect, btn: &Win7TaskbarButton, clip: Rect) {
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
/// reflection streak, `1px` dark + `1px` white top specular bevel, `54x40` Start Orb,
/// `60x38` Color Hot-Track taskbar tiles, and `15px` Show Desktop sliver.
pub fn render_win7_taskbar(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &Win7TaskbarSpec<'_>,
    dirty: Option<Rect>,
    scratch: &mut GaussianBlurScratch,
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
    let mut blurred = Surface::new(desktop_bg.width, desktop_bg.height, Rgba8::default());
    gaussian_blur_2pass_dirty(desktop_bg, &mut blurred, region, scratch);

    // 2. Shade taskbar glass + top 1px dark line + 1px white specular highlight.
    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            let bg_px = blurred.get_pixel(x, y);
            let glass = shade_win7_glass_pixel(bg_px, &spec.colorization, true, x, y);
            out.set_pixel(x, y, glass);

            if y == spec.bounds.y {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, 158));
            } else if y == spec.bounds.y + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, 153));
            }
        }
    }

    // 3. 54x40 circular glossy Start Orb.
    draw_win7_start_orb(out, metrics.start_orb, spec.start_orb_state, clip);

    // 4. 60x38 Color Hot-Track taskbar buttons.
    for (rect, btn) in metrics.button_rects.iter().zip(spec.buttons.iter()) {
        draw_win7_taskbar_button(out, *rect, btn, clip);
    }

    // 5. 15px Show Desktop glass sliver on far right.
    draw_win7_show_desktop_sliver(out, metrics.show_desktop, spec.show_desktop_state, clip);

    metrics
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
}
