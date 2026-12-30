#![forbid(unsafe_code)]

//! Exact Per-Edition Taskbar Button & Pinned-vs-Open Visual State
//! Rendering, Windows 7 Color-Hot-Tracking Glow, Multi-Window Stacks,
//! Click-to-Minimize/Restore & Jump Lists.
//!
//! Covers every Windows taskbar era from Windows 95 through Windows 11:
//! - Classic (Win 95 / 98 / ME / NT 4.0 / 2000): Quick Launch icons with zero
//!   border at rest and 3D raised bevel on hover; raised 3D bevel window
//!   buttons when inactive and sunken dithered bevel when active.
//! - Windows XP (Luna): Quick Launch icons with zero border at rest and Luna
//!   hover box; glossy Luna blue window buttons when inactive, darker sunken
//!   Luna buttons when active, amber-orange when flashing.
//! - Windows Vista / 7 (`aero.msstyles` TaskBand2):
//!   - `PinnedClosed`: zero border, zero box, zero background fill, only the
//!     crisp centered 32x32 icon.
//!   - `PinnedHovered`: no box border, soft radial dominant-icon-color
//!     hot-tracking glow centered at `(cursor_x, item_bottom)` plus a subtle
//!     top glass highlight.
//!   - `RunningInactive`: frosted Aero glass pill (radius 3px, 1px dark outer
//!     `#182430` alpha 0.55, 1px bright inner `#FFFFFF` alpha 0.45, subtle
//!     top-to-bottom glass gradient).
//!   - `RunningActive`: luminous active Aero glass pill with brighter inner
//!     white-blue sheen, glowing bottom rim, and crisp top highlight.
//!   - `RunningHovered`: active glass pill combined with cursor-tracking
//!     radial dominant-color glow.
//!   - `window_count >= 2`: layered glass bevel tabs along the right edge
//!     (2px for 2 windows, 4px for 3+ windows).
//! - Windows 8 / 8.1: bare icon when `PinnedClosed`, subtle translucent white
//!   rect (`alpha 0.14`) when `RunningInactive`, brighter (`alpha 0.32`) when
//!   `RunningActive`, plus right-edge stack notch for `window_count >= 2`.
//! - Windows 10 (Fluent): bare 24x24 icon when `PinnedClosed` (zero border or
//!   underline), 2px accent underline (`w - 8px` wide) when `RunningInactive`,
//!   full-width 2px accent underline plus `rgba(255,255,255,0.12)` fill when
//!   `RunningActive`.
//! - Windows 11 (Centered): bare 24x24 icon when `PinnedClosed`, 6x3px
//!   centered muted pill 2px above bottom edge when `RunningInactive`, 16x3px
//!   accent-blue rounded pill plus 4px-rounded translucent backing card when
//!   `RunningActive`.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::string::{String, ToString};
use alloc::vec::Vec;

// ============================================================================
// Core Types & Enums
// ============================================================================

/// Windows editions supported by the exact taskbar item renderer and
/// interaction controller.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered list of all supported taskbar editions.
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// True for Classic 3D-bevel taskbar editions (95/98/ME/NT4/2000).
    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
        )
    }

    /// True for Windows XP Luna.
    pub const fn is_xp(self) -> bool {
        matches!(self, WindowsEdition::WinXp)
    }

    /// True for Aero glass TaskBand2 editions (Vista and 7).
    pub const fn is_aero(self) -> bool {
        matches!(self, WindowsEdition::WinVista | WindowsEdition::Win7)
    }

    /// True for Windows 8 / 8.1 flat translucent taskbar buttons.
    pub const fn is_win8(self) -> bool {
        matches!(self, WindowsEdition::Win8 | WindowsEdition::Win81)
    }

    /// True for Windows 10 Fluent underline taskbar buttons.
    pub const fn is_win10(self) -> bool {
        matches!(self, WindowsEdition::Win10)
    }

    /// True for Windows 11 centered pill taskbar buttons.
    pub const fn is_win11(self) -> bool {
        matches!(self, WindowsEdition::Win11)
    }

    /// True for editions that show a Jump List on taskbar item right-click
    /// (Windows 7, 8, 8.1, 10, 11).
    pub const fn uses_jump_list(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win7
                | WindowsEdition::Win8
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    }

    /// Default icon size (width and height in pixels at 96 DPI) for this edition.
    pub const fn default_icon_size(self) -> i32 {
        match self {
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
            | WindowsEdition::WinVista => 16,
            WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81 => 32,
            WindowsEdition::Win10 | WindowsEdition::Win11 => 24,
        }
    }

    /// Default accent ARGB color for this edition.
    pub const fn default_accent_argb(self) -> u32 {
        match self {
            WindowsEdition::Win11 => 0xFF60_CDFF,
            WindowsEdition::Win10 => 0xFF00_78D7,
            WindowsEdition::Win8 | WindowsEdition::Win81 => 0xFF1B_A1E2,
            WindowsEdition::Win7 => 0xFF45_9AE9,
            // Matches system_overlays_exact::types::default_accent_color for Vista.
            WindowsEdition::WinVista => 0xFF1F_62A8,
            WindowsEdition::WinXp => 0xFF3C_81F3,
            _ => 0xFF0A_246A,
        }
    }
}

/// Visual state of a single taskbar item (pinned icon, Quick Launch icon, or
/// running application button/group).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskbarItemState {
    PinnedClosed,
    PinnedHovered,
    RunningInactive,
    RunningActive,
    RunningHovered,
    RunningPressed,
    Flashing,
}

impl TaskbarItemState {
    /// Complete list of all visual states.
    pub const ALL: [TaskbarItemState; 7] = [
        TaskbarItemState::PinnedClosed,
        TaskbarItemState::PinnedHovered,
        TaskbarItemState::RunningInactive,
        TaskbarItemState::RunningActive,
        TaskbarItemState::RunningHovered,
        TaskbarItemState::RunningPressed,
        TaskbarItemState::Flashing,
    ];

    /// True if the item represents at least one running window.
    pub const fn is_running(self) -> bool {
        !matches!(
            self,
            TaskbarItemState::PinnedClosed | TaskbarItemState::PinnedHovered
        )
    }
}

/// Parameters describing one taskbar item to render into an ARGB32/XRGB32
/// framebuffer or emit as draw calls.
#[derive(Debug, Clone)]
pub struct TaskbarItemRenderParams<'a> {
    pub edition: WindowsEdition,
    pub state: TaskbarItemState,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    /// Number of open windows grouped under this taskbar item (0 if pinned closed).
    pub window_count: u32,
    /// Cursor X in framebuffer coordinates (used for Win 7 hot-tracking glow).
    pub cursor_x: i32,
    /// Cursor Y in framebuffer coordinates.
    pub cursor_y: i32,
    /// Accent color in `0xAARRGGBB` format (used for Win 10/11 indicators).
    pub accent_argb: u32,
    /// Icon identifier for draw-call emission.
    pub icon_id: &'a str,
    /// Optional window title text (used for Classic / XP taskbar window buttons).
    pub label: &'a str,
    /// Optional tightly-packed RGBA8888 icon pixels (`icon_w * icon_h * 4` bytes).
    pub icon_rgba: &'a [u8],
    pub icon_w: u32,
    pub icon_h: u32,
}

impl<'a> TaskbarItemRenderParams<'a> {
    /// Convenience constructor with edition-appropriate defaults.
    pub const fn new(
        edition: WindowsEdition,
        state: TaskbarItemState,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    ) -> Self {
        Self {
            edition,
            state,
            x,
            y,
            w,
            h,
            window_count: if state.is_running() { 1 } else { 0 },
            cursor_x: x + w / 2,
            cursor_y: y + h - 1,
            accent_argb: edition.default_accent_argb(),
            icon_id: "app_icon",
            label: "",
            icon_rgba: &[],
            icon_w: 0,
            icon_h: 0,
        }
    }
}

// ============================================================================
// Dominant Icon Color Extraction (Windows 7 Color Hot-Tracking)
// ============================================================================

/// Computes the dominant saturated color from tightly-packed RGBA8888 icon bytes,
/// returning `0xFFRRGGBB`.
///
/// Mirrors Windows 7 `explorer.exe` hot-track color extraction:
/// 1. Ignores transparent pixels (`alpha < 64`).
/// 2. Buckets chromatic pixels (saturation >= 28) into 12 hue sectors (30 deg
///    each), weighting each pixel by `saturation * alpha` so highlights and
///    gray outlines do not wash out the icon's signature color.
/// 3. Computes the weighted average RGB of the winning hue sector and boosts
///    luminance slightly if too dark so the glow stays visible on dark glass.
/// 4. Falls back to the average of opaque pixels (or neutral Aero blue
///    `0xFF5CA8F0`) if the icon is empty or purely grayscale.
pub fn compute_dominant_icon_color(icon_rgba: &[u8]) -> u32 {
    const FALLBACK_AERO_BLUE: u32 = 0xFF5C_A8F0;
    let px_count = icon_rgba.len() / 4;
    if px_count == 0 {
        return FALLBACK_AERO_BLUE;
    }

    let mut bucket_weight = [0u64; 12];
    let mut bucket_r = [0u64; 12];
    let mut bucket_g = [0u64; 12];
    let mut bucket_b = [0u64; 12];

    let mut gray_weight = 0u64;
    let mut gray_r = 0u64;
    let mut gray_g = 0u64;
    let mut gray_b = 0u64;

    for i in 0..px_count {
        let base = i * 4;
        let r = icon_rgba[base] as u32;
        let g = icon_rgba[base + 1] as u32;
        let b = icon_rgba[base + 2] as u32;
        let a = icon_rgba[base + 3] as u32;
        if a < 64 {
            continue;
        }

        let max_c = r.max(g).max(b);
        let min_c = r.min(g).min(b);
        let delta = max_c - min_c;

        // Track grayscale fallback in case the entire icon is monochrome.
        gray_weight += a as u64;
        gray_r += (r * a) as u64;
        gray_g += (g * a) as u64;
        gray_b += (b * a) as u64;

        // Skip near-achromatic or near-black pixels when chromatic data exists.
        if delta < 28 || max_c < 32 {
            continue;
        }

        let sat = (delta * 255) / max_c;
        if sat < 36 {
            continue;
        }

        // Compute hue in [0, 360) using integer arithmetic.
        let hue_deg: i32 = if max_c == r {
            let diff = g as i32 - b as i32;
            let raw = (60 * diff) / delta as i32;
            if raw < 0 { raw + 360 } else { raw }
        } else if max_c == g {
            120 + (60 * (b as i32 - r as i32)) / delta as i32
        } else {
            240 + (60 * (r as i32 - g as i32)) / delta as i32
        };

        let bucket = ((hue_deg.rem_euclid(360)) / 30) as usize;
        let weight = (sat as u64) * (a as u64);
        bucket_weight[bucket] += weight;
        bucket_r[bucket] += (r as u64) * weight;
        bucket_g[bucket] += (g as u64) * weight;
        bucket_b[bucket] += (b as u64) * weight;
    }

    let mut best_bucket = None;
    let mut best_weight = 0u64;
    for (idx, &w) in bucket_weight.iter().enumerate() {
        if w > best_weight {
            best_weight = w;
            best_bucket = Some(idx);
        }
    }

    let (mut out_r, mut out_g, mut out_b) = if let Some(idx) = best_bucket {
        let w = bucket_weight[idx];
        (
            (bucket_r[idx] / w) as u32,
            (bucket_g[idx] / w) as u32,
            (bucket_b[idx] / w) as u32,
        )
    } else if gray_weight > 0 {
        (
            (gray_r / gray_weight) as u32,
            (gray_g / gray_weight) as u32,
            (gray_b / gray_weight) as u32,
        )
    } else {
        return FALLBACK_AERO_BLUE;
    };

    // Ensure the glow color has enough brightness to read cleanly on Aero glass.
    let peak = out_r.max(out_g).max(out_b);
    if peak > 0 && peak < 180 {
        out_r = ((out_r * 210) / peak).min(255);
        out_g = ((out_g * 210) / peak).min(255);
        out_b = ((out_b * 210) / peak).min(255);
    }

    0xFF00_0000 | (out_r << 16) | (out_g << 8) | out_b
}

