#![forbid(unsafe_code)]

//! Exact per-edition Windows visual, layout, and RGBA32 draw-call variants for
//! Calculator, Paint, Notepad, and WordPad across Windows 3.1 through Windows 11.

pub mod calc_variants;
pub mod notepad_wordpad_variants;
pub mod paint_variants;

pub use calc_variants::{
    compute_calc_layout, render_calc_variant_rgba32, CalcButtonRole, CalcButtonSpec,
    CalcButtonStyle, CalcChromeKind, CalcChromeSpec, CalcDisplayStyle, CalcEdition, CalcLayout,
};
pub use notepad_wordpad_variants::{
    compute_notepad_layout, compute_wordpad_layout, format_notepad_status_bar,
    render_notepad_variant_rgba32, render_wordpad_variant_rgba32, NotepadEdition, NotepadLayout,
    NotepadTabSpec, WordPadChromeKind, WordPadEdition, WordPadLayout,
};
pub use paint_variants::{
    compute_paint_layout, render_paint_variant_rgba32, PaintChromeKind, PaintChromeLayout,
    PaintColorSwatch, PaintEdition, PaintRibbonGroup, PaintToolSlot,
};

/// Axis-aligned integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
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
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn contains_rect(self, inner: Rect) -> bool {
        !inner.is_empty()
            && inner.x >= self.x
            && inner.y >= self.y
            && inner.right() <= self.right()
            && inner.bottom() <= self.bottom()
    }

    pub const fn intersects(self, other: Rect) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }

    pub const fn inset(self, dx: i32, dy: i32) -> Rect {
        Rect {
            x: self.x + dx,
            y: self.y + dy,
            w: self.w - dx * 2,
            h: self.h - dy * 2,
        }
    }
}

/// 8-bit sRGB RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn from_hex(rgb: u32) -> Self {
        Self {
            r: ((rgb >> 16) & 0xFF) as u8,
            g: ((rgb >> 8) & 0xFF) as u8,
            b: (rgb & 0xFF) as u8,
            a: 0xFF,
        }
    }

    pub const fn from_hex_alpha(rgb: u32, a: u8) -> Self {
        Self {
            r: ((rgb >> 16) & 0xFF) as u8,
            g: ((rgb >> 8) & 0xFF) as u8,
            b: (rgb & 0xFF) as u8,
            a,
        }
    }

    pub const fn to_hex(self) -> u32 {
        ((self.r as u32) << 16) | ((self.g as u32) << 8) | (self.b as u32)
    }

    /// Linear interpolation between `self` (`t = 0`) and `other` (`t = 255`).
    pub const fn lerp(self, other: Rgba, t: u8) -> Rgba {
        let inv = 255 - t as u32;
        let tf = t as u32;
        Rgba {
            r: ((self.r as u32 * inv + other.r as u32 * tf + 127) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tf + 127) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tf + 127) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tf + 127) / 255) as u8,
        }
    }

    /// Alpha-composites `self` over opaque `bg`.
    pub const fn blend_over(self, bg: Rgba) -> Rgba {
        if self.a == 255 {
            return self;
        }
        if self.a == 0 {
            return bg;
        }
        let a = self.a as u32;
        let inv = 255 - a;
        Rgba {
            r: ((self.r as u32 * a + bg.r as u32 * inv + 127) / 255) as u8,
            g: ((self.g as u32 * a + bg.g as u32 * inv + 127) / 255) as u8,
            b: ((self.b as u32 * a + bg.b as u32 * inv + 127) / 255) as u8,
            a: 255,
        }
    }

    /// WCAG 2.1 relative luminance in `[0.0, 1.0]`.
    pub fn relative_luminance(self) -> f64 {
        fn channel(c: u8) -> f64 {
            let s = (c as f64) / 255.0;
            if s <= 0.03928 {
                s / 12.92
            } else {
                ((s + 0.055) / 1.055).powf(2.4)
            }
        }
        0.2126 * channel(self.r) + 0.7152 * channel(self.g) + 0.0722 * channel(self.b)
    }

    /// WCAG 2.1 contrast ratio in `[1.0, 21.0]`.
    pub fn contrast_ratio(self, other: Rgba) -> f64 {
        let l1 = self.relative_luminance();
        let l2 = other.relative_luminance();
        let (hi, lo) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
        (hi + 0.05) / (lo + 0.05)
    }
}

