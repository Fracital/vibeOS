//! 1:1 era-authentic RGBA32 renderers and interactive hit-testers for Windows
//! system dialogs:
//! - `DisplaySettingsDialog` (`desk.cpl`: Display Properties / Wallpaper / Appearance / Settings)
//! - `FolderOptionsDialog` (`Tools -> Folder Options` / `Organize -> Folder and search options`)
//! - `TaskbarPropertiesDialog` (`Taskbar and Start Menu Properties`)
//! - `FilePropertiesDialog` (`Properties` General tab)
//! - `TurnOffComputerDialog` (Windows XP Luna 3-button glossy dialog and Classic/Win2000 Shut Down Windows dialog)
//!
//! Self-contained with zero external crate dependencies and `#![forbid(unsafe_code)]`.
//! Accepts an optional `DialogTextFn` callback so `NativeWinEngine` can plug in
//! FreeType fonts directly, falling back to a crisp built-in 5x7 bitmap font.

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use crate::pe_rsrc_loader::{find_public_dir, RgbaSprite};

// ============================================================================
// Core Types, Eras, Palettes, and Text Callback
// ============================================================================

/// Visual era for system dialog chrome and controls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DialogEra {
    /// Windows 95, 98, ME, NT 4.0, and 2000 classic 3D beveled gray chrome.
    Classic,
    /// Windows XP Luna beveled chrome with warm orange tab/button accents.
    WinXp,
    /// Windows 7 Aero light dialog styling.
    Win7,
    /// Windows 10 flat Fluent dialog styling.
    Win10,
    /// Windows 11 rounded Mica-inspired dialog styling.
    Win11,
}

/// Font weight/style hint passed to the caller's text callback (e.g. FreeType).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DialogFontStyle {
    Regular,
    Semibold,
    Bold,
}

/// Callback signature for rendering anti-aliased text into an RGBA32 buffer.
///
/// Arguments:
/// `(rgba_buf, buf_w, buf_h, x, y, px_size, style, color_rgba, max_x, text)`
pub type DialogTextFn<'a> = &'a mut dyn FnMut(
    &mut [u8],
    usize,
    usize,
    i32,
    i32,
    f32,
    DialogFontStyle,
    [u8; 4],
    i32,
    &str,
);

/// Simple integer rectangle for layout and hit-testing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DialogRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl DialogRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    pub const fn inset(self, pad: i32) -> Self {
        Self {
            x: self.x + pad,
            y: self.y + pad,
            w: if self.w > pad * 2 { self.w - pad * 2 } else { 0 },
            h: if self.h > pad * 2 { self.h - pad * 2 } else { 0 },
        }
    }
}

/// Era-specific color palette for dialog surfaces and controls.
#[derive(Debug, Clone, Copy)]
struct DialogPalette {
    dialog_bg: [u8; 4],
    tab_pane_top: [u8; 4],
    tab_pane_bottom: [u8; 4],
    tab_inactive_top: [u8; 4],
    tab_inactive_bottom: [u8; 4],
    tab_border: [u8; 4],
    tab_accent_top: [u8; 4],
    tab_accent_mid: [u8; 4],
    text_primary: [u8; 4],
    text_muted: [u8; 4],
    text_disabled: [u8; 4],
    control_bg: [u8; 4],
    control_border: [u8; 4],
    selection_bg: [u8; 4],
    selection_fg: [u8; 4],
    btn_top: [u8; 4],
    btn_bottom: [u8; 4],
    btn_border: [u8; 4],
    btn_hover_top: [u8; 4],
    btn_hover_bottom: [u8; 4],
    btn_hover_border: [u8; 4],
    btn_pressed_bg: [u8; 4],
    btn_default_ring: [u8; 4],
    group_border: [u8; 4],
    group_title: [u8; 4],
    check_color: [u8; 4],
    bevel_light: [u8; 4],
    bevel_dark: [u8; 4],
    bevel_shadow: [u8; 4],
    rounded_controls: i32,
}

impl DialogPalette {
    const fn for_era(era: DialogEra) -> Self {
        match era {
            DialogEra::Classic => Self {
                dialog_bg: [0xD4, 0xD0, 0xC8, 0xFF],
                tab_pane_top: [0xD4, 0xD0, 0xC8, 0xFF],
                tab_pane_bottom: [0xD4, 0xD0, 0xC8, 0xFF],
                tab_inactive_top: [0xD4, 0xD0, 0xC8, 0xFF],
                tab_inactive_bottom: [0xCC, 0xC8, 0xC0, 0xFF],
                tab_border: [0x80, 0x80, 0x80, 0xFF],
                tab_accent_top: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_accent_mid: [0xD4, 0xD0, 0xC8, 0xFF],
                text_primary: [0x00, 0x00, 0x00, 0xFF],
                text_muted: [0x40, 0x40, 0x40, 0xFF],
                text_disabled: [0x80, 0x80, 0x80, 0xFF],
                control_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                control_border: [0x80, 0x80, 0x80, 0xFF],
                selection_bg: [0x0A, 0x24, 0x6A, 0xFF],
                selection_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                btn_top: [0xD4, 0xD0, 0xC8, 0xFF],
                btn_bottom: [0xD4, 0xD0, 0xC8, 0xFF],
                btn_border: [0x40, 0x40, 0x40, 0xFF],
                btn_hover_top: [0xDC, 0xD8, 0xD0, 0xFF],
                btn_hover_bottom: [0xD4, 0xD0, 0xC8, 0xFF],
                btn_hover_border: [0x00, 0x00, 0x00, 0xFF],
                btn_pressed_bg: [0xC8, 0xC4, 0xBC, 0xFF],
                btn_default_ring: [0x00, 0x00, 0x00, 0xFF],
                group_border: [0x80, 0x80, 0x80, 0xFF],
                group_title: [0x00, 0x00, 0x00, 0xFF],
                check_color: [0x00, 0x00, 0x00, 0xFF],
                bevel_light: [0xFF, 0xFF, 0xFF, 0xFF],
                bevel_dark: [0x80, 0x80, 0x80, 0xFF],
                bevel_shadow: [0x40, 0x40, 0x40, 0xFF],
                rounded_controls: 0,
            },
            DialogEra::WinXp => Self {
                dialog_bg: [0xEC, 0xE9, 0xD8, 0xFF],
                tab_pane_top: [0xFC, 0xFC, 0xFE, 0xFF],
                tab_pane_bottom: [0xF4, 0xF3, 0xEE, 0xFF],
                tab_inactive_top: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_inactive_bottom: [0xEE, 0xED, 0xE5, 0xFF],
                tab_border: [0x91, 0x9B, 0x9C, 0xFF],
                tab_accent_top: [0xE6, 0x8B, 0x2C, 0xFF],
                tab_accent_mid: [0xFF, 0xC7, 0x3C, 0xFF],
                text_primary: [0x00, 0x00, 0x00, 0xFF],
                text_muted: [0x55, 0x55, 0x55, 0xFF],
                text_disabled: [0xAC, 0xA8, 0x99, 0xFF],
                control_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                control_border: [0x7F, 0x9D, 0xB9, 0xFF],
                selection_bg: [0x31, 0x6A, 0xC5, 0xFF],
                selection_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                btn_top: [0xFF, 0xFF, 0xFF, 0xFF],
                btn_bottom: [0xD6, 0xD0, 0xC5, 0xFF],
                btn_border: [0x00, 0x3C, 0x74, 0xFF],
                btn_hover_top: [0xFF, 0xFA, 0xED, 0xFF],
                btn_hover_bottom: [0xE8, 0xDF, 0xCC, 0xFF],
                btn_hover_border: [0x00, 0x3C, 0x74, 0xFF],
                btn_pressed_bg: [0xD4, 0xCE, 0xC0, 0xFF],
                btn_default_ring: [0x69, 0xA8, 0xE4, 0xFF],
                group_border: [0xD0, 0xD0, 0xBF, 0xFF],
                group_title: [0x00, 0x46, 0xD5, 0xFF],
                check_color: [0x21, 0xA1, 0x21, 0xFF],
                bevel_light: [0xFF, 0xFF, 0xFF, 0xFF],
                bevel_dark: [0xAC, 0xA8, 0x99, 0xFF],
                bevel_shadow: [0x71, 0x6F, 0x64, 0xFF],
                rounded_controls: 3,
            },
            DialogEra::Win7 => Self {
                dialog_bg: [0xF0, 0xF0, 0xF0, 0xFF],
                tab_pane_top: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_pane_bottom: [0xFA, 0xFA, 0xFA, 0xFF],
                tab_inactive_top: [0xF2, 0xF2, 0xF2, 0xFF],
                tab_inactive_bottom: [0xDB, 0xDB, 0xDB, 0xFF],
                tab_border: [0x89, 0x8C, 0x95, 0xFF],
                tab_accent_top: [0x3C, 0x7F, 0xB1, 0xFF],
                tab_accent_mid: [0xD9, 0xF0, 0xFC, 0xFF],
                text_primary: [0x11, 0x11, 0x11, 0xFF],
                text_muted: [0x55, 0x55, 0x55, 0xFF],
                text_disabled: [0x83, 0x83, 0x83, 0xFF],
                control_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                control_border: [0xAB, 0xAD, 0xB3, 0xFF],
                selection_bg: [0x33, 0x99, 0xFF, 0xFF],
                selection_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                btn_top: [0xF2, 0xF2, 0xF2, 0xFF],
                btn_bottom: [0xCF, 0xCF, 0xCF, 0xFF],
                btn_border: [0x70, 0x70, 0x70, 0xFF],
                btn_hover_top: [0xEA, 0xF6, 0xFD, 0xFF],
                btn_hover_bottom: [0xA7, 0xD9, 0xF5, 0xFF],
                btn_hover_border: [0x3C, 0x7F, 0xB1, 0xFF],
                btn_pressed_bg: [0xC4, 0xE5, 0xF6, 0xFF],
                btn_default_ring: [0x3C, 0x7F, 0xB1, 0xFF],
                group_border: [0xD5, 0xDF, 0xE5, 0xFF],
                group_title: [0x00, 0x33, 0x99, 0xFF],
                check_color: [0x1C, 0x51, 0x80, 0xFF],
                bevel_light: [0xFF, 0xFF, 0xFF, 0xFF],
                bevel_dark: [0xA0, 0xA0, 0xA0, 0xFF],
                bevel_shadow: [0x69, 0x69, 0x69, 0xFF],
                rounded_controls: 2,
            },
            DialogEra::Win10 => Self {
                dialog_bg: [0xF0, 0xF0, 0xF0, 0xFF],
                tab_pane_top: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_pane_bottom: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_inactive_top: [0xF0, 0xF0, 0xF0, 0xFF],
                tab_inactive_bottom: [0xF0, 0xF0, 0xF0, 0xFF],
                tab_border: [0xD9, 0xD9, 0xD9, 0xFF],
                tab_accent_top: [0x00, 0x78, 0xD7, 0xFF],
                tab_accent_mid: [0x00, 0x78, 0xD7, 0xFF],
                text_primary: [0x00, 0x00, 0x00, 0xFF],
                text_muted: [0x59, 0x59, 0x59, 0xFF],
                text_disabled: [0x99, 0x99, 0x99, 0xFF],
                control_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                control_border: [0x7A, 0x7A, 0x7A, 0xFF],
                selection_bg: [0x00, 0x78, 0xD7, 0xFF],
                selection_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                btn_top: [0xE1, 0xE1, 0xE1, 0xFF],
                btn_bottom: [0xE1, 0xE1, 0xE1, 0xFF],
                btn_border: [0xAD, 0xAD, 0xAD, 0xFF],
                btn_hover_top: [0xE5, 0xF1, 0xFB, 0xFF],
                btn_hover_bottom: [0xE5, 0xF1, 0xFB, 0xFF],
                btn_hover_border: [0x00, 0x78, 0xD7, 0xFF],
                btn_pressed_bg: [0xCC, 0xE4, 0xF7, 0xFF],
                btn_default_ring: [0x00, 0x78, 0xD7, 0xFF],
                group_border: [0xDC, 0xDC, 0xDC, 0xFF],
                group_title: [0x00, 0x00, 0x00, 0xFF],
                check_color: [0x00, 0x78, 0xD7, 0xFF],
                bevel_light: [0xFF, 0xFF, 0xFF, 0xFF],
                bevel_dark: [0xCC, 0xCC, 0xCC, 0xFF],
                bevel_shadow: [0x99, 0x99, 0x99, 0xFF],
                rounded_controls: 0,
            },
            DialogEra::Win11 => Self {
                dialog_bg: [0xF3, 0xF3, 0xF3, 0xFF],
                tab_pane_top: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_pane_bottom: [0xFF, 0xFF, 0xFF, 0xFF],
                tab_inactive_top: [0xF3, 0xF3, 0xF3, 0xFF],
                tab_inactive_bottom: [0xF3, 0xF3, 0xF3, 0xFF],
                tab_border: [0xE0, 0xE0, 0xE0, 0xFF],
                tab_accent_top: [0x00, 0x67, 0xC0, 0xFF],
                tab_accent_mid: [0x00, 0x67, 0xC0, 0xFF],
                text_primary: [0x1A, 0x1A, 0x1A, 0xFF],
                text_muted: [0x5C, 0x5C, 0x5C, 0xFF],
                text_disabled: [0x9E, 0x9E, 0x9E, 0xFF],
                control_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                control_border: [0xD1, 0xD1, 0xD1, 0xFF],
                selection_bg: [0x00, 0x67, 0xC0, 0xFF],
                selection_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                btn_top: [0xFB, 0xFB, 0xFB, 0xFF],
                btn_bottom: [0xF5, 0xF5, 0xF5, 0xFF],
                btn_border: [0xCC, 0xCC, 0xCC, 0xFF],
                btn_hover_top: [0xF6, 0xF6, 0xF6, 0xFF],
                btn_hover_bottom: [0xEE, 0xEE, 0xEE, 0xFF],
                btn_hover_border: [0x00, 0x67, 0xC0, 0xFF],
                btn_pressed_bg: [0xE8, 0xE8, 0xE8, 0xFF],
                btn_default_ring: [0x00, 0x67, 0xC0, 0xFF],
                group_border: [0xE5, 0xE5, 0xE5, 0xFF],
                group_title: [0x1A, 0x1A, 0x1A, 0xFF],
                check_color: [0x00, 0x67, 0xC0, 0xFF],
                bevel_light: [0xFF, 0xFF, 0xFF, 0xFF],
                bevel_dark: [0xE0, 0xE0, 0xE0, 0xFF],
                bevel_shadow: [0xB8, 0xB8, 0xB8, 0xFF],
                rounded_controls: 4,
            },
        }
    }
}

// ============================================================================
// Low-Level RGBA32 Drawing Primitives (Safe, Bounds-Checked)
// ============================================================================

#[inline]
fn blend_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, c: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 || c[3] == 0 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if c[3] == 255 {
        buf[idx] = c[0];
        buf[idx + 1] = c[1];
        buf[idx + 2] = c[2];
        buf[idx + 3] = 255;
        return;
    }
    let a = c[3] as u32;
    let inv = 255 - a;
    buf[idx] = ((c[0] as u32 * a + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((c[1] as u32 * a + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((c[2] as u32 * a + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = 255;
}

#[inline]
fn lerp_color(a: [u8; 4], b: [u8; 4], t_num: i32, t_den: i32) -> [u8; 4] {
    if t_den <= 0 {
        return a;
    }
    let t = t_num.clamp(0, t_den);
    let inv = t_den - t;
    [
        ((a[0] as i32 * inv + b[0] as i32 * t) / t_den) as u8,
        ((a[1] as i32 * inv + b[1] as i32 * t) / t_den) as u8,
        ((a[2] as i32 * inv + b[2] as i32 * t) / t_den) as u8,
        ((a[3] as i32 * inv + b[3] as i32 * t) / t_den) as u8,
    ]
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: DialogRect, c: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || c[3] == 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    if c[3] == 255 {
        for py in y0..y1 {
            let row = (py as usize) * w;
            for px in x0..x1 {
                let idx = (row + px as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx] = c[0];
                    buf[idx + 1] = c[1];
                    buf[idx + 2] = c[2];
                    buf[idx + 3] = 255;
                }
            }
        }
    } else {
        for py in y0..y1 {
            for px in x0..x1 {
                blend_pixel(buf, w, h, px, py, c);
            }
        }
    }
}

fn fill_rect_vgrad(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    top: [u8; 4],
    bottom: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.h - 1).max(1);
    for dy in 0..r.h {
        let c = lerp_color(top, bottom, dy, denom);
        fill_rect(buf, w, h, DialogRect::new(r.x, r.y + dy, r.w, 1), c);
    }
}

fn fill_rect_hgrad(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    left: [u8; 4],
    right: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.w - 1).max(1);
    for dx in 0..r.w {
        let c = lerp_color(left, right, dx, denom);
        fill_rect(buf, w, h, DialogRect::new(r.x + dx, r.y, 1, r.h), c);
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: DialogRect, c: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y, r.w, 1), c);
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y + r.h - 1, r.w, 1), c);
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y, 1, r.h), c);
    fill_rect(buf, w, h, DialogRect::new(r.x + r.w - 1, r.y, 1, r.h), c);
}

fn rounded_corner_skip(dx: i32, dy: i32, w: i32, h: i32, radius: i32) -> bool {
    if radius <= 0 {
        return false;
    }
    let r = radius.min(w / 2).min(h / 2);
    let cx = if dx < r {
        r - 1 - dx
    } else if dx >= w - r {
        dx - (w - r)
    } else {
        return false;
    };
    let cy = if dy < r {
        r - 1 - dy
    } else if dy >= h - r {
        dy - (h - r)
    } else {
        return false;
    };
    cx * cx + cy * cy > r * r
}

fn fill_rounded_rect_vgrad(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    radius: i32,
    top: [u8; 4],
    bottom: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    if radius <= 0 {
        fill_rect_vgrad(buf, w, h, r, top, bottom);
        return;
    }
    let denom = (r.h - 1).max(1);
    for dy in 0..r.h {
        let c = lerp_color(top, bottom, dy, denom);
        for dx in 0..r.w {
            if !rounded_corner_skip(dx, dy, r.w, r.h, radius) {
                blend_pixel(buf, w, h, r.x + dx, r.y + dy, c);
            }
        }
    }
}

fn stroke_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    radius: i32,
    c: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    if radius <= 0 {
        stroke_rect(buf, w, h, r, c);
        return;
    }
    for dy in 0..r.h {
        for dx in 0..r.w {
            if rounded_corner_skip(dx, dy, r.w, r.h, radius) {
                continue;
            }
            let on_edge = dx == 0
                || dy == 0
                || dx == r.w - 1
                || dy == r.h - 1
                || rounded_corner_skip(dx - 1, dy, r.w, r.h, radius)
                || rounded_corner_skip(dx + 1, dy, r.w, r.h, radius)
                || rounded_corner_skip(dx, dy - 1, r.w, r.h, radius)
                || rounded_corner_skip(dx, dy + 1, r.w, r.h, radius);
            if on_edge {
                blend_pixel(buf, w, h, r.x + dx, r.y + dy, c);
            }
        }
    }
}

fn fill_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, c: [u8; 4]) {
    let r2 = radius * radius;
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            if dx * dx + dy * dy <= r2 {
                blend_pixel(buf, w, h, cx + dx, cy + dy, c);
            }
        }
    }
}

fn stroke_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, c: [u8; 4]) {
    let r_out = radius * radius;
    let r_in = (radius - 1).max(0) * (radius - 1).max(0);
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            let d2 = dx * dx + dy * dy;
            if d2 <= r_out && d2 >= r_in {
                blend_pixel(buf, w, h, cx + dx, cy + dy, c);
            }
        }
    }
}

fn draw_line(buf: &mut [u8], w: usize, h: usize, x0: i32, y0: i32, x1: i32, y1: i32, c: [u8; 4]) {
    let mut x = x0;
    let mut y = y0;
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        blend_pixel(buf, w, h, x, y, c);
        if x == x1 && y == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
    }
}

fn draw_3d_raised(buf: &mut [u8], w: usize, h: usize, r: DialogRect, pal: &DialogPalette) {
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y, r.w, 1), pal.bevel_light);
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y, 1, r.h), pal.bevel_light);
    fill_rect(
        buf,
        w,
        h,
        DialogRect::new(r.x, r.y + r.h - 1, r.w, 1),
        pal.bevel_shadow,
    );
    fill_rect(
        buf,
        w,
        h,
        DialogRect::new(r.x + r.w - 1, r.y, 1, r.h),
        pal.bevel_shadow,
    );
    if r.w > 2 && r.h > 2 {
        fill_rect(
            buf,
            w,
            h,
            DialogRect::new(r.x + 1, r.y + r.h - 2, r.w - 2, 1),
            pal.bevel_dark,
        );
        fill_rect(
            buf,
            w,
            h,
            DialogRect::new(r.x + r.w - 2, r.y + 1, 1, r.h - 2),
            pal.bevel_dark,
        );
    }
}

fn draw_3d_sunken(buf: &mut [u8], w: usize, h: usize, r: DialogRect, pal: &DialogPalette) {
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y, r.w, 1), pal.bevel_dark);
    fill_rect(buf, w, h, DialogRect::new(r.x, r.y, 1, r.h), pal.bevel_dark);
    fill_rect(
        buf,
        w,
        h,
        DialogRect::new(r.x, r.y + r.h - 1, r.w, 1),
        pal.bevel_light,
    );
    fill_rect(
        buf,
        w,
        h,
        DialogRect::new(r.x + r.w - 1, r.y, 1, r.h),
        pal.bevel_light,
    );
    if r.w > 2 && r.h > 2 {
        fill_rect(
            buf,
            w,
            h,
            DialogRect::new(r.x + 1, r.y + 1, r.w - 2, 1),
            pal.bevel_shadow,
        );
        fill_rect(
            buf,
            w,
            h,
            DialogRect::new(r.x + 1, r.y + 1, 1, r.h - 2),
            pal.bevel_shadow,
        );
    }
}