/// Variant of [`compute_dominant_icon_color`] for `0xAARRGGBB` `u32` icon
/// buffers.
pub fn compute_dominant_icon_color_argb32(icon_argb: &[u32]) -> u32 {
    let mut rgba = Vec::with_capacity(icon_argb.len() * 4);
    for &px in icon_argb {
        rgba.push(((px >> 16) & 0xFF) as u8);
        rgba.push(((px >> 8) & 0xFF) as u8);
        rgba.push((px & 0xFF) as u8);
        rgba.push(((px >> 24) & 0xFF) as u8);
    }
    compute_dominant_icon_color(&rgba)
}

// ============================================================================
// Low-Level ARGB32 Blending & Primitive Helpers (no_std, zero unsafe)
// ============================================================================

#[inline]
const fn argb(a: u8, r: u8, g: u8, b: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[inline]
const fn unpack_argb(c: u32) -> (u8, u8, u8, u8) {
    (
        ((c >> 24) & 0xFF) as u8,
        ((c >> 16) & 0xFF) as u8,
        ((c >> 8) & 0xFF) as u8,
        (c & 0xFF) as u8,
    )
}

#[inline]
fn blend_pixel_over(dst: u32, src: u32) -> u32 {
    let (sa, sr, sg, sb) = unpack_argb(src);
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return src;
    }
    let (da, dr, dg, db) = unpack_argb(dst);
    let inv = 255u32 - sa as u32;
    let sa32 = sa as u32;
    let out_r = ((sr as u32 * sa32 + dr as u32 * inv + 127) / 255) as u8;
    let out_g = ((sg as u32 * sa32 + dg as u32 * inv + 127) / 255) as u8;
    let out_b = ((sb as u32 * sa32 + db as u32 * inv + 127) / 255) as u8;
    let out_a = ((sa32 * 255 + da as u32 * inv + 127) / 255).min(255) as u8;
    argb(out_a, out_r, out_g, out_b)
}

#[inline]
fn lerp_argb(c0: u32, c1: u32, num: i32, den: i32) -> u32 {
    if den <= 0 || num <= 0 {
        return c0;
    }
    if num >= den {
        return c1;
    }
    let (a0, r0, g0, b0) = unpack_argb(c0);
    let (a1, r1, g1, b1) = unpack_argb(c1);
    let t = num as i64;
    let d = den as i64;
    let lerp = |v0: u8, v1: u8| -> u8 {
        let v = (v0 as i64 * (d - t) + v1 as i64 * t + d / 2) / d;
        v.clamp(0, 255) as u8
    };
    argb(lerp(a0, a1), lerp(r0, r1), lerp(g0, g1), lerp(b0, b1))
}

#[inline]
fn put_pixel_blend(fb: &mut [u32], fb_w: u32, fb_h: u32, x: i32, y: i32, color: u32) {
    if x < 0 || y < 0 || x >= fb_w as i32 || y >= fb_h as i32 {
        return;
    }
    let idx = (y as u32 * fb_w + x as u32) as usize;
    if idx < fb.len() {
        fb[idx] = blend_pixel_over(fb[idx], color);
    }
}

fn fill_rect_blend(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: u32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let x0 = x.max(0);
    let y0 = y.max(0);
    let x1 = (x + w).min(fb_w as i32);
    let y1 = (y + h).min(fb_h as i32);
    for py in y0..y1 {
        let row = (py as u32 * fb_w) as usize;
        for px in x0..x1 {
            let idx = row + px as usize;
            if idx < fb.len() {
                fb[idx] = blend_pixel_over(fb[idx], color);
            }
        }
    }
}

fn stroke_rect_blend(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: u32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    fill_rect_blend(fb, fb_w, fb_h, x, y, w, 1, color);
    if h > 1 {
        fill_rect_blend(fb, fb_w, fb_h, x, y + h - 1, w, 1, color);
    }
    if h > 2 {
        fill_rect_blend(fb, fb_w, fb_h, x, y + 1, 1, h - 2, color);
        if w > 1 {
            fill_rect_blend(fb, fb_w, fb_h, x + w - 1, y + 1, 1, h - 2, color);
        }
    }
}

/// Checks whether local coordinate `(lx, ly)` lies inside a rounded rectangle
/// of size `(w, h)` and corner radius `r`.
#[inline]
fn inside_rounded_rect(lx: i32, ly: i32, w: i32, h: i32, r: i32) -> bool {
    if lx < 0 || ly < 0 || lx >= w || ly >= h {
        return false;
    }
    let r = r.max(0).min(w / 2).min(h / 2);
    if r == 0 {
        return true;
    }
    let cx = if lx < r {
        r - 1 - lx
    } else if lx >= w - r {
        lx - (w - r)
    } else {
        0
    };
    let cy = if ly < r {
        r - 1 - ly
    } else if ly >= h - r {
        ly - (h - r)
    } else {
        0
    };
    if cx == 0 || cy == 0 {
        return true;
    }
    // Compare squared distance against radius^2 using integer math.
    cx * cx + cy * cy < r * r
}

fn fill_rounded_rect_gradient(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    radius: i32,
    top_color: u32,
    bottom_color: u32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let den = (h - 1).max(1);
    for ly in 0..h {
        let row_color = lerp_argb(top_color, bottom_color, ly, den);
        for lx in 0..w {
            if inside_rounded_rect(lx, ly, w, h, radius) {
                put_pixel_blend(fb, fb_w, fb_h, x + lx, y + ly, row_color);
            }
        }
    }
}

fn stroke_rounded_rect(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    radius: i32,
    color: u32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    for ly in 0..h {
        for lx in 0..w {
            if !inside_rounded_rect(lx, ly, w, h, radius) {
                continue;
            }
            let is_edge = !inside_rounded_rect(lx - 1, ly, w, h, radius)
                || !inside_rounded_rect(lx + 1, ly, w, h, radius)
                || !inside_rounded_rect(lx, ly - 1, w, h, radius)
                || !inside_rounded_rect(lx, ly + 1, w, h, radius);
            if is_edge {
                put_pixel_blend(fb, fb_w, fb_h, x + lx, y + ly, color);
            }
        }
    }
}

/// Integer square root (Newton-Raphson) for `no_std` radial glow falloff.
#[inline]
fn isqrt_u64(n: u64) -> u64 {
    if n < 2 {
        return n;
    }
    let mut x = 1u64 << ((64 - n.leading_zeros()).div_ceil(2));
    loop {
        let next = (x + n / x) >> 1;
        if next >= x {
            return x;
        }
        x = next;
    }
}

/// Draws a soft radial glow clipped to `(clip_x, clip_y, clip_w, clip_h)`
/// centered at `(cx, cy)` with smooth quadratic falloff.
#[allow(clippy::too_many_arguments)]
fn draw_radial_glow(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    clip_x: i32,
    clip_y: i32,
    clip_w: i32,
    clip_h: i32,
    cx: i32,
    cy: i32,
    radius: i32,
    color_rgb: u32,
    peak_alpha: u8,
    rounded_clip_radius: i32,
) {
    if clip_w <= 0 || clip_h <= 0 || radius <= 0 || peak_alpha == 0 {
        return;
    }
    let (_, r, g, b) = unpack_argb(color_rgb);
    let r_sq = (radius as i64) * (radius as i64);
    for ly in 0..clip_h {
        let py = clip_y + ly;
        let dy = (py - cy) as i64;
        for lx in 0..clip_w {
            if rounded_clip_radius > 0
                && !inside_rounded_rect(lx, ly, clip_w, clip_h, rounded_clip_radius)
            {
                continue;
            }
            let px = clip_x + lx;
            let dx = (px - cx) as i64;
            let dist_sq = dx * dx + dy * dy;
            if dist_sq >= r_sq {
                continue;
            }
            // Smooth quadratic falloff: (1 - d/R)^2
            let dist = isqrt_u64(dist_sq as u64) as i64;
            let rem = (radius as i64 - dist).max(0);
            let alpha = ((peak_alpha as i64) * rem * rem) / r_sq;
            if alpha > 0 {
                put_pixel_blend(fb, fb_w, fb_h, px, py, argb(alpha as u8, r, g, b));
            }
        }
    }
}

/// Blits tightly-packed RGBA8888 icon pixels into the ARGB32 framebuffer using
/// nearest-neighbor scaling into `(dst_x, dst_y, dst_w, dst_h)`.
#[allow(clippy::too_many_arguments)]
fn blit_icon_rgba_into_argb32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    icon_rgba: &[u8],
    icon_w: u32,
    icon_h: u32,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
) {
    if icon_w == 0
        || icon_h == 0
        || dst_w <= 0
        || dst_h <= 0
        || icon_rgba.len() < (icon_w as usize * icon_h as usize * 4)
    {
        return;
    }
    for ly in 0..dst_h {
        let sy = ((ly as u64 * icon_h as u64) / dst_h as u64).min(icon_h as u64 - 1) as u32;
        for lx in 0..dst_w {
            let sx = ((lx as u64 * icon_w as u64) / dst_w as u64).min(icon_w as u64 - 1) as u32;
            let base = ((sy * icon_w + sx) * 4) as usize;
            let r = icon_rgba[base];
            let g = icon_rgba[base + 1];
            let b = icon_rgba[base + 2];
            let a = icon_rgba[base + 3];
            if a > 0 {
                put_pixel_blend(fb, fb_w, fb_h, dst_x + lx, dst_y + ly, argb(a, r, g, b));
            }
        }
    }
}

/// Draws a classic Windows 95/98/ME/NT4/2000 2px 3D bevel button.
#[allow(clippy::too_many_arguments)]
fn draw_classic_bevel_button(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    sunken: bool,
    dithered: bool,
    face_argb: u32,
) {
    if w < 4 || h < 4 {
        fill_rect_blend(fb, fb_w, fb_h, x, y, w, h, face_argb);
        return;
    }
    if dithered {
        for ly in 0..h {
            for lx in 0..w {
                let px_color = if ((lx + ly) & 1) == 0 {
                    0xFFFF_FFFF
                } else {
                    face_argb
                };
                put_pixel_blend(fb, fb_w, fb_h, x + lx, y + ly, px_color);
            }
        }
    } else {
        fill_rect_blend(fb, fb_w, fb_h, x, y, w, h, face_argb);
    }

    let (outer_tl, outer_br, inner_tl, inner_br) = if sunken {
        (0xFF40_4040, 0xFFFF_FFFF, 0xFF80_8080, 0xFFDF_DFDF)
    } else {
        (0xFFFF_FFFF, 0xFF40_4040, 0xFFDF_DFDF, 0xFF80_8080)
    };

    // Outer 1px bevel
    fill_rect_blend(fb, fb_w, fb_h, x, y, w, 1, outer_tl);
    fill_rect_blend(fb, fb_w, fb_h, x, y, 1, h, outer_tl);
    fill_rect_blend(fb, fb_w, fb_h, x, y + h - 1, w, 1, outer_br);
    fill_rect_blend(fb, fb_w, fb_h, x + w - 1, y, 1, h, outer_br);

    // Inner 1px bevel
    fill_rect_blend(fb, fb_w, fb_h, x + 1, y + 1, w - 2, 1, inner_tl);
    fill_rect_blend(fb, fb_w, fb_h, x + 1, y + 1, 1, h - 2, inner_tl);
    fill_rect_blend(fb, fb_w, fb_h, x + 1, y + h - 2, w - 2, 1, inner_br);
    fill_rect_blend(fb, fb_w, fb_h, x + w - 2, y + 1, 1, h - 2, inner_br);
}