/// Minimal safe RGBA32 software rasterizer shared by all edition variant renderers.
pub(crate) struct Canvas<'a> {
    pixels: &'a mut [u8],
    width: i32,
    height: i32,
}

impl<'a> Canvas<'a> {
    pub(crate) fn new(pixels: &'a mut [u8], width: i32, height: i32) -> Self {
        Self {
            pixels,
            width,
            height,
        }
    }

    #[inline]
    pub(crate) fn put_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.width || y >= self.height || color.a == 0 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if idx + 3 >= self.pixels.len() {
            return;
        }
        if color.a == 255 {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = 255;
        } else {
            let bg = Rgba::new(
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                255,
            );
            let out = color.blend_over(bg);
            self.pixels[idx] = out.r;
            self.pixels[idx + 1] = out.g;
            self.pixels[idx + 2] = out.b;
            self.pixels[idx + 3] = 255;
        }
    }

    pub(crate) fn fill_rect(&mut self, rect: Rect, color: Rgba) {
        if rect.is_empty() {
            return;
        }
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.width);
        let y1 = rect.bottom().min(self.height);
        for y in y0..y1 {
            for x in x0..x1 {
                self.put_pixel(x, y, color);
            }
        }
    }

    pub(crate) fn fill_vertical_gradient(&mut self, rect: Rect, top: Rgba, bottom: Rgba) {
        if rect.is_empty() {
            return;
        }
        let denom = (rect.h - 1).max(1);
        for dy in 0..rect.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            let y = rect.y + dy;
            if y >= 0 && y < self.height {
                self.draw_hline(rect.x, rect.right() - 1, y, c);
            }
        }
    }

    pub(crate) fn fill_rounded_rect(&mut self, rect: Rect, radius: u8, color: Rgba) {
        self.fill_rounded_vertical_gradient(rect, radius, color, color);
    }

    pub(crate) fn fill_rounded_vertical_gradient(
        &mut self,
        rect: Rect,
        radius: u8,
        top: Rgba,
        bottom: Rgba,
    ) {
        if rect.is_empty() {
            return;
        }
        let r = (radius as i32).min(rect.w / 2).min(rect.h / 2).max(0);
        let denom = (rect.h - 1).max(1);
        for dy in 0..rect.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            let inset = corner_inset(dy, rect.h, r);
            self.draw_hline(rect.x + inset, rect.right() - 1 - inset, rect.y + dy, c);
        }
    }

    pub(crate) fn draw_hline(&mut self, x0: i32, x1: i32, y: i32, color: Rgba) {
        if y < 0 || y >= self.height || x1 < x0 {
            return;
        }
        let sx = x0.max(0);
        let ex = x1.min(self.width - 1);
        for x in sx..=ex {
            self.put_pixel(x, y, color);
        }
    }

    pub(crate) fn draw_vline(&mut self, x: i32, y0: i32, y1: i32, color: Rgba) {
        if x < 0 || x >= self.width || y1 < y0 {
            return;
        }
        let sy = y0.max(0);
        let ey = y1.min(self.height - 1);
        for y in sy..=ey {
            self.put_pixel(x, y, color);
        }
    }

    pub(crate) fn stroke_rect(&mut self, rect: Rect, color: Rgba) {
        if rect.is_empty() {
            return;
        }
        self.draw_hline(rect.x, rect.right() - 1, rect.y, color);
        self.draw_hline(rect.x, rect.right() - 1, rect.bottom() - 1, color);
        self.draw_vline(rect.x, rect.y, rect.bottom() - 1, color);
        self.draw_vline(rect.right() - 1, rect.y, rect.bottom() - 1, color);
    }

    pub(crate) fn stroke_rounded_rect(&mut self, rect: Rect, radius: u8, color: Rgba) {
        if rect.is_empty() {
            return;
        }
        let r = (radius as i32).min(rect.w / 2).min(rect.h / 2).max(0);
        if r == 0 {
            self.stroke_rect(rect, color);
            return;
        }
        for dy in 0..rect.h {
            let inset = corner_inset(dy, rect.h, r);
            let y = rect.y + dy;
            if dy == 0 || dy == rect.h - 1 {
                self.draw_hline(rect.x + inset, rect.right() - 1 - inset, y, color);
            } else {
                self.put_pixel(rect.x + inset, y, color);
                self.put_pixel(rect.right() - 1 - inset, y, color);
            }
        }
    }

    pub(crate) fn draw_bevel_raised(&mut self, rect: Rect) {
        if rect.w < 2 || rect.h < 2 {
            return;
        }
        let hi = Rgba::from_hex(0xFFFFFF);
        let hi2 = Rgba::from_hex(0xDFDFDF);
        let sh = Rgba::from_hex(0x808080);
        let dk = Rgba::from_hex(0x404040);
        self.draw_hline(rect.x, rect.right() - 1, rect.y, hi);
        self.draw_vline(rect.x, rect.y, rect.bottom() - 1, hi);
        self.draw_hline(rect.x, rect.right() - 1, rect.bottom() - 1, dk);
        self.draw_vline(rect.right() - 1, rect.y, rect.bottom() - 1, dk);
        if rect.w >= 4 && rect.h >= 4 {
            let inner = rect.inset(1, 1);
            self.draw_hline(inner.x, inner.right() - 1, inner.y, hi2);
            self.draw_vline(inner.x, inner.y, inner.bottom() - 1, hi2);
            self.draw_hline(inner.x, inner.right() - 1, inner.bottom() - 1, sh);
            self.draw_vline(inner.right() - 1, inner.y, inner.bottom() - 1, sh);
        }
    }

    pub(crate) fn draw_bevel_sunken(&mut self, rect: Rect) {
        if rect.w < 2 || rect.h < 2 {
            return;
        }
        let sh = Rgba::from_hex(0x808080);
        let dk = Rgba::from_hex(0x404040);
        let hi = Rgba::from_hex(0xFFFFFF);
        let hi2 = Rgba::from_hex(0xDFDFDF);
        self.draw_hline(rect.x, rect.right() - 1, rect.y, sh);
        self.draw_vline(rect.x, rect.y, rect.bottom() - 1, sh);
        self.draw_hline(rect.x, rect.right() - 1, rect.bottom() - 1, hi);
        self.draw_vline(rect.right() - 1, rect.y, rect.bottom() - 1, hi);
        if rect.w >= 4 && rect.h >= 4 {
            let inner = rect.inset(1, 1);
            self.draw_hline(inner.x, inner.right() - 1, inner.y, dk);
            self.draw_vline(inner.x, inner.y, inner.bottom() - 1, dk);
            self.draw_hline(inner.x, inner.right() - 1, inner.bottom() - 1, hi2);
            self.draw_vline(inner.right() - 1, inner.y, inner.bottom() - 1, hi2);
        }
    }

    pub(crate) fn draw_text(&mut self, mut x: i32, y: i32, text: &str, color: Rgba, scale: i32) {
        let s = scale.max(1);
        for ch in text.chars() {
            let glyph = glyph_5x7(ch);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if (bits & (1 << (4 - col))) != 0 {
                        self.fill_rect(
                            Rect::new(x + col * s, y + (row as i32) * s, s, s),
                            color,
                        );
                    }
                }
            }
            x += 6 * s;
        }
    }
}

