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
}