// ============================================================================
// Exact Per-Edition Taskbar Item Rendering (ARGB32 / XRGB32)
// ============================================================================

/// Renders a single taskbar item into an ARGB32/XRGB32 framebuffer (`0xAARRGGBB`)
/// with exact per-edition visual fidelity.
pub fn render_taskbar_item_rgba32(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    item: &TaskbarItemRenderParams<'_>,
) {
    if item.w <= 0 || item.h <= 0 || fb_w == 0 || fb_h == 0 {
        return;
    }

    if item.edition.is_aero() {
        render_aero_win7_item(fb, fb_w, fb_h, item);
    } else if item.edition.is_win8() {
        render_win8_item(fb, fb_w, fb_h, item);
    } else if item.edition.is_win10() {
        render_win10_item(fb, fb_w, fb_h, item);
    } else if item.edition.is_win11() {
        render_win11_item(fb, fb_w, fb_h, item);
    } else if item.edition.is_xp() {
        render_xp_luna_item(fb, fb_w, fb_h, item);
    } else {
        render_classic_item(fb, fb_w, fb_h, item);
    }
}

/// Windows 7 / Vista (`aero.msstyles` TaskBand2) exact rendering.
fn render_aero_win7_item(
    fb: &mut [u32],
    fb_w: u32,
    fb_h: u32,
    item: &TaskbarItemRenderParams<'_>,
) {
    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);
    let dominant = compute_dominant_icon_color(item.icon_rgba);
    let clamped_cx = item.cursor_x.clamp(item.x, item.x + item.w - 1);
    let item_bottom = item.y + item.h - 1;

    match item.state {
        TaskbarItemState::PinnedClosed => {
            // ZERO border, ZERO box, ZERO background fill: ONLY centered 32x32 icon.
            let ix = item.x + (item.w - icon_sz) / 2;
            let iy = item.y + (item.h - icon_sz) / 2;
            blit_icon_rgba_into_argb32(
                fb,
                fb_w,
                fb_h,
                item.icon_rgba,
                item.icon_w,
                item.icon_h,
                ix,
                iy,
                icon_sz,
                icon_sz,
            );
            return;
        }
        TaskbarItemState::PinnedHovered => {
            // NO box border: soft radial dominant-icon-color hot-tracking glow
            // centered at (cursor_x, item_bottom) + subtle top glass highlight.
            let glow_r = (item.w.max(item.h) * 3) / 4;
            draw_radial_glow(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                clamped_cx,
                item_bottom,
                glow_r,
                dominant,
                175,
                0,
            );
            // Subtle top glass highlight (no box border).
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + 2,
                item.y + 1,
                (item.w - 4).max(0),
                1,
                argb(64, 255, 255, 255),
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + 3,
                item.y + 2,
                (item.w - 6).max(0),
                1,
                argb(28, 255, 255, 255),
            );
            let ix = item.x + (item.w - icon_sz) / 2;
            let iy = item.y + (item.h - icon_sz) / 2;
            blit_icon_rgba_into_argb32(
                fb,
                fb_w,
                fb_h,
                item.icon_rgba,
                item.icon_w,
                item.icon_h,
                ix,
                iy,
                icon_sz,
                icon_sz,
            );
            return;
        }
        _ => {}
    }

    // Running states: reserve right-edge space for stacked window tabs if >= 2.
    let stack_layers: i32 = if item.window_count >= 3 {
        2
    } else if item.window_count == 2 {
        1
    } else {
        0
    };
    let stack_reserve = stack_layers * 2;
    let pill_w = (item.w - stack_reserve).max(8);
    let pill_h = item.h;
    let pill_x = item.x;
    let pill_y = item.y;

    // Draw stacked right-edge glass bevel tabs behind/beside the main pill.
    for layer in (1..=stack_layers).rev() {
        let tx = pill_x + pill_w + (layer - 1) * 2;
        let tab_h = (pill_h - 2).max(2);
        let ty = pill_y + 1;
        // Inner glass fill + bright bevel + dark outer edge.
        let inner_alpha = if layer == 1 { 105 } else { 78 };
        let outer_alpha = if layer == 1 { 150 } else { 125 };
        fill_rect_blend(
            fb,
            fb_w,
            fb_h,
            tx,
            ty + 1,
            1,
            (tab_h - 2).max(1),
            argb(inner_alpha, 255, 255, 255),
        );
        fill_rect_blend(
            fb,
            fb_w,
            fb_h,
            tx + 1,
            ty,
            1,
            tab_h,
            argb(outer_alpha, 0x18, 0x24, 0x30),
        );
        // Top and bottom 1px caps for the stacked tab.
        put_pixel_blend(fb, fb_w, fb_h, tx, ty, argb(outer_alpha, 0x18, 0x24, 0x30));
        put_pixel_blend(
            fb,
            fb_w,
            fb_h,
            tx,
            ty + tab_h - 1,
            argb(outer_alpha, 0x18, 0x24, 0x30),
        );
    }

    // Main frosted Aero glass pill body.
    match item.state {
        TaskbarItemState::RunningInactive => {
            // Subtle top-to-bottom frosted glass gradient.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(60, 255, 255, 255),
                argb(26, 210, 232, 252),
            );
            // 1px bright inner highlight (#FFFFFF alpha 0.45 -> 115).
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(115, 255, 255, 255),
            );
            // 1px dark outer border (#182430 alpha 0.55 -> 140).
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x,
                pill_y,
                pill_w,
                pill_h,
                3,
                argb(140, 0x18, 0x24, 0x30),
            );
        }
        TaskbarItemState::RunningActive => {
            // Luminous active Aero glass pill: brighter white-blue sheen.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(138, 240, 249, 255),
                argb(82, 184, 224, 255),
            );
            // Top half specular glass band.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                pill_x + 2,
                pill_y + 2,
                (pill_w - 4).max(0),
                (pill_h / 2 - 2).max(1),
                2,
                argb(95, 255, 255, 255),
                argb(20, 255, 255, 255),
            );
            // Glowing bottom rim.
            draw_radial_glow(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                pill_x + pill_w / 2,
                pill_y + pill_h - 2,
                pill_w / 2,
                0xFFD4_F0FF,
                145,
                2,
            );
            // Crisp bright inner highlight.
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(188, 255, 255, 255),
            );
            // Dark outer glass border.
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x,
                pill_y,
                pill_w,
                pill_h,
                3,
                argb(165, 0x14, 0x20, 0x2C),
            );
        }
        TaskbarItemState::RunningHovered => {
            // Active-strength glass pill + cursor-tracking dominant-color glow.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(118, 242, 250, 255),
                argb(66, 194, 228, 255),
            );
            let glow_r = (pill_w.max(pill_h) * 4) / 5;
            draw_radial_glow(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                clamped_cx.clamp(pill_x, pill_x + pill_w - 1),
                pill_y + pill_h - 2,
                glow_r,
                dominant,
                195,
                2,
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(196, 255, 255, 255),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x,
                pill_y,
                pill_w,
                pill_h,
                3,
                argb(160, 0x14, 0x20, 0x2C),
            );
        }
        TaskbarItemState::RunningPressed => {
            // Pressed sunken Aero glass pill with deeper dominant glow.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(84, 160, 195, 225),
                argb(112, 210, 236, 255),
            );
            draw_radial_glow(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                clamped_cx.clamp(pill_x, pill_x + pill_w - 1),
                pill_y + pill_h - 2,
                (pill_w.max(pill_h) * 3) / 4,
                dominant,
                155,
                2,
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(130, 220, 238, 255),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x,
                pill_y,
                pill_w,
                pill_h,
                3,
                argb(185, 0x10, 0x1A, 0x24),
            );
        }
        TaskbarItemState::Flashing => {
            // Iconic Windows 7 orange/amber Aero alert glow.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(215, 0xFF, 0xB8, 0x4D),
                argb(225, 0xE8, 0x6F, 0x12),
            );
            draw_radial_glow(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                pill_x + pill_w / 2,
                pill_y + pill_h - 2,
                (pill_w.max(pill_h) * 3) / 4,
                0xFFFF_D27D,
                165,
                2,
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x + 1,
                pill_y + 1,
                pill_w - 2,
                pill_h - 2,
                3,
                argb(190, 255, 240, 210),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                pill_x,
                pill_y,
                pill_w,
                pill_h,
                3,
                argb(175, 0x6E, 0x30, 0x05),
            );
        }
        TaskbarItemState::PinnedClosed | TaskbarItemState::PinnedHovered => unreachable!(),
    }

    let press_shift = if item.state == TaskbarItemState::RunningPressed {
        1
    } else {
        0
    };
    let ix = pill_x + (pill_w - icon_sz) / 2 + press_shift;
    let iy = pill_y + (pill_h - icon_sz) / 2 + press_shift;
    blit_icon_rgba_into_argb32(
        fb,
        fb_w,
        fb_h,
        item.icon_rgba,
        item.icon_w,
        item.icon_h,
        ix,
        iy,
        icon_sz,
        icon_sz,
    );
}

