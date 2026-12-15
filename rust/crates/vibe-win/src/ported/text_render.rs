//! Shared anti-aliased TrueType host text rendering bridge for all `ported/*`
//! software RGBA32 renderers.
//!
//! When running inside a host (`vibe-box` with FreeType or `vibe-wasm` with the
//! ClearType `UploadedFontAtlas`), the host installs a thread-local callback pair
//! via [`install_host_text_renderer`] for the duration of a render pass. All
//! `ported/*` renderers call [`draw_text_rgba32`] and [`measure_text_px`] so text
//! renders with crisp host TrueType glyphs instead of blocky 5x7 bitmaps.
//!
//! When no host renderer is installed (for example during headless unit tests),
//! both functions fall back to a deterministic built-in 5x7 ASCII bitmap font
//! with alpha blending, bold/italic styling, and horizontal clipping.

#![forbid(unsafe_code)]

use std::cell::RefCell;
use std::sync::OnceLock;

/// Windows era-authentic font smoothing mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum WindowsFontSmoothingMode {
    /// Win 3.1, 95, 98, ME, NT 4, 2000: crisp 1-bit bi-level pixels, zero gray halo.
    Aliased1Bit,
    /// Win XP, Vista, 7: 3x horizontal RGB subpixel oversampling + Microsoft 5-tap FIR
    /// filter `[0x1C, 0x38, 0x55, 0x38, 0x1C] / 253` + sRGB gamma 1.8 contrast-enhanced
    /// per-channel blending + integer Y snapping.
    ClearTypeGdiRgb,
    /// Win 8.1, 10, 11: DirectWrite Natural Symmetric ClearType with 3x RGB subpixel
    /// 5-tap FIR + symmetric gamma 1.8 contrast enhancement for both dark-on-light and
    /// light-on-dark text.
    #[default]
    DirectWriteClearType,
}

impl WindowsFontSmoothingMode {
    /// Maps a Windows edition ID to its native font smoothing pipeline.
    ///
    /// - `0..=5` (Win 3.1 through Win 2000) and `13..=15` (Win 1.01, 2.03, 3.0): [`Self::Aliased1Bit`]
    /// - `6..=7` (Win XP, Vista): [`Self::ClearTypeGdiRgb`]
    /// - `8..=12` (Win 7 through Win 11): [`Self::DirectWriteClearType`]
    pub const fn from_edition_id(edition_id: u32) -> Self {
        match edition_id {
            0..=5 | 13..=15 => Self::Aliased1Bit,
            6..=7 => Self::ClearTypeGdiRgb,
            8..=12 => Self::DirectWriteClearType,
            _ => Self::DirectWriteClearType,
        }
    }
}

/// Microsoft ClearType 5-tap horizontal FIR filter weights (`[0x1C, 0x38, 0x55, 0x38, 0x1C]`).
const CLEARTYPE_FIR_WEIGHTS: [u32; 5] = [28, 56, 85, 56, 28];
const CLEARTYPE_FIR_SUM: u32 = 253;
const CLEARTYPE_GAMMA: f32 = 1.8;
const CLEARTYPE_ENHANCED_CONTRAST: f32 = 0.35;

fn srgb_to_linear_lut() -> &'static [f32; 256] {
    static LUT: OnceLock<[f32; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0.0f32; 256];
        let mut i = 0usize;
        while i < 256 {
            table[i] = (i as f32 / 255.0).powf(CLEARTYPE_GAMMA);
            i += 1;
        }
        table
    })
}

fn linear_to_srgb_lut() -> &'static [u8; 256] {
    static LUT: OnceLock<[u8; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0u8; 256];
        let inv_gamma = 1.0 / CLEARTYPE_GAMMA;
        let mut i = 0usize;
        while i < 256 {
            let v = ((i as f32 / 255.0).powf(inv_gamma) * 255.0)
                .round()
                .clamp(0.0, 255.0);
            table[i] = v as u8;
            i += 1;
        }
        table
    })
}