fn corner_inset(dy: i32, h: i32, r: i32) -> i32 {
    if r <= 0 {
        return 0;
    }
    let dist = if dy < r {
        r - 1 - dy
    } else if dy >= h - r {
        dy - (h - r)
    } else {
        return 0;
    };
    let rr = r * r;
    let dd = dist * dist;
    let span = (((rr - dd).max(0) as f64).sqrt()).floor() as i32;
    (r - span).max(0)
}

/// Compact 5x7 bitmap glyph table covering digits, ASCII letters, and calculator/UI symbols.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '-' | '−' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '*' | '×' => [0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '÷' => [0x00, 0x04, 0x00, 0x1F, 0x00, 0x04, 0x00],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '±' => [0x04, 0x04, 0x1F, 0x04, 0x04, 0x00, 0x1F],
        '√' => [0x03, 0x02, 0x02, 0x14, 0x14, 0x08, 0x08],
        '←' | '⌫' => [0x00, 0x04, 0x08, 0x1F, 0x08, 0x04, 0x00],
        '²' => [0x0C, 0x02, 0x04, 0x08, 0x0E, 0x00, 0x00],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        ' ' => [0x00; 7],
        c if c.is_ascii_alphabetic() => match c.to_ascii_uppercase() {
            'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
            'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
            'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
            'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
            'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
            'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
            'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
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
            _ => [0x00; 7],
        },
        _ => [0x1F, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1F],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn calc_all_7_editions_are_visually_and_structurally_distinct() {
        let mut signatures = HashSet::new();
        for ed in CalcEdition::ALL {
            let (w, h) = ed.default_client_size();
            let layout = compute_calc_layout(ed, Rect::new(0, 0, w, h));
            let eq = layout.button_by_id(calc_variants::IDC_EQU).unwrap();
            let d7 = layout.button_by_id(calc_variants::IDC_7).unwrap();
            let sig = (
                layout.buttons.len(),
                layout.window_bg.to_hex(),
                layout.chrome.kind as u8,
                layout.chrome.menu_items.len(),
                layout.display.history_rect.is_some(),
                eq.style as u8,
                eq.bg_top.to_hex(),
                eq.text_color.to_hex(),
                d7.bg_top.to_hex(),
                d7.corner_radius,
            );
            assert!(
                signatures.insert(sig),
                "duplicate calc edition signature for {:?}",
                ed
            );
        }
        assert_eq!(signatures.len(), 7);

        // Explicit key edition checks from specification.
        let win9x = compute_calc_layout(CalcEdition::Win9x2k, Rect::new(0, 0, 260, 218));
        let win7 = compute_calc_layout(CalcEdition::Win7Aero, Rect::new(0, 0, 228, 308));
        let win10 = compute_calc_layout(CalcEdition::Win10Uwp, Rect::new(0, 0, 320, 500));
        let win11 = compute_calc_layout(CalcEdition::Win11Fluent, Rect::new(0, 0, 320, 500));

        assert_eq!(win9x.buttons.len(), 27);
        assert_eq!(win7.buttons.len(), 28);
        assert_eq!(win10.buttons.len(), 30);
        assert_eq!(win11.buttons.len(), 30);

        // Win7 Aero: icy blue bg, 2-line history, tall 2-row `=`, wide 2-col `0`.
        assert_eq!(win7.window_bg, Rgba::from_hex(0xD9E4F1));
        assert!(win7.display.history_rect.is_some());
        let w7_eq = win7.button_by_id(calc_variants::IDC_EQU).unwrap();
        let w7_1 = win7.button_by_id(calc_variants::IDC_1).unwrap();
        let w7_0 = win7.button_by_id(calc_variants::IDC_0).unwrap();
        assert!(w7_eq.rect.h > w7_1.rect.h * 3 / 2);
        assert!(w7_0.rect.w > w7_1.rect.w * 3 / 2);

        // Win10 UWP vs Win11 Fluent: no Win32 menubar, Win11 has #0067C0 rounded accent `=`.
        assert_eq!(win10.chrome.kind, CalcChromeKind::UwpHeaderBar);
        assert_eq!(win11.chrome.kind, CalcChromeKind::UwpHeaderBar);
        assert!(win10.chrome.menu_items.is_empty());
        assert!(win11.chrome.menu_items.is_empty());
        let w11_eq = win11.button_by_id(calc_variants::IDC_EQU).unwrap();
        assert_eq!(w11_eq.bg_top, Rgba::from_hex(0x0067C0));
        assert_eq!(w11_eq.text_color, Rgba::from_hex(0xFFFFFF));
        assert_eq!(w11_eq.corner_radius, 4);
    }

    #[test]
    fn calc_zero_overlapping_buttons_and_strictly_inside_client_rect() {
        let sizes = [(220, 210), (260, 218), (228, 308), (320, 500), (480, 640)];
        for ed in CalcEdition::ALL {
            for (w, h) in sizes {
                let client = Rect::new(0, 0, w, h);
                let layout = compute_calc_layout(ed, client);
                assert!(
                    client.contains_rect(layout.chrome.bar_rect),
                    "{:?} chrome bar outside client {:?}",
                    ed,
                    client
                );
                assert!(
                    client.contains_rect(layout.display.rect),
                    "{:?} display outside client {:?}",
                    ed,
                    client
                );
                if let Some(hr) = layout.display.history_rect {
                    assert!(
                        layout.display.rect.contains_rect(hr),
                        "{:?} history rect outside display",
                        ed
                    );
                }
                for (i, a) in layout.buttons.iter().enumerate() {
                    assert!(
                        client.contains_rect(a.rect),
                        "{:?} button {} ({:?}) outside client {:?}",
                        ed,
                        a.label,
                        a.rect,
                        client
                    );
                    for b in layout.buttons.iter().skip(i + 1) {
                        assert!(
                            !a.rect.intersects(b.rect),
                            "{:?} buttons {} ({:?}) and {} ({:?}) overlap",
                            ed,
                            a.label,
                            a.rect,
                            b.label,
                            b.rect
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn calc_wcag_readable_button_labels_and_rgba32_render() {
        let mut rendered_hashes = HashSet::new();
        for ed in CalcEdition::ALL {
            let (w, h) = ed.default_client_size();
            let layout = compute_calc_layout(ed, Rect::new(0, 0, w, h));

            for btn in &layout.buttons {
                let avg_bg = btn.bg_top.lerp(btn.bg_bottom, 128);
                let ratio = btn.text_color.contrast_ratio(avg_bg);
                let is_classic_legacy_red = matches!(
                    ed,
                    CalcEdition::Win31 | CalcEdition::Win9x2k | CalcEdition::WinXpLuna
                ) && btn.text_color == Rgba::from_hex(0xFF0000);
                if is_classic_legacy_red {
                    assert!(
                        ratio >= 2.0,
                        "{:?} legacy red button {} contrast too low: {:.2}",
                        ed,
                        btn.label,
                        ratio
                    );
                } else {
                    assert!(
                        ratio >= 4.5,
                        "{:?} button {} fails WCAG AA (4.5:1): {:.2}",
                        ed,
                        btn.label,
                        ratio
                    );
                }
            }

            let mut fb = vec![0u8; (w as usize) * (h as usize) * 4];
            render_calc_variant_rgba32(
                &layout,
                "12345.67",
                "12340 + 5.67 =",
                Some(calc_variants::IDC_EQU),
                None,
                true,
                &mut fb,
                w as u32,
                h as u32,
            );
            assert!(fb.iter().any(|&b| b != 0), "{:?} rendered blank", ed);
            let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
            for &b in &fb {
                hash ^= b as u64;
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
            assert!(
                rendered_hashes.insert(hash),
                "{:?} produced identical pixels to another edition",
                ed
            );
        }
        assert_eq!(rendered_hashes.len(), 7);
    }

    #[test]
    fn paint_variants_distinct_chrome_and_valid_geometry() {
        let client = Rect::new(0, 0, 800, 600);
        let mut sigs = HashSet::new();
        for ed in PaintEdition::ALL {
            let layout = compute_paint_layout(ed, client);
            assert!(client.contains_rect(layout.menu_or_tab_rect));
            assert!(client.contains_rect(layout.canvas_viewport_rect));
            assert!(client.contains_rect(layout.status_bar_rect));
            if let Some(tb) = layout.toolbox_rect {
                assert!(client.contains_rect(tb));
                assert_eq!(layout.tool_slots.len(), 16);
                assert_eq!(layout.color_swatches.len(), 28);
            }
            if let Some(rib) = layout.ribbon_rect {
                assert!(client.contains_rect(rib));
                assert!(layout.ribbon_groups.len() >= 6);
                assert_eq!(layout.color_swatches.len(), 20);
            }
            let sig = (
                layout.kind as u8,
                layout.chrome_bg.to_hex(),
                layout.workspace_bg.to_hex(),
                layout.menu_or_tab_items.len(),
                layout.ribbon_groups.len(),
                layout.pill_corner_radius,
            );
            assert!(sigs.insert(sig), "duplicate paint sig for {:?}", ed);

            let mut fb = vec![0u8; 800 * 600 * 4];
            render_paint_variant_rgba32(
                &layout,
                636,
                Rgba::from_hex(0x000000),
                Rgba::from_hex(0xFFFFFF),
                &mut fb,
                800,
                600,
            );
            assert!(fb.iter().any(|&b| b != 0));
        }
        assert_eq!(sigs.len(), PaintEdition::ALL.len());
    }

    #[test]
    fn notepad_and_wordpad_variants_distinct_and_valid() {
        let client = Rect::new(0, 0, 640, 480);

        let xp_np = compute_notepad_layout(NotepadEdition::WinXpLuna, client, 1);
        let w11_np = compute_notepad_layout(NotepadEdition::Win11Mica, client, 2);
        assert_eq!(xp_np.menu_items.len(), 5);
        assert!(xp_np.tab_strip_rect.is_none());
        assert_eq!(w11_np.menu_items, &["File", "Edit", "View"]);
        assert!(w11_np.tab_strip_rect.is_some());
        assert!(w11_np.new_tab_button_rect.is_some());
        assert!(w11_np.settings_gear_rect.is_some());
        assert_eq!(w11_np.tabs.len(), 2);
        assert_eq!(w11_np.status_segment_count, 5);

        let w11_status = format_notepad_status_bar(
            NotepadEdition::Win11Mica,
            12,
            34,
            512,
            100,
            "Windows (CRLF)",
            "UTF-8",
        );
        assert_eq!(
            w11_status,
            "Ln 12, Col 34 | 512 characters | 100% | Windows (CRLF) | UTF-8"
        );

        for ed in NotepadEdition::ALL {
            let layout = compute_notepad_layout(ed, client, 2);
            assert!(client.contains_rect(layout.menu_bar_rect));
            assert!(client.contains_rect(layout.editor_rect));
            if let Some(st) = layout.status_bar_rect {
                assert!(client.contains_rect(st));
                assert!(!layout.editor_rect.intersects(st));
            }
            let mut fb = vec![0u8; 640 * 480 * 4];
            render_notepad_variant_rgba32(&layout, "Untitled.txt", &w11_status, &mut fb, 640, 480);
            assert!(fb.iter().any(|&b| b != 0));
        }

        let xp_wp = compute_wordpad_layout(WordPadEdition::WinXpLuna, client);
        let w7_wp = compute_wordpad_layout(WordPadEdition::Win7Aero, client);
        let w11_wp = compute_wordpad_layout(WordPadEdition::Win11, client);
        assert_eq!(xp_wp.kind, WordPadChromeKind::ClassicToolbarsAndRuler);
        assert!(xp_wp.format_toolbar_rect.is_some());
        assert!(xp_wp.ribbon_rect.is_none());
        assert_eq!(w7_wp.kind, WordPadChromeKind::RibbonAndRuler);
        assert!(w7_wp.ribbon_rect.is_some());
        assert_eq!(w11_wp.kind, WordPadChromeKind::RibbonAndRuler);
        assert_ne!(w7_wp.chrome_bg, w11_wp.chrome_bg);

        for ed in WordPadEdition::ALL {
            let layout = compute_wordpad_layout(ed, client);
            assert!(client.contains_rect(layout.menu_or_tab_rect));
            assert!(client.contains_rect(layout.ruler_rect));
            assert!(client.contains_rect(layout.document_rect));
            assert!(client.contains_rect(layout.status_bar_rect));
            let mut fb = vec![0u8; 640 * 480 * 4];
            render_wordpad_variant_rgba32(&layout, &mut fb, 640, 480);
            assert!(fb.iter().any(|&b| b != 0));
        }
    }
}