/// Windows 8 / 8.1 exact flat translucent taskbar item rendering.
fn render_win8_item(fb: &mut [u32], fb_w: u32, fb_h: u32, item: &TaskbarItemRenderParams<'_>) {
    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);

    if item.state == TaskbarItemState::PinnedClosed {
        // Bare icon, zero border, zero fill.
        let ix = item.x + (item.w - icon_sz) / 2;
        let iy = item.y + (item.h - icon_sz) / 2;
        blit_icon_rgba_into_argb32(
            fb,
            fb_w,
            fb_h,
            item.icon_rgba,
            item.icon_w,
            item.icon_h,
            ix,
            iy,
            icon_sz,
            icon_sz,
        );
        return;
    }

    let has_stack = item.state.is_running() && item.window_count >= 2;
    let stack_w = if has_stack {
        if item.window_count >= 3 { 4 } else { 2 }
    } else {
        0
    };
    let main_w = (item.w - stack_w).max(4);

    match item.state {
        TaskbarItemState::PinnedHovered => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                argb(26, 255, 255, 255),
            );
        }
        TaskbarItemState::RunningInactive => {
            // Subtle translucent white rect (alpha 0.14 -> 36).
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(36, 255, 255, 255),
            );
            stroke_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(46, 255, 255, 255),
            );
        }
        TaskbarItemState::RunningActive => {
            // Brighter translucent white rect (alpha 0.32 -> 82).
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(82, 255, 255, 255),
            );
            stroke_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(96, 255, 255, 255),
            );
        }
        TaskbarItemState::RunningHovered => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(102, 255, 255, 255),
            );
            stroke_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(115, 255, 255, 255),
            );
        }
        TaskbarItemState::RunningPressed => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(62, 255, 255, 255),
            );
        }
        TaskbarItemState::Flashing => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                main_w,
                item.h,
                argb(216, 0xE8, 0x6F, 0x18),
            );
        }
        TaskbarItemState::PinnedClosed => unreachable!(),
    }

    if has_stack {
        let layers = if item.window_count >= 3 { 2 } else { 1 };
        for layer in 0..layers {
            let sx = item.x + main_w + layer * 2;
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                sx,
                item.y + 1,
                1,
                (item.h - 2).max(1),
                argb(110, 0x10, 0x18, 0x20),
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                sx + 1,
                item.y + 1,
                1,
                (item.h - 2).max(1),
                argb(72, 255, 255, 255),
            );
        }
    }

    let shift = if item.state == TaskbarItemState::RunningPressed {
        1
    } else {
        0
    };
    let ix = item.x + (main_w - icon_sz) / 2 + shift;
    let iy = item.y + (item.h - icon_sz) / 2 + shift;
    blit_icon_rgba_into_argb32(
        fb,
        fb_w,
        fb_h,
        item.icon_rgba,
        item.icon_w,
        item.icon_h,
        ix,
        iy,
        icon_sz,
        icon_sz,
    );
}

/// Windows 10 Fluent taskbar item rendering.
fn render_win10_item(fb: &mut [u32], fb_w: u32, fb_h: u32, item: &TaskbarItemRenderParams<'_>) {
    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);
    let accent = 0xFF00_0000 | (item.accent_argb & 0x00FF_FFFF);

    if item.state == TaskbarItemState::PinnedClosed {
        // Bare 24x24 icon, zero border, zero fill, zero underline.
        let ix = item.x + (item.w - icon_sz) / 2;
        let iy = item.y + (item.h - icon_sz) / 2;
        blit_icon_rgba_into_argb32(
            fb,
            fb_w,
            fb_h,
            item.icon_rgba,
            item.icon_w,
            item.icon_h,
            ix,
            iy,
            icon_sz,
            icon_sz,
        );
        return;
    }

    let underline_y = item.y + item.h - 2;
    match item.state {
        TaskbarItemState::PinnedHovered => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                argb(26, 255, 255, 255),
            );
        }
        TaskbarItemState::RunningInactive => {
            // 2px accent underline (w - 8px wide) centered along bottom edge.
            let uw = (item.w - 8).max(4);
            let ux = item.x + (item.w - uw) / 2;
            fill_rect_blend(fb, fb_w, fb_h, ux, underline_y, uw, 2, accent);
        }
        TaskbarItemState::RunningActive => {
            // rgba(255,255,255,0.12) backing fill + full-width 2px accent underline.
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                argb(31, 255, 255, 255),
            );
            fill_rect_blend(fb, fb_w, fb_h, item.x, underline_y, item.w, 2, accent);
        }
        TaskbarItemState::RunningHovered => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                argb(46, 255, 255, 255),
            );
            fill_rect_blend(fb, fb_w, fb_h, item.x, underline_y, item.w, 2, accent);
        }
        TaskbarItemState::RunningPressed => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                argb(20, 255, 255, 255),
            );
            fill_rect_blend(fb, fb_w, fb_h, item.x, underline_y, item.w, 2, accent);
        }
        TaskbarItemState::Flashing => {
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                argb(216, 0xE8, 0x6F, 0x18),
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                underline_y,
                item.w,
                2,
                0xFFFF_B040,
            );
        }
        TaskbarItemState::PinnedClosed => unreachable!(),
    }

    // Multi-window right-edge stack indicator on Windows 10.
    if item.state.is_running() && item.window_count >= 2 {
        fill_rect_blend(
            fb,
            fb_w,
            fb_h,
            item.x + item.w - 3,
            item.y + 4,
            1,
            (item.h - 8).max(2),
            argb(120, 0x10, 0x14, 0x18),
        );
        fill_rect_blend(
            fb,
            fb_w,
            fb_h,
            item.x + item.w - 2,
            item.y + 4,
            2,
            (item.h - 8).max(2),
            argb(56, 255, 255, 255),
        );
    }

    let shift = if item.state == TaskbarItemState::RunningPressed {
        1
    } else {
        0
    };
    let ix = item.x + (item.w - icon_sz) / 2 + shift;
    let iy = item.y + (item.h - icon_sz) / 2 + shift;
    blit_icon_rgba_into_argb32(
        fb,
        fb_w,
        fb_h,
        item.icon_rgba,
        item.icon_w,
        item.icon_h,
        ix,
        iy,
        icon_sz,
        icon_sz,
    );
}

/// Windows 11 centered pill taskbar item rendering.
fn render_win11_item(fb: &mut [u32], fb_w: u32, fb_h: u32, item: &TaskbarItemRenderParams<'_>) {
    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);
    let accent = 0xFF00_0000 | (item.accent_argb & 0x00FF_FFFF);

    if item.state == TaskbarItemState::PinnedClosed {
        // Bare 24x24 icon, zero border, zero card, zero pill.
        let ix = item.x + (item.w - icon_sz) / 2;
        let iy = item.y + (item.h - icon_sz) / 2;
        blit_icon_rgba_into_argb32(
            fb,
            fb_w,
            fb_h,
            item.icon_rgba,
            item.icon_w,
            item.icon_h,
            ix,
            iy,
            icon_sz,
            icon_sz,
        );
        return;
    }

    let pill_y = item.y + item.h - 5; // 3px tall pill, 2px above bottom edge
    let card_x = item.x + 2;
    let card_y = item.y + 2;
    let card_w = (item.w - 4).max(4);
    let card_h = (item.h - 4).max(4);

    match item.state {
        TaskbarItemState::PinnedHovered => {
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(20, 255, 255, 255),
                argb(16, 255, 255, 255),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(26, 255, 255, 255),
            );
        }
        TaskbarItemState::RunningInactive => {
            // 6x3px centered muted pill 2px above bottom edge.
            let pw = 6.min(item.w);
            let px = item.x + (item.w - pw) / 2;
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                px,
                pill_y,
                pw,
                3,
                1,
                argb(215, 0x98, 0xA2, 0xAE),
                argb(215, 0x86, 0x90, 0x9C),
            );
        }
        TaskbarItemState::RunningActive => {
            // 4px-rounded translucent backing card + 16x3px accent-blue rounded pill.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(28, 255, 255, 255),
                argb(22, 255, 255, 255),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(34, 255, 255, 255),
            );
            let pw = 16.min(item.w);
            let px = item.x + (item.w - pw) / 2;
            fill_rounded_rect_gradient(fb, fb_w, fb_h, px, pill_y, pw, 3, 1, accent, accent);
        }
        TaskbarItemState::RunningHovered => {
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(36, 255, 255, 255),
                argb(28, 255, 255, 255),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(42, 255, 255, 255),
            );
            let pw = 16.min(item.w);
            let px = item.x + (item.w - pw) / 2;
            fill_rounded_rect_gradient(fb, fb_w, fb_h, px, pill_y, pw, 3, 1, accent, accent);
        }
        TaskbarItemState::RunningPressed => {
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(18, 255, 255, 255),
                argb(14, 255, 255, 255),
            );
            let pw = 12.min(item.w);
            let px = item.x + (item.w - pw) / 2;
            fill_rounded_rect_gradient(fb, fb_w, fb_h, px, pill_y, pw, 3, 1, accent, accent);
        }
        TaskbarItemState::Flashing => {
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                card_x,
                card_y,
                card_w,
                card_h,
                4,
                argb(74, 0xFF, 0x99, 0x00),
                argb(58, 0xE6, 0x7A, 0x00),
            );
            let pw = 16.min(item.w);
            let px = item.x + (item.w - pw) / 2;
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                px,
                pill_y,
                pw,
                3,
                1,
                0xFFFF_9900,
                0xFFFF_9900,
            );
        }
        TaskbarItemState::PinnedClosed => unreachable!(),
    }

    // Layered right-edge card peek for multi-window stacks on Win 11.
    if item.state.is_running() && item.window_count >= 2 {
        fill_rect_blend(
            fb,
            fb_w,
            fb_h,
            item.x + item.w - 2,
            card_y + 3,
            2,
            (card_h - 6).max(2),
            argb(52, 255, 255, 255),
        );
    }

    let shift = if item.state == TaskbarItemState::RunningPressed {
        1
    } else {
        0
    };
    let ix = item.x + (item.w - icon_sz) / 2 + shift;
    let iy = item.y + (item.h - icon_sz) / 2 + shift;
    blit_icon_rgba_into_argb32(
        fb,
        fb_w,
        fb_h,
        item.icon_rgba,
        item.icon_w,
        item.icon_h,
        ix,
        iy,
        icon_sz,
        icon_sz,
    );
}

/// Windows XP (Luna) Quick Launch & taskbar window button rendering.
fn render_xp_luna_item(fb: &mut [u32], fb_w: u32, fb_h: u32, item: &TaskbarItemRenderParams<'_>) {
    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);

    match item.state {
        TaskbarItemState::PinnedClosed => {
            // Quick Launch icon at rest: ZERO border, ZERO box, ZERO fill.
            let ix = item.x + (item.w - icon_sz) / 2;
            let iy = item.y + (item.h - icon_sz) / 2;
            blit_icon_rgba_into_argb32(
                fb,
                fb_w,
                fb_h,
                item.icon_rgba,
                item.icon_w,
                item.icon_h,
                ix,
                iy,
                icon_sz,
                icon_sz,
            );
            return;
        }
        TaskbarItemState::PinnedHovered => {
            // Quick Launch hover box: translucent Luna highlight + 1px blue-white border.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                2,
                argb(120, 0x68, 0xA8, 0xFF),
                argb(90, 0x3A, 0x7E, 0xEB),
            );
            stroke_rounded_rect(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                2,
                argb(210, 0x9C, 0xCC, 0xFF),
            );
            let ix = item.x + (item.w - icon_sz) / 2;
            let iy = item.y + (item.h - icon_sz) / 2;
            blit_icon_rgba_into_argb32(
                fb,
                fb_w,
                fb_h,
                item.icon_rgba,
                item.icon_w,
                item.icon_h,
                ix,
                iy,
                icon_sz,
                icon_sz,
            );
            return;
        }
        TaskbarItemState::RunningInactive => {
            // Glossy Luna blue window button.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                3,
                0xFF3C_81F3,
                0xFF29_65D8,
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + 2,
                item.y + 1,
                (item.w - 4).max(0),
                1,
                0xFF6E_A5FA,
            );
            stroke_rounded_rect(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, 3, 0xFF1E_52B7);
        }
        TaskbarItemState::RunningActive => {
            // Darker sunken Luna blue window button.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                3,
                0xFF19_4BA8,
                0xFF1E_58C0,
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + 2,
                item.y + 1,
                (item.w - 4).max(0),
                1,
                0xFF12_3A82,
            );
            stroke_rounded_rect(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, 3, 0xFF10_367A);
        }
        TaskbarItemState::RunningHovered => {
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                3,
                0xFF56_96FF,
                0xFF3A_7EEB,
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + 2,
                item.y + 1,
                (item.w - 4).max(0),
                1,
                0xFF8C_C0FF,
            );
            stroke_rounded_rect(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, 3, 0xFF26_5EC7);
        }
        TaskbarItemState::RunningPressed => {
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                3,
                0xFF15_4296,
                0xFF19_4BA8,
            );
            stroke_rounded_rect(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, 3, 0xFF0E_2E6A);
        }
        TaskbarItemState::Flashing => {
            // Iconic XP Luna orange flashing button.
            fill_rounded_rect_gradient(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                3,
                0xFFF7_A83B,
                0xFFC8_5A08,
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + 2,
                item.y + 1,
                (item.w - 4).max(0),
                1,
                0xFFFF_CF78,
            );
            stroke_rounded_rect(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, 3, 0xFFA8_4905);
        }
    }

    let shift = if matches!(
        item.state,
        TaskbarItemState::RunningActive | TaskbarItemState::RunningPressed
    ) {
        1
    } else {
        0
    };
    let ix = if item.w >= icon_sz + 16 {
        item.x + 6 + shift
    } else {
        item.x + (item.w - icon_sz) / 2 + shift
    };
    let iy = item.y + (item.h - icon_sz) / 2 + shift;
    blit_icon_rgba_into_argb32(
        fb,
        fb_w,
        fb_h,
        item.icon_rgba,
        item.icon_w,
        item.icon_h,
        ix,
        iy,
        icon_sz,
        icon_sz,
    );
}