/// Typography parameters passed from `ported/*` renderers to the host text bridge.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextStyle {
    /// Target font size in logical pixels (typical Windows UI body text is 11.0 to 13.0).
    pub size_px: f32,
    /// Heavy/bold weight (e.g. FW_BOLD / Segoe UI Semibold).
    pub bold: bool,
    /// Italic slant.
    pub italic: bool,
    /// Monospace family (e.g. Consolas / Lucida Console / Fixedsys).
    pub mono: bool,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            size_px: 11.0,
            bold: false,
            italic: false,
            mono: false,
        }
    }
}

impl TextStyle {
    pub const fn new(size_px: f32, bold: bool, italic: bool, mono: bool) -> Self {
        Self {
            size_px,
            bold,
            italic,
            mono,
        }
    }

    pub const fn regular(size_px: f32) -> Self {
        Self::new(size_px, false, false, false)
    }

    pub const fn bold(size_px: f32) -> Self {
        Self::new(size_px, true, false, false)
    }

    pub const fn mono(size_px: f32) -> Self {
        Self::new(size_px, false, false, true)
    }
}

/// Host callback that draws anti-aliased text into a straight-alpha RGBA32 buffer.
///
/// Arguments: `(buf, stride_px, x, y, text, rgba, style, max_x)`.
pub type TextDrawFn = fn(&mut [u8], usize, i32, i32, &str, [u8; 4], TextStyle, i32);

/// Host callback that measures the horizontal advance of `text` in logical pixels.
pub type TextMeasureFn = fn(&str, TextStyle) -> i32;

#[derive(Clone, Copy)]
struct HostTextRenderer {
    draw: TextDrawFn,
    measure: TextMeasureFn,
}

thread_local! {
    static HOST_TEXT_RENDERER: RefCell<Option<HostTextRenderer>> = const { RefCell::new(None) };
    static FONT_SMOOTHING_MODE: RefCell<WindowsFontSmoothingMode> =
        const { RefCell::new(WindowsFontSmoothingMode::DirectWriteClearType) };
}

/// RAII guard returned by [`install_font_smoothing_mode`].
///
/// Restores the previous [`WindowsFontSmoothingMode`] on drop so nested render
/// passes can switch editions without leaking smoothing state.
pub struct FontSmoothingModeGuard {
    previous: WindowsFontSmoothingMode,
}

impl Drop for FontSmoothingModeGuard {
    fn drop(&mut self) {
        FONT_SMOOTHING_MODE.with(|slot| {
            *slot.borrow_mut() = self.previous;
        });
    }
}

/// Installs the active thread-local [`WindowsFontSmoothingMode`] until the
/// returned [`FontSmoothingModeGuard`] is dropped.
pub fn install_font_smoothing_mode(mode: WindowsFontSmoothingMode) -> FontSmoothingModeGuard {
    let previous = FONT_SMOOTHING_MODE.with(|slot| {
        let mut guard = slot.borrow_mut();
        let prev = *guard;
        *guard = mode;
        prev
    });
    FontSmoothingModeGuard { previous }
}

/// Returns the currently active thread-local [`WindowsFontSmoothingMode`].
pub fn current_font_smoothing_mode() -> WindowsFontSmoothingMode {
    FONT_SMOOTHING_MODE.with(|slot| *slot.borrow())
}

/// Applies the Microsoft ClearType 5-tap horizontal FIR filter
/// (`[28, 56, 85, 56, 28] / 253`) across a 3x horizontally oversampled subpixel
/// coverage stream (`subpixels_3x.len() >= width_px * 3`), writing per-pixel
/// `(R, G, B)` coverages into `out_rgb`.
pub fn apply_cleartype_5tap_fir(subpixels_3x: &[u8], width_px: usize, out_rgb: &mut [[u8; 3]]) {
    let count = width_px.min(out_rgb.len());
    if count == 0 {
        return;
    }
    let total_sub = (width_px * 3).min(subpixels_3x.len());
    for (px, dst_rgb) in out_rgb.iter_mut().enumerate().take(count) {
        let base = px * 3;
        for (ch, dst_ch) in dst_rgb.iter_mut().enumerate() {
            let center = (base + ch) as isize;
            let mut acc = 0u32;
            for (tap_idx, &w) in CLEARTYPE_FIR_WEIGHTS.iter().enumerate() {
                let offset = tap_idx as isize - 2;
                let k = center + offset;
                if k >= 0 && (k as usize) < total_sub {
                    acc += w * subpixels_3x[k as usize] as u32;
                }
            }
            *dst_ch = ((acc + (CLEARTYPE_FIR_SUM / 2)) / CLEARTYPE_FIR_SUM).min(255) as u8;
        }
    }
}