// ============================================================================
// Crisp Built-In 5x7 Bitmap Font Fallback (ASCII 0x20..=0x7E)
// ============================================================================

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x19, 0x1A, 0x04, 0x04, 0x0B, 0x13, 0x00],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x0A, 0x04, 0x1F, 0x04, 0x0A, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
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
        ':' => [0x00, 0x00, 0x04, 0x00, 0x00, 0x04, 0x00],
        ';' => [0x00, 0x00, 0x04, 0x00, 0x00, 0x04, 0x08],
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
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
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
        '\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '`' => [0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x09, 0x08, 0x1C, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x11, 0x11],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x00, 0x1E, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x00, 0x0F, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1C, 0x08, 0x08, 0x09, 0x06],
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
        _ => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
    }
}

/// Built-in crisp 5x7 fallback text renderer matching `DialogTextFn`.
pub fn draw_text_5x7(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    px_size: f32,
    style: DialogFontStyle,
    color: [u8; 4],
    max_x: i32,
    text: &str,
) {
    let scale = if px_size >= 18.0 { 2 } else { 1 };
    let advance = 6 * scale;
    let mut cx = x;
    let bold = matches!(style, DialogFontStyle::Bold | DialogFontStyle::Semibold);
    for ch in text.chars() {
        if cx + 5 * scale > max_x {
            break;
        }
        let rows = glyph_5x7(ch);
        for (ry, &bits) in rows.iter().enumerate() {
            for rx in 0..5 {
                if (bits & (1 << (4 - rx))) != 0 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            let px = cx + rx * scale + sx;
                            let py = y + (ry as i32) * scale + sy;
                            blend_pixel(buf, w, h, px, py, color);
                            if bold && px + 1 < max_x {
                                blend_pixel(buf, w, h, px + 1, py, color);
                            }
                        }
                    }
                }
            }
        }
        cx += advance;
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_text(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    px_size: f32,
    style: DialogFontStyle,
    color: [u8; 4],
    max_x: i32,
    text: &str,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    if let Some(f) = text_fn.as_deref_mut() {
        f(buf, w, h, x, y, px_size, style, color, max_x, text);
    } else {
        draw_text_5x7(buf, w, h, x, y, px_size, style, color, max_x, text);
    }
}

fn estimate_text_width(text: &str, px_size: f32) -> i32 {
    let char_w = if px_size >= 18.0 { 11 } else { 6 };
    (text.chars().count() as i32) * char_w
}

// ============================================================================
// Era-Authentic Control Renderers
// ============================================================================

#[allow(clippy::too_many_arguments)]
fn draw_era_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    label: &str,
    era: DialogEra,
    pal: &DialogPalette,
    hovered: bool,
    pressed: bool,
    enabled: bool,
    is_default: bool,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    if era == DialogEra::Classic {
        fill_rect(
            buf,
            w,
            h,
            r,
            if pressed && enabled {
                pal.btn_pressed_bg
            } else {
                pal.btn_top
            },
        );
        if is_default && enabled {
            stroke_rect(buf, w, h, r, pal.btn_default_ring);
            let inner = r.inset(1);
            if pressed {
                draw_3d_sunken(buf, w, h, inner, pal);
            } else {
                draw_3d_raised(buf, w, h, inner, pal);
            }
        } else if pressed && enabled {
            draw_3d_sunken(buf, w, h, r, pal);
        } else {
            draw_3d_raised(buf, w, h, r, pal);
        }
    } else {
        let rad = pal.rounded_controls;
        let (top, bot, border) = if !enabled {
            (pal.dialog_bg, pal.dialog_bg, pal.bevel_dark)
        } else if pressed {
            (pal.btn_pressed_bg, pal.btn_pressed_bg, pal.btn_hover_border)
        } else if hovered {
            (pal.btn_hover_top, pal.btn_hover_bottom, pal.btn_hover_border)
        } else {
            (pal.btn_top, pal.btn_bottom, pal.btn_border)
        };
        fill_rounded_rect_vgrad(buf, w, h, r, rad, top, bot);
        if enabled && era == DialogEra::WinXp && hovered {
            stroke_rounded_rect(buf, w, h, r.inset(1), (rad - 1).max(0), pal.tab_accent_mid);
        } else if enabled && is_default {
            stroke_rounded_rect(
                buf,
                w,
                h,
                r.inset(1),
                (rad - 1).max(0),
                pal.btn_default_ring,
            );
        }
        stroke_rounded_rect(buf, w, h, r, rad, border);
    }

    let tw = estimate_text_width(label, 11.0);
    let tx = r.x + ((r.w - tw) / 2).max(4) + if pressed && enabled { 1 } else { 0 };
    let ty = r.y + ((r.h - 9) / 2).max(2) + if pressed && enabled { 1 } else { 0 };
    let col = if enabled {
        pal.text_primary
    } else {
        pal.text_disabled
    };
    draw_text(
        buf,
        w,
        h,
        tx,
        ty,
        11.0,
        DialogFontStyle::Regular,
        col,
        r.right() - 3,
        label,
        text_fn,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_era_checkbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    checked: bool,
    hovered: bool,
    label: &str,
    era: DialogEra,
    pal: &DialogPalette,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    let box_rect = DialogRect::new(r.x, r.y + (r.h - 13).max(0) / 2, 13, 13);
    fill_rect(buf, w, h, box_rect, pal.control_bg);
    if era == DialogEra::Classic {
        draw_3d_sunken(buf, w, h, box_rect, pal);
    } else {
        let border = if hovered {
            pal.selection_bg
        } else {
            pal.control_border
        };
        stroke_rect(buf, w, h, box_rect, border);
        if era == DialogEra::WinXp && hovered {
            stroke_rect(buf, w, h, box_rect.inset(1), pal.tab_accent_mid);
        }
    }

    if checked {
        let c = pal.check_color;
        let bx = box_rect.x;
        let by = box_rect.y;
        // Crisp 7x7 checkmark stroke
        draw_line(buf, w, h, bx + 3, by + 6, bx + 5, by + 9, c);
        draw_line(buf, w, h, bx + 3, by + 7, bx + 5, by + 10, c);
        draw_line(buf, w, h, bx + 5, by + 9, bx + 10, by + 3, c);
        draw_line(buf, w, h, bx + 5, by + 10, bx + 10, by + 4, c);
    }

    draw_text(
        buf,
        w,
        h,
        r.x + 19,
        r.y + (r.h - 9).max(0) / 2,
        11.0,
        DialogFontStyle::Regular,
        pal.text_primary,
        r.right(),
        label,
        text_fn,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_era_radio(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    selected: bool,
    hovered: bool,
    label: &str,
    pal: &DialogPalette,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    let cx = r.x + 6;
    let cy = r.y + r.h / 2;
    fill_circle(buf, w, h, cx, cy, 6, pal.control_bg);
    stroke_circle(
        buf,
        w,
        h,
        cx,
        cy,
        6,
        if hovered {
            pal.selection_bg
        } else {
            pal.control_border
        },
    );
    if selected {
        fill_circle(buf, w, h, cx, cy, 3, pal.check_color);
    }
    draw_text(
        buf,
        w,
        h,
        r.x + 19,
        r.y + (r.h - 9).max(0) / 2,
        11.0,
        DialogFontStyle::Regular,
        pal.text_primary,
        r.right(),
        label,
        text_fn,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_era_groupbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    title: &str,
    bg_color: [u8; 4],
    era: DialogEra,
    pal: &DialogPalette,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    let frame = DialogRect::new(r.x, r.y + 5, r.w, (r.h - 5).max(1));
    if era == DialogEra::Classic {
        stroke_rect(buf, w, h, frame, pal.bevel_dark);
        stroke_rect(
            buf,
            w,
            h,
            DialogRect::new(frame.x + 1, frame.y + 1, frame.w - 2, frame.h - 2),
            pal.bevel_light,
        );
    } else {
        stroke_rounded_rect(buf, w, h, frame, pal.rounded_controls.min(3), pal.group_border);
    }
    if !title.is_empty() {
        let tw = estimate_text_width(title, 11.0) + 8;
        fill_rect(buf, w, h, DialogRect::new(r.x + 8, r.y, tw, 12), bg_color);
        draw_text(
            buf,
            w,
            h,
            r.x + 12,
            r.y + 1,
            11.0,
            DialogFontStyle::Regular,
            pal.group_title,
            r.right() - 8,
            title,
            text_fn,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_era_combo(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    value: &str,
    hovered: bool,
    era: DialogEra,
    pal: &DialogPalette,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    fill_rect(buf, w, h, r, pal.control_bg);
    if era == DialogEra::Classic {
        draw_3d_sunken(buf, w, h, r, pal);
    } else {
        stroke_rect(
            buf,
            w,
            h,
            r,
            if hovered {
                pal.selection_bg
            } else {
                pal.control_border
            },
        );
    }

    let btn_w = 17;
    let btn_r = DialogRect::new(r.right() - btn_w - 1, r.y + 1, btn_w, (r.h - 2).max(1));
    if era == DialogEra::Classic {
        fill_rect(buf, w, h, btn_r, pal.btn_top);
        draw_3d_raised(buf, w, h, btn_r, pal);
    } else if era == DialogEra::WinXp {
        fill_rect_vgrad(
            buf,
            w,
            h,
            btn_r,
            [0xDC, 0xEA, 0xFE, 0xFF],
            [0xA9, 0xC6, 0xF3, 0xFF],
        );
        stroke_rect(buf, w, h, btn_r, [0x7F, 0x9D, 0xB9, 0xFF]);
    } else {
        fill_rect_vgrad(buf, w, h, btn_r, pal.btn_top, pal.btn_bottom);
        stroke_rect(buf, w, h, btn_r, pal.control_border);
    }

    // Down chevron inside dropdown button
    let cx = btn_r.x + btn_r.w / 2;
    let cy = btn_r.y + btn_r.h / 2 - 1;
    let arrow_col = if era == DialogEra::WinXp {
        [0x4D, 0x61, 0x85, 0xFF]
    } else {
        pal.text_primary
    };
    for i in 0..4 {
        fill_rect(
            buf,
            w,
            h,
            DialogRect::new(cx - (3 - i), cy + i, (3 - i) * 2 + 1, 1),
            arrow_col,
        );
    }

    draw_text(
        buf,
        w,
        h,
        r.x + 6,
        r.y + (r.h - 9).max(0) / 2,
        11.0,
        DialogFontStyle::Regular,
        pal.text_primary,
        btn_r.x - 3,
        value,
        text_fn,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_combo_popup(
    buf: &mut [u8],
    w: usize,
    h: usize,
    anchor: DialogRect,
    items: &[&str],
    selected: usize,
    hover_x: i32,
    hover_y: i32,
    pal: &DialogPalette,
    text_fn: &mut Option<DialogTextFn<'_>>,
) -> DialogRect {
    let row_h = 18;
    let popup_h = (items.len() as i32) * row_h + 2;
    let popup = DialogRect::new(anchor.x, anchor.bottom(), anchor.w, popup_h);
    fill_rect(buf, w, h, popup, pal.control_bg);
    stroke_rect(buf, w, h, popup, pal.control_border);
    for (idx, label) in items.iter().enumerate() {
        let row = DialogRect::new(popup.x + 1, popup.y + 1 + (idx as i32) * row_h, popup.w - 2, row_h);
        let is_hl = idx == selected || row.contains(hover_x, hover_y);
        if is_hl {
            fill_rect(buf, w, h, row, pal.selection_bg);
        }
        draw_text(
            buf,
            w,
            h,
            row.x + 5,
            row.y + 5,
            11.0,
            DialogFontStyle::Regular,
            if is_hl { pal.selection_fg } else { pal.text_primary },
            row.right() - 4,
            label,
            text_fn,
        );
    }
    popup
}

#[allow(clippy::too_many_arguments)]
fn draw_era_tabs(
    buf: &mut [u8],
    w: usize,
    h: usize,
    pane: DialogRect,
    tab_rects: &[DialogRect],
    labels: &[&str],
    active: usize,
    hover_x: i32,
    hover_y: i32,
    era: DialogEra,
    pal: &DialogPalette,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    // Draw tab page container first
    fill_rect_vgrad(buf, w, h, pane, pal.tab_pane_top, pal.tab_pane_bottom);
    if era == DialogEra::Classic {
        draw_3d_raised(buf, w, h, pane, pal);
    } else {
        stroke_rect(buf, w, h, pane, pal.tab_border);
    }

    // Draw inactive tabs first, then active tab on top so it merges into pane
    for (idx, (&tr, &label)) in tab_rects.iter().zip(labels.iter()).enumerate() {
        if idx == active {
            continue;
        }
        let hovered = tr.contains(hover_x, hover_y);
        let r = DialogRect::new(tr.x, tr.y + 2, tr.w, (tr.h - 2).max(1));
        fill_rect_vgrad(buf, w, h, r, pal.tab_inactive_top, pal.tab_inactive_bottom);
        if era == DialogEra::Classic {
            fill_rect(buf, w, h, DialogRect::new(r.x, r.y, r.w, 1), pal.bevel_light);
            fill_rect(buf, w, h, DialogRect::new(r.x, r.y, 1, r.h), pal.bevel_light);
            fill_rect(buf, w, h, DialogRect::new(r.right() - 1, r.y, 1, r.h), pal.bevel_shadow);
        } else {
            stroke_rect(buf, w, h, r, pal.tab_border);
            if hovered && era == DialogEra::WinXp {
                fill_rect(buf, w, h, DialogRect::new(r.x + 1, r.y, r.w - 2, 2), pal.tab_accent_mid);
            }
        }
        let tw = estimate_text_width(label, 11.0);
        draw_text(
            buf,
            w,
            h,
            r.x + ((r.w - tw) / 2).max(4),
            r.y + 5,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            r.right() - 3,
            label,
            text_fn,
        );
    }

    if let (Some(&tr), Some(&label)) = (tab_rects.get(active), labels.get(active)) {
        let r = DialogRect::new(tr.x, tr.y, tr.w, tr.h + 2);
        fill_rect(buf, w, h, r, pal.tab_pane_top);
        if era == DialogEra::Classic {
            fill_rect(buf, w, h, DialogRect::new(r.x, r.y, r.w, 1), pal.bevel_light);
            fill_rect(buf, w, h, DialogRect::new(r.x, r.y, 1, r.h - 1), pal.bevel_light);
            fill_rect(buf, w, h, DialogRect::new(r.right() - 1, r.y, 1, r.h - 1), pal.bevel_shadow);
        } else {
            fill_rect(buf, w, h, DialogRect::new(r.x, r.y, r.w, 1), pal.tab_border);
            fill_rect(buf, w, h, DialogRect::new(r.x, r.y, 1, r.h - 1), pal.tab_border);
            fill_rect(buf, w, h, DialogRect::new(r.right() - 1, r.y, 1, r.h - 1), pal.tab_border);
            // Active top highlight strip (XP Luna orange, Win10/11 blue)
            fill_rect(
                buf,
                w,
                h,
                DialogRect::new(r.x + 1, r.y + 1, (r.w - 2).max(0), 2),
                pal.tab_accent_top,
            );
            if era == DialogEra::WinXp {
                fill_rect(
                    buf,
                    w,
                    h,
                    DialogRect::new(r.x + 1, r.y + 3, (r.w - 2).max(0), 1),
                    pal.tab_accent_mid,
                );
            }
        }
        let tw = estimate_text_width(label, 11.0);
        draw_text(
            buf,
            w,
            h,
            r.x + ((r.w - tw) / 2).max(4),
            r.y + 6,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            r.right() - 3,
            label,
            text_fn,
        );
    }
}

// ============================================================================
// 1. DisplaySettingsDialog (desk.cpl: Display Properties / Wallpaper Settings)
// ============================================================================

/// Tabs in `DisplaySettingsDialog` (`desk.cpl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DisplayTab {
    Themes,
    Desktop,
    ScreenSaver,
    Appearance,
    Settings,
}

impl DisplayTab {
    pub const ALL: [Self; 5] = [
        Self::Themes,
        Self::Desktop,
        Self::ScreenSaver,
        Self::Appearance,
        Self::Settings,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Themes => "Themes",
            Self::Desktop => "Desktop",
            Self::ScreenSaver => "Screen Saver",
            Self::Appearance => "Appearance",
            Self::Settings => "Settings",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            Self::Themes => 0,
            Self::Desktop => 1,
            Self::ScreenSaver => 2,
            Self::Appearance => 3,
            Self::Settings => 4,
        }
    }
}

/// Built-in wallpapers selectable in `DisplaySettingsDialog`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WallpaperPreset {
    Bliss,
    WindowsXp,
    HarmonyWin7,
    HeroWin10,
    BloomWin11,
    LinesAndColorsWin81,
    Azul,
    Autumn,
    TealClassic,
    Win2000Blue,
    None,
}

impl WallpaperPreset {
    pub const ALL: [Self; 11] = [
        Self::Bliss,
        Self::WindowsXp,
        Self::HarmonyWin7,
        Self::HeroWin10,
        Self::BloomWin11,
        Self::LinesAndColorsWin81,
        Self::Azul,
        Self::Autumn,
        Self::TealClassic,
        Self::Win2000Blue,
        Self::None,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Bliss => "Bliss",
            Self::WindowsXp => "Windows XP",
            Self::HarmonyWin7 => "Harmony (Win7)",
            Self::HeroWin10 => "Hero (Win10)",
            Self::BloomWin11 => "Bloom (Win11)",
            Self::LinesAndColorsWin81 => "Lines and Colors (Win8.1)",
            Self::Azul => "Azul",
            Self::Autumn => "Autumn",
            Self::TealClassic => "Teal (Classic)",
            Self::Win2000Blue => "Win2000 Blue",
            Self::None => "(None)",
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Bliss => "bliss",
            Self::WindowsXp => "windows-xp",
            Self::HarmonyWin7 => "harmony-win7",
            Self::HeroWin10 => "hero-win10",
            Self::BloomWin11 => "bloom-win11",
            Self::LinesAndColorsWin81 => "lines-and-colors-win81",
            Self::Azul => "azul",
            Self::Autumn => "autumn",
            Self::TealClassic => "teal-classic",
            Self::Win2000Blue => "win2000-blue",
            Self::None => "none",
        }
    }
}

/// Wallpaper placement mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WallpaperPosition {
    Stretch,
    Tile,
    Center,
}

impl WallpaperPosition {
    pub const ALL: [Self; 3] = [Self::Stretch, Self::Tile, Self::Center];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Stretch => "Stretch",
            Self::Tile => "Tile",
            Self::Center => "Center",
        }
    }
}

/// Appearance tab color scheme.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ColorScheme {
    DefaultBlue,
    OliveGreen,
    Silver,
    WindowsClassic,
}

impl ColorScheme {
    pub const ALL: [Self; 4] = [
        Self::DefaultBlue,
        Self::OliveGreen,
        Self::Silver,
        Self::WindowsClassic,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::DefaultBlue => "Default (blue)",
            Self::OliveGreen => "Olive Green",
            Self::Silver => "Silver",
            Self::WindowsClassic => "Windows Classic",
        }
    }
}

/// Screen saver preset for the Screen Saver tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScreenSaverPreset {
    None,
    WindowsXp,
    Starfield,
    Mystify,
    Ribbons,
}

impl ScreenSaverPreset {
    pub const ALL: [Self; 5] = [
        Self::None,
        Self::WindowsXp,
        Self::Starfield,
        Self::Mystify,
        Self::Ribbons,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::None => "(None)",
            Self::WindowsXp => "Windows XP",
            Self::Starfield => "Starfield",
            Self::Mystify => "Mystify",
            Self::Ribbons => "Ribbons",
        }
    }
}

/// Screen resolution entry for the Settings tab slider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DisplayResolution {
    pub width: u32,
    pub height: u32,
}

impl DisplayResolution {
    pub const SUPPORTED: [Self; 7] = [
        Self { width: 800, height: 600 },
        Self { width: 1024, height: 768 },
        Self { width: 1280, height: 720 },
        Self { width: 1280, height: 800 },
        Self { width: 1366, height: 768 },
        Self { width: 1440, height: 900 },
        Self { width: 1920, height: 1080 },
    ];
}

/// Color quality setting on the Settings tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ColorQuality {
    Medium16Bit,
    Highest32Bit,
}

impl ColorQuality {
    pub const ALL: [Self; 2] = [Self::Medium16Bit, Self::Highest32Bit];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Medium16Bit => "Medium (16 bit)",
            Self::Highest32Bit => "Highest (32 bit)",
        }
    }
}

/// Payload emitted when OK or Apply is clicked in `DisplaySettingsDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayApplyAction {
    pub wallpaper: WallpaperPreset,
    pub position: WallpaperPosition,
    pub background_color: [u8; 4],
    pub color_scheme: ColorScheme,
    pub resolution: DisplayResolution,
    pub color_quality: ColorQuality,
    pub close_dialog: bool,
}

/// Event emitted by interactive `DisplaySettingsDialog` input methods.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DisplayDialogEvent {
    None,
    Redraw,
    Apply(DisplayApplyAction),
    Cancel,
}

const SWATCH_COLORS: [[u8; 4]; 8] = [
    [0x00, 0x80, 0x80, 0xFF], // Teal Classic
    [0x3A, 0x6E, 0xA5, 0xFF], // Win2000 Blue
    [0x00, 0x4E, 0x98, 0xFF], // XP Deep Blue
    [0x00, 0x00, 0x00, 0xFF], // Black
    [0x2B, 0x5B, 0x3E, 0xFF], // Forest
    [0x4A, 0x5D, 0x6E, 0xFF], // Slate
    [0x5B, 0x23, 0x33, 0xFF], // Burgundy
    [0x20, 0x20, 0x20, 0xFF], // Charcoal
];

#[derive(Debug, Clone, Default)]
struct DisplayLayout {
    pane: DialogRect,
    tabs: [DialogRect; 5],
    ok_btn: DialogRect,
    cancel_btn: DialogRect,
    apply_btn: DialogRect,
    // Desktop tab
    monitor_screen: DialogRect,
    wallpaper_list: DialogRect,
    wallpaper_scroll_up: DialogRect,
    wallpaper_scroll_down: DialogRect,
    wallpaper_rows: Vec<(DialogRect, usize)>,
    position_combo: DialogRect,
    position_popup: DialogRect,
    color_swatch_btn: DialogRect,
    color_popup: DialogRect,
    // Screen Saver tab
    ss_combo: DialogRect,
    ss_popup: DialogRect,
    ss_wait_minus: DialogRect,
    ss_wait_plus: DialogRect,
    // Appearance tab
    scheme_combo: DialogRect,
    scheme_popup: DialogRect,
    // Settings tab
    res_slider_track: DialogRect,
    res_slider_hit: DialogRect,
    quality_combo: DialogRect,
    quality_popup: DialogRect,
}