/// Classic (Win 95 / 98 / ME / NT 4.0 / 2000) Quick Launch & 3D bevel button rendering.
fn render_classic_item(fb: &mut [u32], fb_w: u32, fb_h: u32, item: &TaskbarItemRenderParams<'_>) {
    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);
    let face = if matches!(item.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
        0xFFD4_D0C8
    } else {
        0xFFC0_C0C0
    };

    match item.state {
        TaskbarItemState::PinnedClosed => {
            // Quick Launch icon at rest: ZERO border, ZERO fill.
            let ix = item.x + (item.w - icon_sz) / 2;
            let iy = item.y + (item.h - icon_sz) / 2;
            blit_icon_rgba_into_argb32(
                fb,
                fb_w,
                fb_h,
                item.icon_rgba,
                item.icon_w,
                item.icon_h,
                ix,
                iy,
                icon_sz,
                icon_sz,
            );
            return;
        }
        TaskbarItemState::PinnedHovered => {
            // Quick Launch hover: 1px raised 3D bevel.
            fill_rect_blend(fb, fb_w, fb_h, item.x, item.y, item.w, 1, 0xFFFF_FFFF);
            fill_rect_blend(fb, fb_w, fb_h, item.x, item.y, 1, item.h, 0xFFFF_FFFF);
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y + item.h - 1,
                item.w,
                1,
                0xFF80_8080,
            );
            fill_rect_blend(
                fb,
                fb_w,
                fb_h,
                item.x + item.w - 1,
                item.y,
                1,
                item.h,
                0xFF80_8080,
            );
            let ix = item.x + (item.w - icon_sz) / 2;
            let iy = item.y + (item.h - icon_sz) / 2;
            blit_icon_rgba_into_argb32(
                fb,
                fb_w,
                fb_h,
                item.icon_rgba,
                item.icon_w,
                item.icon_h,
                ix,
                iy,
                icon_sz,
                icon_sz,
            );
            return;
        }
        TaskbarItemState::RunningInactive => {
            draw_classic_bevel_button(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, false, false, face);
        }
        TaskbarItemState::RunningActive => {
            // Sunken pressed dithered 3D bevel.
            draw_classic_bevel_button(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, true, true, face);
        }
        TaskbarItemState::RunningHovered => {
            draw_classic_bevel_button(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                false,
                false,
                0xFFDC_D8D0,
            );
        }
        TaskbarItemState::RunningPressed => {
            draw_classic_bevel_button(fb, fb_w, fb_h, item.x, item.y, item.w, item.h, true, false, face);
        }
        TaskbarItemState::Flashing => {
            draw_classic_bevel_button(
                fb,
                fb_w,
                fb_h,
                item.x,
                item.y,
                item.w,
                item.h,
                false,
                false,
                0xFF0A_246A,
            );
        }
    }

    let shift = if matches!(
        item.state,
        TaskbarItemState::RunningActive | TaskbarItemState::RunningPressed
    ) {
        1
    } else {
        0
    };
    let ix = if item.w >= icon_sz + 14 {
        item.x + 4 + shift
    } else {
        item.x + (item.w - icon_sz) / 2 + shift
    };
    let iy = item.y + (item.h - icon_sz) / 2 + shift;
    blit_icon_rgba_into_argb32(
        fb,
        fb_w,
        fb_h,
        item.icon_rgba,
        item.icon_w,
        item.icon_h,
        ix,
        iy,
        icon_sz,
        icon_sz,
    );
}

// ============================================================================
// Taskbar Interaction Logic: Click-to-Minimize/Restore & Jump Lists
// ============================================================================

/// Mouse button pressed on a taskbar item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

/// One entry inside a Jump List or Classic/XP System Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMenuItem {
    pub id: String,
    pub label: String,
    pub enabled: bool,
    pub is_separator: bool,
    pub is_section_header: bool,
}

impl ContextMenuItem {
    pub fn action(id: &str, label: &str, enabled: bool) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            enabled,
            is_separator: false,
            is_section_header: false,
        }
    }

    pub fn header(id: &str, label: &str) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            enabled: false,
            is_separator: false,
            is_section_header: true,
        }
    }

    pub fn separator() -> Self {
        Self {
            id: "sep".to_string(),
            label: String::new(),
            enabled: false,
            is_separator: true,
            is_section_header: false,
        }
    }
}

/// Per-edition taskbar item right-click menu payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContextMenuKind {
    /// Windows 7 / 8 / 8.1 / 10 / 11 Jump List.
    JumpList(Vec<ContextMenuItem>),
    /// Classic (95/98/ME/NT4/2000) / XP / Vista System Menu.
    SystemMenu(Vec<ContextMenuItem>),
}

/// Action returned by [`handle_taskbar_item_click`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskbarAction {
    Launch(String),
    FocusOrRestore(u64),
    Minimize(u64),
    CycleOrShowThumbnails(String),
    OpenContextMenu(ContextMenuKind),
    LaunchNewInstance(String),
    None,
}

/// Complete state of a taskbar item when a mouse click arrives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarClickContext {
    pub edition: WindowsEdition,
    pub app_id: String,
    pub app_name: String,
    pub state: TaskbarItemState,
    pub is_pinned: bool,
    pub is_minimized: bool,
    pub is_maximized: bool,
    /// Open window handles grouped under this taskbar button.
    pub window_ids: Vec<u64>,
    /// Currently foreground window handle (if any).
    pub active_window_id: Option<u64>,
    /// Optional Jump List "Recent" items.
    pub recent_items: Vec<String>,
    /// Optional Jump List "Tasks" items.
    pub tasks: Vec<String>,
}

/// Builds the exact Windows 7/8/10/11 Jump List menu entries for an item.
fn build_jump_list_menu(ctx: &TaskbarClickContext) -> Vec<ContextMenuItem> {
    let mut items = Vec::new();
    let mut has_upper_section = false;

    if !ctx.recent_items.is_empty() {
        items.push(ContextMenuItem::header("section_recent", "Recent"));
        for (i, rec) in ctx.recent_items.iter().enumerate() {
            let id = alloc::format!("recent_{i}");
            items.push(ContextMenuItem::action(&id, rec, true));
        }
        has_upper_section = true;
    }

    if !ctx.tasks.is_empty() {
        if has_upper_section {
            items.push(ContextMenuItem::separator());
        }
        items.push(ContextMenuItem::header("section_tasks", "Tasks"));
        for (i, task) in ctx.tasks.iter().enumerate() {
            let id = alloc::format!("task_{i}");
            items.push(ContextMenuItem::action(&id, task, true));
        }
        has_upper_section = true;
    }

    if has_upper_section {
        items.push(ContextMenuItem::separator());
    }

    let app_label = if ctx.app_name.is_empty() {
        ctx.app_id.as_str()
    } else {
        ctx.app_name.as_str()
    };
    items.push(ContextMenuItem::action("launch_app", app_label, true));

    if ctx.is_pinned {
        let unpin_label = if ctx.edition == WindowsEdition::Win7 {
            "Unpin this program from taskbar"
        } else {
            "Unpin from taskbar"
        };
        items.push(ContextMenuItem::action("unpin", unpin_label, true));
    } else {
        let pin_label = if ctx.edition == WindowsEdition::Win7 {
            "Pin this program to taskbar"
        } else {
            "Pin to taskbar"
        };
        items.push(ContextMenuItem::action("pin", pin_label, true));
    }

    if ctx.window_ids.len() == 1 {
        items.push(ContextMenuItem::action("close_window", "Close window", true));
    } else if ctx.window_ids.len() >= 2 {
        items.push(ContextMenuItem::action(
            "close_all_windows",
            "Close all windows",
            true,
        ));
    }

    items
}

/// Builds the exact Classic / XP System Menu entries for a running window button
/// (or Quick Launch shortcut menu if not running).
fn build_classic_system_menu(ctx: &TaskbarClickContext) -> Vec<ContextMenuItem> {
    if ctx.window_ids.is_empty() {
        return alloc::vec![
            ContextMenuItem::action("open", "Open", true),
            ContextMenuItem::separator(),
            ContextMenuItem::action("delete", "Delete", true),
            ContextMenuItem::action("properties", "Properties", true),
        ];
    }

    let can_restore = ctx.is_minimized || ctx.is_maximized;
    let can_move_or_size = !ctx.is_minimized && !ctx.is_maximized;
    let can_minimize = !ctx.is_minimized;
    let can_maximize = !ctx.is_maximized;

    alloc::vec![
        ContextMenuItem::action("sc_restore", "Restore", can_restore),
        ContextMenuItem::action("sc_move", "Move", can_move_or_size),
        ContextMenuItem::action("sc_size", "Size", can_move_or_size),
        ContextMenuItem::action("sc_minimize", "Minimize", can_minimize),
        ContextMenuItem::action("sc_maximize", "Maximize", can_maximize),
        ContextMenuItem::separator(),
        ContextMenuItem::action("sc_close", "Close", true),
    ]
}

/// Handles a click on a taskbar item with exact Windows toggle, grouping,
/// middle-click launch, and per-edition Jump List / System Menu behavior.
pub fn handle_taskbar_item_click(
    ctx: &TaskbarClickContext,
    button: MouseButton,
) -> TaskbarAction {
    match button {
        MouseButton::Right => {
            if ctx.edition.uses_jump_list() {
                TaskbarAction::OpenContextMenu(ContextMenuKind::JumpList(build_jump_list_menu(
                    ctx,
                )))
            } else {
                TaskbarAction::OpenContextMenu(ContextMenuKind::SystemMenu(
                    build_classic_system_menu(ctx),
                ))
            }
        }
        MouseButton::Middle => {
            if ctx.edition.uses_jump_list() {
                TaskbarAction::LaunchNewInstance(ctx.app_id.clone())
            } else {
                TaskbarAction::None
            }
        }
        MouseButton::Left => {
            if matches!(
                ctx.state,
                TaskbarItemState::PinnedClosed | TaskbarItemState::PinnedHovered
            ) || ctx.window_ids.is_empty()
            {
                return TaskbarAction::Launch(ctx.app_id.clone());
            }

            if ctx.window_ids.len() >= 2 {
                return TaskbarAction::CycleOrShowThumbnails(ctx.app_id.clone());
            }

            let window_id = ctx.window_ids[0];
            let is_already_active = (ctx.state == TaskbarItemState::RunningActive
                || ctx.active_window_id == Some(window_id))
                && !ctx.is_minimized;

            if is_already_active {
                TaskbarAction::Minimize(window_id)
            } else {
                TaskbarAction::FocusOrRestore(window_id)
            }
        }
    }
}