/// Blends a single pixel using the requested [`WindowsFontSmoothingMode`].
///
/// - [`WindowsFontSmoothingMode::Aliased1Bit`]: snaps peak RGB coverage to
///   bi-level 0% or 100% (`>= 88`) with zero intermediate gray fringe while
///   preserving thin 1px vertical stems.
/// - [`WindowsFontSmoothingMode::ClearTypeGdiRgb`]: gamma 1.8 sRGB per-channel
///   blending with enhanced contrast (`+0.35`) for dark-on-light text.
/// - [`WindowsFontSmoothingMode::DirectWriteClearType`]: gamma 1.8 sRGB
///   per-channel blending with symmetric enhanced contrast (`+0.35`) for both
///   dark-on-light and light-on-dark text.
pub fn blend_cleartype_rgb_pixel(
    dst: &mut [u8],
    fg: [u8; 4],
    cov_rgb: [u8; 3],
    mode: WindowsFontSmoothingMode,
) {
    if dst.len() < 4 || fg[3] == 0 {
        return;
    }

    if mode == WindowsFontSmoothingMode::Aliased1Bit {
        // Use peak channel coverage at >= 88 so thin 1px vertical stems in Win 3.x
        // icon labels never drop out while keeping strictly binary 1-bit edges.
        let peak = cov_rgb[0].max(cov_rgb[1]).max(cov_rgb[2]);
        if peak >= 88 {
            if fg[3] == 255 {
                dst[0] = fg[0];
                dst[1] = fg[1];
                dst[2] = fg[2];
                dst[3] = 255;
            } else {
                let sa = fg[3] as u32;
                let inv = 255 - sa;
                dst[0] = ((fg[0] as u32 * sa + dst[0] as u32 * inv + 127) / 255) as u8;
                dst[1] = ((fg[1] as u32 * sa + dst[1] as u32 * inv + 127) / 255) as u8;
                dst[2] = ((fg[2] as u32 * sa + dst[2] as u32 * inv + 127) / 255) as u8;
                dst[3] = (sa + ((dst[3] as u32 * inv + 127) / 255)).min(255) as u8;
            }
        }
        return;
    }

    if cov_rgb == [0, 0, 0] {
        return;
    }

    // When blending onto a fully transparent destination pixel (for example an icon
    // drag ghost or animated Start Menu layer), write straight-alpha coverage cleanly
    // instead of blending RGB subpixels against opaque black (which causes dark
    // double-premultiplied fringes when the layer is later alpha-composited).
    if dst[3] == 0 {
        let avg_cov = (cov_rgb[0] as u32 + cov_rgb[1] as u32 + cov_rgb[2] as u32 + 1) / 3;
        let sa = (avg_cov * fg[3] as u32 + 127) / 255;
        if sa > 0 {
            dst[0] = fg[0];
            dst[1] = fg[1];
            dst[2] = fg[2];
            dst[3] = sa.min(255) as u8;
        }
        return;
    }

    let srgb_to_lin = srgb_to_linear_lut();
    let lin_to_srgb = linear_to_srgb_lut();
    let fg_alpha = fg[3] as f32 / 255.0;

    let fg_lum = (0.299 * fg[0] as f32 + 0.587 * fg[1] as f32 + 0.114 * fg[2] as f32) / 255.0;
    let bg_lum = (0.299 * dst[0] as f32 + 0.587 * dst[1] as f32 + 0.114 * dst[2] as f32) / 255.0;
    let contrast_k = match mode {
        WindowsFontSmoothingMode::ClearTypeGdiRgb => {
            CLEARTYPE_ENHANCED_CONTRAST * (bg_lum - fg_lum).max(0.0)
        }
        WindowsFontSmoothingMode::DirectWriteClearType => {
            CLEARTYPE_ENHANCED_CONTRAST * (bg_lum - fg_lum).abs()
        }
        WindowsFontSmoothingMode::Aliased1Bit => 0.0,
    };

    for ch in 0..3 {
        let cov = cov_rgb[ch];
        if cov == 0 {
            continue;
        }
        if cov == 255 && fg[3] == 255 {
            dst[ch] = fg[ch];
            continue;
        }
        let a = (cov as f32 / 255.0) * fg_alpha;
        let a_eff = if contrast_k > 0.0 {
            (a * (contrast_k + 1.0)) / (a * contrast_k + 1.0)
        } else {
            a
        };
        let dst_lin = srgb_to_lin[dst[ch] as usize];
        let fg_lin = srgb_to_lin[fg[ch] as usize];
        let out_lin = fg_lin * a_eff + dst_lin * (1.0 - a_eff);
        let lut_idx = (out_lin.clamp(0.0, 1.0) * 255.0 + 0.5) as usize;
        dst[ch] = lin_to_srgb[lut_idx.min(255)];
    }

    let max_cov = cov_rgb[0].max(cov_rgb[1]).max(cov_rgb[2]) as u32;
    let sa = (max_cov * fg[3] as u32 + 127) / 255;
    let inv = 255 - sa;
    dst[3] = (sa + ((dst[3] as u32 * inv + 127) / 255)).min(255) as u8;
}