/// Interactive `desk.cpl` Display Properties / Wallpaper Settings dialog.
#[derive(Debug, Clone)]
pub struct DisplaySettingsDialog {
    pub era: DialogEra,
    pub active_tab: DisplayTab,
    pub wallpaper: WallpaperPreset,
    pub wallpaper_scroll: usize,
    pub position: WallpaperPosition,
    pub background_color: [u8; 4],
    pub color_scheme: ColorScheme,
    pub resolution_index: usize,
    pub color_quality: ColorQuality,
    pub screen_saver: ScreenSaverPreset,
    pub screen_saver_wait_mins: u32,
    pub dirty: bool,
    position_dropdown_open: bool,
    color_swatch_open: bool,
    scheme_dropdown_open: bool,
    ss_dropdown_open: bool,
    quality_dropdown_open: bool,
    dragging_slider: bool,
    hover_x: i32,
    hover_y: i32,
    last_size: (usize, usize),
    layout: DisplayLayout,
}

impl DisplaySettingsDialog {
    pub fn new(era: DialogEra) -> Self {
        let (wallpaper, bg, scheme) = match era {
            DialogEra::Classic => (
                WallpaperPreset::TealClassic,
                [0x00, 0x80, 0x80, 0xFF],
                ColorScheme::WindowsClassic,
            ),
            DialogEra::WinXp => (
                WallpaperPreset::Bliss,
                [0x00, 0x4E, 0x98, 0xFF],
                ColorScheme::DefaultBlue,
            ),
            DialogEra::Win7 => (
                WallpaperPreset::HarmonyWin7,
                [0x1B, 0x5B, 0x9A, 0xFF],
                ColorScheme::DefaultBlue,
            ),
            DialogEra::Win10 => (
                WallpaperPreset::HeroWin10,
                [0x00, 0x5A, 0x9E, 0xFF],
                ColorScheme::DefaultBlue,
            ),
            DialogEra::Win11 => (
                WallpaperPreset::BloomWin11,
                [0x1A, 0x4E, 0x8A, 0xFF],
                ColorScheme::DefaultBlue,
            ),
        };
        let mut dlg = Self {
            era,
            active_tab: DisplayTab::Desktop,
            wallpaper,
            wallpaper_scroll: 0,
            position: WallpaperPosition::Stretch,
            background_color: bg,
            color_scheme: scheme,
            resolution_index: 2, // 1280x720
            color_quality: ColorQuality::Highest32Bit,
            screen_saver: ScreenSaverPreset::WindowsXp,
            screen_saver_wait_mins: 10,
            dirty: false,
            position_dropdown_open: false,
            color_swatch_open: false,
            scheme_dropdown_open: false,
            ss_dropdown_open: false,
            quality_dropdown_open: false,
            dragging_slider: false,
            hover_x: -1,
            hover_y: -1,
            last_size: (404, 448),
            layout: DisplayLayout::default(),
        };
        dlg.recompute_layout(404, 448);
        dlg
    }

    pub const fn preferred_size(&self) -> (usize, usize) {
        (404, 448)
    }

    pub fn current_resolution(&self) -> DisplayResolution {
        DisplayResolution::SUPPORTED[self
            .resolution_index
            .min(DisplayResolution::SUPPORTED.len() - 1)]
    }

    pub fn build_apply_action(&self, close_dialog: bool) -> DisplayApplyAction {
        DisplayApplyAction {
            wallpaper: self.wallpaper,
            position: self.position,
            background_color: self.background_color,
            color_scheme: self.color_scheme,
            resolution: self.current_resolution(),
            color_quality: self.color_quality,
            close_dialog,
        }
    }

    fn close_all_popups(&mut self) {
        self.position_dropdown_open = false;
        self.color_swatch_open = false;
        self.scheme_dropdown_open = false;
        self.ss_dropdown_open = false;
        self.quality_dropdown_open = false;
    }

    fn recompute_layout(&mut self, width: usize, height: usize) {
        self.last_size = (width, height);
        let w = width as i32;
        let h = height as i32;
        let pad = 10;
        let tab_h = 22;
        let btn_w = 75;
        let btn_h = 23;
        let btn_y = h - pad - btn_h;

        let pane = DialogRect::new(pad, pad + tab_h, w - pad * 2, (btn_y - pad - tab_h - 8).max(200));

        // Tab widths sized to labels
        let widths = [56, 60, 86, 78, 60];
        let mut tx = pane.x + 2;
        let mut tabs = [DialogRect::default(); 5];
        for i in 0..5 {
            tabs[i] = DialogRect::new(tx, pad, widths[i], tab_h);
            tx += widths[i] + 1;
        }

        let apply_btn = DialogRect::new(w - pad - btn_w, btn_y, btn_w, btn_h);
        let cancel_btn = DialogRect::new(apply_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);
        let ok_btn = DialogRect::new(cancel_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);

        // Monitor preview centered at top of pane
        let mon_w = 180;
        let mon_h = 132;
        let mon_x = pane.x + (pane.w - mon_w) / 2;
        let mon_y = pane.y + 14;
        let monitor_screen = DialogRect::new(mon_x + 14, mon_y + 12, mon_w - 28, mon_h - 32);

        // Desktop tab controls
        let list_y = mon_y + mon_h + 26;
        let list_w = (pane.w - 132).max(160);
        let list_h = (pane.bottom() - list_y - 14).max(110);
        let wallpaper_list = DialogRect::new(pane.x + 14, list_y, list_w, list_h);
        let sb_w = 16;
        let wallpaper_scroll_up = DialogRect::new(wallpaper_list.right() - sb_w - 1, wallpaper_list.y + 1, sb_w, 16);
        let wallpaper_scroll_down = DialogRect::new(
            wallpaper_list.right() - sb_w - 1,
            wallpaper_list.bottom() - 17,
            sb_w,
            16,
        );

        let visible_rows = ((list_h - 4) / 18).max(1) as usize;
        let max_scroll = WallpaperPreset::ALL.len().saturating_sub(visible_rows);
        if self.wallpaper_scroll > max_scroll {
            self.wallpaper_scroll = max_scroll;
        }
        let mut wallpaper_rows = Vec::with_capacity(visible_rows.min(WallpaperPreset::ALL.len()));
        for row_i in 0..visible_rows {
            let item_idx = self.wallpaper_scroll + row_i;
            if item_idx >= WallpaperPreset::ALL.len() {
                break;
            }
            wallpaper_rows.push((
                DialogRect::new(
                    wallpaper_list.x + 2,
                    wallpaper_list.y + 2 + (row_i as i32) * 18,
                    wallpaper_list.w - sb_w - 4,
                    18,
                ),
                item_idx,
            ));
        }

        let right_x = wallpaper_list.right() + 12;
        let right_w = (pane.right() - right_x - 14).max(86);
        let position_combo = DialogRect::new(right_x, list_y + 16, right_w, 22);
        let position_popup = DialogRect::new(
            position_combo.x,
            position_combo.bottom(),
            position_combo.w,
            (WallpaperPosition::ALL.len() as i32) * 18 + 2,
        );
        let color_swatch_btn = DialogRect::new(right_x, list_y + 62, right_w, 24);
        let color_popup = DialogRect::new(right_x - 18, color_swatch_btn.bottom() + 2, 108, 56);

        // Screen Saver tab
        let ss_combo = DialogRect::new(pane.x + 24, mon_y + mon_h + 36, 170, 22);
        let ss_popup = DialogRect::new(
            ss_combo.x,
            ss_combo.bottom(),
            ss_combo.w,
            (ScreenSaverPreset::ALL.len() as i32) * 18 + 2,
        );
        let ss_wait_minus = DialogRect::new(pane.x + 90, ss_combo.bottom() + 18, 22, 20);
        let ss_wait_plus = DialogRect::new(pane.x + 150, ss_combo.bottom() + 18, 22, 20);

        // Appearance tab
        let scheme_combo = DialogRect::new(pane.x + 18, pane.y + 236, pane.w - 36, 22);
        let scheme_popup = DialogRect::new(
            scheme_combo.x,
            scheme_combo.bottom(),
            scheme_combo.w,
            (ColorScheme::ALL.len() as i32) * 18 + 2,
        );

        // Settings tab
        let res_group_y = mon_y + mon_h + 44;
        let res_slider_track = DialogRect::new(pane.x + 56, res_group_y + 28, 128, 4);
        let res_slider_hit = DialogRect::new(res_slider_track.x - 8, res_slider_track.y - 12, res_slider_track.w + 16, 28);
        let quality_combo = DialogRect::new(pane.x + 206, res_group_y + 22, (pane.w - 224).max(120), 22);
        let quality_popup = DialogRect::new(
            quality_combo.x,
            quality_combo.bottom(),
            quality_combo.w,
            (ColorQuality::ALL.len() as i32) * 18 + 2,
        );

        self.layout = DisplayLayout {
            pane,
            tabs,
            ok_btn,
            cancel_btn,
            apply_btn,
            monitor_screen,
            wallpaper_list,
            wallpaper_scroll_up,
            wallpaper_scroll_down,
            wallpaper_rows,
            position_combo,
            position_popup,
            color_swatch_btn,
            color_popup,
            ss_combo,
            ss_popup,
            ss_wait_minus,
            ss_wait_plus,
            scheme_combo,
            scheme_popup,
            res_slider_track,
            res_slider_hit,
            quality_combo,
            quality_popup,
        };
    }

    fn update_slider_from_x(&mut self, x: i32) -> bool {
        let track = self.layout.res_slider_track;
        let count = DisplayResolution::SUPPORTED.len();
        if track.w <= 0 || count <= 1 {
            return false;
        }
        let clamped = (x - track.x).clamp(0, track.w);
        let idx = ((clamped * (count as i32 - 1) + track.w / 2) / track.w) as usize;
        if idx != self.resolution_index {
            self.resolution_index = idx;
            self.dirty = true;
            return true;
        }
        false
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) -> DisplayDialogEvent {
        self.hover_x = x;
        self.hover_y = y;
        if self.dragging_slider && self.active_tab == DisplayTab::Settings {
            if self.update_slider_from_x(x) {
                return DisplayDialogEvent::Redraw;
            }
        }
        DisplayDialogEvent::None
    }

    pub fn on_mouse_up(&mut self, _x: i32, _y: i32) -> DisplayDialogEvent {
        if self.dragging_slider {
            self.dragging_slider = false;
            return DisplayDialogEvent::Redraw;
        }
        DisplayDialogEvent::None
    }

    pub fn on_scroll(&mut self, x: i32, y: i32, delta_lines: i32) -> bool {
        if self.active_tab == DisplayTab::Desktop && self.layout.wallpaper_list.contains(x, y) {
            let visible_rows = ((self.layout.wallpaper_list.h - 4) / 18).max(1) as usize;
            let max_scroll = WallpaperPreset::ALL.len().saturating_sub(visible_rows);
            let next = if delta_lines < 0 {
                self.wallpaper_scroll.saturating_sub(delta_lines.unsigned_abs() as usize)
            } else {
                (self.wallpaper_scroll + delta_lines as usize).min(max_scroll)
            };
            if next != self.wallpaper_scroll {
                self.wallpaper_scroll = next;
                let (w, h) = self.last_size;
                self.recompute_layout(w, h);
                return true;
            }
        }
        false
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> DisplayDialogEvent {
        self.hover_x = x;
        self.hover_y = y;

        // 1. Active popups take click priority
        if self.position_dropdown_open {
            if self.layout.position_popup.contains(x, y) {
                let idx = ((y - self.layout.position_popup.y - 1) / 18) as usize;
                if let Some(&pos) = WallpaperPosition::ALL.get(idx) {
                    if self.position != pos {
                        self.position = pos;
                        self.dirty = true;
                    }
                }
            }
            self.position_dropdown_open = false;
            return DisplayDialogEvent::Redraw;
        }
        if self.color_swatch_open {
            if self.layout.color_popup.contains(x, y) {
                let col = ((x - self.layout.color_popup.x - 4) / 25).clamp(0, 3) as usize;
                let row = ((y - self.layout.color_popup.y - 4) / 24).clamp(0, 1) as usize;
                let idx = row * 4 + col;
                if let Some(&c) = SWATCH_COLORS.get(idx) {
                    self.background_color = c;
                    self.dirty = true;
                }
            }
            self.color_swatch_open = false;
            return DisplayDialogEvent::Redraw;
        }
        if self.scheme_dropdown_open {
            if self.layout.scheme_popup.contains(x, y) {
                let idx = ((y - self.layout.scheme_popup.y - 1) / 18) as usize;
                if let Some(&scheme) = ColorScheme::ALL.get(idx) {
                    if self.color_scheme != scheme {
                        self.color_scheme = scheme;
                        self.dirty = true;
                    }
                }
            }
            self.scheme_dropdown_open = false;
            return DisplayDialogEvent::Redraw;
        }
        if self.ss_dropdown_open {
            if self.layout.ss_popup.contains(x, y) {
                let idx = ((y - self.layout.ss_popup.y - 1) / 18) as usize;
                if let Some(&ss) = ScreenSaverPreset::ALL.get(idx) {
                    self.screen_saver = ss;
                    self.dirty = true;
                }
            }
            self.ss_dropdown_open = false;
            return DisplayDialogEvent::Redraw;
        }
        if self.quality_dropdown_open {
            if self.layout.quality_popup.contains(x, y) {
                let idx = ((y - self.layout.quality_popup.y - 1) / 18) as usize;
                if let Some(&q) = ColorQuality::ALL.get(idx) {
                    if self.color_quality != q {
                        self.color_quality = q;
                        self.dirty = true;
                    }
                }
            }
            self.quality_dropdown_open = false;
            return DisplayDialogEvent::Redraw;
        }

        // 2. Bottom dialog buttons
        if self.layout.ok_btn.contains(x, y) {
            self.dirty = false;
            return DisplayDialogEvent::Apply(self.build_apply_action(true));
        }
        if self.layout.cancel_btn.contains(x, y) {
            return DisplayDialogEvent::Cancel;
        }
        if self.layout.apply_btn.contains(x, y) && self.dirty {
            self.dirty = false;
            return DisplayDialogEvent::Apply(self.build_apply_action(false));
        }

        // 3. Tab strip
        for (idx, tr) in self.layout.tabs.iter().enumerate() {
            if tr.contains(x, y) {
                self.close_all_popups();
                self.active_tab = DisplayTab::ALL[idx];
                return DisplayDialogEvent::Redraw;
            }
        }

        // 4. Per-tab controls
        match self.active_tab {
            DisplayTab::Desktop => {
                if self.layout.wallpaper_scroll_up.contains(x, y) {
                    if self.wallpaper_scroll > 0 {
                        self.wallpaper_scroll -= 1;
                        let (w, h) = self.last_size;
                        self.recompute_layout(w, h);
                        return DisplayDialogEvent::Redraw;
                    }
                }
                if self.layout.wallpaper_scroll_down.contains(x, y) {
                    let visible = ((self.layout.wallpaper_list.h - 4) / 18).max(1) as usize;
                    let max_scroll = WallpaperPreset::ALL.len().saturating_sub(visible);
                    if self.wallpaper_scroll < max_scroll {
                        self.wallpaper_scroll += 1;
                        let (w, h) = self.last_size;
                        self.recompute_layout(w, h);
                        return DisplayDialogEvent::Redraw;
                    }
                }
                for &(row_rect, item_idx) in &self.layout.wallpaper_rows {
                    if row_rect.contains(x, y) {
                        let preset = WallpaperPreset::ALL[item_idx];
                        if self.wallpaper != preset {
                            self.wallpaper = preset;
                            self.dirty = true;
                            return DisplayDialogEvent::Redraw;
                        }
                        return DisplayDialogEvent::None;
                    }
                }
                if self.layout.position_combo.contains(x, y) {
                    self.position_dropdown_open = true;
                    return DisplayDialogEvent::Redraw;
                }
                if self.layout.color_swatch_btn.contains(x, y) {
                    self.color_swatch_open = true;
                    return DisplayDialogEvent::Redraw;
                }
            }
            DisplayTab::ScreenSaver => {
                if self.layout.ss_combo.contains(x, y) {
                    self.ss_dropdown_open = true;
                    return DisplayDialogEvent::Redraw;
                }
                if self.layout.ss_wait_minus.contains(x, y) && self.screen_saver_wait_mins > 1 {
                    self.screen_saver_wait_mins -= 1;
                    self.dirty = true;
                    return DisplayDialogEvent::Redraw;
                }
                if self.layout.ss_wait_plus.contains(x, y) && self.screen_saver_wait_mins < 99 {
                    self.screen_saver_wait_mins += 1;
                    self.dirty = true;
                    return DisplayDialogEvent::Redraw;
                }
            }
            DisplayTab::Appearance => {
                if self.layout.scheme_combo.contains(x, y) {
                    self.scheme_dropdown_open = true;
                    return DisplayDialogEvent::Redraw;
                }
            }
            DisplayTab::Settings => {
                if self.layout.res_slider_hit.contains(x, y) {
                    self.dragging_slider = true;
                    self.update_slider_from_x(x);
                    return DisplayDialogEvent::Redraw;
                }
                if self.layout.quality_combo.contains(x, y) {
                    self.quality_dropdown_open = true;
                    return DisplayDialogEvent::Redraw;
                }
            }
            DisplayTab::Themes => {}
        }

        DisplayDialogEvent::None
    }

    /// Renders the complete `DisplaySettingsDialog` into an RGBA32 buffer.
    pub fn render(
        &mut self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        mut text_fn: Option<DialogTextFn<'_>>,
    ) {
        self.recompute_layout(width, height);
        let pal = DialogPalette::for_era(self.era);
        let full = DialogRect::new(0, 0, width as i32, height as i32);
        fill_rect(rgba, width, height, full, pal.dialog_bg);

        let tab_labels: [&str; 5] = [
            DisplayTab::Themes.label(),
            DisplayTab::Desktop.label(),
            DisplayTab::ScreenSaver.label(),
            DisplayTab::Appearance.label(),
            DisplayTab::Settings.label(),
        ];
        draw_era_tabs(
            rgba,
            width,
            height,
            self.layout.pane,
            &self.layout.tabs,
            &tab_labels,
            self.active_tab.index(),
            self.hover_x,
            self.hover_y,
            self.era,
            &pal,
            &mut text_fn,
        );

        match self.active_tab {
            DisplayTab::Themes => self.render_themes_tab(rgba, width, height, &pal, &mut text_fn),
            DisplayTab::Desktop => self.render_desktop_tab(rgba, width, height, &pal, &mut text_fn),
            DisplayTab::ScreenSaver => {
                self.render_screensaver_tab(rgba, width, height, &pal, &mut text_fn)
            }
            DisplayTab::Appearance => {
                self.render_appearance_tab(rgba, width, height, &pal, &mut text_fn)
            }
            DisplayTab::Settings => {
                self.render_settings_tab(rgba, width, height, &pal, &mut text_fn)
            }
        }

        // Bottom OK / Cancel / Apply
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.ok_btn,
            "OK",
            self.era,
            &pal,
            self.layout.ok_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            true,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.cancel_btn,
            "Cancel",
            self.era,
            &pal,
            self.layout.cancel_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.apply_btn,
            "Apply",
            self.era,
            &pal,
            self.layout.apply_btn.contains(self.hover_x, self.hover_y),
            false,
            self.dirty,
            false,
            &mut text_fn,
        );
    }

    fn render_monitor_bezel(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        screen: DialogRect,
        pal: &DialogPalette,
    ) {
        let bezel = DialogRect::new(screen.x - 14, screen.y - 12, screen.w + 28, screen.h + 24);
        let (b_top, b_bot) = match self.era {
            DialogEra::Classic | DialogEra::WinXp => {
                ([0xDF, 0xDC, 0xD2, 0xFF], [0xB7, 0xB3, 0xA6, 0xFF])
            }
            _ => ([0x38, 0x3C, 0x42, 0xFF], [0x22, 0x25, 0x2A, 0xFF]),
        };
        fill_rounded_rect_vgrad(rgba, w, h, bezel, 6, b_top, b_bot);
        stroke_rounded_rect(rgba, w, h, bezel, 6, [0x6A, 0x6A, 0x6A, 0xFF]);

        // Inner screen recessed border
        stroke_rect(rgba, w, h, DialogRect::new(screen.x - 1, screen.y - 1, screen.w + 2, screen.h + 2), [0x20, 0x20, 0x20, 0xFF]);

        // Green power LED on bottom right of bezel
        fill_rect(
            rgba,
            w,
            h,
            DialogRect::new(bezel.right() - 18, bezel.bottom() - 7, 5, 3),
            [0x33, 0xCC, 0x44, 0xFF],
        );

        // Stand neck and base
        let neck = DialogRect::new(bezel.x + bezel.w / 2 - 18, bezel.bottom(), 36, 10);
        fill_rect_vgrad(rgba, w, h, neck, [0x9C, 0x98, 0x8D, 0xFF], [0xC5, 0xC1, 0xB6, 0xFF]);
        let base = DialogRect::new(bezel.x + bezel.w / 2 - 42, neck.bottom(), 84, 7);
        fill_rounded_rect_vgrad(rgba, w, h, base, 3, [0xD4, 0xD0, 0xC6, 0xFF], [0x9E, 0x9A, 0x90, 0xFF]);
        stroke_rounded_rect(rgba, w, h, base, 3, pal.bevel_shadow);
    }

    fn render_wallpaper_preview(&self, rgba: &mut [u8], w: usize, h: usize, screen: DialogRect) {
        // Fill solid background color first (visible for None or Center mode)
        fill_rect(rgba, w, h, screen, self.background_color);
        if self.wallpaper == WallpaperPreset::None {
            return;
        }
        match self.position {
            WallpaperPosition::Stretch => {
                draw_wallpaper_art(rgba, w, h, screen, self.wallpaper);
            }
            WallpaperPosition::Center => {
                let inner = screen.inset(14);
                draw_wallpaper_art(rgba, w, h, inner, self.wallpaper);
            }
            WallpaperPosition::Tile => {
                let tw = (screen.w / 2).max(1);
                let th = (screen.h / 2).max(1);
                for ty in 0..2 {
                    for tx in 0..2 {
                        let tile = DialogRect::new(screen.x + tx * tw, screen.y + ty * th, tw, th);
                        draw_wallpaper_art(rgba, w, h, tile, self.wallpaper);
                    }
                }
            }
        }
    }