// ============================================================================
// Captured Draw Calls IR (`emit_taskbar_item_draw_calls`)
// ============================================================================

/// Structured draw-call IR for taskbar item parity verification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrawCall {
    FillRect {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        argb: u32,
    },
    StrokeRect {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        thickness: i32,
        argb: u32,
    },
    RoundedRect {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        radius: i32,
        fill_argb: u32,
        border_argb: u32,
    },
    GradientFill {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        top_argb: u32,
        bottom_argb: u32,
    },
    RadialGlow {
        cx: i32,
        cy: i32,
        radius: i32,
        color_argb: u32,
        peak_alpha: u8,
        clip_x: i32,
        clip_y: i32,
        clip_w: i32,
        clip_h: i32,
    },
    Bevel3D {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        sunken: bool,
        dithered: bool,
        face_argb: u32,
    },
    DrawThemeBackground {
        class_name: String,
        part_id: i32,
        state_id: i32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    },
    StackTabEdge {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        layer_index: u32,
        argb: u32,
    },
    IndicatorPill {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        radius: i32,
        argb: u32,
    },
    DrawIcon {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        icon_id: String,
    },
    DrawText {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        text: String,
        argb: u32,
    },
}

impl DrawCall {
    /// Returns true if this draw call paints any box, border, background fill,
    /// theme chrome, stack edge, or running-state indicator.
    ///
    /// Used by parity assertions to guarantee `PinnedClosed` on Win 7/8/10/11
    /// emits zero box/border calls.
    pub const fn is_border_or_box(&self) -> bool {
        matches!(
            self,
            DrawCall::FillRect { .. }
                | DrawCall::StrokeRect { .. }
                | DrawCall::RoundedRect { .. }
                | DrawCall::GradientFill { .. }
                | DrawCall::Bevel3D { .. }
                | DrawCall::DrawThemeBackground { .. }
                | DrawCall::StackTabEdge { .. }
                | DrawCall::IndicatorPill { .. }
        )
    }
}