/// Blits a pre-filtered RGBA glyph cell (where `R=covR, G=covG, B=covB, A=maxCov`)
/// into an RGBA32 framebuffer using [`blend_cleartype_rgb_pixel`], clipping
/// horizontally at `max_x`.
#[allow(clippy::too_many_arguments)]
pub fn blit_subpixel_rgb_glyph_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    dst_x: i32,
    dst_y: i32,
    glyph_w: usize,
    glyph_h: usize,
    cov_rgba: &[u8],
    fg: [u8; 4],
    max_x: i32,
    mode: WindowsFontSmoothingMode,
) {
    if stride_px == 0 || glyph_w == 0 || glyph_h == 0 || fg[3] == 0 {
        return;
    }
    let fb_h = (buf.len() / (stride_px * 4)) as i32;
    let clip_right = max_x.min(stride_px as i32);
    if fb_h <= 0 || clip_right <= 0 {
        return;
    }

    for gy in 0..glyph_h {
        let py = dst_y + gy as i32;
        if py < 0 || py >= fb_h {
            continue;
        }
        for gx in 0..glyph_w {
            let px = dst_x + gx as i32;
            if px < 0 || px >= clip_right {
                continue;
            }
            let src_idx = (gy * glyph_w + gx) * 4;
            if src_idx + 3 >= cov_rgba.len() {
                continue;
            }
            let cov_rgb = [
                cov_rgba[src_idx],
                cov_rgba[src_idx + 1],
                cov_rgba[src_idx + 2],
            ];
            if cov_rgb == [0, 0, 0] {
                continue;
            }
            let dst_idx = (py as usize * stride_px + px as usize) * 4;
            if dst_idx + 3 >= buf.len() {
                continue;
            }
            blend_cleartype_rgb_pixel(&mut buf[dst_idx..dst_idx + 4], fg, cov_rgb, mode);
        }
    }
}

/// RAII guard returned by [`install_host_text_renderer`].
///
/// Restores the previously installed host text renderer (or `None`) on drop,
/// supporting nested scopes safely.
pub struct HostTextRendererGuard {
    previous: Option<HostTextRenderer>,
}

impl Drop for HostTextRendererGuard {
    fn drop(&mut self) {
        HOST_TEXT_RENDERER.with(|slot| {
            *slot.borrow_mut() = self.previous;
        });
    }
}