    fn render_themes_tab(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        pal: &DialogPalette,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let p = self.layout.pane;
        draw_text(
            rgba,
            w,
            h,
            p.x + 14,
            p.y + 14,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 14,
            "A theme is a background plus a set of sounds, icons,",
            text_fn,
        );
        draw_text(
            rgba,
            w,
            h,
            p.x + 14,
            p.y + 28,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 14,
            "and other elements to help you personalize your computer.",
            text_fn,
        );
        draw_text(
            rgba,
            w,
            h,
            p.x + 14,
            p.y + 50,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 14,
            "Theme:",
            text_fn,
        );
        let theme_name = match self.era {
            DialogEra::Classic => "Windows Classic",
            DialogEra::WinXp => "Windows XP",
            DialogEra::Win7 => "Windows 7",
            DialogEra::Win10 => "Windows 10",
            DialogEra::Win11 => "Windows 11",
        };
        draw_era_combo(
            rgba,
            w,
            h,
            DialogRect::new(p.x + 14, p.y + 66, p.w - 28, 22),
            theme_name,
            false,
            self.era,
            pal,
            text_fn,
        );
        draw_text(
            rgba,
            w,
            h,
            p.x + 14,
            p.y + 100,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 14,
            "Sample:",
            text_fn,
        );
        let sample = DialogRect::new(p.x + 14, p.y + 116, p.w - 28, p.h - 134);
        self.render_wallpaper_preview(rgba, w, h, sample);
        stroke_rect(rgba, w, h, sample, pal.control_border);
        draw_scheme_sample_windows(rgba, w, h, sample, self.color_scheme, text_fn);
    }

    fn render_desktop_tab(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        pal: &DialogPalette,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let screen = self.layout.monitor_screen;
        self.render_monitor_bezel(rgba, w, h, screen, pal);
        self.render_wallpaper_preview(rgba, w, h, screen);

        let list = self.layout.wallpaper_list;
        draw_text(
            rgba,
            w,
            h,
            list.x,
            list.y - 14,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            list.right(),
            "Background:",
            text_fn,
        );

        // Scrollable wallpaper list
        fill_rect(rgba, w, h, list, pal.control_bg);
        if self.era == DialogEra::Classic {
            draw_3d_sunken(rgba, w, h, list, pal);
        } else {
            stroke_rect(rgba, w, h, list, pal.control_border);
        }

        for &(row_rect, item_idx) in &self.layout.wallpaper_rows {
            let preset = WallpaperPreset::ALL[item_idx];
            let selected = preset == self.wallpaper;
            if selected {
                fill_rect(rgba, w, h, row_rect, pal.selection_bg);
            } else if row_rect.contains(self.hover_x, self.hover_y) {
                fill_rect(rgba, w, h, row_rect, [0xE8, 0xF1, 0xFC, 0xFF]);
            }
            // Tiny 10x8 preview icon next to label
            let ico = DialogRect::new(row_rect.x + 3, row_rect.y + 5, 10, 8);
            if preset == WallpaperPreset::None {
                fill_rect(rgba, w, h, ico, self.background_color);
            } else {
                draw_wallpaper_art(rgba, w, h, ico, preset);
            }
            stroke_rect(rgba, w, h, ico, [0x66, 0x66, 0x66, 0xFF]);
            draw_text(
                rgba,
                w,
                h,
                row_rect.x + 17,
                row_rect.y + 5,
                11.0,
                DialogFontStyle::Regular,
                if selected { pal.selection_fg } else { pal.text_primary },
                row_rect.right() - 2,
                preset.label(),
                text_fn,
            );
        }

        // Scrollbar
        let sb_track = DialogRect::new(
            self.layout.wallpaper_scroll_up.x,
            self.layout.wallpaper_scroll_up.bottom(),
            self.layout.wallpaper_scroll_up.w,
            (self.layout.wallpaper_scroll_down.y - self.layout.wallpaper_scroll_up.bottom()).max(0),
        );
        fill_rect(rgba, w, h, sb_track, [0xF0, 0xEE, 0xE6, 0xFF]);
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.wallpaper_scroll_up,
            "^",
            self.era,
            pal,
            self.layout.wallpaper_scroll_up.contains(self.hover_x, self.hover_y),
            false,
            self.wallpaper_scroll > 0,
            false,
            text_fn,
        );
        let visible_rows = ((list.h - 4) / 18).max(1) as usize;
        let max_scroll = WallpaperPreset::ALL.len().saturating_sub(visible_rows);
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.wallpaper_scroll_down,
            "v",
            self.era,
            pal,
            self.layout.wallpaper_scroll_down.contains(self.hover_x, self.hover_y),
            false,
            self.wallpaper_scroll < max_scroll,
            false,
            text_fn,
        );
        if sb_track.h > 14 && WallpaperPreset::ALL.len() > visible_rows {
            let thumb_h = ((sb_track.h * visible_rows as i32) / WallpaperPreset::ALL.len() as i32).max(16);
            let thumb_range = (sb_track.h - thumb_h).max(1);
            let thumb_y = sb_track.y + (thumb_range * self.wallpaper_scroll as i32) / max_scroll.max(1) as i32;
            let thumb = DialogRect::new(sb_track.x + 1, thumb_y, sb_track.w - 2, thumb_h);
            fill_rect_hgrad(rgba, w, h, thumb, [0xD2, 0xDE, 0xF5, 0xFF], [0xB3, 0xC8, 0xEB, 0xFF]);
            stroke_rect(rgba, w, h, thumb, pal.control_border);
        }

        // Right column: Position combo + Color swatch
        draw_text(
            rgba,
            w,
            h,
            self.layout.position_combo.x,
            self.layout.position_combo.y - 14,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            self.layout.position_combo.right(),
            "Position:",
            text_fn,
        );
        draw_era_combo(
            rgba,
            w,
            h,
            self.layout.position_combo,
            self.position.label(),
            self.layout.position_combo.contains(self.hover_x, self.hover_y),
            self.era,
            pal,
            text_fn,
        );

        draw_text(
            rgba,
            w,
            h,
            self.layout.color_swatch_btn.x,
            self.layout.color_swatch_btn.y - 14,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            self.layout.color_swatch_btn.right(),
            "Color:",
            text_fn,
        );
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.color_swatch_btn,
            "",
            self.era,
            pal,
            self.layout.color_swatch_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            text_fn,
        );
        let swatch = DialogRect::new(
            self.layout.color_swatch_btn.x + 5,
            self.layout.color_swatch_btn.y + 4,
            self.layout.color_swatch_btn.w - 24,
            self.layout.color_swatch_btn.h - 8,
        );
        fill_rect(rgba, w, h, swatch, self.background_color);
        stroke_rect(rgba, w, h, swatch, [0x40, 0x40, 0x40, 0xFF]);
        // Small dropdown triangle next to swatch
        let ax = self.layout.color_swatch_btn.right() - 11;
        let ay = self.layout.color_swatch_btn.y + 10;
        for i in 0..4 {
            fill_rect(rgba, w, h, DialogRect::new(ax - (3 - i), ay + i, (3 - i) * 2 + 1, 1), pal.text_primary);
        }

        // Popups on top
        if self.position_dropdown_open {
            let labels: [&str; 3] = [
                WallpaperPosition::Stretch.label(),
                WallpaperPosition::Tile.label(),
                WallpaperPosition::Center.label(),
            ];
            let sel = WallpaperPosition::ALL
                .iter()
                .position(|&p| p == self.position)
                .unwrap_or(0);
            draw_combo_popup(
                rgba,
                w,
                h,
                self.layout.position_combo,
                &labels,
                sel,
                self.hover_x,
                self.hover_y,
                pal,
                text_fn,
            );
        }

        if self.color_swatch_open {
            let cp = self.layout.color_popup;
            fill_rect(rgba, w, h, cp, pal.control_bg);
            stroke_rect(rgba, w, h, cp, pal.control_border);
            for (idx, &c) in SWATCH_COLORS.iter().enumerate() {
                let col = (idx % 4) as i32;
                let row = (idx / 4) as i32;
                let cell = DialogRect::new(cp.x + 4 + col * 25, cp.y + 4 + row * 24, 22, 20);
                fill_rect(rgba, w, h, cell, c);
                stroke_rect(
                    rgba,
                    w,
                    h,
                    cell,
                    if c == self.background_color {
                        [0xFF, 0xFF, 0x00, 0xFF]
                    } else {
                        [0x40, 0x40, 0x40, 0xFF]
                    },
                );
            }
        }
    }

    fn render_screensaver_tab(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        pal: &DialogPalette,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let screen = self.layout.monitor_screen;
        self.render_monitor_bezel(rgba, w, h, screen, pal);
        // Dark screen saver preview
        fill_rect(rgba, w, h, screen, [0x06, 0x0A, 0x18, 0xFF]);
        match self.screen_saver {
            ScreenSaverPreset::None => {
                self.render_wallpaper_preview(rgba, w, h, screen);
            }
            ScreenSaverPreset::WindowsXp => {
                draw_xp_flag_mini(rgba, w, h, screen.x + screen.w / 2 - 14, screen.y + screen.h / 2 - 12, 12);
            }
            ScreenSaverPreset::Starfield => {
                let stars = [
                    (18, 15), (42, 24), (78, 12), (112, 30), (136, 18),
                    (25, 58), (64, 46), (95, 64), (128, 72), (48, 80),
                    (86, 35), (14, 78), (118, 52),
                ];
                for &(sx, sy) in &stars {
                    fill_rect(rgba, w, h, DialogRect::new(screen.x + sx, screen.y + sy, 2, 2), [0xFF, 0xFF, 0xFF, 0xFF]);
                }
            }
            ScreenSaverPreset::Mystify => {
                draw_line(rgba, w, h, screen.x + 12, screen.y + 16, screen.right() - 18, screen.y + 30, [0x44, 0xDD, 0xFF, 0xFF]);
                draw_line(rgba, w, h, screen.right() - 18, screen.y + 30, screen.right() - 28, screen.bottom() - 14, [0x44, 0xDD, 0xFF, 0xFF]);
                draw_line(rgba, w, h, screen.right() - 28, screen.bottom() - 14, screen.x + 20, screen.bottom() - 24, [0xEE, 0x55, 0xCC, 0xFF]);
                draw_line(rgba, w, h, screen.x + 20, screen.bottom() - 24, screen.x + 12, screen.y + 16, [0xEE, 0x55, 0xCC, 0xFF]);
            }
            ScreenSaverPreset::Ribbons => {
                for i in 0..5 {
                    let y = screen.y + 20 + i * 12;
                    draw_line(rgba, w, h, screen.x + 10, y, screen.right() - 10, y + 18, [0x33, 0x99 + (i as u8) * 20, 0xFF, 0xFF]);
                }
            }
        }

        let p = self.layout.pane;
        let grp = DialogRect::new(p.x + 14, screen.bottom() + 26, p.w - 28, 120);
        draw_era_groupbox(rgba, w, h, grp, "Screen saver", pal.tab_pane_bottom, self.era, pal, text_fn);
        draw_era_combo(
            rgba,
            w,
            h,
            self.layout.ss_combo,
            self.screen_saver.label(),
            self.layout.ss_combo.contains(self.hover_x, self.hover_y),
            self.era,
            pal,
            text_fn,
        );

        draw_text(
            rgba,
            w,
            h,
            self.layout.ss_combo.x,
            self.layout.ss_wait_minus.y + 6,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            self.layout.ss_wait_minus.x - 4,
            "Wait:",
            text_fn,
        );
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.ss_wait_minus,
            "-",
            self.era,
            pal,
            self.layout.ss_wait_minus.contains(self.hover_x, self.hover_y),
            false,
            self.screen_saver_wait_mins > 1,
            false,
            text_fn,
        );
        let val_box = DialogRect::new(self.layout.ss_wait_minus.right() + 4, self.layout.ss_wait_minus.y, 30, 20);
        fill_rect(rgba, w, h, val_box, pal.control_bg);
        stroke_rect(rgba, w, h, val_box, pal.control_border);
        let mins_s = self.screen_saver_wait_mins.to_string();
        draw_text(
            rgba,
            w,
            h,
            val_box.x + 8,
            val_box.y + 6,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            val_box.right() - 2,
            &mins_s,
            text_fn,
        );
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.ss_wait_plus,
            "+",
            self.era,
            pal,
            self.layout.ss_wait_plus.contains(self.hover_x, self.hover_y),
            false,
            self.screen_saver_wait_mins < 99,
            false,
            text_fn,
        );
        draw_text(
            rgba,
            w,
            h,
            self.layout.ss_wait_plus.right() + 8,
            self.layout.ss_wait_plus.y + 6,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            grp.right() - 8,
            "minutes",
            text_fn,
        );

        if self.ss_dropdown_open {
            let labels: [&str; 5] = [
                ScreenSaverPreset::None.label(),
                ScreenSaverPreset::WindowsXp.label(),
                ScreenSaverPreset::Starfield.label(),
                ScreenSaverPreset::Mystify.label(),
                ScreenSaverPreset::Ribbons.label(),
            ];
            let sel = ScreenSaverPreset::ALL
                .iter()
                .position(|&s| s == self.screen_saver)
                .unwrap_or(0);
            draw_combo_popup(
                rgba,
                w,
                h,
                self.layout.ss_combo,
                &labels,
                sel,
                self.hover_x,
                self.hover_y,
                pal,
                text_fn,
            );
        }
    }

    fn render_appearance_tab(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        pal: &DialogPalette,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let p = self.layout.pane;
        let preview = DialogRect::new(p.x + 14, p.y + 14, p.w - 28, 152);
        fill_rect(rgba, w, h, preview, [0x3A, 0x6E, 0xA5, 0xFF]);
        stroke_rect(rgba, w, h, preview, pal.control_border);
        draw_scheme_sample_windows(rgba, w, h, preview, self.color_scheme, text_fn);

        draw_text(
            rgba,
            w,
            h,
            p.x + 18,
            p.y + 178,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 18,
            "Windows and buttons:",
            text_fn,
        );
        let style_label = if self.color_scheme == ColorScheme::WindowsClassic {
            "Windows Classic style"
        } else {
            "Windows XP style"
        };
        draw_era_combo(
            rgba,
            w,
            h,
            DialogRect::new(p.x + 18, p.y + 194, p.w - 36, 22),
            style_label,
            false,
            self.era,
            pal,
            text_fn,
        );

        draw_text(
            rgba,
            w,
            h,
            self.layout.scheme_combo.x,
            self.layout.scheme_combo.y - 14,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            self.layout.scheme_combo.right(),
            "Color scheme:",
            text_fn,
        );
        draw_era_combo(
            rgba,
            w,
            h,
            self.layout.scheme_combo,
            self.color_scheme.label(),
            self.layout.scheme_combo.contains(self.hover_x, self.hover_y),
            self.era,
            pal,
            text_fn,
        );

        draw_text(
            rgba,
            w,
            h,
            p.x + 18,
            self.layout.scheme_combo.bottom() + 14,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 18,
            "Font size:",
            text_fn,
        );
        draw_era_combo(
            rgba,
            w,
            h,
            DialogRect::new(p.x + 18, self.layout.scheme_combo.bottom() + 30, p.w - 36, 22),
            "Normal",
            false,
            self.era,
            pal,
            text_fn,
        );

        if self.scheme_dropdown_open {
            let labels: [&str; 4] = [
                ColorScheme::DefaultBlue.label(),
                ColorScheme::OliveGreen.label(),
                ColorScheme::Silver.label(),
                ColorScheme::WindowsClassic.label(),
            ];
            let sel = ColorScheme::ALL
                .iter()
                .position(|&s| s == self.color_scheme)
                .unwrap_or(0);
            draw_combo_popup(
                rgba,
                w,
                h,
                self.layout.scheme_combo,
                &labels,
                sel,
                self.hover_x,
                self.hover_y,
                pal,
                text_fn,
            );
        }
    }

    fn render_settings_tab(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        pal: &DialogPalette,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let screen = self.layout.monitor_screen;
        self.render_monitor_bezel(rgba, w, h, screen, pal);
        fill_rect_vgrad(
            rgba,
            w,
            h,
            screen,
            [0x3B, 0x77, 0xBC, 0xFF],
            [0x24, 0x54, 0x90, 0xFF],
        );
        draw_text(
            rgba,
            w,
            h,
            screen.x + screen.w / 2 - 5,
            screen.y + screen.h / 2 - 8,
            20.0,
            DialogFontStyle::Bold,
            [0xFF, 0xFF, 0xFF, 0xFF],
            screen.right() - 4,
            "1",
            text_fn,
        );

        let p = self.layout.pane;
        let info_y = screen.bottom() + 26;
        draw_text(
            rgba,
            w,
            h,
            p.x + 14,
            info_y,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.right() - 14,
            "Display: Default Monitor on vibeOS Virtual Adapter",
            text_fn,
        );

        // Screen resolution groupbox
        let res_grp = DialogRect::new(p.x + 14, info_y + 20, 180, 92);
        draw_era_groupbox(
            rgba,
            w,
            h,
            res_grp,
            "Screen resolution",
            pal.tab_pane_bottom,
            self.era,
            pal,
            text_fn,
        );
        draw_text(
            rgba,
            w,
            h,
            res_grp.x + 8,
            self.layout.res_slider_track.y - 3,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            self.layout.res_slider_track.x - 2,
            "Less",
            text_fn,
        );
        draw_text(
            rgba,
            w,
            h,
            self.layout.res_slider_track.right() + 6,
            self.layout.res_slider_track.y - 3,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            res_grp.right() - 4,
            "More",
            text_fn,
        );

        // Slider track + tick marks + thumb
        let track = self.layout.res_slider_track;
        fill_rect(rgba, w, h, track, [0xE4, 0xE2, 0xDC, 0xFF]);
        stroke_rect(rgba, w, h, track, pal.bevel_dark);
        let count = DisplayResolution::SUPPORTED.len();
        for i in 0..count {
            let tx = track.x + (track.w * i as i32) / (count as i32 - 1);
            fill_rect(rgba, w, h, DialogRect::new(tx, track.bottom() + 4, 1, 4), pal.bevel_dark);
        }
        let thumb_x = track.x + (track.w * self.resolution_index as i32) / (count as i32 - 1);
        let thumb = DialogRect::new(thumb_x - 5, track.y - 6, 11, 16);
        fill_rect_vgrad(
            rgba,
            w,
            h,
            thumb,
            if self.dragging_slider {
                pal.btn_hover_top
            } else {
                pal.btn_top
            },
            pal.btn_bottom,
        );
        stroke_rect(rgba, w, h, thumb, pal.btn_border);
        if self.era == DialogEra::WinXp {
            fill_rect(rgba, w, h, DialogRect::new(thumb.x + 2, thumb.y + 2, thumb.w - 4, 2), pal.check_color);
        }

        let res = self.current_resolution();
        let res_label = format!("{} by {} pixels", res.width, res.height);
        let rlw = estimate_text_width(&res_label, 11.0);
        draw_text(
            rgba,
            w,
            h,
            res_grp.x + ((res_grp.w - rlw) / 2).max(6),
            res_grp.bottom() - 22,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            res_grp.right() - 4,
            &res_label,
            text_fn,
        );

        // Color quality groupbox
        let col_grp = DialogRect::new(res_grp.right() + 10, info_y + 20, p.right() - res_grp.right() - 24, 92);
        draw_era_groupbox(
            rgba,
            w,
            h,
            col_grp,
            "Color quality",
            pal.tab_pane_bottom,
            self.era,
            pal,
            text_fn,
        );
        draw_era_combo(
            rgba,
            w,
            h,
            self.layout.quality_combo,
            self.color_quality.label(),
            self.layout.quality_combo.contains(self.hover_x, self.hover_y),
            self.era,
            pal,
            text_fn,
        );

        // Classic rainbow spectrum bar below Color quality combo
        let bar = DialogRect::new(
            self.layout.quality_combo.x,
            self.layout.quality_combo.bottom() + 12,
            self.layout.quality_combo.w,
            16,
        );
        let stops: [[u8; 4]; 6] = [
            [0xE0, 0x20, 0x20, 0xFF],
            [0xE8, 0xD8, 0x20, 0xFF],
            [0x20, 0xC8, 0x40, 0xFF],
            [0x20, 0xC8, 0xD8, 0xFF],
            [0x28, 0x48, 0xE0, 0xFF],
            [0xD0, 0x28, 0xC8, 0xFF],
        ];
        for dx in 0..bar.w {
            let pos = (dx * 5) as f32 / (bar.w.max(1) as f32);
            let seg = (pos.floor() as usize).min(4);
            let frac = ((pos - seg as f32) * 255.0) as i32;
            let c = lerp_color(stops[seg], stops[seg + 1], frac, 255);
            fill_rect(rgba, w, h, DialogRect::new(bar.x + dx, bar.y, 1, bar.h), c);
        }
        stroke_rect(rgba, w, h, bar, pal.control_border);

        if self.quality_dropdown_open {
            let labels: [&str; 2] = [
                ColorQuality::Medium16Bit.label(),
                ColorQuality::Highest32Bit.label(),
            ];
            let sel = if self.color_quality == ColorQuality::Medium16Bit {
                0
            } else {
                1
            };
            draw_combo_popup(
                rgba,
                w,
                h,
                self.layout.quality_combo,
                &labels,
                sel,
                self.hover_x,
                self.hover_y,
                pal,
                text_fn,
            );
        }
    }
}