/// Emits the exact sequence of [`DrawCall`] IR operations for any Windows
/// edition and [`TaskbarItemState`].
pub fn emit_taskbar_item_draw_calls(item: &TaskbarItemRenderParams<'_>) -> Vec<DrawCall> {
    let mut calls = Vec::new();
    if item.w <= 0 || item.h <= 0 {
        return calls;
    }

    let icon_sz = item.edition.default_icon_size().min(item.w).min(item.h);
    let accent = 0xFF00_0000 | (item.accent_argb & 0x00FF_FFFF);

    // PinnedClosed on EVERY edition draws ONLY the bare centered icon with
    // zero border, zero box, zero fill, and zero indicator!
    if item.state == TaskbarItemState::PinnedClosed {
        calls.push(DrawCall::DrawIcon {
            x: item.x + (item.w - icon_sz) / 2,
            y: item.y + (item.h - icon_sz) / 2,
            w: icon_sz,
            h: icon_sz,
            icon_id: item.icon_id.to_string(),
        });
        return calls;
    }

    if item.edition.is_aero() {
        let dominant = compute_dominant_icon_color(item.icon_rgba);
        let clamped_cx = item.cursor_x.clamp(item.x, item.x + item.w - 1);
        let item_bottom = item.y + item.h - 1;

        if item.state == TaskbarItemState::PinnedHovered {
            // NO box border: radial dominant-color hot-tracking glow + icon.
            calls.push(DrawCall::RadialGlow {
                cx: clamped_cx,
                cy: item_bottom,
                radius: (item.w.max(item.h) * 3) / 4,
                color_argb: dominant,
                peak_alpha: 175,
                clip_x: item.x,
                clip_y: item.y,
                clip_w: item.w,
                clip_h: item.h,
            });
            calls.push(DrawCall::DrawIcon {
                x: item.x + (item.w - icon_sz) / 2,
                y: item.y + (item.h - icon_sz) / 2,
                w: icon_sz,
                h: icon_sz,
                icon_id: item.icon_id.to_string(),
            });
            return calls;
        }

        let stack_layers: u32 = if item.window_count >= 3 {
            2
        } else if item.window_count == 2 {
            1
        } else {
            0
        };
        let pill_w = (item.w - (stack_layers as i32 * 2)).max(8);

        for layer in 1..=stack_layers {
            calls.push(DrawCall::StackTabEdge {
                x: item.x + pill_w + (layer as i32 - 1) * 2,
                y: item.y + 1,
                w: 2,
                h: (item.h - 2).max(2),
                layer_index: layer,
                argb: argb(140, 0x18, 0x24, 0x30),
            });
        }

        let theme_state_id = match item.state {
            TaskbarItemState::RunningInactive => 1,
            TaskbarItemState::RunningHovered => 2,
            TaskbarItemState::RunningActive => 3,
            TaskbarItemState::RunningPressed => 4,
            TaskbarItemState::Flashing => 5,
            _ => 1,
        };
        calls.push(DrawCall::DrawThemeBackground {
            class_name: "TaskBand2::TaskBand".to_string(),
            part_id: 1,
            state_id: theme_state_id,
            x: item.x,
            y: item.y,
            w: pill_w,
            h: item.h,
        });

        let (fill_argb, border_argb) = match item.state {
            TaskbarItemState::RunningInactive => {
                (argb(48, 232, 244, 255), argb(140, 0x18, 0x24, 0x30))
            }
            TaskbarItemState::RunningActive => {
                (argb(122, 224, 242, 255), argb(165, 0x14, 0x20, 0x2C))
            }
            TaskbarItemState::RunningHovered => {
                (argb(104, 228, 244, 255), argb(160, 0x14, 0x20, 0x2C))
            }
            TaskbarItemState::RunningPressed => {
                (argb(96, 184, 214, 240), argb(185, 0x10, 0x1A, 0x24))
            }
            TaskbarItemState::Flashing => (argb(220, 0xF5, 0x92, 0x24), argb(175, 0x6E, 0x30, 0x05)),
            _ => (0, 0),
        };
        calls.push(DrawCall::RoundedRect {
            x: item.x,
            y: item.y,
            w: pill_w,
            h: item.h,
            radius: 3,
            fill_argb,
            border_argb,
        });

        if matches!(
            item.state,
            TaskbarItemState::RunningHovered | TaskbarItemState::RunningPressed
        ) {
            calls.push(DrawCall::RadialGlow {
                cx: clamped_cx.clamp(item.x, item.x + pill_w - 1),
                cy: item_bottom,
                radius: (pill_w.max(item.h) * 4) / 5,
                color_argb: dominant,
                peak_alpha: if item.state == TaskbarItemState::RunningHovered {
                    195
                } else {
                    155
                },
                clip_x: item.x + 1,
                clip_y: item.y + 1,
                clip_w: (pill_w - 2).max(1),
                clip_h: (item.h - 2).max(1),
            });
        }

        let shift = if item.state == TaskbarItemState::RunningPressed {
            1
        } else {
            0
        };
        calls.push(DrawCall::DrawIcon {
            x: item.x + (pill_w - icon_sz) / 2 + shift,
            y: item.y + (item.h - icon_sz) / 2 + shift,
            w: icon_sz,
            h: icon_sz,
            icon_id: item.icon_id.to_string(),
        });
        return calls;
    }

    if item.edition.is_win8() {
        let has_stack = item.state.is_running() && item.window_count >= 2;
        let stack_w = if has_stack {
            if item.window_count >= 3 { 4 } else { 2 }
        } else {
            0
        };
        let main_w = (item.w - stack_w).max(4);
        let fill = match item.state {
            TaskbarItemState::PinnedHovered => argb(26, 255, 255, 255),
            TaskbarItemState::RunningInactive => argb(36, 255, 255, 255),
            TaskbarItemState::RunningActive => argb(82, 255, 255, 255),
            TaskbarItemState::RunningHovered => argb(102, 255, 255, 255),
            TaskbarItemState::RunningPressed => argb(62, 255, 255, 255),
            TaskbarItemState::Flashing => argb(216, 0xE8, 0x6F, 0x18),
            TaskbarItemState::PinnedClosed => unreachable!(),
        };
        calls.push(DrawCall::FillRect {
            x: item.x,
            y: item.y,
            w: main_w,
            h: item.h,
            argb: fill,
        });
        if has_stack {
            let layers: u32 = if item.window_count >= 3 { 2 } else { 1 };
            for layer in 1..=layers {
                calls.push(DrawCall::StackTabEdge {
                    x: item.x + main_w + (layer as i32 - 1) * 2,
                    y: item.y + 1,
                    w: 2,
                    h: (item.h - 2).max(1),
                    layer_index: layer,
                    argb: argb(72, 255, 255, 255),
                });
            }
        }
        calls.push(DrawCall::DrawIcon {
            x: item.x + (main_w - icon_sz) / 2,
            y: item.y + (item.h - icon_sz) / 2,
            w: icon_sz,
            h: icon_sz,
            icon_id: item.icon_id.to_string(),
        });
        return calls;
    }

    if item.edition.is_win10() {
        let underline_y = item.y + item.h - 2;
        match item.state {
            TaskbarItemState::PinnedHovered => {
                calls.push(DrawCall::FillRect {
                    x: item.x,
                    y: item.y,
                    w: item.w,
                    h: item.h,
                    argb: argb(26, 255, 255, 255),
                });
            }
            TaskbarItemState::RunningInactive => {
                let uw = (item.w - 8).max(4);
                calls.push(DrawCall::IndicatorPill {
                    x: item.x + (item.w - uw) / 2,
                    y: underline_y,
                    w: uw,
                    h: 2,
                    radius: 0,
                    argb: accent,
                });
            }
            TaskbarItemState::RunningActive
            | TaskbarItemState::RunningHovered
            | TaskbarItemState::RunningPressed => {
                let fill_alpha = match item.state {
                    TaskbarItemState::RunningActive => 31,
                    TaskbarItemState::RunningHovered => 46,
                    _ => 20,
                };
                calls.push(DrawCall::FillRect {
                    x: item.x,
                    y: item.y,
                    w: item.w,
                    h: item.h,
                    argb: argb(fill_alpha, 255, 255, 255),
                });
                calls.push(DrawCall::IndicatorPill {
                    x: item.x,
                    y: underline_y,
                    w: item.w,
                    h: 2,
                    radius: 0,
                    argb: accent,
                });
            }
            TaskbarItemState::Flashing => {
                calls.push(DrawCall::FillRect {
                    x: item.x,
                    y: item.y,
                    w: item.w,
                    h: item.h,
                    argb: argb(216, 0xE8, 0x6F, 0x18),
                });
                calls.push(DrawCall::IndicatorPill {
                    x: item.x,
                    y: underline_y,
                    w: item.w,
                    h: 2,
                    radius: 0,
                    argb: 0xFFFF_B040,
                });
            }
            TaskbarItemState::PinnedClosed => unreachable!(),
        }
        if item.state.is_running() && item.window_count >= 2 {
            calls.push(DrawCall::StackTabEdge {
                x: item.x + item.w - 2,
                y: item.y + 4,
                w: 2,
                h: (item.h - 8).max(2),
                layer_index: 1,
                argb: argb(56, 255, 255, 255),
            });
        }
        calls.push(DrawCall::DrawIcon {
            x: item.x + (item.w - icon_sz) / 2,
            y: item.y + (item.h - icon_sz) / 2,
            w: icon_sz,
            h: icon_sz,
            icon_id: item.icon_id.to_string(),
        });
        return calls;
    }

    if item.edition.is_win11() {
        let pill_y = item.y + item.h - 5;
        let card_x = item.x + 2;
        let card_y = item.y + 2;
        let card_w = (item.w - 4).max(4);
        let card_h = (item.h - 4).max(4);
        match item.state {
            TaskbarItemState::PinnedHovered => {
                calls.push(DrawCall::RoundedRect {
                    x: card_x,
                    y: card_y,
                    w: card_w,
                    h: card_h,
                    radius: 4,
                    fill_argb: argb(18, 255, 255, 255),
                    border_argb: argb(26, 255, 255, 255),
                });
            }
            TaskbarItemState::RunningInactive => {
                let pw = 6.min(item.w);
                calls.push(DrawCall::IndicatorPill {
                    x: item.x + (item.w - pw) / 2,
                    y: pill_y,
                    w: pw,
                    h: 3,
                    radius: 1,
                    argb: argb(215, 0x90, 0x9A, 0xA6),
                });
            }
            TaskbarItemState::RunningActive
            | TaskbarItemState::RunningHovered
            | TaskbarItemState::RunningPressed => {
                let (fill_a, pill_w) = match item.state {
                    TaskbarItemState::RunningActive => (25, 16.min(item.w)),
                    TaskbarItemState::RunningHovered => (32, 16.min(item.w)),
                    _ => (16, 12.min(item.w)),
                };
                calls.push(DrawCall::RoundedRect {
                    x: card_x,
                    y: card_y,
                    w: card_w,
                    h: card_h,
                    radius: 4,
                    fill_argb: argb(fill_a, 255, 255, 255),
                    border_argb: argb(34, 255, 255, 255),
                });
                calls.push(DrawCall::IndicatorPill {
                    x: item.x + (item.w - pill_w) / 2,
                    y: pill_y,
                    w: pill_w,
                    h: 3,
                    radius: 1,
                    argb: accent,
                });
            }
            TaskbarItemState::Flashing => {
                calls.push(DrawCall::RoundedRect {
                    x: card_x,
                    y: card_y,
                    w: card_w,
                    h: card_h,
                    radius: 4,
                    fill_argb: argb(68, 0xFF, 0x99, 0x00),
                    border_argb: argb(96, 0xFF, 0xB8, 0x4D),
                });
                let pw = 16.min(item.w);
                calls.push(DrawCall::IndicatorPill {
                    x: item.x + (item.w - pw) / 2,
                    y: pill_y,
                    w: pw,
                    h: 3,
                    radius: 1,
                    argb: 0xFFFF_9900,
                });
            }
            TaskbarItemState::PinnedClosed => unreachable!(),
        }
        if item.state.is_running() && item.window_count >= 2 {
            calls.push(DrawCall::StackTabEdge {
                x: item.x + item.w - 2,
                y: card_y + 3,
                w: 2,
                h: (card_h - 6).max(2),
                layer_index: 1,
                argb: argb(52, 255, 255, 255),
            });
        }
        calls.push(DrawCall::DrawIcon {
            x: item.x + (item.w - icon_sz) / 2,
            y: item.y + (item.h - icon_sz) / 2,
            w: icon_sz,
            h: icon_sz,
            icon_id: item.icon_id.to_string(),
        });
        return calls;
    }

    if item.edition.is_xp() {
        if item.state == TaskbarItemState::PinnedHovered {
            calls.push(DrawCall::RoundedRect {
                x: item.x,
                y: item.y,
                w: item.w,
                h: item.h,
                radius: 2,
                fill_argb: argb(105, 0x52, 0x94, 0xF5),
                border_argb: argb(210, 0x9C, 0xCC, 0xFF),
            });
        } else {
            let (top, bottom, state_id) = match item.state {
                TaskbarItemState::RunningInactive => (0xFF3C_81F3, 0xFF29_65D8, 1),
                TaskbarItemState::RunningHovered => (0xFF56_96FF, 0xFF3A_7EEB, 2),
                TaskbarItemState::RunningActive => (0xFF19_4BA8, 0xFF1E_58C0, 3),
                TaskbarItemState::RunningPressed => (0xFF15_4296, 0xFF19_4BA8, 4),
                TaskbarItemState::Flashing => (0xFFF7_A83B, 0xFFC8_5A08, 5),
                _ => (0xFF3C_81F3, 0xFF29_65D8, 1),
            };
            calls.push(DrawCall::DrawThemeBackground {
                class_name: "TaskBand::Toolbar".to_string(),
                part_id: 1,
                state_id,
                x: item.x,
                y: item.y,
                w: item.w,
                h: item.h,
            });
            calls.push(DrawCall::GradientFill {
                x: item.x,
                y: item.y,
                w: item.w,
                h: item.h,
                top_argb: top,
                bottom_argb: bottom,
            });
        }
        calls.push(DrawCall::DrawIcon {
            x: if item.w >= icon_sz + 16 {
                item.x + 6
            } else {
                item.x + (item.w - icon_sz) / 2
            },
            y: item.y + (item.h - icon_sz) / 2,
            w: icon_sz,
            h: icon_sz,
            icon_id: item.icon_id.to_string(),
        });
        if item.state.is_running() && !item.label.is_empty() {
            calls.push(DrawCall::DrawText {
                x: item.x + icon_sz + 10,
                y: item.y,
                w: (item.w - icon_sz - 14).max(0),
                h: item.h,
                text: item.label.to_string(),
                argb: 0xFFFF_FFFF,
            });
        }
        return calls;
    }

    // Classic (95/98/ME/NT4/2000)
    let face = if matches!(item.edition, WindowsEdition::Win2000 | WindowsEdition::WinMe) {
        0xFFD4_D0C8
    } else {
        0xFFC0_C0C0
    };
    if item.state == TaskbarItemState::PinnedHovered {
        calls.push(DrawCall::StrokeRect {
            x: item.x,
            y: item.y,
            w: item.w,
            h: item.h,
            thickness: 1,
            argb: 0xFFFF_FFFF,
        });
    } else {
        let sunken = matches!(
            item.state,
            TaskbarItemState::RunningActive | TaskbarItemState::RunningPressed
        );
        let dithered = item.state == TaskbarItemState::RunningActive;
        let btn_face = if item.state == TaskbarItemState::Flashing {
            0xFF0A_246A
        } else {
            face
        };
        calls.push(DrawCall::Bevel3D {
            x: item.x,
            y: item.y,
            w: item.w,
            h: item.h,
            sunken,
            dithered,
            face_argb: btn_face,
        });
    }
    calls.push(DrawCall::DrawIcon {
        x: if item.w >= icon_sz + 14 {
            item.x + 4
        } else {
            item.x + (item.w - icon_sz) / 2
        },
        y: item.y + (item.h - icon_sz) / 2,
        w: icon_sz,
        h: icon_sz,
        icon_id: item.icon_id.to_string(),
    });
    if item.state.is_running() && !item.label.is_empty() {
        calls.push(DrawCall::DrawText {
            x: item.x + icon_sz + 8,
            y: item.y,
            w: (item.w - icon_sz - 12).max(0),
            h: item.h,
            text: item.label.to_string(),
            argb: if item.state == TaskbarItemState::Flashing {
                0xFFFF_FFFF
            } else {
                0xFF00_0000
            },
        });
    }

    calls
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    /// Builds a solid colored RGBA8888 square icon with a 2px transparent
    /// border and a small white specular highlight in the top-left corner.
    fn make_test_icon(w: u32, h: u32, r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut out = vec![0u8; (w * h * 4) as usize];
        for y in 2..(h - 2) {
            for x in 2..(w - 2) {
                let idx = ((y * w + x) * 4) as usize;
                if x < 5 && y < 5 {
                    // White specular highlight that should not override dominant hue.
                    out[idx] = 250;
                    out[idx + 1] = 250;
                    out[idx + 2] = 250;
                    out[idx + 3] = 255;
                } else {
                    out[idx] = r;
                    out[idx + 1] = g;
                    out[idx + 2] = b;
                    out[idx + 3] = 255;
                }
            }
        }
        out
    }

    fn count_diff_pixels(a: &[u32], b: &[u32]) -> usize {
        a.iter().zip(b.iter()).filter(|(p, q)| p != q).count()
    }

    #[test]
    fn pinned_closed_leaves_border_pixels_untouched_across_modern_and_classic_editions() {
        let bg = 0xFF1A_2634u32;
        let fb_w = 80u32;
        let fb_h = 48u32;
        let icon = make_test_icon(32, 32, 30, 144, 255);

        let editions = [
            WindowsEdition::Win95,
            WindowsEdition::WinXp,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ];

        for edition in editions {
            let mut fb = vec![bg; (fb_w * fb_h) as usize];
            let mut item =
                TaskbarItemRenderParams::new(edition, TaskbarItemState::PinnedClosed, 10, 4, 60, 40);
            item.icon_rgba = &icon;
            item.icon_w = 32;
            item.icon_h = 32;

            render_taskbar_item_rgba32(&mut fb, fb_w, fb_h, &item);

            // Every pixel on the 1px outer perimeter of the item rect MUST be untouched.
            for x in item.x..(item.x + item.w) {
                let top_px = fb[(item.y as u32 * fb_w + x as u32) as usize];
                let bot_px = fb[((item.y + item.h - 1) as u32 * fb_w + x as u32) as usize];
                assert_eq!(
                    top_px, bg,
                    "{edition:?} PinnedClosed drew on top border at x={x}"
                );
                assert_eq!(
                    bot_px, bg,
                    "{edition:?} PinnedClosed drew on bottom border at x={x}"
                );
            }
            for y in item.y..(item.y + item.h) {
                let left_px = fb[(y as u32 * fb_w + item.x as u32) as usize];
                let right_px = fb[(y as u32 * fb_w + (item.x + item.w - 1) as u32) as usize];
                assert_eq!(
                    left_px, bg,
                    "{edition:?} PinnedClosed drew on left border at y={y}"
                );
                assert_eq!(
                    right_px, bg,
                    "{edition:?} PinnedClosed drew on right border at y={y}"
                );
            }

            // Center pixel must contain the rendered icon (not background).
            let center_px = fb[((item.y + item.h / 2) as u32 * fb_w + (item.x + item.w / 2) as u32)
                as usize];
            assert_ne!(
                center_px, bg,
                "{edition:?} PinnedClosed did not draw centered icon"
            );

            // Draw-call IR must emit ZERO border/box/fill/indicator calls!
            let calls = emit_taskbar_item_draw_calls(&item);
            assert!(
                calls.iter().all(|c| !c.is_border_or_box()),
                "{edition:?} PinnedClosed emitted forbidden border/box draw calls: {calls:?}"
            );
            assert_eq!(calls.len(), 1);
            assert!(matches!(calls[0], DrawCall::DrawIcon { .. }));
        }
    }

    #[test]
    fn running_active_differs_visibly_from_running_inactive_on_every_edition() {
        let bg = 0xFF1E_2836u32;
        let fb_w = 96u32;
        let fb_h = 48u32;
        let icon = make_test_icon(24, 24, 220, 180, 40);

        for edition in WindowsEdition::ALL {
            let mut fb_inactive = vec![bg; (fb_w * fb_h) as usize];
            let mut fb_active = vec![bg; (fb_w * fb_h) as usize];

            let mut item_in = TaskbarItemRenderParams::new(
                edition,
                TaskbarItemState::RunningInactive,
                8,
                4,
                60,
                40,
            );
            item_in.icon_rgba = &icon;
            item_in.icon_w = 24;
            item_in.icon_h = 24;

            let mut item_act = item_in.clone();
            item_act.state = TaskbarItemState::RunningActive;

            render_taskbar_item_rgba32(&mut fb_inactive, fb_w, fb_h, &item_in);
            render_taskbar_item_rgba32(&mut fb_active, fb_w, fb_h, &item_act);

            let diff = count_diff_pixels(&fb_inactive, &fb_active);
            assert!(
                diff > 20,
                "{edition:?}: RunningActive and RunningInactive should differ visibly (diff={diff})"
            );
        }
    }

    #[test]
    fn dominant_icon_color_picks_blue_for_blue_icon_and_gold_for_gold_icon() {
        let blue_icon = make_test_icon(32, 32, 24, 128, 245);
        let blue = compute_dominant_icon_color(&blue_icon);
        let (_, br, bg, bb) = unpack_argb(blue);
        assert!(
            bb > br && bb > bg && bb >= 200,
            "expected blue dominant color, got #{blue:08X}"
        );

        let gold_icon = make_test_icon(32, 32, 242, 196, 42);
        let gold = compute_dominant_icon_color(&gold_icon);
        let (_, gr, gg, gb) = unpack_argb(gold);
        assert!(
            gr >= 200 && gg >= 160 && gb < 100,
            "expected gold dominant color, got #{gold:08X}"
        );

        // Verify ARGB32 wrapper matches RGBA8888 extraction.
        let blue_argb_px: Vec<u32> = blue_icon
            .chunks_exact(4)
            .map(|c| argb(c[3], c[0], c[1], c[2]))
            .collect();
        assert_eq!(compute_dominant_icon_color_argb32(&blue_argb_px), blue);
    }

    #[test]
    fn win7_pinned_hovered_tracks_cursor_x_with_no_box_border() {
        let bg = 0xFF14_1E2Au32;
        let fb_w = 80u32;
        let fb_h = 48u32;
        let gold_icon = make_test_icon(32, 32, 245, 195, 35);

        let mut left_fb = vec![bg; (fb_w * fb_h) as usize];
        let mut right_fb = vec![bg; (fb_w * fb_h) as usize];

        let mut item_left = TaskbarItemRenderParams::new(
            WindowsEdition::Win7,
            TaskbarItemState::PinnedHovered,
            10,
            4,
            60,
            40,
        );
        item_left.icon_rgba = &gold_icon;
        item_left.icon_w = 32;
        item_left.icon_h = 32;
        item_left.cursor_x = 16;

        let mut item_right = item_left.clone();
        item_right.cursor_x = 64;

        render_taskbar_item_rgba32(&mut left_fb, fb_w, fb_h, &item_left);
        render_taskbar_item_rgba32(&mut right_fb, fb_w, fb_h, &item_right);

        // Left bottom pixel should be warmer/brighter when cursor is on the left.
        let left_probe_y = (item_left.y + item_left.h - 2) as u32;
        let left_probe_x = (item_left.x + 6) as u32;
        let (_, lr1, _, _) = unpack_argb(left_fb[(left_probe_y * fb_w + left_probe_x) as usize]);
        let (_, lr2, _, _) = unpack_argb(right_fb[(left_probe_y * fb_w + left_probe_x) as usize]);
        assert!(
            lr1 > lr2 + 20,
            "Win 7 hot-track glow should follow cursor_x (left_r={lr1}, right_r={lr2})"
        );

        // Draw calls for Win 7 PinnedHovered must emit RadialGlow + DrawIcon, zero box borders.
        let calls = emit_taskbar_item_draw_calls(&item_left);
        assert!(calls.iter().any(|c| matches!(c, DrawCall::RadialGlow { .. })));
        assert!(
            calls.iter().all(|c| !c.is_border_or_box()),
            "Win 7 PinnedHovered must not emit box borders: {calls:?}"
        );
    }

    #[test]
    fn win7_multi_window_stack_draws_layered_right_edges() {
        let bg = 0xFF18_2430u32;
        let fb_w = 80u32;
        let fb_h = 48u32;
        let icon = make_test_icon(32, 32, 60, 160, 240);

        let mut single_fb = vec![bg; (fb_w * fb_h) as usize];
        let mut double_fb = vec![bg; (fb_w * fb_h) as usize];
        let mut triple_fb = vec![bg; (fb_w * fb_h) as usize];

        let mut item1 = TaskbarItemRenderParams::new(
            WindowsEdition::Win7,
            TaskbarItemState::RunningInactive,
            10,
            4,
            60,
            40,
        );
        item1.icon_rgba = &icon;
        item1.icon_w = 32;
        item1.icon_h = 32;
        item1.window_count = 1;

        let mut item2 = item1.clone();
        item2.window_count = 2;

        let mut item3 = item1.clone();
        item3.window_count = 3;

        render_taskbar_item_rgba32(&mut single_fb, fb_w, fb_h, &item1);
        render_taskbar_item_rgba32(&mut double_fb, fb_w, fb_h, &item2);
        render_taskbar_item_rgba32(&mut triple_fb, fb_w, fb_h, &item3);

        assert!(count_diff_pixels(&single_fb, &double_fb) > 10);
        assert!(count_diff_pixels(&double_fb, &triple_fb) > 10);

        let calls2 = emit_taskbar_item_draw_calls(&item2);
        let calls3 = emit_taskbar_item_draw_calls(&item3);
        let stack_edges_2 = calls2
            .iter()
            .filter(|c| matches!(c, DrawCall::StackTabEdge { .. }))
            .count();
        let stack_edges_3 = calls3
            .iter()
            .filter(|c| matches!(c, DrawCall::StackTabEdge { .. }))
            .count();
        assert_eq!(stack_edges_2, 1);
        assert_eq!(stack_edges_3, 2);
    }

    #[test]
    fn click_to_minimize_restore_launch_group_and_context_menus() {
        // 1. Clicking PinnedClosed launches app.
        let pinned_ctx = TaskbarClickContext {
            edition: WindowsEdition::Win7,
            app_id: "notepad.exe".to_string(),
            app_name: "Notepad".to_string(),
            state: TaskbarItemState::PinnedClosed,
            is_pinned: true,
            is_minimized: false,
            is_maximized: false,
            window_ids: Vec::new(),
            active_window_id: None,
            recent_items: vec!["notes.txt".to_string()],
            tasks: vec!["New Document".to_string()],
        };
        assert_eq!(
            handle_taskbar_item_click(&pinned_ctx, MouseButton::Left),
            TaskbarAction::Launch("notepad.exe".to_string())
        );

        // 2. Clicking RunningInactive focuses/restores window.
        let mut running_ctx = pinned_ctx.clone();
        running_ctx.state = TaskbarItemState::RunningInactive;
        running_ctx.window_ids = vec![0x1001];
        assert_eq!(
            handle_taskbar_item_click(&running_ctx, MouseButton::Left),
            TaskbarAction::FocusOrRestore(0x1001)
        );

        // 3. Clicking ALREADY RunningActive (non-minimized) minimizes it (exact Windows toggle).
        running_ctx.state = TaskbarItemState::RunningActive;
        running_ctx.active_window_id = Some(0x1001);
        assert_eq!(
            handle_taskbar_item_click(&running_ctx, MouseButton::Left),
            TaskbarAction::Minimize(0x1001)
        );

        // 4. Clicking minimized window restores it even if marked active.
        running_ctx.is_minimized = true;
        assert_eq!(
            handle_taskbar_item_click(&running_ctx, MouseButton::Left),
            TaskbarAction::FocusOrRestore(0x1001)
        );

        // 5. Clicking multi-window group cycles or shows thumbnails.
        running_ctx.is_minimized = false;
        running_ctx.window_ids = vec![0x1001, 0x1002];
        assert_eq!(
            handle_taskbar_item_click(&running_ctx, MouseButton::Left),
            TaskbarAction::CycleOrShowThumbnails("notepad.exe".to_string())
        );

        // 6. Right-clicking Win 7 item opens Jump List with Recent, Tasks, App Name, Unpin, Close all.
        match handle_taskbar_item_click(&running_ctx, MouseButton::Right) {
            TaskbarAction::OpenContextMenu(ContextMenuKind::JumpList(items)) => {
                assert!(items.iter().any(|i| i.label == "Recent" && i.is_section_header));
                assert!(items.iter().any(|i| i.label == "notes.txt"));
                assert!(items.iter().any(|i| i.label == "Tasks" && i.is_section_header));
                assert!(items.iter().any(|i| i.label == "New Document"));
                assert!(items.iter().any(|i| i.label == "Notepad"));
                assert!(items.iter().any(|i| i.id == "unpin"));
                assert!(items.iter().any(|i| i.label == "Close all windows"));
            }
            other => panic!("expected Win 7 JumpList, got {other:?}"),
        }

        // 7. Right-clicking Classic/XP running window opens System Menu.
        let mut xp_ctx = running_ctx.clone();
        xp_ctx.edition = WindowsEdition::WinXp;
        xp_ctx.window_ids = vec![0x2001];
        match handle_taskbar_item_click(&xp_ctx, MouseButton::Right) {
            TaskbarAction::OpenContextMenu(ContextMenuKind::SystemMenu(items)) => {
                let labels: Vec<&str> = items
                    .iter()
                    .filter(|i| !i.is_separator)
                    .map(|i| i.label.as_str())
                    .collect();
                assert_eq!(
                    labels,
                    vec!["Restore", "Move", "Size", "Minimize", "Maximize", "Close"]
                );
            }
            other => panic!("expected XP SystemMenu, got {other:?}"),
        }
    }

    #[test]
    fn exhaustive_edition_state_matrix_renders_and_emits_cleanly() {
        let bg = 0xFF20_2830u32;
        let icon = make_test_icon(24, 24, 80, 180, 90);
        for edition in WindowsEdition::ALL {
            for state in TaskbarItemState::ALL {
                let mut fb = vec![bg; 80 * 48];
                let mut item = TaskbarItemRenderParams::new(edition, state, 4, 4, 60, 40);
                item.icon_rgba = &icon;
                item.icon_w = 24;
                item.icon_h = 24;
                item.label = "Explorer";
                render_taskbar_item_rgba32(&mut fb, 80, 48, &item);
                let calls = emit_taskbar_item_draw_calls(&item);
                assert!(
                    calls.iter().any(|c| matches!(c, DrawCall::DrawIcon { .. })),
                    "{edition:?} {state:?} must emit DrawIcon"
                );
            }
        }
    }
}