/// Installs thread-local host TrueType text drawing and measurement callbacks.
///
/// The hooks remain active until the returned [`HostTextRendererGuard`] is dropped.
pub fn install_host_text_renderer(
    draw: TextDrawFn,
    measure: TextMeasureFn,
) -> HostTextRendererGuard {
    let previous = HOST_TEXT_RENDERER.with(|slot| {
        slot.borrow_mut()
            .replace(HostTextRenderer { draw, measure })
    });
    HostTextRendererGuard { previous }
}

/// Returns `true` if a host text renderer is currently active on this thread.
pub fn has_host_text_renderer() -> bool {
    HOST_TEXT_RENDERER.with(|slot| slot.borrow().is_some())
}

/// Draws `text` at `(x, y)` into an RGBA32 framebuffer (`stride_px` pixels per row),
/// clipping horizontally at `max_x`.
///
/// Delegates to the active host TrueType renderer when installed; otherwise uses
/// the built-in crisp 5x7 fallback bitmap font.
#[allow(clippy::too_many_arguments)]
pub fn draw_text_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
    max_x: i32,
) {
    if text.is_empty() || stride_px == 0 || rgba[3] == 0 {
        return;
    }
    let host = HOST_TEXT_RENDERER.with(|slot| *slot.borrow());
    if let Some(h) = host {
        (h.draw)(buf, stride_px, x, y, text, rgba, style, max_x);
        return;
    }
    draw_text_fallback_rgba32(buf, stride_px, x, y, text, rgba, style, max_x);
}

/// Measures the width of `text` in logical pixels for the given [`TextStyle`].
///
/// Delegates to the active host text measurer when installed; otherwise returns
/// the width of the built-in 5x7 fallback bitmap font.
pub fn measure_text_px(text: &str, style: TextStyle) -> i32 {
    if text.is_empty() {
        return 0;
    }
    let host = HOST_TEXT_RENDERER.with(|slot| *slot.borrow());
    if let Some(h) = host {
        return (h.measure)(text, style);
    }
    measure_text_fallback_px(text, style)
}

#[inline]
fn fallback_scale(style: TextStyle) -> i32 {
    if style.size_px <= 14.0 {
        1
    } else if style.size_px <= 22.0 {
        2
    } else {
        ((style.size_px / 9.0).round() as i32).max(1)
    }
}

/// Measures text width using the built-in 5x7 bitmap fallback.
pub fn measure_text_fallback_px(text: &str, style: TextStyle) -> i32 {
    let s = fallback_scale(style);
    (text.chars().count() as i32) * 6 * s
}

/// Renders text using the built-in 5x7 bitmap fallback with alpha blending and clipping.
#[allow(clippy::too_many_arguments)]
pub fn draw_text_fallback_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
    max_x: i32,
) {
    if text.is_empty() || stride_px == 0 || rgba[3] == 0 {
        return;
    }
    let height = (buf.len() / (stride_px * 4)) as i32;
    let width = stride_px as i32;
    let clip_right = max_x.min(width);
    if clip_right <= x || height <= 0 {
        return;
    }

    let s = fallback_scale(style);
    let advance = 6 * s;
    let mut cx = x;

    for ch in text.chars() {
        if cx >= clip_right {
            break;
        }
        let glyph = glyph_5x7(ch);
        for (row_idx, &bits) in glyph.iter().enumerate() {
            let shear = if style.italic {
                if row_idx < 2 {
                    1
                } else if row_idx >= 5 {
                    -1
                } else {
                    0
                }
            } else {
                0
            };
            for col_idx in 0..5 {
                if (bits >> (4 - col_idx)) & 1 != 0 {
                    let px_base = cx + col_idx * s + shear;
                    let py_base = y + (row_idx as i32) * s;
                    for sy in 0..s {
                        let py = py_base + sy;
                        if py < 0 || py >= height {
                            continue;
                        }
                        for sx in 0..s {
                            let px = px_base + sx;
                            if px >= 0 && px < clip_right {
                                blend_pixel(buf, stride_px, px as usize, py as usize, rgba);
                            }
                            if style.bold {
                                let bx = px + 1;
                                if bx >= 0 && bx < clip_right {
                                    blend_pixel(buf, stride_px, bx as usize, py as usize, rgba);
                                }
                            }
                        }
                    }
                }
            }
        }
        cx += advance;
    }
}