fn cached_wallpaper_thumbnail(preset: WallpaperPreset) -> Option<Arc<RgbaSprite>> {
    static THUMB_CACHE: OnceLock<Mutex<HashMap<WallpaperPreset, Option<Arc<RgbaSprite>>>>> =
        OnceLock::new();
    let cache = THUMB_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.get(&preset) {
            return entry.clone();
        }
    }
    let filenames: &[&str] = match preset {
        WallpaperPreset::Bliss => &["winxp-bliss-256.jpg", "winxp-bliss.jpg", "winxp-bliss.png"],
        WallpaperPreset::HarmonyWin7 => &["win7-img0-256.jpg", "win7-img0.jpg", "win7-img0.png"],
        WallpaperPreset::LinesAndColorsWin81 => &["win81-img0-256.jpg", "win81-img0.jpg", "win81-img0.png"],
        WallpaperPreset::HeroWin10 => &["win10-img0-256.jpg", "win10-img0.jpg", "win10-img0.png"],
        WallpaperPreset::BloomWin11 => &["win11-img0-256.jpg", "win11-img0.jpg", "win11-img0.png"],
        _ => &[],
    };
    let loaded = if filenames.is_empty() {
        None
    } else {
        find_public_dir().and_then(|pub_dir| {
            let root = pub_dir.join("icons").join("windows-real");
            for subdir in ["thumbnails", "wallpapers"] {
                let dir = root.join(subdir);
                for &name in filenames {
                    let p = dir.join(name);
                    if p.is_file() {
                        if let Some(sp) = RgbaSprite::load_file(&p) {
                            let scaled = sp.resize_cover(192, 144);
                            return Some(Arc::new(scaled));
                        }
                    }
                }
            }
            None
        })
    };
    if let Ok(mut guard) = cache.lock() {
        guard.insert(preset, loaded.clone());
    }
    loaded
}

fn blit_wallpaper_sprite(rgba: &mut [u8], w: usize, h: usize, r: DialogRect, sp: &RgbaSprite) {
    if r.w <= 0 || r.h <= 0 || sp.width == 0 || sp.height == 0 {
        return;
    }
    let fitted = sp.resize_cover(r.w as u32, r.h as u32);
    for dy in 0..r.h {
        let py = r.y + dy;
        if py < 0 || py >= h as i32 {
            continue;
        }
        let src_row = (dy as usize) * (fitted.width as usize);
        let dst_row = (py as usize) * w;
        for dx in 0..r.w {
            let px = r.x + dx;
            if px < 0 || px >= w as i32 {
                continue;
            }
            let so = (src_row + dx as usize) * 4;
            let doff = (dst_row + px as usize) * 4;
            if so + 3 < fitted.pixels.len() && doff + 3 < rgba.len() {
                rgba[doff] = fitted.pixels[so];
                rgba[doff + 1] = fitted.pixels[so + 1];
                rgba[doff + 2] = fitted.pixels[so + 2];
                rgba[doff + 3] = 255;
            }
        }
    }
}

/// Wallpaper preview renderer for `DisplaySettingsDialog`: prefers real downscaled Windows
/// wallpapers from `public/icons/windows-real/{thumbnails,wallpapers}/`, falling back to
/// procedural previews only for solid colors or presets without an image on disk.
fn draw_wallpaper_art(rgba: &mut [u8], w: usize, h: usize, r: DialogRect, preset: WallpaperPreset) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    if let Some(thumb) = cached_wallpaper_thumbnail(preset) {
        blit_wallpaper_sprite(rgba, w, h, r, &thumb);
        return;
    }
    match preset {
        WallpaperPreset::Bliss => {
            // Sky gradient + rolling green hills + clouds
            let horizon = r.y + (r.h * 55) / 100;
            fill_rect_vgrad(
                rgba,
                w,
                h,
                DialogRect::new(r.x, r.y, r.w, horizon - r.y),
                [0x24, 0x6A, 0xC8, 0xFF],
                [0x86, 0xBA, 0xEE, 0xFF],
            );
            // Soft clouds
            fill_circle(rgba, w, h, r.x + r.w / 4, r.y + r.h / 5, (r.h / 9).max(2), [0xF4, 0xF8, 0xFF, 0xCC]);
            fill_circle(rgba, w, h, r.x + r.w / 4 + r.w / 10, r.y + r.h / 5 + 2, (r.h / 11).max(2), [0xFF, 0xFF, 0xFF, 0xCC]);
            fill_circle(rgba, w, h, r.x + (r.w * 7) / 10, r.y + r.h / 4, (r.h / 10).max(2), [0xF0, 0xF6, 0xFF, 0xBB]);
            // Rolling green hill curve
            for dx in 0..r.w {
                let norm = (dx as f32 / r.w.max(1) as f32) * 3.14159;
                let hill_y = horizon - ((norm.sin() * (r.h as f32 * 0.14)) as i32);
                let col_h = r.bottom() - hill_y;
                if col_h > 0 {
                    fill_rect_vgrad(
                        rgba,
                        w,
                        h,
                        DialogRect::new(r.x + dx, hill_y, 1, col_h),
                        [0x6A, 0xB8, 0x32, 0xFF],
                        [0x2E, 0x7A, 0x1A, 0xFF],
                    );
                }
            }
        }
        WallpaperPreset::WindowsXp => {
            fill_rect_vgrad(rgba, w, h, r, [0x0A, 0x24, 0x6A, 0xFF], [0x1C, 0x5B, 0xBA, 0xFF]);
            draw_xp_flag_mini(rgba, w, h, r.x + r.w / 2 - 8, r.y + r.h / 2 - 7, (r.h / 7).max(4));
        }
        WallpaperPreset::HarmonyWin7 => {
            fill_rect_vgrad(rgba, w, h, r, [0x0F, 0x58, 0xA8, 0xFF], [0x1E, 0x9C, 0xD7, 0xFF]);
            fill_circle(rgba, w, h, r.x + r.w / 2, r.y + r.h / 2, (r.h / 3).max(3), [0x88, 0xE2, 0xFF, 0x80]);
            draw_xp_flag_mini(rgba, w, h, r.x + r.w / 2 - 7, r.y + r.h / 2 - 6, (r.h / 8).max(3));
        }
        WallpaperPreset::HeroWin10 => {
            fill_rect_vgrad(rgba, w, h, r, [0x03, 0x10, 0x24, 0xFF], [0x0B, 0x35, 0x66, 0xFF]);
            // Iconic diagonal light beams on the right
            let cx = r.x + (r.w * 58) / 100;
            let cy = r.y + r.h / 2;
            for i in 0..4 {
                let bx = cx + i * (r.w / 14).max(2);
                fill_rect(
                    rgba,
                    w,
                    h,
                    DialogRect::new(bx, cy - r.h / 4, (r.w / 18).max(2), r.h / 2),
                    [0x3B, 0xB4, 0xFF, 0x99],
                );
            }
        }
        WallpaperPreset::BloomWin11 => {
            fill_rect_vgrad(rgba, w, h, r, [0xE6, 0xF0, 0xFC, 0xFF], [0xC6, 0xDC, 0xF7, 0xFF]);
            fill_circle(rgba, w, h, r.x + r.w / 2, r.y + (r.h * 52) / 100, (r.h / 3).max(3), [0x1A, 0x6E, 0xDF, 0xDD]);
            fill_circle(rgba, w, h, r.x + r.w / 2 + r.w / 10, r.y + (r.h * 46) / 100, (r.h / 4).max(2), [0x4F, 0xB4, 0xFF, 0xDD]);
            fill_circle(rgba, w, h, r.x + r.w / 2 - r.w / 12, r.y + (r.h * 58) / 100, (r.h / 5).max(2), [0x0C, 0x42, 0x9A, 0xCC]);
        }
        WallpaperPreset::LinesAndColorsWin81 => {
            fill_rect_vgrad(rgba, w, h, r, [0xF6, 0xB4, 0x1A, 0xFF], [0xC8, 0x3E, 0x7A, 0xFF]);
        }
        WallpaperPreset::Azul => {
            fill_rect_vgrad(rgba, w, h, r, [0x00, 0x4D, 0xA8, 0xFF], [0x38, 0xA8, 0xE8, 0xFF]);
            let water_y = r.y + (r.h * 64) / 100;
            fill_rect_vgrad(
                rgba,
                w,
                h,
                DialogRect::new(r.x, water_y, r.w, r.bottom() - water_y),
                [0x12, 0x7A, 0xB8, 0xFF],
                [0x0A, 0x46, 0x78, 0xFF],
            );
            fill_circle(rgba, w, h, r.x + (r.w * 2) / 3, water_y, (r.h / 7).max(2), [0x38, 0x8A, 0x3A, 0xFF]);
        }
        WallpaperPreset::Autumn => {
            fill_rect_vgrad(rgba, w, h, r, [0xD6, 0x7A, 0x22, 0xFF], [0x88, 0x38, 0x12, 0xFF]);
            let road_y = r.y + (r.h * 62) / 100;
            fill_rect_vgrad(
                rgba,
                w,
                h,
                DialogRect::new(r.x, road_y, r.w, r.bottom() - road_y),
                [0xB8, 0x84, 0x44, 0xFF],
                [0x6A, 0x44, 0x22, 0xFF],
            );
        }
        WallpaperPreset::TealClassic => {
            fill_rect(rgba, w, h, r, [0x00, 0x80, 0x80, 0xFF]);
        }
        WallpaperPreset::Win2000Blue => {
            fill_rect(rgba, w, h, r, [0x3A, 0x6E, 0xA5, 0xFF]);
        }
        WallpaperPreset::None => {}
    }
}

fn draw_scheme_sample_windows(
    rgba: &mut [u8],
    w: usize,
    h: usize,
    area: DialogRect,
    scheme: ColorScheme,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    let (act_top, act_bot, inact_top, inact_bot, win_bg, close_bg) = match scheme {
        ColorScheme::DefaultBlue => (
            [0x00, 0x54, 0xE3, 0xFF],
            [0x3D, 0x95, 0xFF, 0xFF],
            [0x7A, 0x96, 0xDF, 0xFF],
            [0x9D, 0xB9, 0xEB, 0xFF],
            [0xEC, 0xE9, 0xD8, 0xFF],
            [0xE2, 0x52, 0x34, 0xFF],
        ),
        ColorScheme::OliveGreen => (
            [0x97, 0xAA, 0x6A, 0xFF],
            [0xC0, 0xCE, 0x9A, 0xFF],
            [0xC7, 0xCE, 0xB4, 0xFF],
            [0xDA, 0xDF, 0xC8, 0xFF],
            [0xF0, 0xEE, 0xDF, 0xFF],
            [0xD8, 0x6A, 0x45, 0xFF],
        ),
        ColorScheme::Silver => (
            [0xAE, 0xB0, 0xC2, 0xFF],
            [0xDC, 0xDE, 0xEA, 0xFF],
            [0xCE, 0xD0, 0xDB, 0xFF],
            [0xE6, 0xE7, 0xEE, 0xFF],
            [0xEE, 0xEE, 0xF2, 0xFF],
            [0xD4, 0x5A, 0x42, 0xFF],
        ),
        ColorScheme::WindowsClassic => (
            [0x0A, 0x24, 0x6A, 0xFF],
            [0xA6, 0xCA, 0xF0, 0xFF],
            [0x80, 0x80, 0x80, 0xFF],
            [0xC0, 0xC0, 0xC0, 0xFF],
            [0xD4, 0xD0, 0xC8, 0xFF],
            [0xD4, 0xD0, 0xC8, 0xFF],
        ),
    };

    // Inactive window behind
    let inact = DialogRect::new(area.x + 12, area.y + 10, area.w - 64, 72);
    fill_rect(rgba, w, h, inact, win_bg);
    stroke_rect(rgba, w, h, inact, inact_top);
    let inact_tb = DialogRect::new(inact.x + 1, inact.y + 1, inact.w - 2, 18);
    if scheme == ColorScheme::WindowsClassic {
        fill_rect_hgrad(rgba, w, h, inact_tb, inact_top, inact_bot);
    } else {
        fill_rect_vgrad(rgba, w, h, inact_tb, inact_top, inact_bot);
    }
    draw_text(
        rgba,
        w,
        h,
        inact_tb.x + 6,
        inact_tb.y + 5,
        11.0,
        DialogFontStyle::Bold,
        [0xE8, 0xEE, 0xF8, 0xFF],
        inact_tb.right() - 20,
        "Inactive Window",
        text_fn,
    );

    // Active window in front
    let act = DialogRect::new(area.x + 28, area.y + 34, area.w - 60, 88);
    fill_rect(rgba, w, h, act, win_bg);
    stroke_rect(rgba, w, h, act, act_top);
    let act_tb = DialogRect::new(act.x + 1, act.y + 1, act.w - 2, 18);
    if scheme == ColorScheme::WindowsClassic {
        fill_rect_hgrad(rgba, w, h, act_tb, act_top, act_bot);
    } else {
        fill_rect_vgrad(rgba, w, h, act_tb, act_top, act_bot);
    }
    let tb_fg = if scheme == ColorScheme::Silver {
        [0x1A, 0x1A, 0x22, 0xFF]
    } else {
        [0xFF, 0xFF, 0xFF, 0xFF]
    };
    draw_text(
        rgba,
        w,
        h,
        act_tb.x + 6,
        act_tb.y + 5,
        11.0,
        DialogFontStyle::Bold,
        tb_fg,
        act_tb.right() - 22,
        "Active Window",
        text_fn,
    );
    let close_r = DialogRect::new(act_tb.right() - 16, act_tb.y + 2, 14, 14);
    fill_rect(rgba, w, h, close_r, close_bg);
    stroke_rect(rgba, w, h, close_r, [0xFF, 0xFF, 0xFF, 0xCC]);

    // Client area
    let client = DialogRect::new(act.x + 4, act_tb.bottom() + 4, act.w - 8, act.h - 28);
    fill_rect(rgba, w, h, client, [0xFF, 0xFF, 0xFF, 0xFF]);
    stroke_rect(rgba, w, h, client, [0x99, 0x99, 0x99, 0xFF]);
    draw_text(
        rgba,
        w,
        h,
        client.x + 6,
        client.y + 6,
        11.0,
        DialogFontStyle::Regular,
        [0x00, 0x00, 0x00, 0xFF],
        client.right() - 6,
        "Window Text",
        text_fn,
    );

    // Small Message Box overlapping bottom right
    let msg = DialogRect::new(area.right() - 122, area.bottom() - 56, 110, 48);
    fill_rect(rgba, w, h, msg, win_bg);
    stroke_rect(rgba, w, h, msg, act_top);
    let msg_tb = DialogRect::new(msg.x + 1, msg.y + 1, msg.w - 2, 15);
    fill_rect_vgrad(rgba, w, h, msg_tb, act_top, act_bot);
    draw_text(
        rgba,
        w,
        h,
        msg_tb.x + 4,
        msg_tb.y + 4,
        10.0,
        DialogFontStyle::Bold,
        tb_fg,
        msg_tb.right() - 4,
        "Message Box",
        text_fn,
    );
    let ok_mini = DialogRect::new(msg.x + 34, msg.bottom() - 20, 42, 15);
    fill_rect(rgba, w, h, ok_mini, win_bg);
    stroke_rect(rgba, w, h, ok_mini, [0x50, 0x50, 0x50, 0xFF]);
    draw_text(
        rgba,
        w,
        h,
        ok_mini.x + 14,
        ok_mini.y + 4,
        10.0,
        DialogFontStyle::Regular,
        [0x00, 0x00, 0x00, 0xFF],
        ok_mini.right() - 2,
        "OK",
        text_fn,
    );
}

fn draw_xp_flag_mini(rgba: &mut [u8], w: usize, h: usize, x: i32, y: i32, pane: i32) {
    let gap = 2;
    let p = pane.max(3);
    fill_rect(rgba, w, h, DialogRect::new(x, y + 1, p, p), [0xF2, 0x50, 0x22, 0xFF]);
    fill_rect(rgba, w, h, DialogRect::new(x + p + gap, y, p, p), [0x7F, 0xBA, 0x00, 0xFF]);
    fill_rect(rgba, w, h, DialogRect::new(x, y + p + gap + 1, p, p), [0x00, 0xA4, 0xEF, 0xFF]);
    fill_rect(rgba, w, h, DialogRect::new(x + p + gap, y + p + gap, p, p), [0xFF, 0xB9, 0x00, 0xFF]);
}

// ============================================================================
// 2. FolderOptionsDialog (Tools -> Folder Options / Folder and search options)
// ============================================================================

/// Tabs in `FolderOptionsDialog`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FolderOptionsTab {
    General,
    View,
    Search,
}

impl FolderOptionsTab {
    pub const ALL: [Self; 3] = [Self::General, Self::View, Self::Search];

    pub const fn label(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::View => "View",
            Self::Search => "Search",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            Self::General => 0,
            Self::View => 1,
            Self::Search => 2,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FolderTasksMode {
    ShowCommonTasks,
    UseClassicFolders,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BrowseFoldersMode {
    SameWindow,
    OwnWindow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClickItemsMode {
    SingleClick,
    DoubleClick,
}

/// Complete Folder Options settings state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderOptionsSettings {
    pub tasks_mode: FolderTasksMode,
    pub browse_mode: BrowseFoldersMode,
    pub click_mode: ClickItemsMode,
    pub show_hidden_files: bool,
    pub hide_extensions: bool,
    pub always_show_menus: bool,
    pub display_full_path_in_title: bool,
    pub show_drive_letters: bool,
    pub show_popup_descriptions: bool,
    pub search_include_system_dirs: bool,
    pub search_filenames_and_contents: bool,
}

impl Default for FolderOptionsSettings {
    fn default() -> Self {
        Self {
            tasks_mode: FolderTasksMode::ShowCommonTasks,
            browse_mode: BrowseFoldersMode::SameWindow,
            click_mode: ClickItemsMode::DoubleClick,
            show_hidden_files: false,
            hide_extensions: true,
            always_show_menus: false,
            display_full_path_in_title: false,
            show_drive_letters: true,
            show_popup_descriptions: true,
            search_include_system_dirs: false,
            search_filenames_and_contents: false,
        }
    }
}

/// Event emitted by `FolderOptionsDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderOptionsEvent {
    None,
    Redraw,
    Apply {
        settings: FolderOptionsSettings,
        close_dialog: bool,
    },
    Cancel,
}

#[derive(Debug, Clone, Default)]
struct FolderOptionsLayout {
    pane: DialogRect,
    tabs: [DialogRect; 3],
    ok_btn: DialogRect,
    cancel_btn: DialogRect,
    apply_btn: DialogRect,
    // General tab
    radio_common_tasks: DialogRect,
    radio_classic_folders: DialogRect,
    radio_same_window: DialogRect,
    radio_own_window: DialogRect,
    radio_single_click: DialogRect,
    radio_double_click: DialogRect,
    restore_defaults_btn: DialogRect,
    // View tab
    view_checks: [DialogRect; 6],
    // Search tab
    search_checks: [DialogRect; 2],
}

/// Interactive `Folder Options` dialog.
#[derive(Debug, Clone)]
pub struct FolderOptionsDialog {
    pub era: DialogEra,
    pub active_tab: FolderOptionsTab,
    pub settings: FolderOptionsSettings,
    pub dirty: bool,
    hover_x: i32,
    hover_y: i32,
    layout: FolderOptionsLayout,
}

impl FolderOptionsDialog {
    pub fn new(era: DialogEra) -> Self {
        let mut dlg = Self {
            era,
            active_tab: FolderOptionsTab::General,
            settings: FolderOptionsSettings::default(),
            dirty: false,
            hover_x: -1,
            hover_y: -1,
            layout: FolderOptionsLayout::default(),
        };
        dlg.recompute_layout(392, 438);
        dlg
    }

    pub const fn preferred_size(&self) -> (usize, usize) {
        (392, 438)
    }

    fn recompute_layout(&mut self, width: usize, height: usize) {
        let w = width as i32;
        let h = height as i32;
        let pad = 10;
        let tab_h = 22;
        let btn_w = 75;
        let btn_h = 23;
        let btn_y = h - pad - btn_h;
        let pane = DialogRect::new(pad, pad + tab_h, w - pad * 2, (btn_y - pad - tab_h - 8).max(200));

        let widths = [64, 52, 62];
        let mut tx = pane.x + 2;
        let mut tabs = [DialogRect::default(); 3];
        for i in 0..3 {
            tabs[i] = DialogRect::new(tx, pad, widths[i], tab_h);
            tx += widths[i] + 1;
        }

        let apply_btn = DialogRect::new(w - pad - btn_w, btn_y, btn_w, btn_h);
        let cancel_btn = DialogRect::new(apply_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);
        let ok_btn = DialogRect::new(cancel_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);

        let rx = pane.x + 56;
        let rw = (pane.w - 76).max(180);
        let radio_common_tasks = DialogRect::new(rx, pane.y + 30, rw, 18);
        let radio_classic_folders = DialogRect::new(rx, pane.y + 52, rw, 18);

        let radio_same_window = DialogRect::new(rx, pane.y + 114, rw, 18);
        let radio_own_window = DialogRect::new(rx, pane.y + 136, rw, 18);

        let radio_single_click = DialogRect::new(rx, pane.y + 198, rw, 18);
        let radio_double_click = DialogRect::new(rx, pane.y + 220, rw, 18);

        let restore_defaults_btn = DialogRect::new(pane.right() - 124, pane.bottom() - 34, 110, 23);

        let mut view_checks = [DialogRect::default(); 6];
        let vx = pane.x + 24;
        let vw = (pane.w - 48).max(200);
        for (i, slot) in view_checks.iter_mut().enumerate() {
            *slot = DialogRect::new(vx, pane.y + 116 + (i as i32) * 24, vw, 18);
        }

        let search_checks = [
            DialogRect::new(pane.x + 24, pane.y + 40, vw, 18),
            DialogRect::new(pane.x + 24, pane.y + 66, vw, 18),
        ];

        self.layout = FolderOptionsLayout {
            pane,
            tabs,
            ok_btn,
            cancel_btn,
            apply_btn,
            radio_common_tasks,
            radio_classic_folders,
            radio_same_window,
            radio_own_window,
            radio_single_click,
            radio_double_click,
            restore_defaults_btn,
            view_checks,
            search_checks,
        };
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        self.hover_x = x;
        self.hover_y = y;
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> FolderOptionsEvent {
        self.hover_x = x;
        self.hover_y = y;

        if self.layout.ok_btn.contains(x, y) {
            self.dirty = false;
            return FolderOptionsEvent::Apply {
                settings: self.settings.clone(),
                close_dialog: true,
            };
        }
        if self.layout.cancel_btn.contains(x, y) {
            return FolderOptionsEvent::Cancel;
        }
        if self.layout.apply_btn.contains(x, y) && self.dirty {
            self.dirty = false;
            return FolderOptionsEvent::Apply {
                settings: self.settings.clone(),
                close_dialog: false,
            };
        }

        for (idx, tr) in self.layout.tabs.iter().enumerate() {
            if tr.contains(x, y) {
                self.active_tab = FolderOptionsTab::ALL[idx];
                return FolderOptionsEvent::Redraw;
            }
        }

        if self.layout.restore_defaults_btn.contains(x, y) {
            self.settings = FolderOptionsSettings::default();
            self.dirty = true;
            return FolderOptionsEvent::Redraw;
        }

        match self.active_tab {
            FolderOptionsTab::General => {
                if self.layout.radio_common_tasks.contains(x, y) {
                    self.settings.tasks_mode = FolderTasksMode::ShowCommonTasks;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
                if self.layout.radio_classic_folders.contains(x, y) {
                    self.settings.tasks_mode = FolderTasksMode::UseClassicFolders;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
                if self.layout.radio_same_window.contains(x, y) {
                    self.settings.browse_mode = BrowseFoldersMode::SameWindow;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
                if self.layout.radio_own_window.contains(x, y) {
                    self.settings.browse_mode = BrowseFoldersMode::OwnWindow;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
                if self.layout.radio_single_click.contains(x, y) {
                    self.settings.click_mode = ClickItemsMode::SingleClick;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
                if self.layout.radio_double_click.contains(x, y) {
                    self.settings.click_mode = ClickItemsMode::DoubleClick;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
            }
            FolderOptionsTab::View => {
                let flags: [&mut bool; 6] = [
                    &mut self.settings.show_hidden_files,
                    &mut self.settings.hide_extensions,
                    &mut self.settings.always_show_menus,
                    &mut self.settings.display_full_path_in_title,
                    &mut self.settings.show_drive_letters,
                    &mut self.settings.show_popup_descriptions,
                ];
                for (rect, flag) in self.layout.view_checks.iter().zip(flags.into_iter()) {
                    if rect.contains(x, y) {
                        *flag = !*flag;
                        self.dirty = true;
                        return FolderOptionsEvent::Redraw;
                    }
                }
            }
            FolderOptionsTab::Search => {
                if self.layout.search_checks[0].contains(x, y) {
                    self.settings.search_include_system_dirs = !self.settings.search_include_system_dirs;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
                if self.layout.search_checks[1].contains(x, y) {
                    self.settings.search_filenames_and_contents = !self.settings.search_filenames_and_contents;
                    self.dirty = true;
                    return FolderOptionsEvent::Redraw;
                }
            }
        }

        FolderOptionsEvent::None
    }

    pub fn render(
        &mut self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        mut text_fn: Option<DialogTextFn<'_>>,
    ) {
        self.recompute_layout(width, height);
        let pal = DialogPalette::for_era(self.era);
        fill_rect(rgba, width, height, DialogRect::new(0, 0, width as i32, height as i32), pal.dialog_bg);

        let labels: [&str; 3] = [
            FolderOptionsTab::General.label(),
            FolderOptionsTab::View.label(),
            FolderOptionsTab::Search.label(),
        ];
        draw_era_tabs(
            rgba,
            width,
            height,
            self.layout.pane,
            &self.layout.tabs,
            &labels,
            self.active_tab.index(),
            self.hover_x,
            self.hover_y,
            self.era,
            &pal,
            &mut text_fn,
        );

        let p = self.layout.pane;
        match self.active_tab {
            FolderOptionsTab::General => {
                let g1 = DialogRect::new(p.x + 12, p.y + 12, p.w - 24, 72);
                draw_era_groupbox(rgba, width, height, g1, "Tasks", pal.tab_pane_top, self.era, &pal, &mut text_fn);
                draw_mini_folder_glyph(rgba, width, height, g1.x + 12, g1.y + 24);
                draw_era_radio(
                    rgba,
                    width,
                    height,
                    self.layout.radio_common_tasks,
                    self.settings.tasks_mode == FolderTasksMode::ShowCommonTasks,
                    self.layout.radio_common_tasks.contains(self.hover_x, self.hover_y),
                    "Show common tasks in folders",
                    &pal,
                    &mut text_fn,
                );
                draw_era_radio(
                    rgba,
                    width,
                    height,
                    self.layout.radio_classic_folders,
                    self.settings.tasks_mode == FolderTasksMode::UseClassicFolders,
                    self.layout.radio_classic_folders.contains(self.hover_x, self.hover_y),
                    "Use Windows classic folders",
                    &pal,
                    &mut text_fn,
                );

                let g2 = DialogRect::new(p.x + 12, p.y + 96, p.w - 24, 72);
                draw_era_groupbox(rgba, width, height, g2, "Browse folders", pal.tab_pane_top, self.era, &pal, &mut text_fn);
                draw_mini_folder_glyph(rgba, width, height, g2.x + 12, g2.y + 24);
                draw_era_radio(
                    rgba,
                    width,
                    height,
                    self.layout.radio_same_window,
                    self.settings.browse_mode == BrowseFoldersMode::SameWindow,
                    self.layout.radio_same_window.contains(self.hover_x, self.hover_y),
                    "Open each folder in the same window",
                    &pal,
                    &mut text_fn,
                );
                draw_era_radio(
                    rgba,
                    width,
                    height,
                    self.layout.radio_own_window,
                    self.settings.browse_mode == BrowseFoldersMode::OwnWindow,
                    self.layout.radio_own_window.contains(self.hover_x, self.hover_y),
                    "Open each folder in its own window",
                    &pal,
                    &mut text_fn,
                );

                let g3 = DialogRect::new(p.x + 12, p.y + 180, p.w - 24, 78);
                draw_era_groupbox(rgba, width, height, g3, "Click items as follows", pal.tab_pane_top, self.era, &pal, &mut text_fn);
                draw_mini_folder_glyph(rgba, width, height, g3.x + 12, g3.y + 24);
                draw_era_radio(
                    rgba,
                    width,
                    height,
                    self.layout.radio_single_click,
                    self.settings.click_mode == ClickItemsMode::SingleClick,
                    self.layout.radio_single_click.contains(self.hover_x, self.hover_y),
                    "Single-click to open an item",
                    &pal,
                    &mut text_fn,
                );
                draw_era_radio(
                    rgba,
                    width,
                    height,
                    self.layout.radio_double_click,
                    self.settings.click_mode == ClickItemsMode::DoubleClick,
                    self.layout.radio_double_click.contains(self.hover_x, self.hover_y),
                    "Double-click to open an item (single-click to select)",
                    &pal,
                    &mut text_fn,
                );
            }
            FolderOptionsTab::View => {
                let fv = DialogRect::new(p.x + 12, p.y + 12, p.w - 24, 72);
                draw_era_groupbox(rgba, width, height, fv, "Folder views", pal.tab_pane_top, self.era, &pal, &mut text_fn);
                draw_text(
                    rgba,
                    width,
                    height,
                    fv.x + 12,
                    fv.y + 22,
                    11.0,
                    DialogFontStyle::Regular,
                    pal.text_primary,
                    fv.right() - 12,
                    "You can apply the view (such as Details or Icons)",
                    &mut text_fn,
                );
                draw_text(
                    rgba,
                    width,
                    height,
                    fv.x + 12,
                    fv.y + 36,
                    11.0,
                    DialogFontStyle::Regular,
                    pal.text_primary,
                    fv.right() - 12,
                    "that you are using for this folder to all folders.",
                    &mut text_fn,
                );

                draw_text(
                    rgba,
                    width,
                    height,
                    p.x + 14,
                    p.y + 92,
                    11.0,
                    DialogFontStyle::Regular,
                    pal.text_primary,
                    p.right() - 14,
                    "Advanced settings:",
                    &mut text_fn,
                );
                let adv_box = DialogRect::new(p.x + 14, p.y + 108, p.w - 28, (p.bottom() - p.y - 150).max(150));
                fill_rect(rgba, width, height, adv_box, pal.control_bg);
                if self.era == DialogEra::Classic {
                    draw_3d_sunken(rgba, width, height, adv_box, &pal);
                } else {
                    stroke_rect(rgba, width, height, adv_box, pal.control_border);
                }

                let view_items: [(&str, bool); 6] = [
                    ("Show hidden files, folders, and drives", self.settings.show_hidden_files),
                    ("Hide extensions for known file types", self.settings.hide_extensions),
                    ("Always show menus", self.settings.always_show_menus),
                    ("Display the full path in the title bar", self.settings.display_full_path_in_title),
                    ("Show drive letters", self.settings.show_drive_letters),
                    ("Show pop-up description for folder and desktop items", self.settings.show_popup_descriptions),
                ];
                for (rect, &(label, checked)) in self.layout.view_checks.iter().zip(view_items.iter()) {
                    draw_era_checkbox(
                        rgba,
                        width,
                        height,
                        *rect,
                        checked,
                        rect.contains(self.hover_x, self.hover_y),
                        label,
                        self.era,
                        &pal,
                        &mut text_fn,
                    );
                }
            }
            FolderOptionsTab::Search => {
                let sg = DialogRect::new(p.x + 12, p.y + 14, p.w - 24, 96);
                draw_era_groupbox(rgba, width, height, sg, "What to search", pal.tab_pane_top, self.era, &pal, &mut text_fn);
                draw_era_checkbox(
                    rgba,
                    width,
                    height,
                    self.layout.search_checks[0],
                    self.settings.search_include_system_dirs,
                    self.layout.search_checks[0].contains(self.hover_x, self.hover_y),
                    "Include system directories",
                    self.era,
                    &pal,
                    &mut text_fn,
                );
                draw_era_checkbox(
                    rgba,
                    width,
                    height,
                    self.layout.search_checks[1],
                    self.settings.search_filenames_and_contents,
                    self.layout.search_checks[1].contains(self.hover_x, self.hover_y),
                    "Always search file names and contents",
                    self.era,
                    &pal,
                    &mut text_fn,
                );
            }
        }

        draw_era_button(
            rgba,
            width,
            height,
            self.layout.restore_defaults_btn,
            "Restore Defaults",
            self.era,
            &pal,
            self.layout.restore_defaults_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            &mut text_fn,
        );

        draw_era_button(
            rgba,
            width,
            height,
            self.layout.ok_btn,
            "OK",
            self.era,
            &pal,
            self.layout.ok_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            true,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.cancel_btn,
            "Cancel",
            self.era,
            &pal,
            self.layout.cancel_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.apply_btn,
            "Apply",
            self.era,
            &pal,
            self.layout.apply_btn.contains(self.hover_x, self.hover_y),
            false,
            self.dirty,
            false,
            &mut text_fn,
        );
    }
}

fn draw_mini_folder_glyph(rgba: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    fill_rect(rgba, w, h, DialogRect::new(x, y + 2, 10, 4), [0xE4, 0xB8, 0x3E, 0xFF]);
    fill_rect_vgrad(
        rgba,
        w,
        h,
        DialogRect::new(x, y + 5, 24, 17),
        [0xFF, 0xDE, 0x6A, 0xFF],
        [0xE2, 0xA8, 0x26, 0xFF],
    );
    stroke_rect(rgba, w, h, DialogRect::new(x, y + 5, 24, 17), [0xA8, 0x76, 0x16, 0xFF]);
}

// ============================================================================
// 3. TaskbarPropertiesDialog (Taskbar and Start Menu Properties)
// ============================================================================

/// Settings edited in `TaskbarPropertiesDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarSettings {
    pub lock_taskbar: bool,
    pub auto_hide: bool,
    pub keep_on_top: bool,
    pub group_similar: bool,
    pub show_quick_launch: bool,
    pub show_clock: bool,
}

impl Default for TaskbarSettings {
    fn default() -> Self {
        Self {
            lock_taskbar: true,
            auto_hide: false,
            keep_on_top: true,
            group_similar: true,
            show_quick_launch: false,
            show_clock: true,
        }
    }
}

/// Event emitted by `TaskbarPropertiesDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskbarPropertiesEvent {
    None,
    Redraw,
    Apply {
        settings: TaskbarSettings,
        close_dialog: bool,
    },
    Cancel,
}

#[derive(Debug, Clone, Default)]
struct TaskbarLayout {
    pane: DialogRect,
    tabs: [DialogRect; 2],
    checks: [DialogRect; 6],
    ok_btn: DialogRect,
    cancel_btn: DialogRect,
    apply_btn: DialogRect,
}

/// Interactive `Taskbar and Start Menu Properties` dialog.
#[derive(Debug, Clone)]
pub struct TaskbarPropertiesDialog {
    pub era: DialogEra,
    pub settings: TaskbarSettings,
    pub dirty: bool,
    hover_x: i32,
    hover_y: i32,
    layout: TaskbarLayout,
}

impl TaskbarPropertiesDialog {
    pub fn new(era: DialogEra) -> Self {
        let mut dlg = Self {
            era,
            settings: TaskbarSettings::default(),
            dirty: false,
            hover_x: -1,
            hover_y: -1,
            layout: TaskbarLayout::default(),
        };
        dlg.recompute_layout(392, 426);
        dlg
    }

    pub const fn preferred_size(&self) -> (usize, usize) {
        (392, 426)
    }

    fn recompute_layout(&mut self, width: usize, height: usize) {
        let w = width as i32;
        let h = height as i32;
        let pad = 10;
        let tab_h = 22;
        let btn_w = 75;
        let btn_h = 23;
        let btn_y = h - pad - btn_h;
        let pane = DialogRect::new(pad, pad + tab_h, w - pad * 2, (btn_y - pad - tab_h - 8).max(200));

        let tabs = [
            DialogRect::new(pane.x + 2, pad, 64, tab_h),
            DialogRect::new(pane.x + 67, pad, 82, tab_h),
        ];

        let apply_btn = DialogRect::new(w - pad - btn_w, btn_y, btn_w, btn_h);
        let cancel_btn = DialogRect::new(apply_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);
        let ok_btn = DialogRect::new(cancel_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);

        let cx = pane.x + 24;
        let cw = (pane.w - 48).max(200);
        let checks = [
            DialogRect::new(cx, pane.y + 114, cw, 18),
            DialogRect::new(cx, pane.y + 140, cw, 18),
            DialogRect::new(cx, pane.y + 166, cw, 18),
            DialogRect::new(cx, pane.y + 192, cw, 18),
            DialogRect::new(cx, pane.y + 218, cw, 18),
            DialogRect::new(cx, pane.y + 286, cw, 18),
        ];

        self.layout = TaskbarLayout {
            pane,
            tabs,
            checks,
            ok_btn,
            cancel_btn,
            apply_btn,
        };
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        self.hover_x = x;
        self.hover_y = y;
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> TaskbarPropertiesEvent {
        self.hover_x = x;
        self.hover_y = y;

        if self.layout.ok_btn.contains(x, y) {
            self.dirty = false;
            return TaskbarPropertiesEvent::Apply {
                settings: self.settings.clone(),
                close_dialog: true,
            };
        }
        if self.layout.cancel_btn.contains(x, y) {
            return TaskbarPropertiesEvent::Cancel;
        }
        if self.layout.apply_btn.contains(x, y) && self.dirty {
            self.dirty = false;
            return TaskbarPropertiesEvent::Apply {
                settings: self.settings.clone(),
                close_dialog: false,
            };
        }

        let flags: [&mut bool; 6] = [
            &mut self.settings.lock_taskbar,
            &mut self.settings.auto_hide,
            &mut self.settings.keep_on_top,
            &mut self.settings.group_similar,
            &mut self.settings.show_quick_launch,
            &mut self.settings.show_clock,
        ];
        for (rect, flag) in self.layout.checks.iter().zip(flags.into_iter()) {
            if rect.contains(x, y) {
                *flag = !*flag;
                self.dirty = true;
                return TaskbarPropertiesEvent::Redraw;
            }
        }

        TaskbarPropertiesEvent::None
    }

    pub fn render(
        &mut self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        mut text_fn: Option<DialogTextFn<'_>>,
    ) {
        self.recompute_layout(width, height);
        let pal = DialogPalette::for_era(self.era);
        fill_rect(rgba, width, height, DialogRect::new(0, 0, width as i32, height as i32), pal.dialog_bg);

        let tab_labels = ["Taskbar", "Start Menu"];
        draw_era_tabs(
            rgba,
            width,
            height,
            self.layout.pane,
            &self.layout.tabs,
            &tab_labels,
            0,
            self.hover_x,
            self.hover_y,
            self.era,
            &pal,
            &mut text_fn,
        );

        let p = self.layout.pane;

        // Live miniature taskbar preview banner
        let preview = DialogRect::new(p.x + 14, p.y + 14, p.w - 28, 66);
        fill_rect_vgrad(rgba, width, height, preview, [0x4B, 0x89, 0xD2, 0xFF], [0x82, 0xB8, 0xEE, 0xFF]);
        stroke_rect(rgba, width, height, preview, pal.control_border);

        let tb_h = if self.settings.auto_hide { 4 } else { 24 };
        let tb = DialogRect::new(preview.x + 1, preview.bottom() - tb_h - 1, preview.w - 2, tb_h);
        match self.era {
            DialogEra::Classic => {
                fill_rect(rgba, width, height, tb, [0xD4, 0xD0, 0xC8, 0xFF]);
                draw_3d_raised(rgba, width, height, tb, &pal);
            }
            DialogEra::WinXp => {
                fill_rect_vgrad(rgba, width, height, tb, [0x24, 0x5E, 0xDC, 0xFF], [0x19, 0x41, 0xA5, 0xFF]);
            }
            _ => {
                fill_rect_vgrad(rgba, width, height, tb, [0x22, 0x28, 0x32, 0xFF], [0x14, 0x18, 0x20, 0xFF]);
            }
        }
        if !self.settings.auto_hide {
            // Start button
            let start_btn = DialogRect::new(tb.x, tb.y, 48, tb.h);
            if self.era == DialogEra::WinXp {
                fill_rect_vgrad(rgba, width, height, start_btn, [0x4A, 0xB5, 0x4A, 0xFF], [0x28, 0x7E, 0x28, 0xFF]);
                draw_text(rgba, width, height, start_btn.x + 10, start_btn.y + 7, 11.0, DialogFontStyle::Bold, [0xFF, 0xFF, 0xFF, 0xFF], start_btn.right(), "start", &mut text_fn);
            } else {
                fill_rect(rgba, width, height, start_btn, pal.btn_top);
                draw_text(rgba, width, height, start_btn.x + 8, start_btn.y + 7, 11.0, DialogFontStyle::Bold, pal.text_primary, start_btn.right(), "Start", &mut text_fn);
            }

            let mut cur_x = start_btn.right() + 4;
            if !self.settings.lock_taskbar {
                // Drag gripper dots
                for dy in (4..tb.h - 4).step_by(4) {
                    fill_rect(rgba, width, height, DialogRect::new(cur_x, tb.y + dy, 2, 2), [0xCC, 0xDD, 0xFF, 0xCC]);
                }
                cur_x += 6;
            }
            if self.settings.show_quick_launch {
                for i in 0..3 {
                    fill_rect(rgba, width, height, DialogRect::new(cur_x + i * 14, tb.y + 6, 10, 12), [0xFF, 0xDE, 0x6A, 0xFF]);
                }
                cur_x += 46;
            }
            // Taskbar window buttons (grouped vs ungrouped)
            if self.settings.group_similar {
                let btn = DialogRect::new(cur_x, tb.y + 3, 96, tb.h - 6);
                fill_rect(rgba, width, height, btn, [0x3D, 0x80, 0xF0, 0xFF]);
                draw_text(rgba, width, height, btn.x + 6, btn.y + 4, 10.0, DialogFontStyle::Regular, [0xFF, 0xFF, 0xFF, 0xFF], btn.right() - 4, "3 Explorer", &mut text_fn);
            } else {
                for i in 0..2 {
                    let btn = DialogRect::new(cur_x + i * 54, tb.y + 3, 50, tb.h - 6);
                    fill_rect(rgba, width, height, btn, [0x3D, 0x80, 0xF0, 0xFF]);
                    draw_text(rgba, width, height, btn.x + 4, btn.y + 4, 10.0, DialogFontStyle::Regular, [0xFF, 0xFF, 0xFF, 0xFF], btn.right() - 2, "Folder", &mut text_fn);
                }
            }
            // Tray clock
            if self.settings.show_clock {
                let tray = DialogRect::new(tb.right() - 56, tb.y, 56, tb.h);
                fill_rect(rgba, width, height, tray, [0x11, 0x8E, 0xE6, 0xFF]);
                draw_text(rgba, width, height, tray.x + 6, tray.y + 7, 10.0, DialogFontStyle::Regular, [0xFF, 0xFF, 0xFF, 0xFF], tray.right() - 2, "12:00 PM", &mut text_fn);
            }
        }

        let g1 = DialogRect::new(p.x + 12, p.y + 92, p.w - 24, 158);
        draw_era_groupbox(rgba, width, height, g1, "Taskbar appearance", pal.tab_pane_top, self.era, &pal, &mut text_fn);

        let labels: [(&str, bool); 6] = [
            ("Lock the taskbar", self.settings.lock_taskbar),
            ("Auto-hide the taskbar", self.settings.auto_hide),
            ("Keep the taskbar on top", self.settings.keep_on_top),
            ("Group similar taskbar buttons", self.settings.group_similar),
            ("Show Quick Launch", self.settings.show_quick_launch),
            ("Show the clock", self.settings.show_clock),
        ];
        for i in 0..5 {
            let r = self.layout.checks[i];
            draw_era_checkbox(
                rgba,
                width,
                height,
                r,
                labels[i].1,
                r.contains(self.hover_x, self.hover_y),
                labels[i].0,
                self.era,
                &pal,
                &mut text_fn,
            );
        }

        let g2 = DialogRect::new(p.x + 12, p.y + 264, p.w - 24, 54);
        draw_era_groupbox(rgba, width, height, g2, "Notification area", pal.tab_pane_bottom, self.era, &pal, &mut text_fn);
        let r5 = self.layout.checks[5];
        draw_era_checkbox(
            rgba,
            width,
            height,
            r5,
            labels[5].1,
            r5.contains(self.hover_x, self.hover_y),
            labels[5].0,
            self.era,
            &pal,
            &mut text_fn,
        );

        draw_era_button(
            rgba,
            width,
            height,
            self.layout.ok_btn,
            "OK",
            self.era,
            &pal,
            self.layout.ok_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            true,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.cancel_btn,
            "Cancel",
            self.era,
            &pal,
            self.layout.cancel_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.apply_btn,
            "Apply",
            self.era,
            &pal,
            self.layout.apply_btn.contains(self.hover_x, self.hover_y),
            false,
            self.dirty,
            false,
            &mut text_fn,
        );
    }
}

// ============================================================================
// 4. FilePropertiesDialog (General tab)
// ============================================================================

/// 32x32 icon category for `FilePropertiesDialog`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FileIconKind {
    Folder,
    TextFile,
    Executable,
    Image,
    Unknown,
}

/// Metadata displayed and edited in `FilePropertiesDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilePropertiesData {
    pub name: String,
    pub file_type: String,
    pub location: String,
    pub size_display: String,
    pub created_display: String,
    pub read_only: bool,
    pub hidden: bool,
    pub icon_kind: FileIconKind,
}

/// Event emitted by `FilePropertiesDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilePropertiesEvent {
    None,
    Redraw,
    Apply {
        name: String,
        read_only: bool,
        hidden: bool,
        close_dialog: bool,
    },
    Cancel,
}

#[derive(Debug, Clone, Default)]
struct FilePropertiesLayout {
    pane: DialogRect,
    tab: DialogRect,
    name_box: DialogRect,
    read_only_cb: DialogRect,
    hidden_cb: DialogRect,
    ok_btn: DialogRect,
    cancel_btn: DialogRect,
    apply_btn: DialogRect,
}

/// Interactive `File Properties` General tab dialog.
#[derive(Debug, Clone)]
pub struct FilePropertiesDialog {
    pub era: DialogEra,
    pub data: FilePropertiesData,
    pub name_focused: bool,
    pub dirty: bool,
    hover_x: i32,
    hover_y: i32,
    layout: FilePropertiesLayout,
}

impl FilePropertiesDialog {
    pub fn new(era: DialogEra, data: FilePropertiesData) -> Self {
        let mut dlg = Self {
            era,
            data,
            name_focused: false,
            dirty: false,
            hover_x: -1,
            hover_y: -1,
            layout: FilePropertiesLayout::default(),
        };
        dlg.recompute_layout(368, 436);
        dlg
    }

    pub const fn preferred_size(&self) -> (usize, usize) {
        (368, 436)
    }

    fn recompute_layout(&mut self, width: usize, height: usize) {
        let w = width as i32;
        let h = height as i32;
        let pad = 10;
        let tab_h = 22;
        let btn_w = 75;
        let btn_h = 23;
        let btn_y = h - pad - btn_h;
        let pane = DialogRect::new(pad, pad + tab_h, w - pad * 2, (btn_y - pad - tab_h - 8).max(200));
        let tab = DialogRect::new(pane.x + 2, pad, 64, tab_h);

        let apply_btn = DialogRect::new(w - pad - btn_w, btn_y, btn_w, btn_h);
        let cancel_btn = DialogRect::new(apply_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);
        let ok_btn = DialogRect::new(cancel_btn.x - 6 - btn_w, btn_y, btn_w, btn_h);

        let name_box = DialogRect::new(pane.x + 68, pane.y + 22, pane.w - 86, 22);
        let attr_y = pane.y + 244;
        let read_only_cb = DialogRect::new(pane.x + 96, attr_y, 92, 18);
        let hidden_cb = DialogRect::new(pane.x + 196, attr_y, 84, 18);

        self.layout = FilePropertiesLayout {
            pane,
            tab,
            name_box,
            read_only_cb,
            hidden_cb,
            ok_btn,
            cancel_btn,
            apply_btn,
        };
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        self.hover_x = x;
        self.hover_y = y;
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> FilePropertiesEvent {
        self.hover_x = x;
        self.hover_y = y;

        if self.layout.ok_btn.contains(x, y) {
            self.dirty = false;
            return FilePropertiesEvent::Apply {
                name: self.data.name.clone(),
                read_only: self.data.read_only,
                hidden: self.data.hidden,
                close_dialog: true,
            };
        }
        if self.layout.cancel_btn.contains(x, y) {
            return FilePropertiesEvent::Cancel;
        }
        if self.layout.apply_btn.contains(x, y) && self.dirty {
            self.dirty = false;
            return FilePropertiesEvent::Apply {
                name: self.data.name.clone(),
                read_only: self.data.read_only,
                hidden: self.data.hidden,
                close_dialog: false,
            };
        }

        if self.layout.name_box.contains(x, y) {
            self.name_focused = true;
            return FilePropertiesEvent::Redraw;
        } else if self.name_focused {
            self.name_focused = false;
        }

        if self.layout.read_only_cb.contains(x, y) {
            self.data.read_only = !self.data.read_only;
            self.dirty = true;
            return FilePropertiesEvent::Redraw;
        }
        if self.layout.hidden_cb.contains(x, y) {
            self.data.hidden = !self.data.hidden;
            self.dirty = true;
            return FilePropertiesEvent::Redraw;
        }

        FilePropertiesEvent::None
    }

    pub fn on_char(&mut self, ch: char) -> bool {
        if !self.name_focused || ch.is_control() {
            return false;
        }
        if self.data.name.len() < 128 {
            self.data.name.push(ch);
            self.dirty = true;
            return true;
        }
        false
    }

    pub fn on_backspace(&mut self) -> bool {
        if !self.name_focused {
            return false;
        }
        if self.data.name.pop().is_some() {
            self.dirty = true;
            return true;
        }
        false
    }

    pub fn render(
        &mut self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        mut text_fn: Option<DialogTextFn<'_>>,
    ) {
        self.recompute_layout(width, height);
        let pal = DialogPalette::for_era(self.era);
        fill_rect(rgba, width, height, DialogRect::new(0, 0, width as i32, height as i32), pal.dialog_bg);

        draw_era_tabs(
            rgba,
            width,
            height,
            self.layout.pane,
            &[self.layout.tab],
            &["General"],
            0,
            self.hover_x,
            self.hover_y,
            self.era,
            &pal,
            &mut text_fn,
        );

        let p = self.layout.pane;
        draw_file_icon_32(rgba, width, height, p.x + 18, p.y + 16, self.data.icon_kind);

        // Editable name box
        fill_rect(rgba, width, height, self.layout.name_box, pal.control_bg);
        if self.era == DialogEra::Classic {
            draw_3d_sunken(rgba, width, height, self.layout.name_box, &pal);
        } else {
            stroke_rect(
                rgba,
                width,
                height,
                self.layout.name_box,
                if self.name_focused {
                    pal.selection_bg
                } else {
                    pal.control_border
                },
            );
        }
        draw_text(
            rgba,
            width,
            height,
            self.layout.name_box.x + 6,
            self.layout.name_box.y + 6,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            self.layout.name_box.right() - 6,
            &self.data.name,
            &mut text_fn,
        );
        if self.name_focused {
            let caret_x = (self.layout.name_box.x + 6 + estimate_text_width(&self.data.name, 11.0))
                .min(self.layout.name_box.right() - 4);
            fill_rect(
                rgba,
                width,
                height,
                DialogRect::new(caret_x, self.layout.name_box.y + 4, 1, self.layout.name_box.h - 8),
                pal.text_primary,
            );
        }

        // Divider 1
        draw_etched_divider(rgba, width, height, p.x + 16, p.y + 62, p.w - 32, &pal);

        // Key-value metadata rows
        let rows: [(&str, &str, i32); 4] = [
            ("Type:", &self.data.file_type, p.y + 78),
            ("Location:", &self.data.location, p.y + 106),
            ("Size:", &self.data.size_display, p.y + 134),
            ("Created:", &self.data.created_display, p.y + 182),
        ];
        for &(k, v, ry) in &rows {
            draw_text(
                rgba,
                width,
                height,
                p.x + 18,
                ry,
                11.0,
                DialogFontStyle::Regular,
                pal.text_primary,
                p.x + 92,
                k,
                &mut text_fn,
            );
            draw_text(
                rgba,
                width,
                height,
                p.x + 96,
                ry,
                11.0,
                DialogFontStyle::Regular,
                pal.text_primary,
                p.right() - 16,
                v,
                &mut text_fn,
            );
        }

        // Divider 2 (between Size and Created)
        draw_etched_divider(rgba, width, height, p.x + 16, p.y + 164, p.w - 32, &pal);
        // Divider 3 (between Created and Attributes)
        draw_etched_divider(rgba, width, height, p.x + 16, p.y + 224, p.w - 32, &pal);

        draw_text(
            rgba,
            width,
            height,
            p.x + 18,
            self.layout.read_only_cb.y + 4,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            p.x + 92,
            "Attributes:",
            &mut text_fn,
        );
        draw_era_checkbox(
            rgba,
            width,
            height,
            self.layout.read_only_cb,
            self.data.read_only,
            self.layout.read_only_cb.contains(self.hover_x, self.hover_y),
            "Read-only",
            self.era,
            &pal,
            &mut text_fn,
        );
        draw_era_checkbox(
            rgba,
            width,
            height,
            self.layout.hidden_cb,
            self.data.hidden,
            self.layout.hidden_cb.contains(self.hover_x, self.hover_y),
            "Hidden",
            self.era,
            &pal,
            &mut text_fn,
        );

        draw_era_button(
            rgba,
            width,
            height,
            self.layout.ok_btn,
            "OK",
            self.era,
            &pal,
            self.layout.ok_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            true,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.cancel_btn,
            "Cancel",
            self.era,
            &pal,
            self.layout.cancel_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            &mut text_fn,
        );
        draw_era_button(
            rgba,
            width,
            height,
            self.layout.apply_btn,
            "Apply",
            self.era,
            &pal,
            self.layout.apply_btn.contains(self.hover_x, self.hover_y),
            false,
            self.dirty,
            false,
            &mut text_fn,
        );
    }
}

fn draw_etched_divider(rgba: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, pal: &DialogPalette) {
    fill_rect(rgba, w, h, DialogRect::new(x, y, len, 1), pal.bevel_dark);
    fill_rect(rgba, w, h, DialogRect::new(x, y + 1, len, 1), pal.bevel_light);
}

fn draw_file_icon_32(rgba: &mut [u8], w: usize, h: usize, x: i32, y: i32, kind: FileIconKind) {
    match kind {
        FileIconKind::Folder => {
            fill_rect(rgba, w, h, DialogRect::new(x + 2, y + 4, 12, 5), [0xE4, 0xB8, 0x3E, 0xFF]);
            fill_rect_vgrad(
                rgba,
                w,
                h,
                DialogRect::new(x + 2, y + 8, 28, 20),
                [0xFF, 0xDE, 0x6A, 0xFF],
                [0xDE, 0xA2, 0x22, 0xFF],
            );
            stroke_rect(rgba, w, h, DialogRect::new(x + 2, y + 8, 28, 20), [0x9E, 0x6E, 0x12, 0xFF]);
        }
        FileIconKind::Executable => {
            fill_rect(rgba, w, h, DialogRect::new(x + 3, y + 4, 26, 24), [0xEE, 0xEE, 0xEE, 0xFF]);
            fill_rect(rgba, w, h, DialogRect::new(x + 4, y + 5, 24, 6), [0x1C, 0x5E, 0xC8, 0xFF]);
            stroke_rect(rgba, w, h, DialogRect::new(x + 3, y + 4, 26, 24), [0x40, 0x40, 0x40, 0xFF]);
            fill_rect(rgba, w, h, DialogRect::new(x + 8, y + 15, 16, 8), [0x88, 0xB4, 0xE6, 0xFF]);
        }
        FileIconKind::Image => {
            fill_rect(rgba, w, h, DialogRect::new(x + 4, y + 3, 24, 26), [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(rgba, w, h, DialogRect::new(x + 4, y + 3, 24, 26), [0x70, 0x70, 0x70, 0xFF]);
            fill_rect_vgrad(rgba, w, h, DialogRect::new(x + 7, y + 7, 18, 12), [0x50, 0xA8, 0xEE, 0xFF], [0xA8, 0xDC, 0xFF, 0xFF]);
            fill_rect(rgba, w, h, DialogRect::new(x + 7, y + 19, 18, 6), [0x58, 0xA8, 0x38, 0xFF]);
        }
        FileIconKind::TextFile | FileIconKind::Unknown => {
            fill_rect(rgba, w, h, DialogRect::new(x + 5, y + 2, 22, 28), [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(rgba, w, h, DialogRect::new(x + 5, y + 2, 22, 28), [0x70, 0x70, 0x70, 0xFF]);
            if kind == FileIconKind::TextFile {
                for row in 0..4 {
                    fill_rect(rgba, w, h, DialogRect::new(x + 9, y + 8 + row * 5, 14, 2), [0x88, 0x99, 0xAA, 0xFF]);
                }
            }
        }
    }
}

// ============================================================================
// 5. TurnOffComputerDialog (XP Luna 3-Button & Classic/Win2000 Shut Down)
// ============================================================================

/// Visual style of `TurnOffComputerDialog`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TurnOffStyle {
    /// Windows XP Luna 3-button glossy dialog (`#003399` header/footer, `#6B8CE4` body).
    XpLuna,
    /// Classic / Windows 2000 `Shut Down Windows` dropdown dialog.
    ClassicShutDown,
}

impl TurnOffStyle {
    pub const fn for_era(era: DialogEra) -> Self {
        match era {
            DialogEra::WinXp => Self::XpLuna,
            _ => Self::ClassicShutDown,
        }
    }
}

/// Action selected in `TurnOffComputerDialog`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TurnOffAction {
    StandBy,
    TurnOff,
    Restart,
    LogOff,
    Cancel,
}

/// Classic dropdown options.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClassicShutDownOption {
    ShutDown,
    Restart,
    LogOffUser,
    StandBy,
}

impl ClassicShutDownOption {
    pub const ALL: [Self; 4] = [
        Self::ShutDown,
        Self::Restart,
        Self::LogOffUser,
        Self::StandBy,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::ShutDown => "Shut down",
            Self::Restart => "Restart",
            Self::LogOffUser => "Log off User",
            Self::StandBy => "Stand by",
        }
    }

    pub const fn description(self) -> &'static str {
        match self {
            Self::ShutDown => "Ends your session and shuts down Windows safely.",
            Self::Restart => "Ends your session, shuts down, and restarts Windows.",
            Self::LogOffUser => "Ends your session and leaves the computer running.",
            Self::StandBy => "Maintains your session in low-power standby mode.",
        }
    }

    pub const fn to_action(self) -> TurnOffAction {
        match self {
            Self::ShutDown => TurnOffAction::TurnOff,
            Self::Restart => TurnOffAction::Restart,
            Self::LogOffUser => TurnOffAction::LogOff,
            Self::StandBy => TurnOffAction::StandBy,
        }
    }
}

/// Event emitted by `TurnOffComputerDialog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TurnOffEvent {
    None,
    Redraw,
    Action(TurnOffAction),
}

#[derive(Debug, Clone, Default)]
struct TurnOffLayout {
    // XP Luna
    standby_btn: DialogRect,
    turnoff_btn: DialogRect,
    restart_btn: DialogRect,
    xp_cancel_btn: DialogRect,
    // Classic
    classic_combo: DialogRect,
    classic_popup: DialogRect,
    classic_ok_btn: DialogRect,
    classic_cancel_btn: DialogRect,
}

/// Interactive `Turn off computer` (XP Luna) / `Shut Down Windows` (Classic/Win2000) dialog.
#[derive(Debug, Clone)]
pub struct TurnOffComputerDialog {
    pub style: TurnOffStyle,
    pub classic_option: ClassicShutDownOption,
    dropdown_open: bool,
    hover_x: i32,
    hover_y: i32,
    layout: TurnOffLayout,
}

impl TurnOffComputerDialog {
    pub fn new(style: TurnOffStyle) -> Self {
        let mut dlg = Self {
            style,
            classic_option: ClassicShutDownOption::ShutDown,
            dropdown_open: false,
            hover_x: -1,
            hover_y: -1,
            layout: TurnOffLayout::default(),
        };
        let (w, h) = dlg.preferred_size();
        dlg.recompute_layout(w, h);
        dlg
    }

    pub const fn preferred_size(&self) -> (usize, usize) {
        match self.style {
            TurnOffStyle::XpLuna => (314, 200),
            TurnOffStyle::ClassicShutDown => (336, 208),
        }
    }

    fn recompute_layout(&mut self, width: usize, height: usize) {
        let w = width as i32;
        let h = height as i32;

        // XP Luna layout
        let header_h = 42;
        let footer_h = 42;
        let body_y = header_h;
        let body_h = (h - header_h - footer_h).max(80);
        let btn_size = 34;
        let btn_y = body_y + (body_h - btn_size - 20) / 2;
        let spacing = 84;
        let cx = w / 2;
        let standby_btn = DialogRect::new(cx - spacing - btn_size / 2, btn_y, btn_size, btn_size);
        let turnoff_btn = DialogRect::new(cx - btn_size / 2, btn_y, btn_size, btn_size);
        let restart_btn = DialogRect::new(cx + spacing - btn_size / 2, btn_y, btn_size, btn_size);
        let xp_cancel_btn = DialogRect::new(w - 86, h - footer_h + 10, 74, 22);

        // Classic layout
        let classic_combo = DialogRect::new(62, 86, w - 78, 22);
        let classic_popup = DialogRect::new(
            classic_combo.x,
            classic_combo.bottom(),
            classic_combo.w,
            (ClassicShutDownOption::ALL.len() as i32) * 18 + 2,
        );
        let classic_cancel_btn = DialogRect::new(w - 88, h - 34, 75, 23);
        let classic_ok_btn = DialogRect::new(classic_cancel_btn.x - 81, h - 34, 75, 23);

        self.layout = TurnOffLayout {
            standby_btn,
            turnoff_btn,
            restart_btn,
            xp_cancel_btn,
            classic_combo,
            classic_popup,
            classic_ok_btn,
            classic_cancel_btn,
        };
    }

    pub fn on_mouse_move(&mut self, x: i32, y: i32) {
        self.hover_x = x;
        self.hover_y = y;
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> TurnOffEvent {
        self.hover_x = x;
        self.hover_y = y;

        match self.style {
            TurnOffStyle::XpLuna => {
                if self.layout.standby_btn.contains(x, y) {
                    return TurnOffEvent::Action(TurnOffAction::StandBy);
                }
                if self.layout.turnoff_btn.contains(x, y) {
                    return TurnOffEvent::Action(TurnOffAction::TurnOff);
                }
                if self.layout.restart_btn.contains(x, y) {
                    return TurnOffEvent::Action(TurnOffAction::Restart);
                }
                if self.layout.xp_cancel_btn.contains(x, y) {
                    return TurnOffEvent::Action(TurnOffAction::Cancel);
                }
            }
            TurnOffStyle::ClassicShutDown => {
                if self.dropdown_open {
                    if self.layout.classic_popup.contains(x, y) {
                        let idx = ((y - self.layout.classic_popup.y - 1) / 18) as usize;
                        if let Some(&opt) = ClassicShutDownOption::ALL.get(idx) {
                            self.classic_option = opt;
                        }
                    }
                    self.dropdown_open = false;
                    return TurnOffEvent::Redraw;
                }
                if self.layout.classic_combo.contains(x, y) {
                    self.dropdown_open = true;
                    return TurnOffEvent::Redraw;
                }
                if self.layout.classic_ok_btn.contains(x, y) {
                    return TurnOffEvent::Action(self.classic_option.to_action());
                }
                if self.layout.classic_cancel_btn.contains(x, y) {
                    return TurnOffEvent::Action(TurnOffAction::Cancel);
                }
            }
        }
        TurnOffEvent::None
    }

    pub fn render(
        &mut self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        mut text_fn: Option<DialogTextFn<'_>>,
    ) {
        self.recompute_layout(width, height);
        match self.style {
            TurnOffStyle::XpLuna => self.render_xp_luna(rgba, width, height, &mut text_fn),
            TurnOffStyle::ClassicShutDown => self.render_classic(rgba, width, height, &mut text_fn),
        }
    }

    fn render_xp_luna(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let wi = w as i32;
        let hi = h as i32;
        let header_h = 42;
        let footer_h = 42;

        // #003399 header
        fill_rect(rgba, w, h, DialogRect::new(0, 0, wi, header_h), [0x00, 0x33, 0x99, 0xFF]);
        // Subtle bright accent divider line under header
        fill_rect_hgrad(
            rgba,
            w,
            h,
            DialogRect::new(0, header_h - 2, wi, 2),
            [0x39, 0x67, 0xC7, 0xFF],
            [0x9B, 0xBA, 0xF5, 0xFF],
        );
        draw_text(
            rgba,
            w,
            h,
            14,
            13,
            15.0,
            DialogFontStyle::Bold,
            [0xFF, 0xFF, 0xFF, 0xFF],
            wi - 48,
            "Turn off computer",
            text_fn,
        );
        draw_xp_flag_mini(rgba, w, h, wi - 36, 9, 10);

        // #6B8CE4 body with soft glow
        let body = DialogRect::new(0, header_h, wi, (hi - header_h - footer_h).max(1));
        fill_rect_vgrad(
            rgba,
            w,
            h,
            body,
            [0x6B, 0x8C, 0xE4, 0xFF],
            [0x5A, 0x7D, 0xD6, 0xFF],
        );
        // Soft top-left radial glow band
        fill_circle(rgba, w, h, wi / 4, body.y + 18, 60, [0x99, 0xB8, 0xF8, 0x38]);

        // Glossy 3 buttons: Stand By (yellow), Turn Off (red), Restart (green)
        draw_xp_power_button(
            rgba,
            w,
            h,
            self.layout.standby_btn,
            [0xF6, 0xC6, 0x44, 0xFF],
            [0xC8, 0x84, 0x14, 0xFF],
            self.layout.standby_btn.contains(self.hover_x, self.hover_y),
            PowerGlyph::StandBy,
            "Stand By",
            text_fn,
        );
        draw_xp_power_button(
            rgba,
            w,
            h,
            self.layout.turnoff_btn,
            [0xEE, 0x5A, 0x42, 0xFF],
            [0xB4, 0x22, 0x16, 0xFF],
            self.layout.turnoff_btn.contains(self.hover_x, self.hover_y),
            PowerGlyph::TurnOff,
            "Turn Off",
            text_fn,
        );
        draw_xp_power_button(
            rgba,
            w,
            h,
            self.layout.restart_btn,
            [0x68, 0xC8, 0x52, 0xFF],
            [0x2F, 0x84, 0x24, 0xFF],
            self.layout.restart_btn.contains(self.hover_x, self.hover_y),
            PowerGlyph::Restart,
            "Restart",
            text_fn,
        );

        // #003399 footer
        fill_rect(rgba, w, h, DialogRect::new(0, hi - footer_h, wi, footer_h), [0x00, 0x33, 0x99, 0xFF]);
        let pal = DialogPalette::for_era(DialogEra::WinXp);
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.xp_cancel_btn,
            "Cancel",
            DialogEra::WinXp,
            &pal,
            self.layout.xp_cancel_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            text_fn,
        );
        // Outer dark navy frame
        stroke_rect(rgba, w, h, DialogRect::new(0, 0, wi, hi), [0x00, 0x1E, 0x66, 0xFF]);
    }

    fn render_classic(
        &self,
        rgba: &mut [u8],
        w: usize,
        h: usize,
        text_fn: &mut Option<DialogTextFn<'_>>,
    ) {
        let pal = DialogPalette::for_era(DialogEra::Classic);
        let wi = w as i32;
        let hi = h as i32;
        fill_rect(rgba, w, h, DialogRect::new(0, 0, wi, hi), pal.dialog_bg);

        // Win2000-style top banner
        let banner = DialogRect::new(0, 0, wi, 48);
        fill_rect_hgrad(rgba, w, h, banner, [0x0A, 0x24, 0x6A, 0xFF], [0xA6, 0xCA, 0xF0, 0xFF]);
        draw_text(
            rgba,
            w,
            h,
            16,
            15,
            15.0,
            DialogFontStyle::Bold,
            [0xFF, 0xFF, 0xFF, 0xFF],
            wi - 48,
            "Shut Down Windows",
            text_fn,
        );
        draw_xp_flag_mini(rgba, w, h, wi - 36, 12, 9);
        fill_rect(rgba, w, h, DialogRect::new(0, 48, wi, 2), [0xFF, 0xFF, 0xFF, 0xFF]);

        // Left computer shutdown icon (32x32)
        draw_classic_computer_icon(rgba, w, h, 16, 68);

        draw_text(
            rgba,
            w,
            h,
            62,
            66,
            11.0,
            DialogFontStyle::Regular,
            pal.text_primary,
            wi - 14,
            "What do you want the computer to do?",
            text_fn,
        );

        draw_era_combo(
            rgba,
            w,
            h,
            self.layout.classic_combo,
            self.classic_option.label(),
            self.layout.classic_combo.contains(self.hover_x, self.hover_y),
            DialogEra::Classic,
            &pal,
            text_fn,
        );

        draw_text(
            rgba,
            w,
            h,
            62,
            118,
            11.0,
            DialogFontStyle::Regular,
            pal.text_muted,
            wi - 14,
            self.classic_option.description(),
            text_fn,
        );

        draw_era_button(
            rgba,
            w,
            h,
            self.layout.classic_ok_btn,
            "OK",
            DialogEra::Classic,
            &pal,
            self.layout.classic_ok_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            true,
            text_fn,
        );
        draw_era_button(
            rgba,
            w,
            h,
            self.layout.classic_cancel_btn,
            "Cancel",
            DialogEra::Classic,
            &pal,
            self.layout.classic_cancel_btn.contains(self.hover_x, self.hover_y),
            false,
            true,
            false,
            text_fn,
        );

        if self.dropdown_open {
            let labels: [&str; 4] = [
                ClassicShutDownOption::ShutDown.label(),
                ClassicShutDownOption::Restart.label(),
                ClassicShutDownOption::LogOffUser.label(),
                ClassicShutDownOption::StandBy.label(),
            ];
            let sel = ClassicShutDownOption::ALL
                .iter()
                .position(|&o| o == self.classic_option)
                .unwrap_or(0);
            draw_combo_popup(
                rgba,
                w,
                h,
                self.layout.classic_combo,
                &labels,
                sel,
                self.hover_x,
                self.hover_y,
                &pal,
                text_fn,
            );
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum PowerGlyph {
    StandBy,
    TurnOff,
    Restart,
}

#[allow(clippy::too_many_arguments)]
fn draw_xp_power_button(
    rgba: &mut [u8],
    w: usize,
    h: usize,
    r: DialogRect,
    top: [u8; 4],
    bot: [u8; 4],
    hovered: bool,
    glyph: PowerGlyph,
    label: &str,
    text_fn: &mut Option<DialogTextFn<'_>>,
) {
    // Drop shadow
    fill_rounded_rect_vgrad(
        rgba,
        w,
        h,
        DialogRect::new(r.x + 2, r.y + 2, r.w, r.h),
        6,
        [0x1A, 0x2C, 0x5E, 0x80],
        [0x1A, 0x2C, 0x5E, 0x80],
    );

    let hi_top = if hovered {
        lerp_color(top, [0xFF, 0xFF, 0xFF, 0xFF], 60, 255)
    } else {
        top
    };
    fill_rounded_rect_vgrad(rgba, w, h, r, 6, hi_top, bot);

    // Top glossy specular highlight
    fill_rounded_rect_vgrad(
        rgba,
        w,
        h,
        DialogRect::new(r.x + 2, r.y + 2, r.w - 4, r.h / 2 - 2),
        4,
        [0xFF, 0xFF, 0xFF, 0x88],
        [0xFF, 0xFF, 0xFF, 0x10],
    );
    stroke_rounded_rect(
        rgba,
        w,
        h,
        r,
        6,
        if hovered {
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else {
            [0xE6, 0xEE, 0xFF, 0xCC]
        },
    );

    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    let white = [0xFF, 0xFF, 0xFF, 0xFF];
    match glyph {
        PowerGlyph::StandBy => {
            // Crescent moon
            fill_circle(rgba, w, h, cx, cy, 7, white);
            fill_circle(rgba, w, h, cx + 4, cy - 2, 6, lerp_color(top, bot, 128, 255));
        }
        PowerGlyph::TurnOff => {
            // Power circle + top stem
            stroke_circle(rgba, w, h, cx, cy + 1, 7, white);
            stroke_circle(rgba, w, h, cx, cy + 1, 6, white);
            fill_rect(rgba, w, h, DialogRect::new(cx - 2, cy - 8, 5, 5), lerp_color(top, bot, 64, 255));
            fill_rect(rgba, w, h, DialogRect::new(cx - 1, cy - 8, 2, 9), white);
        }
        PowerGlyph::Restart => {
            // Circular arrow
            stroke_circle(rgba, w, h, cx, cy, 7, white);
            stroke_circle(rgba, w, h, cx, cy, 6, white);
            fill_rect(rgba, w, h, DialogRect::new(cx + 3, cy - 4, 6, 4), lerp_color(top, bot, 128, 255));
            draw_line(rgba, w, h, cx + 2, cy - 7, cx + 7, cy - 4, white);
            draw_line(rgba, w, h, cx + 2, cy - 1, cx + 7, cy - 4, white);
        }
    }

    let tw = estimate_text_width(label, 11.0);
    draw_text(
        rgba,
        w,
        h,
        cx - tw / 2,
        r.bottom() + 7,
        11.0,
        DialogFontStyle::Bold,
        [0xFF, 0xFF, 0xFF, 0xFF],
        cx + 42,
        label,
        text_fn,
    );
}

fn draw_classic_computer_icon(rgba: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Beige CRT monitor + base
    fill_rect(rgba, w, h, DialogRect::new(x + 2, y + 2, 28, 20), [0xD4, 0xD0, 0xC8, 0xFF]);
    stroke_rect(rgba, w, h, DialogRect::new(x + 2, y + 2, 28, 20), [0x40, 0x40, 0x40, 0xFF]);
    fill_rect(rgba, w, h, DialogRect::new(x + 5, y + 5, 22, 14), [0x00, 0x80, 0x80, 0xFF]);
    fill_rect(rgba, w, h, DialogRect::new(x + 11, y + 22, 10, 4), [0x80, 0x80, 0x80, 0xFF]);
    fill_rect(rgba, w, h, DialogRect::new(x + 6, y + 26, 20, 4), [0xD4, 0xD0, 0xC8, 0xFF]);
    stroke_rect(rgba, w, h, DialogRect::new(x + 6, y + 26, 20, 4), [0x40, 0x40, 0x40, 0xFF]);
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn alloc_buf(size: (usize, usize)) -> Vec<u8> {
        vec![0u8; size.0 * size.1 * 4]
    }

    fn count_non_zero_pixels(buf: &[u8]) -> usize {
        buf.chunks_exact(4)
            .filter(|px| px[0] != 0 || px[1] != 0 || px[2] != 0 || px[3] != 0)
            .count()
    }

    #[test]
    fn display_settings_tabs_wallpaper_scheme_and_resolution_slider() {
        let mut dlg = DisplaySettingsDialog::new(DialogEra::WinXp);
        let (w, h) = dlg.preferred_size();
        let mut buf = alloc_buf((w, h));
        dlg.render(&mut buf, w, h, None);
        assert_eq!(count_non_zero_pixels(&buf), w * h);

        // Select a different wallpaper from the Desktop list
        assert_eq!(dlg.wallpaper, WallpaperPreset::Bliss);
        let row2 = dlg.layout.wallpaper_rows[2].0; // Harmony (Win7)
        let ev = dlg.on_mouse_down(row2.x + 8, row2.y + 8);
        assert_eq!(ev, DisplayDialogEvent::Redraw);
        assert_eq!(dlg.wallpaper, WallpaperPreset::HarmonyWin7);
        assert!(dlg.dirty);

        // Open Position dropdown and choose Tile
        let pos_r = dlg.layout.position_combo;
        assert_eq!(dlg.on_mouse_down(pos_r.x + 10, pos_r.y + 10), DisplayDialogEvent::Redraw);
        let popup_r = dlg.layout.position_popup;
        assert_eq!(dlg.on_mouse_down(popup_r.x + 10, popup_r.y + 20), DisplayDialogEvent::Redraw);
        assert_eq!(dlg.position, WallpaperPosition::Tile);

        // Switch to Appearance tab and pick Olive Green
        let app_tab = dlg.layout.tabs[DisplayTab::Appearance.index()];
        assert_eq!(dlg.on_mouse_down(app_tab.x + 10, app_tab.y + 10), DisplayDialogEvent::Redraw);
        assert_eq!(dlg.active_tab, DisplayTab::Appearance);
        dlg.render(&mut buf, w, h, None);

        let sch_r = dlg.layout.scheme_combo;
        assert_eq!(dlg.on_mouse_down(sch_r.x + 10, sch_r.y + 10), DisplayDialogEvent::Redraw);
        let sch_pop = dlg.layout.scheme_popup;
        assert_eq!(dlg.on_mouse_down(sch_pop.x + 10, sch_pop.y + 20), DisplayDialogEvent::Redraw);
        assert_eq!(dlg.color_scheme, ColorScheme::OliveGreen);

        // Switch to Settings tab and drag resolution slider all the way right (1920x1080)
        let set_tab = dlg.layout.tabs[DisplayTab::Settings.index()];
        assert_eq!(dlg.on_mouse_down(set_tab.x + 10, set_tab.y + 10), DisplayDialogEvent::Redraw);
        assert_eq!(dlg.active_tab, DisplayTab::Settings);
        dlg.render(&mut buf, w, h, None);

        let track = dlg.layout.res_slider_track;
        assert_eq!(dlg.on_mouse_down(track.x, track.y), DisplayDialogEvent::Redraw);
        assert_eq!(dlg.current_resolution(), DisplayResolution { width: 800, height: 600 });
        assert_eq!(dlg.on_mouse_move(track.right(), track.y), DisplayDialogEvent::Redraw);
        assert_eq!(dlg.current_resolution(), DisplayResolution { width: 1920, height: 1080 });
        assert_eq!(dlg.on_mouse_up(track.right(), track.y), DisplayDialogEvent::Redraw);

        // Click Apply -> emits Apply with close_dialog = false
        let apply_r = dlg.layout.apply_btn;
        match dlg.on_mouse_down(apply_r.x + 10, apply_r.y + 10) {
            DisplayDialogEvent::Apply(act) => {
                assert_eq!(act.wallpaper, WallpaperPreset::HarmonyWin7);
                assert_eq!(act.position, WallpaperPosition::Tile);
                assert_eq!(act.color_scheme, ColorScheme::OliveGreen);
                assert_eq!(act.resolution, DisplayResolution { width: 1920, height: 1080 });
                assert!(!act.close_dialog);
            }
            other => panic!("expected Apply event, got {:?}", other),
        }

        // Click OK -> emits Apply with close_dialog = true
        let ok_r = dlg.layout.ok_btn;
        match dlg.on_mouse_down(ok_r.x + 10, ok_r.y + 10) {
            DisplayDialogEvent::Apply(act) => assert!(act.close_dialog),
            other => panic!("expected OK Apply event, got {:?}", other),
        }
    }

    #[test]
    fn folder_options_defaults_and_view_checkboxes() {
        let mut dlg = FolderOptionsDialog::new(DialogEra::Win7);
        assert_eq!(dlg.settings.click_mode, ClickItemsMode::DoubleClick);
        assert!(!dlg.settings.show_hidden_files);
        assert!(dlg.settings.hide_extensions);

        let (w, h) = dlg.preferred_size();
        let mut buf = alloc_buf((w, h));
        dlg.render(&mut buf, w, h, None);

        // Switch to Single-click on General tab
        let sc = dlg.layout.radio_single_click;
        assert_eq!(dlg.on_mouse_down(sc.x + 6, sc.y + 6), FolderOptionsEvent::Redraw);
        assert_eq!(dlg.settings.click_mode, ClickItemsMode::SingleClick);

        // Switch to View tab and toggle hidden files + hide extensions
        let view_tab = dlg.layout.tabs[FolderOptionsTab::View.index()];
        assert_eq!(dlg.on_mouse_down(view_tab.x + 10, view_tab.y + 10), FolderOptionsEvent::Redraw);
        dlg.render(&mut buf, w, h, None);

        let cb0 = dlg.layout.view_checks[0];
        let cb1 = dlg.layout.view_checks[1];
        assert_eq!(dlg.on_mouse_down(cb0.x + 6, cb0.y + 6), FolderOptionsEvent::Redraw);
        assert_eq!(dlg.on_mouse_down(cb1.x + 6, cb1.y + 6), FolderOptionsEvent::Redraw);
        assert!(dlg.settings.show_hidden_files);
        assert!(!dlg.settings.hide_extensions);

        // Restore Defaults resets back to DoubleClick + hide_extensions = true
        let rd = dlg.layout.restore_defaults_btn;
        assert_eq!(dlg.on_mouse_down(rd.x + 10, rd.y + 10), FolderOptionsEvent::Redraw);
        assert_eq!(dlg.settings.click_mode, ClickItemsMode::DoubleClick);
        assert!(!dlg.settings.show_hidden_files);
        assert!(dlg.settings.hide_extensions);
    }

    #[test]
    fn taskbar_properties_checkboxes_and_apply() {
        let mut dlg = TaskbarPropertiesDialog::new(DialogEra::WinXp);
        let (w, h) = dlg.preferred_size();
        let mut buf = alloc_buf((w, h));
        dlg.render(&mut buf, w, h, None);

        assert!(dlg.settings.lock_taskbar);
        assert!(!dlg.settings.show_quick_launch);

        let lock_cb = dlg.layout.checks[0];
        let ql_cb = dlg.layout.checks[4];
        assert_eq!(dlg.on_mouse_down(lock_cb.x + 5, lock_cb.y + 5), TaskbarPropertiesEvent::Redraw);
        assert_eq!(dlg.on_mouse_down(ql_cb.x + 5, ql_cb.y + 5), TaskbarPropertiesEvent::Redraw);
        assert!(!dlg.settings.lock_taskbar);
        assert!(dlg.settings.show_quick_launch);

        // Re-render to verify unlocked gripper + quick launch preview draws cleanly
        dlg.render(&mut buf, w, h, None);
        assert_eq!(count_non_zero_pixels(&buf), w * h);

        let ok_r = dlg.layout.ok_btn;
        match dlg.on_mouse_down(ok_r.x + 10, ok_r.y + 10) {
            TaskbarPropertiesEvent::Apply { settings, close_dialog } => {
                assert!(close_dialog);
                assert!(!settings.lock_taskbar);
                assert!(settings.show_quick_launch);
            }
            other => panic!("expected Apply, got {:?}", other),
        }
    }

    #[test]
    fn file_properties_name_editing_and_attributes() {
        let data = FilePropertiesData {
            name: "notes.txt".to_string(),
            file_type: "Text Document (.txt)".to_string(),
            location: "C:\\Users\\User\\Desktop".to_string(),
            size_display: "1.24 KB (1,270 bytes)".to_string(),
            created_display: "December 13, 2026, 10:00:00 AM".to_string(),
            read_only: false,
            hidden: false,
            icon_kind: FileIconKind::TextFile,
        };
        let mut dlg = FilePropertiesDialog::new(DialogEra::Win10, data);
        let (w, h) = dlg.preferred_size();
        let mut buf = alloc_buf((w, h));
        dlg.render(&mut buf, w, h, None);

        // Focus name box, edit text
        let nb = dlg.layout.name_box;
        assert_eq!(dlg.on_mouse_down(nb.x + 10, nb.y + 10), FilePropertiesEvent::Redraw);
        assert!(dlg.name_focused);
        assert!(dlg.on_backspace());
        assert!(dlg.on_char('2'));
        assert_eq!(dlg.data.name, "notes.tx2");

        // Toggle Read-only and Hidden
        let ro = dlg.layout.read_only_cb;
        let hd = dlg.layout.hidden_cb;
        assert_eq!(dlg.on_mouse_down(ro.x + 5, ro.y + 5), FilePropertiesEvent::Redraw);
        assert_eq!(dlg.on_mouse_down(hd.x + 5, hd.y + 5), FilePropertiesEvent::Redraw);
        assert!(dlg.data.read_only);
        assert!(dlg.data.hidden);

        dlg.render(&mut buf, w, h, None);
        let ok = dlg.layout.ok_btn;
        match dlg.on_mouse_down(ok.x + 8, ok.y + 8) {
            FilePropertiesEvent::Apply {
                name,
                read_only,
                hidden,
                close_dialog,
            } => {
                assert_eq!(name, "notes.tx2");
                assert!(read_only);
                assert!(hidden);
                assert!(close_dialog);
            }
            other => panic!("expected Apply, got {:?}", other),
        }
    }

    #[test]
    fn turn_off_computer_xp_luna_and_classic_modes() {
        // XP Luna 3-button glossy dialog
        let mut xp = TurnOffComputerDialog::new(TurnOffStyle::XpLuna);
        let (w, h) = xp.preferred_size();
        let mut buf = alloc_buf((w, h));
        xp.render(&mut buf, w, h, None);
        // Verify header color #003399 at (10, 10)
        let hdr_idx = (10 * w + 10) * 4;
        assert_eq!(&buf[hdr_idx..hdr_idx + 4], &[0x00, 0x33, 0x99, 0xFF]);

        let sb = xp.layout.standby_btn;
        let to = xp.layout.turnoff_btn;
        let rs = xp.layout.restart_btn;
        let cn = xp.layout.xp_cancel_btn;
        assert_eq!(xp.on_mouse_down(sb.x + 10, sb.y + 10), TurnOffEvent::Action(TurnOffAction::StandBy));
        assert_eq!(xp.on_mouse_down(to.x + 10, to.y + 10), TurnOffEvent::Action(TurnOffAction::TurnOff));
        assert_eq!(xp.on_mouse_down(rs.x + 10, rs.y + 10), TurnOffEvent::Action(TurnOffAction::Restart));
        assert_eq!(xp.on_mouse_down(cn.x + 10, cn.y + 10), TurnOffEvent::Action(TurnOffAction::Cancel));

        // Classic / Win2000 Shut Down Windows dropdown dialog
        let mut classic = TurnOffComputerDialog::new(TurnOffStyle::ClassicShutDown);
        let (cw, ch) = classic.preferred_size();
        let mut cbuf = alloc_buf((cw, ch));
        classic.render(&mut cbuf, cw, ch, None);
        assert_eq!(classic.classic_option, ClassicShutDownOption::ShutDown);

        // Open dropdown, pick "Restart" (index 1), click OK
        let combo = classic.layout.classic_combo;
        assert_eq!(classic.on_mouse_down(combo.x + 10, combo.y + 10), TurnOffEvent::Redraw);
        let popup = classic.layout.classic_popup;
        assert_eq!(classic.on_mouse_down(popup.x + 10, popup.y + 22), TurnOffEvent::Redraw);
        assert_eq!(classic.classic_option, ClassicShutDownOption::Restart);

        let ok = classic.layout.classic_ok_btn;
        assert_eq!(classic.on_mouse_down(ok.x + 10, ok.y + 10), TurnOffEvent::Action(TurnOffAction::Restart));
    }

    #[test]
    fn custom_text_callback_invoked() {
        let mut dlg = DisplaySettingsDialog::new(DialogEra::Win11);
        let (w, h) = dlg.preferred_size();
        let mut buf = alloc_buf((w, h));
        let mut calls = 0usize;
        let mut cb = |_b: &mut [u8],
                      _w: usize,
                      _h: usize,
                      _x: i32,
                      _y: i32,
                      _sz: f32,
                      _st: DialogFontStyle,
                      _col: [u8; 4],
                      _mx: i32,
                      _txt: &str| {
            calls += 1;
        };
        dlg.render(&mut buf, w, h, Some(&mut cb));
        assert!(calls > 10, "expected custom DialogTextFn to be called many times, got {}", calls);
    }

    #[test]
    fn loads_real_wallpaper_thumbnails_for_display_preview() {
        for preset in [
            WallpaperPreset::Bliss,
            WallpaperPreset::HarmonyWin7,
            WallpaperPreset::HeroWin10,
            WallpaperPreset::BloomWin11,
        ] {
            let thumb = cached_wallpaper_thumbnail(preset)
                .unwrap_or_else(|| panic!("expected real wallpaper thumbnail for {preset:?}"));
            assert_eq!((thumb.width, thumb.height), (192, 144));
        }
    }
}