#[inline]
fn blend_pixel(buf: &mut [u8], stride_px: usize, x: usize, y: usize, rgba: [u8; 4]) {
    let idx = (y * stride_px + x) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    let sa = rgba[3] as u32;
    if sa == 255 {
        buf[idx] = rgba[0];
        buf[idx + 1] = rgba[1];
        buf[idx + 2] = rgba[2];
        buf[idx + 3] = 255;
    } else if sa > 0 {
        let inv = 255 - sa;
        buf[idx] = ((rgba[0] as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
        buf[idx + 1] = ((rgba[1] as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
        buf[idx + 2] = ((rgba[2] as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
        buf[idx + 3] = (sa + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
    }
}

/// Built-in 5x7 ASCII bitmap glyph table (MSB of low 5 bits = leftmost column).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x0A, 0x1F, 0x0A, 0x1F, 0x0A, 0x0A],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x04, 0x15, 0x0E, 0x15, 0x04, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '/' => [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        ';' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '@' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0E],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        '\\' => [0x10, 0x10, 0x08, 0x04, 0x02, 0x01, 0x01],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '`' => [0x08, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x08, 0x1E, 0x08, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x15, 0x11],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x00, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        '{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        '~' => [0x00, 0x00, 0x08, 0x15, 0x02, 0x00, 0x00],
        _ => [0x0E, 0x11, 0x02, 0x04, 0x04, 0x00, 0x04],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static MOCK_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
    static MOCK_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

    fn mock_draw(
        buf: &mut [u8],
        stride_px: usize,
        x: i32,
        y: i32,
        _text: &str,
        rgba: [u8; 4],
        _style: TextStyle,
        _max_x: i32,
    ) {
        MOCK_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
        if x >= 0 && y >= 0 && (x as usize) < stride_px {
            let idx = (y as usize * stride_px + x as usize) * 4;
            if idx + 3 < buf.len() {
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }

    fn mock_measure(text: &str, style: TextStyle) -> i32 {
        MOCK_MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
        (text.chars().count() as i32) * (style.size_px as i32).max(1)
    }

    #[test]
    fn fallback_draws_visible_pixels_and_clips_at_max_x() {
        assert!(!has_host_text_renderer());
        let mut buf = vec![0u8; 64 * 16 * 4];
        draw_text_rgba32(
            &mut buf,
            64,
            2,
            4,
            "Hello World",
            [255, 255, 255, 255],
            TextStyle::regular(11.0),
            20,
        );
        let lit_inside = (0..20)
            .flat_map(|x| (0..16).map(move |y| (x, y)))
            .filter(|&(x, y)| buf[(y * 64 + x) * 4 + 3] > 0)
            .count();
        let lit_outside = (20..64)
            .flat_map(|x| (0..16).map(move |y| (x, y)))
            .filter(|&(x, y)| buf[(y * 64 + x) * 4 + 3] > 0)
            .count();
        assert!(lit_inside > 10, "fallback should draw pixels inside clip");
        assert_eq!(lit_outside, 0, "fallback must clip strictly at max_x");
        assert_eq!(measure_text_px("Test", TextStyle::regular(11.0)), 24);
    }

    #[test]
    fn host_renderer_guard_delegates_and_restores_on_drop() {
        MOCK_DRAW_CALLS.store(0, Ordering::SeqCst);
        MOCK_MEASURE_CALLS.store(0, Ordering::SeqCst);

        let mut buf = vec![0u8; 32 * 16 * 4];
        {
            let _guard = install_host_text_renderer(mock_draw, mock_measure);
            assert!(has_host_text_renderer());
            let w = measure_text_px("Hi", TextStyle::regular(12.0));
            assert_eq!(w, 24);
            draw_text_rgba32(
                &mut buf,
                32,
                5,
                3,
                "Hi",
                [10, 20, 30, 255],
                TextStyle::bold(12.0),
                32,
            );
            let idx = (3 * 32 + 5) * 4;
            assert_eq!(&buf[idx..idx + 4], &[10, 20, 30, 255]);
        }
        assert!(!has_host_text_renderer());
        assert_eq!(MOCK_DRAW_CALLS.load(Ordering::SeqCst), 1);
        assert_eq!(MOCK_MEASURE_CALLS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn smoothing_mode_edition_mapping_and_raii_guard() {
        for ed in 0..=5 {
            assert_eq!(
                WindowsFontSmoothingMode::from_edition_id(ed),
                WindowsFontSmoothingMode::Aliased1Bit
            );
        }
        for ed in 6..=7 {
            assert_eq!(
                WindowsFontSmoothingMode::from_edition_id(ed),
                WindowsFontSmoothingMode::ClearTypeGdiRgb
            );
        }
        for ed in 8..=12 {
            assert_eq!(
                WindowsFontSmoothingMode::from_edition_id(ed),
                WindowsFontSmoothingMode::DirectWriteClearType
            );
        }
        for ed in 13..=15 {
            assert_eq!(
                WindowsFontSmoothingMode::from_edition_id(ed),
                WindowsFontSmoothingMode::Aliased1Bit
            );
        }

        let initial = current_font_smoothing_mode();
        {
            let _g1 = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);
            assert_eq!(
                current_font_smoothing_mode(),
                WindowsFontSmoothingMode::Aliased1Bit
            );
            {
                let _g2 = install_font_smoothing_mode(WindowsFontSmoothingMode::ClearTypeGdiRgb);
                assert_eq!(
                    current_font_smoothing_mode(),
                    WindowsFontSmoothingMode::ClearTypeGdiRgb
                );
            }
            assert_eq!(
                current_font_smoothing_mode(),
                WindowsFontSmoothingMode::Aliased1Bit
            );
        }
        assert_eq!(current_font_smoothing_mode(), initial);
    }

    #[test]
    fn aliased_1bit_produces_strictly_binary_pixels_without_gray_halo() {
        let bg = [240u8, 240, 240, 255];
        let fg = [10u8, 20, 30, 255];

        for cov in 0u8..=255 {
            let mut dst = bg;
            blend_cleartype_rgb_pixel(
                &mut dst,
                fg,
                [cov, cov, cov],
                WindowsFontSmoothingMode::Aliased1Bit,
            );
            if cov < 88 {
                assert_eq!(dst, bg, "below threshold cov={cov} must stay pure bg");
            } else {
                assert_eq!(dst, fg, "at/above threshold cov={cov} must snap to pure fg");
            }
        }

        // Thin 1px subpixel-aligned vertical stems must survive when peak channel >= 88.
        let mut thin_stem = bg;
        blend_cleartype_rgb_pixel(
            &mut thin_stem,
            fg,
            [92, 44, 18],
            WindowsFontSmoothingMode::Aliased1Bit,
        );
        assert_eq!(thin_stem, fg, "thin 1px vertical stem must snap to fg");
    }

    #[test]
    fn cleartype_5tap_fir_preserves_energy_and_suppresses_color_fringing() {
        // Constant full-coverage run preserves 100% energy in the interior.
        let solid = vec![255u8; 6 * 3];
        let mut out_solid = vec![[0u8; 3]; 6];
        apply_cleartype_5tap_fir(&solid, 6, &mut out_solid);
        for px in &out_solid[1..5] {
            assert_eq!(*px, [255, 255, 255]);
        }

        // Single-subpixel impulse spreads across 5 subpixels (suppressing raw R/G/B spike)
        // while preserving total energy within rounding tolerance.
        let mut impulse = vec![0u8; 5 * 3];
        impulse[2 * 3 + 1] = 255; // middle pixel, green subpixel
        let mut out_imp = vec![[0u8; 3]; 5];
        apply_cleartype_5tap_fir(&impulse, 5, &mut out_imp);

        let peak = out_imp[2][1];
        assert!(
            peak > 70 && peak < 100,
            "5-tap FIR must suppress raw 255 single-subpixel spike, got {peak}"
        );
        assert!(
            out_imp[2][0] > 40 && out_imp[2][2] > 40,
            "5-tap FIR must distribute energy to neighboring R and B subpixels: {:?}",
            out_imp[2]
        );
        let total_energy: u32 = out_imp
            .iter()
            .flat_map(|rgb| rgb.iter())
            .map(|&v| v as u32)
            .sum();
        assert!(
            (252..=256).contains(&total_energy),
            "5-tap FIR must conserve impulse energy near 255, got {total_energy}"
        );
    }

    #[test]
    fn cleartype_rgb_blend_produces_asymmetric_subpixel_channels_and_gamma18_contrast() {
        let fg = [0u8, 0, 0, 255];
        let cov = [220u8, 128, 36];

        let mut dst_gdi = [255u8, 255, 255, 255];
        blend_cleartype_rgb_pixel(
            &mut dst_gdi,
            fg,
            cov,
            WindowsFontSmoothingMode::ClearTypeGdiRgb,
        );
        // R has highest coverage -> darkest channel; B has lowest -> brightest channel.
        assert!(
            dst_gdi[0] < dst_gdi[1] && dst_gdi[1] < dst_gdi[2],
            "expected asymmetric RGB channels R < G < B, got {dst_gdi:?}"
        );

        // Naive linear alpha on G (cov=128) would be 255 - 128 = 127.
        // Gamma 1.8 with enhanced contrast produces a distinct sRGB value.
        let naive_g = ((255u32 * (255 - 128) + 127) / 255) as u8;
        assert_ne!(
            dst_gdi[1], naive_g,
            "gamma 1.8 ClearType blend must differ from naive linear alpha"
        );

        // DirectWrite applies symmetric contrast enhancement to light-on-dark text,
        // making mid-coverage white-on-black brighter than GDI ClearType.
        let mut lod_gdi = [0u8, 0, 0, 255];
        let mut lod_dw = [0u8, 0, 0, 255];
        blend_cleartype_rgb_pixel(
            &mut lod_gdi,
            [255, 255, 255, 255],
            [128, 128, 128],
            WindowsFontSmoothingMode::ClearTypeGdiRgb,
        );
        blend_cleartype_rgb_pixel(
            &mut lod_dw,
            [255, 255, 255, 255],
            [128, 128, 128],
            WindowsFontSmoothingMode::DirectWriteClearType,
        );
        assert!(
            lod_dw[1] > lod_gdi[1],
            "DirectWrite symmetric contrast should boost light-on-dark text: dw={} vs gdi={}",
            lod_dw[1],
            lod_gdi[1]
        );
    }

    #[test]
    fn blit_subpixel_rgb_glyph_blends_and_clips_at_max_x() {
        let mut fb = vec![255u8; 8 * 4 * 4];
        let glyph = [
            200, 128, 40, 200, // (0, 0)
            40, 128, 200, 200, // (1, 0)
            255, 255, 255, 255, // (2, 0) - clipped when dst_x=2, max_x=4
        ];
        blit_subpixel_rgb_glyph_rgba32(
            &mut fb,
            8,
            2,
            1,
            3,
            1,
            &glyph,
            [0, 0, 0, 255],
            4,
            WindowsFontSmoothingMode::DirectWriteClearType,
        );
        let p0 = &fb[(1 * 8 + 2) * 4..(1 * 8 + 2) * 4 + 4];
        let p1 = &fb[(1 * 8 + 3) * 4..(1 * 8 + 3) * 4 + 4];
        let p2 = &fb[(1 * 8 + 4) * 4..(1 * 8 + 4) * 4 + 4];
        assert!(p0[0] < p0[2], "left edge should darken R more than B: {p0:?}");
        assert!(p1[2] < p1[0], "right edge should darken B more than R: {p1:?}");
        assert_eq!(p2, &[255, 255, 255, 255], "pixel at max_x must be clipped");
    }
}
