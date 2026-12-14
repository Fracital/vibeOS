#![forbid(unsafe_code)]

//! Open-Shell-Menu Skin Parser, Evaluator, Menu Engine, and vibeDOS
//! Win32/Shell Compatibility Layer.
//!
//! Grounded in the real C++ source of Open-Shell-Menu (`StartMenuDLL`,
//! `ClassicExplorer`, `ClassicIE`, and `Src/Skins/`):
//! 1. `.skin` / `.skin7` parser and evaluator (`OpenShellSkin`, `SkinStyle`:
//!    `Classic`, `WinXpLuna`, `Win7Aero`, `Win8Metro`, `Win10Fluent`) with
//!    9-slice and 9x6 bitmap margins, conditional `[OPT AND NOT OPT2]` sections,
//!    DPI-scaled font specs, text shadow offsets, Win7 ordinal-127 DWM glass
//!    colorization, 3-channel RGB mask tinting, and FakeGlass alpha remapping.
//! 2. `OpenShellMenuEngine`: cascading submenu stack with quintic ease-out
//!    slide animation, Jump List pinning/unpinning with FNV-1a deduplication,
//!    and live search ranking (`Prefix` > `WordBoundary` > `Substring` >
//!    `Keyword`, boosted by launch history).
//! 3. `Win32CompatLayer`: pure-Rust compatibility hooks for
//!    `SHGetKnownFolderPath`, `IStartMenuPinnedList`,
//!    `DwmEnableBlurBehindWindow`, `SetWindowCompositionAttribute`, and
//!    `OpenThemeData` / `CloseThemeData`.
//!
//! Pure Rust (`core` + `alloc` only, zero `std::` imports, `#![forbid(unsafe_code)]`).

extern crate alloc;

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// FNV-1a 32-bit offset basis matching Open-Shell's `FNV_HASH0`.
const FNV_HASH0: u32 = 0x811C_9DC5;
const FNV_PRIME: u32 = 0x0100_0193;

/// Computes a case-insensitive ASCII FNV-1a 32-bit hash for path/link deduplication.
pub fn fnv1a_upper(s: &str, seed: u32) -> u32 {
    let mut h = seed;
    for b in s.bytes() {
        let up = if b.is_ascii_lowercase() { b - 32 } else { b };
        h ^= u32::from(up);
        h = h.wrapping_mul(FNV_PRIME);
    }
    h
}

/// Built-in Open-Shell visual styles matching `Src/Skins/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SkinStyle {
    Classic,
    WinXpLuna,
    Win7Aero,
    Win8Metro,
    Win10Fluent,
}

/// Menu opacity modes matching `MenuSkin::TOpacity` in `SkinManager.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkinOpacity {
    Solid,
    Region,
    Alpha,
    Glass,
    FullAlpha,
    FullGlass,
}

impl SkinOpacity {
    pub fn parse(s: &str) -> Option<Self> {
        let low = s.trim().to_ascii_lowercase();
        match low.as_str() {
            "solid" => Some(Self::Solid),
            "region" => Some(Self::Region),
            "alpha" => Some(Self::Alpha),
            "glass" => Some(Self::Glass),
            "fullalpha" => Some(Self::FullAlpha),
            "fullglass" => Some(Self::FullGlass),
            _ => None,
        }
    }

    pub fn is_glass(self) -> bool {
        matches!(self, Self::Glass | Self::FullGlass)
    }
}

/// Font style flags parsed by `MenuSkin::LoadSkinFont`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontStyle {
    Normal,
    Bold,
    Italic,
    BoldItalic,
}

/// Parsed skin font specification (`"Segoe UI", normal, -9, 100%`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkinFontSpec {
    pub family: String,
    pub style: FontStyle,
    pub point_size: i32,
    pub scale_pct: i32,
}

impl SkinFontSpec {
    pub fn new(family: &str, style: FontStyle, point_size: i32, scale_pct: i32) -> Self {
        Self {
            family: family.to_string(),
            style,
            point_size,
            scale_pct: scale_pct.clamp(0, 100),
        }
    }

    /// Parses Open-Shell font syntax: `"Font Name", normal|bold|italic|bold_italic, size[, scale%]`.
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("none") || trimmed.is_empty() {
            return None;
        }
        let mut parts = Vec::new();
        let mut cur = String::new();
        let mut in_quotes = false;
        for ch in trimmed.chars() {
            match ch {
                '"' => in_quotes = !in_quotes,
                ',' if !in_quotes => {
                    parts.push(cur.trim().to_string());
                    cur.clear();
                }
                _ => cur.push(ch),
            }
        }
        if !cur.trim().is_empty() {
            parts.push(cur.trim().to_string());
        }
        if parts.is_empty() {
            return None;
        }
        let family = parts[0].clone();
        let style = match parts
            .get(1)
            .map(|s| s.to_ascii_lowercase())
            .as_deref()
            .unwrap_or("normal")
        {
            "bold" => FontStyle::Bold,
            "italic" => FontStyle::Italic,
            "bold_italic" => FontStyle::BoldItalic,
            _ => FontStyle::Normal,
        };
        let point_size = parts
            .get(2)
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(-9);
        let scale_pct = parts
            .get(3)
            .and_then(|s| s.strip_suffix('%'))
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(100)
            .clamp(0, 100);
        Some(Self {
            family,
            style,
            point_size,
            scale_pct,
        })
    }

    /// Computes DPI-scaled pixel height using `MenuSkin::ScaleSkinElement` and `/ 72`.
    pub fn scaled_pixel_height(&self, dpi: i32) -> i32 {
        let scaled = scale_skin_element(self.point_size * 96, self.scale_pct, dpi);
        scaled / 72
    }
}

/// Exact integer DPI scaling from `SkinManager.cpp:323-332`.
pub fn scale_skin_element(num: i32, scale_pct: i32, dpi: i32) -> i32 {
    let ddpi = dpi - 96;
    if ddpi <= 0 {
        return num;
    }
    let factor = 9600 + ddpi * scale_pct;
    if num < 0 {
        (num * factor - 4800) / 9600
    } else {
        (num * factor + 4800) / 9600
    }
}

/// Padding/margin rectangle with per-edge DPI scale percentages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SkinMargins {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub scale_pct: [i32; 4],
}

impl SkinMargins {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
            scale_pct: [100, 100, 100, 100],
        }
    }

    pub fn parse(raw: &str) -> Self {
        let mut nums = [0i32; 4];
        let mut scales = [100i32; 4];
        let mut num_idx = 0usize;
        let mut scale_idx = 0usize;
        for tok in raw.split([',', ' ', '\t']).filter(|t| !t.is_empty()) {
            if let Some(pct_str) = tok.strip_suffix('%') {
                if let Ok(pct) = pct_str.parse::<i32>() {
                    let clamped = pct.clamp(0, 100);
                    if scale_idx == 0 {
                        scales = [clamped; 4];
                    } else if scale_idx < 4 {
                        scales[scale_idx] = clamped;
                    }
                    scale_idx += 1;
                }
            } else if num_idx < 4 {
                if let Ok(v) = tok.parse::<i32>() {
                    nums[num_idx] = v;
                    num_idx += 1;
                }
            }
        }
        Self {
            left: nums[0],
            top: nums[1],
            right: nums[2],
            bottom: nums[3],
            scale_pct: scales,
        }
    }

    pub fn scaled(&self, dpi: i32) -> Self {
        Self {
            left: scale_skin_element(self.left, self.scale_pct[0], dpi),
            top: scale_skin_element(self.top, self.scale_pct[1], dpi),
            right: scale_skin_element(self.right, self.scale_pct[2], dpi),
            bottom: scale_skin_element(self.bottom, self.scale_pct[3], dpi),
            scale_pct: self.scale_pct,
        }
    }
}

/// 9-slice / 9x6 bitmap slice geometry from `SkinManager.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SliceMetrics {
    pub slices_x: [i32; 9],
    pub slices_x_len: usize,
    pub slices_y: [i32; 6],
    pub slices_y_len: usize,
}

impl SliceMetrics {
    pub const fn new_3x3(x: [i32; 3], y: [i32; 3]) -> Self {
        Self {
            slices_x: [x[0], x[1], x[2], 0, 0, 0, 0, 0, 0],
            slices_x_len: 3,
            slices_y: [y[0], y[1], y[2], 0, 0, 0],
            slices_y_len: 3,
        }
    }

    pub const fn new_6x3(x: [i32; 6], y: [i32; 3]) -> Self {
        Self {
            slices_x: [x[0], x[1], x[2], x[3], x[4], x[5], 0, 0, 0],
            slices_x_len: 6,
            slices_y: [y[0], y[1], y[2], 0, 0, 0],
            slices_y_len: 3,
        }
    }

    pub fn total_x(&self) -> i32 {
        self.slices_x[..self.slices_x_len].iter().sum()
    }

    pub fn total_y(&self) -> i32 {
        self.slices_y[..self.slices_y_len].iter().sum()
    }
}

/// Destination and source rectangle pair produced by 9-slice expansion.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NineSlicePatch {
    pub dst: [i32; 4], // x, y, w, h
    pub src: [i32; 4], // x, y, w, h
}

/// Computes the 9-slice patches matching `MarginsBlit` in `MenuPaint.cpp:188-226`.
/// Clamps edge margins when the destination box is smaller than `left + right` or `top + bottom`.
pub fn compute_nine_slice(
    src_w: i32,
    src_h: i32,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    margins: SkinMargins,
) -> Vec<NineSlicePatch> {
    if src_w <= 0 || src_h <= 0 || dst_w <= 0 || dst_h <= 0 {
        return Vec::new();
    }
    let dst_r = dst_x + dst_w;
    let dst_b = dst_y + dst_h;

    let x0a = dst_x;
    let mut x1a = (dst_x + margins.left).min(dst_r);
    let mut x2a = (dst_r - margins.right).max(dst_x);
    if x1a > x2a {
        let mid = (x1a + x2a) / 2;
        x1a = mid;
        x2a = mid;
    }
    let x3a = dst_r;

    let y0a = dst_y;
    let mut y1a = (dst_y + margins.top).min(dst_b);
    let mut y2a = (dst_b - margins.bottom).max(dst_y);
    if y1a > y2a {
        let mid = (y1a + y2a) / 2;
        y1a = mid;
        y2a = mid;
    }
    let y3a = dst_b;

    let xs_a = [x0a, x1a, x2a, x3a];
    let ys_a = [y0a, y1a, y2a, y3a];
    let src_left = margins.left.clamp(0, src_w);
    let src_right = (src_w - margins.right).clamp(src_left, src_w);
    let src_top = margins.top.clamp(0, src_h);
    let src_bottom = (src_h - margins.bottom).clamp(src_top, src_h);
    let xs_b = [0, src_left, src_right, src_w];
    let ys_b = [0, src_top, src_bottom, src_h];

    let mut out = Vec::with_capacity(9);
    for row in 0..3 {
        for col in 0..3 {
            let dw = xs_a[col + 1] - xs_a[col];
            let dh = ys_a[row + 1] - ys_a[row];
            let sw = xs_b[col + 1] - xs_b[col];
            let sh = ys_b[row + 1] - ys_b[row];
            if dw > 0 && dh > 0 && sw > 0 && sh > 0 {
                out.push(NineSlicePatch {
                    dst: [xs_a[col], ys_a[row], dw, dh],
                    src: [xs_b[col], ys_b[row], sw, sh],
                });
            }
        }
    }
    out
}

/// Computes 6x3 two-column slice patches matching Open-Shell's `Main_bitmap_slices_X`
/// and `Main_split_selection_slices_X` layout (`[L_edge, L_mid, L_sep, R_sep, R_mid, R_edge]`).
/// `split_x` is the x offset (relative to `dst_x`) dividing the left and right panes.
pub fn compute_split_slice(
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    split_x: i32,
    slices: SliceMetrics,
) -> Vec<NineSlicePatch> {
    if dst_w <= 0 || dst_h <= 0 || slices.slices_x_len < 6 || slices.slices_y_len < 3 {
        return Vec::new();
    }
    let sx = slices.slices_x;
    let sy = slices.slices_y;

    let clamped_split = split_x.clamp(0, dst_w);
    let split_abs = dst_x + clamped_split;
    let dst_r = dst_x + dst_w;
    let dst_b = dst_y + dst_h;

    // Left pane: [dst_x .. split_abs] with fixed edges sx[0] and sx[2].
    let mut lx1 = (dst_x + sx[0]).min(split_abs);
    let mut lx2 = (split_abs - sx[2]).max(dst_x);
    if lx1 > lx2 {
        let mid = (lx1 + lx2) / 2;
        lx1 = mid;
        lx2 = mid;
    }

    // Right pane: [split_abs .. dst_r] with fixed edges sx[3] and sx[5].
    let mut rx1 = (split_abs + sx[3]).min(dst_r);
    let mut rx2 = (dst_r - sx[5]).max(split_abs);
    if rx1 > rx2 {
        let mid = (rx1 + rx2) / 2;
        rx1 = mid;
        rx2 = mid;
    }

    let mut y1 = (dst_y + sy[0]).min(dst_b);
    let mut y2 = (dst_b - sy[2]).max(dst_y);
    if y1 > y2 {
        let mid = (y1 + y2) / 2;
        y1 = mid;
        y2 = mid;
    }

    let xs_dst = [dst_x, lx1, lx2, split_abs, rx1, rx2, dst_r];
    let ys_dst = [dst_y, y1, y2, dst_b];

    let mut xs_src = [0i32; 7];
    for i in 0..6 {
        xs_src[i + 1] = xs_src[i] + sx[i];
    }
    let ys_src = [0, sy[0], sy[0] + sy[1], sy[0] + sy[1] + sy[2]];

    let mut out = Vec::with_capacity(18);
    for row in 0..3 {
        for col in 0..6 {
            let dw = xs_dst[col + 1] - xs_dst[col];
            let dh = ys_dst[row + 1] - ys_dst[row];
            let sw = xs_src[col + 1] - xs_src[col];
            let sh = ys_src[row + 1] - ys_src[row];
            if dw > 0 && dh > 0 && sw > 0 && sh > 0 {
                out.push(NineSlicePatch {
                    dst: [xs_dst[col], ys_dst[row], dw, dh],
                    src: [xs_src[col], ys_src[row], sw, sh],
                });
            }
        }
    }
    out
}

/// Text shadow and glow configuration matching `ItemDrawSettings` and `User_glow_*`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextShadowSpec {
    /// RGB colors for normal, selected, disabled, disabled+selected (`None` = no shadow).
    pub shadow_colors: [Option<u32>; 4],
    pub offset_x: i32,
    pub offset_y: i32,
    pub glow_size: i32,
    pub glow_color: u32,
}

impl Default for TextShadowSpec {
    fn default() -> Self {
        Self {
            shadow_colors: [None; 4],
            offset_x: 1,
            offset_y: 1,
            glow_size: 0,
            glow_color: 0,
        }
    }
}

/// User Picture frame layout matching `MenuSkin::User_*` in `SkinManager.h:355-371`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UserPictureFrameSpec {
    pub bitmap_id: u32,
    pub image_size: i32,
    pub frame_pos_x: i32,
    pub frame_pos_y: i32,
    pub image_offset_x: i32,
    pub image_offset_y: i32,
    pub outside_menu: bool,
    pub alpha: u8,
}

impl Default for UserPictureFrameSpec {
    fn default() -> Self {
        Self {
            bitmap_id: 0,
            image_size: 48,
            frame_pos_x: 36,
            frame_pos_y: 0,
            image_offset_x: 8,
            image_offset_y: 8,
            outside_menu: false,
            alpha: 255,
        }
    }
}

/// Windows 7 `dwmapi.dll` ordinal 127 (`DWMCOLORIZATIONPARAMS`) mirror.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmColorizationParams {
    pub colorization_color: u32,
    pub afterglow_color: u32,
    pub color_balance: u32,
    pub afterglow_balance: u32,
    pub blur_balance: u32,
    pub reflection_intensity: u32,
    pub opaque_blend: bool,
}

impl Default for DwmColorizationParams {
    fn default() -> Self {
        // Default Windows 7 Sky Aero glass colorization.
        Self {
            colorization_color: 0xFF74_B8FC,
            afterglow_color: 0xFF74_B8FC,
            color_balance: 35,
            afterglow_balance: 43,
            blur_balance: 29,
            reflection_intensity: 50,
            opaque_blend: false,
        }
    }
}

/// Precomputed integer glass tint channels matching `GetSystemGlassColor` in `SkinManager.cpp:633-663`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GlassTint {
    pub dr: i32,
    pub dg: i32,
    pub db: i32,
    pub da: i32,
}

/// Integer square root helper (no_std friendly, avoids libm dependency).
fn isqrt_u64(n: u64) -> u64 {
    if n < 2 {
        return n;
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

impl DwmColorizationParams {
    /// Computes glass tint parameters using Open-Shell's exact overflow-safe integer math.
    pub fn compute_glass_tint(&self) -> GlassTint {
        // Boost color balance: 100 * sqrt(balance / 100) == isqrt(balance * 100).
        let boosted_balance = isqrt_u64(u64::from(self.color_balance.min(100)) * 100) as i32;
        let ir = ((self.colorization_color >> 16) & 255) as i32;
        let ig = ((self.colorization_color >> 8) & 255) as i32;
        let ib = (self.colorization_color & 255) as i32;

        let ir2 = ((self.afterglow_color >> 16) & 255) as i32;
        let ig2 = ((self.afterglow_color >> 8) & 255) as i32;
        let ib2 = (self.afterglow_color & 255) as i32;

        let ag_bal = self.afterglow_balance.min(100) as i32;
        let blur_bal = self.blur_balance.min(100) as i32;
        let brightness = (ir * 21 + ig * 72 + ib * 7) / 255;
        let glow_balance = (brightness * ag_bal) / 100;

        let dr = ((ir2 * glow_balance + ir * 100) * (boosted_balance * 255)) / 10_000;
        let dg = ((ig2 * glow_balance + ig * 100) * (boosted_balance * 255)) / 10_000;
        let db = ((ib2 * glow_balance + ib * 100) * (boosted_balance * 255)) / 10_000;

        let raw_da = (100 - ag_bal - blur_bal) * 255 / 100;
        if self.opaque_blend || raw_da >= 255 {
            GlassTint {
                dr,
                dg,
                db,
                da: 255,
            }
        } else if raw_da <= 0 {
            GlassTint {
                dr: 0,
                dg: 0,
                db: 0,
                da: 0,
            }
        } else {
            GlassTint {
                dr,
                dg,
                db,
                da: raw_da,
            }
        }
    }
}

/// Blends an RGB pixel with 3 tint colors using an RGB mask (`SkinManager.cpp:777-806`).
/// `tint1` is `None` to use the system `GlassTint`, or `Some(argb)` for an explicit tint.
pub fn blend_color_3tint(
    base_rgb: u32,
    mask_rgb: u32,
    tint1: Option<u32>,
    tint2_argb: u32,
    tint3_argb: u32,
    glass: GlassTint,
) -> u32 {
    let r = ((base_rgb >> 16) & 255) as i32;
    let g = ((base_rgb >> 8) & 255) as i32;
    let b = (base_rgb & 255) as i32;

    let mut a1 = ((mask_rgb >> 16) & 255) as i32;
    let mut a2 = ((mask_rgb >> 8) & 255) as i32;
    let mut a3 = (mask_rgb & 255) as i32;

    let (tr1, tg1, tb1, a1m) = match tint1 {
        None => (glass.dr, glass.dg, glass.db, glass.da),
        Some(argb) => {
            a1 *= ((argb >> 24) & 255) as i32;
            (
                ((argb >> 16) & 255) as i32,
                ((argb >> 8) & 255) as i32,
                (argb & 255) as i32,
                1,
            )
        }
    };

    let ta2 = ((tint2_argb >> 24) & 255) as i32;
    let tr2 = ((tint2_argb >> 16) & 255) as i32;
    let tg2 = ((tint2_argb >> 8) & 255) as i32;
    let tb2 = (tint2_argb & 255) as i32;

    let ta3 = ((tint3_argb >> 24) & 255) as i32;
    let tr3 = ((tint3_argb >> 16) & 255) as i32;
    let tg3 = ((tint3_argb >> 8) & 255) as i32;
    let tb3 = (tint3_argb & 255) as i32;

    a2 *= ta2;
    a3 *= ta3;
    let a4 = (255 * 255 - a1 * a1m - a2 - a3).max(0);

    let out_r = ((tr1 * a1 + tr2 * a2 + tr3 * a3 + r * a4) / (255 * 255)).clamp(0, 255) as u32;
    let out_g = ((tg1 * a1 + tg2 * a2 + tg3 * a3 + g * a4) / (255 * 255)).clamp(0, 255) as u32;
    let out_b = ((tb1 * a1 + tb2 * a2 + tb3 * a3 + b * a4) / (255 * 255)).clamp(0, 255) as u32;
    (out_r << 16) | (out_g << 8) | out_b
}

/// FakeGlass alpha remapping curve (`255 * (a / 255)^0.2`) from `MenuPaint.cpp:2576-2578`.
/// Uses a pure-integer fixed-point approximation so it needs no libm.
pub fn fake_glass_remap_alpha(alpha: u8) -> u8 {
    if alpha == 0 {
        return 0;
    }
    if alpha == 255 {
        return 255;
    }
    // Solve y^5 = (alpha / 255) * 255^5 via binary search on y in [1..=255].
    let target: u128 = u128::from(alpha) * 255u128.pow(4);
    let mut lo: u128 = 1;
    let mut hi: u128 = 255;
    while lo < hi {
        let mid = (lo + hi + 1) / 2;
        if mid.pow(5) <= target {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    lo as u8
}

/// Complete parsed Open-Shell `.skin` / `.skin7` definition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenShellSkin {
    pub style: SkinStyle,
    pub version: u32,
    pub main_opacity: SkinOpacity,
    pub main2_opacity: SkinOpacity,
    pub submenu_opacity: SkinOpacity,
    pub main_large_icons: bool,
    pub main_thin_frame: bool,
    pub submenu_thin_frame: bool,
    pub main_slices: SliceMetrics,
    pub selection_slices: SliceMetrics,
    pub split_selection_slices: SliceMetrics,
    pub main_padding: SkinMargins,
    pub main2_padding: SkinMargins,
    pub submenu_padding: SkinMargins,
    pub main_background: u32,
    pub submenu_background: u32,
    pub main_text_colors: [u32; 4],
    pub main2_text_colors: [u32; 4],
    pub submenu_text_colors: [u32; 4],
    pub main_font: SkinFontSpec,
    pub submenu_font: SkinFontSpec,
    pub user_font: SkinFontSpec,
    pub main2_shadow: TextShadowSpec,
    pub user_frame: UserPictureFrameSpec,
    pub options_default: BTreeMap<String, bool>,
}

/// Evaluated skin metrics for a specific DPI, DWM glass state, and colorization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvaluatedSkinMetrics {
    pub effective_main_opacity: SkinOpacity,
    pub effective_main2_opacity: SkinOpacity,
    pub fake_glass: bool,
    pub small_icon_px: i32,
    pub large_icon_px: i32,
    pub main_font_px: i32,
    pub submenu_font_px: i32,
    pub main_padding_px: SkinMargins,
    pub main2_padding_px: SkinMargins,
    pub glass_tint: GlassTint,
}

impl EvaluatedSkinMetrics {
    /// Returns the DPI-scaled row height for a main or submenu item.
    pub fn item_height_px(&self, large_icons: bool) -> i32 {
        let icon = if large_icons {
            self.large_icon_px
        } else {
            self.small_icon_px
        };
        let font = if large_icons {
            self.main_font_px
        } else {
            self.submenu_font_px
        };
        let content = icon.max(font);
        let pad = if large_icons { 6 } else { 4 };
        content + pad
    }

    /// Returns the DPI-scaled height of a horizontal menu separator.
    pub fn separator_height_px(&self) -> i32 {
        ((self.small_icon_px + 3) / 4).max(4) + 3
    }

    /// Returns the DPI-scaled submenu cascade arrow glyph size.
    pub fn arrow_size_px(&self) -> i32 {
        (self.small_icon_px / 2).max(6)
    }
}

/// Real DPI-scaled item and column metrics derived from an `OpenShellSkin`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ItemSkinMetrics {
    pub item_height_px: i32,
    pub submenu_item_height_px: i32,
    pub icon_px: i32,
    pub submenu_icon_px: i32,
    pub icon_padding: SkinMargins,
    pub text_padding: SkinMargins,
    pub arrow_padding: SkinMargins,
    pub arrow_size_px: i32,
    pub separator_height_px: i32,
    pub search_box_height_px: i32,
    pub left_column_width_px: i32,
    pub right_column_width_px: i32,
    pub submenu_min_width_px: i32,
    pub submenu_max_width_px: i32,
}

/// Complete Start Menu geometry computed from an `OpenShellSkin` and item counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuSkinLayout {
    pub menu_width_px: i32,
    pub menu_height_px: i32,
    pub split_x: i32,
    pub left_pane_rect: [i32; 4],
    pub right_pane_rect: [i32; 4],
    pub search_box_rect: Option<[i32; 4]>,
    pub user_picture_rect: [i32; 4],
    pub item_height_px: i32,
    pub separator_height_px: i32,
}

impl OpenShellSkin {
    /// Returns the exact canonical preset extracted from `Src/Skins/`.
    pub fn preset(style: SkinStyle) -> Self {
        match style {
            SkinStyle::Classic => Self {
                style,
                version: 2,
                main_opacity: SkinOpacity::Solid,
                main2_opacity: SkinOpacity::Solid,
                submenu_opacity: SkinOpacity::Solid,
                main_large_icons: true,
                main_thin_frame: true,
                submenu_thin_frame: true,
                main_slices: SliceMetrics::new_6x3([2, 1, 2, 0, 1, 0], [2, 96, 2]),
                selection_slices: SliceMetrics::new_3x3([3, 1, 3], [4, 66, 4]),
                split_selection_slices: SliceMetrics::new_6x3([3, 1, 3, 2, 1, 3], [4, 66, 4]),
                main_padding: SkinMargins::new(0, 2, 2, 2),
                main2_padding: SkinMargins::new(4, 2, 2, 2),
                submenu_padding: SkinMargins::new(2, 2, 2, 2),
                main_background: 0xD4D0C8,
                submenu_background: 0xD4D0C8,
                main_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                main2_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                submenu_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                main_font: SkinFontSpec::new("Tahoma", FontStyle::Normal, -8, 100),
                submenu_font: SkinFontSpec::new("Tahoma", FontStyle::Normal, -8, 100),
                user_font: SkinFontSpec::new("Segoe UI", FontStyle::Bold, 18, 0),
                main2_shadow: TextShadowSpec::default(),
                user_frame: UserPictureFrameSpec {
                    bitmap_id: 0,
                    image_size: 48,
                    frame_pos_x: -10,
                    frame_pos_y: 6,
                    image_offset_x: 0,
                    image_offset_y: 0,
                    outside_menu: false,
                    alpha: 255,
                },
                options_default: BTreeMap::new(),
            },
            SkinStyle::WinXpLuna => Self {
                style,
                version: 2,
                main_opacity: SkinOpacity::Alpha,
                main2_opacity: SkinOpacity::Alpha,
                submenu_opacity: SkinOpacity::Region,
                main_large_icons: true,
                main_thin_frame: false,
                submenu_thin_frame: false,
                main_slices: SliceMetrics::new_6x3([10, 144, 2, 2, 168, 10], [66, 1, 8]),
                selection_slices: SliceMetrics::new_3x3([2, 1, 2], [2, 1, 2]),
                split_selection_slices: SliceMetrics::new_6x3([2, 1, 2, 2, 1, 2], [2, 1, 2]),
                main_padding: SkinMargins::new(4, 67, 2, 9),
                main2_padding: SkinMargins::new(3, 67, 4, 9),
                submenu_padding: SkinMargins::new(7, 2, 2, 2),
                main_background: 0xFFFFFF,
                submenu_background: 0xFFFFFF,
                main_text_colors: [0x000000, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                main2_text_colors: [0x000000, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                submenu_text_colors: [0x000000, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                main_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -10, 100),
                submenu_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                user_font: SkinFontSpec::new("Franklin Gothic Medium", FontStyle::Normal, 22, 0),
                main2_shadow: TextShadowSpec {
                    shadow_colors: [None; 4],
                    offset_x: 1,
                    offset_y: 1,
                    glow_size: 2,
                    glow_color: 0x0C50B1,
                },
                user_frame: UserPictureFrameSpec {
                    bitmap_id: 19,
                    image_size: 48,
                    frame_pos_x: 10,
                    frame_pos_y: 8,
                    image_offset_x: 2,
                    image_offset_y: 2,
                    outside_menu: false,
                    alpha: 255,
                },
                options_default: BTreeMap::new(),
            },
            SkinStyle::Win7Aero => Self {
                style,
                version: 2,
                main_opacity: SkinOpacity::Glass,
                main2_opacity: SkinOpacity::FullGlass,
                submenu_opacity: SkinOpacity::Solid,
                main_large_icons: true,
                main_thin_frame: false,
                submenu_thin_frame: true,
                main_slices: SliceMetrics::new_6x3([13, 1, 6, 0, 1, 7], [13, 360, 12]),
                selection_slices: SliceMetrics::new_3x3([3, 1, 3], [4, 66, 4]),
                split_selection_slices: SliceMetrics::new_6x3([3, 1, 3, 2, 1, 3], [4, 66, 4]),
                main_padding: SkinMargins::new(10, 10, 3, 8),
                main2_padding: SkinMargins::new(3, 10, 4, 8),
                submenu_padding: SkinMargins::new(2, 2, 2, 2),
                main_background: 0xFFFFFF,
                submenu_background: 0xFFFFFF,
                main_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                main2_text_colors: [0xFFFFFF, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                submenu_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                main_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                submenu_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                user_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, 18, 0),
                main2_shadow: TextShadowSpec::default(),
                user_frame: UserPictureFrameSpec {
                    bitmap_id: 12,
                    image_size: 48,
                    frame_pos_x: 36,
                    frame_pos_y: 0,
                    image_offset_x: 8,
                    image_offset_y: 8,
                    outside_menu: true,
                    alpha: 255,
                },
                options_default: BTreeMap::new(),
            },
            SkinStyle::Win8Metro => Self {
                style,
                version: 2,
                main_opacity: SkinOpacity::Glass,
                main2_opacity: SkinOpacity::FullGlass,
                submenu_opacity: SkinOpacity::Solid,
                main_large_icons: true,
                main_thin_frame: false,
                submenu_thin_frame: true,
                main_slices: SliceMetrics::new_6x3([13, 1, 6, 0, 1, 7], [13, 10, 12]),
                selection_slices: SliceMetrics::new_3x3([3, 1, 3], [4, 6, 4]),
                split_selection_slices: SliceMetrics::new_6x3([3, 1, 3, 2, 1, 3], [4, 6, 4]),
                main_padding: SkinMargins::new(11, 11, 4, 9),
                main2_padding: SkinMargins::new(3, 10, 5, 9),
                submenu_padding: SkinMargins::new(2, 2, 2, 2),
                main_background: 0xFFFFFF,
                submenu_background: 0xFFFFFF,
                main_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                main2_text_colors: [0xFFFFFF, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                submenu_text_colors: [0x000000, 0x000000, 0x7F7F7F, 0x7F7F7F],
                main_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                submenu_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                user_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, 18, 0),
                main2_shadow: TextShadowSpec {
                    shadow_colors: [
                        Some(0x404040),
                        Some(0x404040),
                        Some(0x000000),
                        Some(0x000000),
                    ],
                    offset_x: 1,
                    offset_y: 1,
                    glow_size: 0,
                    glow_color: 0,
                },
                user_frame: UserPictureFrameSpec {
                    bitmap_id: 12,
                    image_size: 48,
                    frame_pos_x: 36,
                    frame_pos_y: 0,
                    image_offset_x: 8,
                    image_offset_y: 8,
                    outside_menu: true,
                    alpha: 255,
                },
                options_default: BTreeMap::new(),
            },
            SkinStyle::Win10Fluent => Self {
                style,
                version: 3,
                main_opacity: SkinOpacity::Region,
                main2_opacity: SkinOpacity::Region,
                submenu_opacity: SkinOpacity::Region,
                main_large_icons: true,
                main_thin_frame: true,
                submenu_thin_frame: true,
                main_slices: SliceMetrics::new_6x3([12, 1, 6, 3, 1, 3], [12, 10, 11]),
                selection_slices: SliceMetrics::new_3x3([2, 2, 2], [2, 2, 2]),
                split_selection_slices: SliceMetrics::new_6x3([2, 2, 2, 2, 2, 2], [2, 2, 2]),
                main_padding: SkinMargins {
                    left: 7,
                    top: 7,
                    right: 8,
                    bottom: 7,
                    scale_pct: [100, 100, 88, 100],
                },
                main2_padding: SkinMargins::new(5, 7, 5, 7),
                submenu_padding: SkinMargins::new(3, 5, 3, 5),
                main_background: 0x1F1F1F,
                submenu_background: 0x2B2B2B,
                main_text_colors: [0xFFFFFF, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                main2_text_colors: [0xFFFFFF, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                submenu_text_colors: [0xFFFFFF, 0xFFFFFF, 0x7F7F7F, 0x7F7F7F],
                main_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                submenu_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, -9, 100),
                user_font: SkinFontSpec::new("Segoe UI", FontStyle::Normal, 18, 0),
                main2_shadow: TextShadowSpec::default(),
                user_frame: UserPictureFrameSpec {
                    bitmap_id: 0,
                    image_size: 48,
                    frame_pos_x: 36,
                    frame_pos_y: 0,
                    image_offset_x: 0,
                    image_offset_y: 0,
                    outside_menu: false,
                    alpha: 255,
                },
                options_default: BTreeMap::new(),
            },
        }
    }

    /// Parses an Open-Shell `.skin` / `.skin7` `SkinDescription.txt` into an `OpenShellSkin`.
    /// Evaluates `OPTION` defaults and conditional `[COND]` blocks against `active_options`.
    pub fn parse(
        src: &str,
        base_style: SkinStyle,
        active_options: &BTreeSet<String>,
        metro_palette: &BTreeMap<String, u32>,
    ) -> Self {
        let mut skin = Self::preset(base_style);

        // First pass: collect OPTION defaults so conditional blocks can use them if not overridden.
        let mut effective_opts: BTreeSet<String> = active_options
            .iter()
            .map(|o| o.trim().to_ascii_uppercase())
            .collect();
        for raw_line in src.lines() {
            let line = raw_line.trim();
            if let Some(rest) = line.strip_prefix("OPTION ") {
                if let Some((name, rhs)) = rest.split_once('=') {
                    let opt_name = name.trim().to_ascii_uppercase();
                    let def_val = rhs
                        .split(',')
                        .nth(1)
                        .and_then(|s| s.trim().parse::<i32>().ok())
                        .unwrap_or(0)
                        != 0;
                    skin.options_default.insert(opt_name.clone(), def_val);
                    if def_val && !effective_opts.contains(&format_not_opt(&opt_name)) {
                        effective_opts.insert(opt_name);
                    }
                }
            }
        }

        // Second pass: evaluate sections and apply key=value directives.
        let mut section_active = true;
        for raw_line in src.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with("OPTION ") {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                let expr = &line[1..line.len() - 1];
                section_active = eval_skin_condition(expr, &effective_opts);
                continue;
            }
            if !section_active {
                continue;
            }
            let Some((key, val)) = line.split_once('=') else {
                continue;
            };
            let k = key.trim().to_ascii_lowercase();
            let v = val.trim();
            match k.as_str() {
                "version" => {
                    if let Ok(ver) = v.parse::<u32>() {
                        skin.version = ver;
                    }
                }
                "main_opacity" => {
                    if let Some(op) = SkinOpacity::parse(v) {
                        skin.main_opacity = op;
                    }
                }
                "main2_opacity" => {
                    if let Some(op) = SkinOpacity::parse(v) {
                        skin.main2_opacity = op;
                    }
                }
                "submenu_opacity" => {
                    if let Some(op) = SkinOpacity::parse(v) {
                        skin.submenu_opacity = op;
                    }
                }
                "main_large_icons" => skin.main_large_icons = v != "0",
                "main_thin_frame" => skin.main_thin_frame = v != "0",
                "submenu_thin_frame" => skin.submenu_thin_frame = v != "0",
                "main_bitmap_slices_x" => {
                    let nums = parse_i32_list(v, 9);
                    skin.main_slices.slices_x = [0; 9];
                    for (i, n) in nums.iter().enumerate() {
                        skin.main_slices.slices_x[i] = *n;
                    }
                    skin.main_slices.slices_x_len = nums.len();
                }
                "main_bitmap_slices_y" => {
                    let nums = parse_i32_list(v, 6);
                    skin.main_slices.slices_y = [0; 6];
                    for (i, n) in nums.iter().enumerate() {
                        skin.main_slices.slices_y[i] = *n;
                    }
                    skin.main_slices.slices_y_len = nums.len();
                }
                "main_selection_slices_x" => {
                    let nums = parse_i32_list(v, 9);
                    skin.selection_slices.slices_x = [0; 9];
                    for (i, n) in nums.iter().enumerate() {
                        skin.selection_slices.slices_x[i] = *n;
                    }
                    skin.selection_slices.slices_x_len = nums.len();
                }
                "main_selection_slices_y" => {
                    let nums = parse_i32_list(v, 6);
                    skin.selection_slices.slices_y = [0; 6];
                    for (i, n) in nums.iter().enumerate() {
                        skin.selection_slices.slices_y[i] = *n;
                    }
                    skin.selection_slices.slices_y_len = nums.len();
                }
                "main_split_selection_slices_x" => {
                    let nums = parse_i32_list(v, 9);
                    skin.split_selection_slices.slices_x = [0; 9];
                    for (i, n) in nums.iter().enumerate() {
                        skin.split_selection_slices.slices_x[i] = *n;
                    }
                    skin.split_selection_slices.slices_x_len = nums.len();
                }
                "main_split_selection_slices_y" => {
                    let nums = parse_i32_list(v, 6);
                    skin.split_selection_slices.slices_y = [0; 6];
                    for (i, n) in nums.iter().enumerate() {
                        skin.split_selection_slices.slices_y[i] = *n;
                    }
                    skin.split_selection_slices.slices_y_len = nums.len();
                }
                "main_padding" => skin.main_padding = SkinMargins::parse(v),
                "main2_padding" => skin.main2_padding = SkinMargins::parse(v),
                "submenu_padding" => skin.submenu_padding = SkinMargins::parse(v),
                "main_background" => {
                    if let Some(c) = resolve_color_token(v, metro_palette) {
                        skin.main_background = c;
                    }
                }
                "submenu_background" => {
                    if let Some(c) = resolve_color_token(v, metro_palette) {
                        skin.submenu_background = c;
                    }
                }
                "main_text_color" => {
                    parse_color_quad(v, metro_palette, &mut skin.main_text_colors);
                }
                "main2_text_color" => {
                    parse_color_quad(v, metro_palette, &mut skin.main2_text_colors);
                }
                "submenu_text_color" => {
                    parse_color_quad(v, metro_palette, &mut skin.submenu_text_colors);
                }
                "main2_text_shadow_color" => {
                    if v.eq_ignore_ascii_case("none") {
                        skin.main2_shadow.shadow_colors = [None; 4];
                    } else {
                        for (i, tok) in v.split(',').take(4).enumerate() {
                            skin.main2_shadow.shadow_colors[i] =
                                resolve_color_token(tok.trim(), metro_palette);
                        }
                    }
                }
                "main2_text_shadow_offset" | "text_shadow_offset" => {
                    let nums = parse_i32_list(v, 2);
                    if let Some(&x) = nums.first() {
                        skin.main2_shadow.offset_x = x;
                    }
                    if let Some(&y) = nums.get(1) {
                        skin.main2_shadow.offset_y = y;
                    }
                }
                "main_font" => {
                    if let Some(f) = SkinFontSpec::parse(v) {
                        skin.main_font = f;
                    }
                }
                "submenu_font" => {
                    if let Some(f) = SkinFontSpec::parse(v) {
                        skin.submenu_font = f;
                    }
                }
                "user_font" => {
                    if let Some(f) = SkinFontSpec::parse(v) {
                        skin.user_font = f;
                    }
                }
                "user_glow_color" => {
                    if let Some(c) = resolve_color_token(v, metro_palette) {
                        skin.main2_shadow.glow_color = c;
                    }
                }
                "user_glow_size" => {
                    if let Ok(sz) = v.parse::<i32>() {
                        skin.main2_shadow.glow_size = sz;
                    }
                }
                "user_bitmap" => {
                    if let Ok(id) = v.parse::<u32>() {
                        skin.user_frame.bitmap_id = id;
                    }
                }
                "user_image_size" => {
                    if let Ok(sz) = v.parse::<i32>() {
                        skin.user_frame.image_size = sz;
                    }
                }
                "user_frame_position" => {
                    let nums = parse_i32_list(v, 2);
                    if let Some(&x) = nums.first() {
                        skin.user_frame.frame_pos_x = x;
                    }
                    if let Some(&y) = nums.get(1) {
                        skin.user_frame.frame_pos_y = y;
                    }
                }
                "user_image_offset" => {
                    let nums = parse_i32_list(v, 2);
                    if let Some(&x) = nums.first() {
                        skin.user_frame.image_offset_x = x;
                    }
                    if let Some(&y) = nums.get(1) {
                        skin.user_frame.image_offset_y = y;
                    }
                }
                "user_bitmap_outside" => skin.user_frame.outside_menu = v != "0",
                "user_bitmap_alpha" => {
                    if let Ok(a) = v.parse::<u8>() {
                        skin.user_frame.alpha = a;
                    }
                }
                _ => {}
            }
        }
        skin
    }

    /// Evaluates DPI-scaled metrics, FakeGlass downgrade, and system glass tint.
    pub fn evaluate(
        &self,
        dpi: i32,
        glass_enabled: bool,
        colorization: &DwmColorizationParams,
    ) -> EvaluatedSkinMetrics {
        let mut fake_glass = false;
        let downgrade = |op: SkinOpacity, fg: &mut bool| -> SkinOpacity {
            if !glass_enabled {
                match op {
                    SkinOpacity::Glass => {
                        *fg = true;
                        SkinOpacity::Alpha
                    }
                    SkinOpacity::FullGlass => {
                        *fg = true;
                        SkinOpacity::FullAlpha
                    }
                    other => other,
                }
            } else {
                op
            }
        };
        let eff_main = downgrade(self.main_opacity, &mut fake_glass);
        let eff_main2 = downgrade(self.main2_opacity, &mut fake_glass);

        // Open-Shell icon sizes: 16 at 96 DPI, 20 at 120 DPI, 24 at 144 DPI; large is 2x.
        let safe_dpi = dpi.max(1);
        let small_icon_px = ((16 * safe_dpi + 48) / 96).max(8);
        let large_icon_px = small_icon_px * 2;

        EvaluatedSkinMetrics {
            effective_main_opacity: eff_main,
            effective_main2_opacity: eff_main2,
            fake_glass,
            small_icon_px,
            large_icon_px,
            main_font_px: self.main_font.scaled_pixel_height(safe_dpi).abs(),
            submenu_font_px: self.submenu_font.scaled_pixel_height(safe_dpi).abs(),
            main_padding_px: self.main_padding.scaled(safe_dpi),
            main2_padding_px: self.main2_padding.scaled(safe_dpi),
            glass_tint: colorization.compute_glass_tint(),
        }
    }

    /// Computes authentic DPI-scaled item, icon, separator, and column metrics for this skin.
    pub fn item_metrics(&self, dpi: i32) -> ItemSkinMetrics {
        let safe_dpi = dpi.max(1);
        let small_icon_px = ((16 * safe_dpi + 48) / 96).max(8);
        let large_icon_px = small_icon_px * 2;
        let icon_px = if self.main_large_icons {
            large_icon_px
        } else {
            small_icon_px
        };
        let main_font_px = self.main_font.scaled_pixel_height(safe_dpi).abs().max(8);
        let sub_font_px = self.submenu_font.scaled_pixel_height(safe_dpi).abs().max(8);

        let (base_icon_pad, base_text_pad, base_arrow_pad, base_left_w, base_right_w, base_search_h) =
            match self.style {
                SkinStyle::Classic => (
                    SkinMargins::new(3, 2, 4, 2),
                    SkinMargins::new(2, 2, 8, 2),
                    SkinMargins::new(4, 0, 4, 0),
                    220,
                    148,
                    24,
                ),
                SkinStyle::WinXpLuna => (
                    SkinMargins::new(4, 3, 6, 3),
                    SkinMargins::new(2, 2, 10, 2),
                    SkinMargins::new(4, 0, 6, 0),
                    236,
                    168,
                    26,
                ),
                SkinStyle::Win7Aero => (
                    SkinMargins::new(4, 3, 6, 3),
                    SkinMargins::new(2, 2, 12, 2),
                    SkinMargins::new(4, 0, 6, 0),
                    252,
                    152,
                    28,
                ),
                SkinStyle::Win8Metro => (
                    SkinMargins::new(5, 3, 7, 3),
                    SkinMargins::new(2, 2, 12, 2),
                    SkinMargins::new(4, 0, 6, 0),
                    256,
                    156,
                    28,
                ),
                SkinStyle::Win10Fluent => (
                    SkinMargins::new(6, 4, 8, 4),
                    SkinMargins::new(2, 2, 12, 2),
                    SkinMargins::new(6, 0, 8, 0),
                    268,
                    164,
                    32,
                ),
            };

        let icon_padding = base_icon_pad.scaled(safe_dpi);
        let text_padding = base_text_pad.scaled(safe_dpi);
        let arrow_padding = base_arrow_pad.scaled(safe_dpi);

        let item_height_px = (icon_px + icon_padding.top + icon_padding.bottom)
            .max(main_font_px + text_padding.top + text_padding.bottom);
        let submenu_item_height_px = (small_icon_px + 4).max(sub_font_px + 6);
        let arrow_size_px = scale_skin_element(8, 100, safe_dpi).max(6);
        let separator_height_px = scale_skin_element(7, 100, safe_dpi).max(4);
        let search_box_height_px = scale_skin_element(base_search_h, 100, safe_dpi).max(20);
        let left_column_width_px = scale_skin_element(base_left_w, 100, safe_dpi);
        let right_column_width_px = scale_skin_element(base_right_w, 100, safe_dpi);
        let submenu_min_width_px = scale_skin_element(180, 100, safe_dpi);
        let submenu_max_width_px = scale_skin_element(360, 100, safe_dpi);

        ItemSkinMetrics {
            item_height_px,
            submenu_item_height_px,
            icon_px,
            submenu_icon_px: small_icon_px,
            icon_padding,
            text_padding,
            arrow_padding,
            arrow_size_px,
            separator_height_px,
            search_box_height_px,
            left_column_width_px,
            right_column_width_px,
            submenu_min_width_px,
            submenu_max_width_px,
        }
    }

    /// Computes full Start Menu window geometry, pane rectangles, search box rectangle,
    /// and user picture frame placement for the given DPI and item counts.
    pub fn compute_menu_layout(
        &self,
        dpi: i32,
        left_items: usize,
        right_items: usize,
        has_search: bool,
    ) -> MenuSkinLayout {
        let safe_dpi = dpi.max(1);
        let m = self.item_metrics(safe_dpi);
        let p1 = self.main_padding.scaled(safe_dpi);
        let p2 = self.main2_padding.scaled(safe_dpi);

        let split_x = p1.left + m.left_column_width_px + p1.right;
        let menu_width_px = split_x + p2.left + m.right_column_width_px + p2.right;

        let left_rows_h = (left_items as i32) * m.item_height_px;
        let search_gap = if has_search {
            scale_skin_element(6, 100, safe_dpi)
        } else {
            0
        };
        let search_total_h = if has_search {
            m.search_box_height_px + search_gap
        } else {
            0
        };
        let left_needed_h = p1.top + left_rows_h + search_total_h + p1.bottom;

        let right_rows_h = (right_items as i32) * m.submenu_item_height_px;
        let right_needed_h = p2.top + right_rows_h + p2.bottom;

        let min_h = scale_skin_element(220, 100, safe_dpi);
        let menu_height_px = left_needed_h.max(right_needed_h).max(min_h);

        let left_pane_h = (menu_height_px - p1.top - p1.bottom - search_total_h).max(0);
        let left_pane_rect = [p1.left, p1.top, m.left_column_width_px, left_pane_h];

        let right_pane_h = (menu_height_px - p2.top - p2.bottom).max(0);
        let right_pane_rect = [split_x + p2.left, p2.top, m.right_column_width_px, right_pane_h];

        let search_box_rect = if has_search {
            let sy = menu_height_px - p1.bottom - m.search_box_height_px;
            Some([p1.left, sy, m.left_column_width_px, m.search_box_height_px])
        } else {
            None
        };

        let frame_img = scale_skin_element(self.user_frame.image_size, 100, safe_dpi);
        let frame_off_x = scale_skin_element(self.user_frame.image_offset_x, 100, safe_dpi);
        let frame_off_y = scale_skin_element(self.user_frame.image_offset_y, 100, safe_dpi);
        let frame_w = frame_img + frame_off_x * 2;
        let frame_h = frame_img + frame_off_y * 2;

        // Open-Shell `User_frame_position`: negative X anchors from the right edge of the menu;
        // `outside_menu` shifts the frame half its height above the top border.
        let pos_x = if self.user_frame.frame_pos_x < 0 {
            menu_width_px + scale_skin_element(self.user_frame.frame_pos_x, 100, safe_dpi) - frame_w
        } else if self.user_frame.outside_menu {
            split_x + (m.right_column_width_px - frame_w) / 2
        } else {
            scale_skin_element(self.user_frame.frame_pos_x, 100, safe_dpi)
        };
        let pos_y = if self.user_frame.outside_menu {
            scale_skin_element(self.user_frame.frame_pos_y, 100, safe_dpi) - frame_h / 2
        } else {
            scale_skin_element(self.user_frame.frame_pos_y, 100, safe_dpi)
        };

        MenuSkinLayout {
            menu_width_px,
            menu_height_px,
            split_x,
            left_pane_rect,
            right_pane_rect,
            search_box_rect,
            user_picture_rect: [pos_x, pos_y, frame_w, frame_h],
            item_height_px: m.item_height_px,
            separator_height_px: m.separator_height_px,
        }
    }
}

fn format_not_opt(name: &str) -> String {
    let mut s = String::from("!");
    s.push_str(name);
    s
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum CondToken {
    LParen,
    RParen,
    And,
    Or,
    Not,
    Ident(String),
}

fn tokenize_skin_condition(expr: &str) -> Vec<CondToken> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let flush = |cur: &mut String, tokens: &mut Vec<CondToken>| {
        if cur.is_empty() {
            return;
        }
        let up = cur.to_ascii_uppercase();
        cur.clear();
        match up.as_str() {
            "AND" => tokens.push(CondToken::And),
            "OR" => tokens.push(CondToken::Or),
            "NOT" => tokens.push(CondToken::Not),
            _ => tokens.push(CondToken::Ident(up)),
        }
    };
    for ch in expr.chars() {
        match ch {
            '(' => {
                flush(&mut cur, &mut tokens);
                tokens.push(CondToken::LParen);
            }
            ')' => {
                flush(&mut cur, &mut tokens);
                tokens.push(CondToken::RParen);
            }
            c if c.is_whitespace() => {
                flush(&mut cur, &mut tokens);
            }
            c => cur.push(c),
        }
    }
    flush(&mut cur, &mut tokens);
    tokens
}

struct CondParser<'a> {
    tokens: &'a [CondToken],
    pos: usize,
    active: &'a BTreeSet<String>,
}

impl<'a> CondParser<'a> {
    fn parse_or(&mut self) -> bool {
        let mut lhs = self.parse_and();
        while matches!(self.tokens.get(self.pos), Some(CondToken::Or)) {
            self.pos += 1;
            let rhs = self.parse_and();
            lhs = lhs || rhs;
        }
        lhs
    }

    fn parse_and(&mut self) -> bool {
        let mut lhs = self.parse_not();
        while matches!(self.tokens.get(self.pos), Some(CondToken::And)) {
            self.pos += 1;
            let rhs = self.parse_not();
            lhs = lhs && rhs;
        }
        lhs
    }

    fn parse_not(&mut self) -> bool {
        if matches!(self.tokens.get(self.pos), Some(CondToken::Not)) {
            self.pos += 1;
            !self.parse_not()
        } else {
            self.parse_primary()
        }
    }

    fn parse_primary(&mut self) -> bool {
        match self.tokens.get(self.pos) {
            Some(CondToken::LParen) => {
                self.pos += 1;
                let val = self.parse_or();
                if matches!(self.tokens.get(self.pos), Some(CondToken::RParen)) {
                    self.pos += 1;
                }
                val
            }
            Some(CondToken::Ident(name)) => {
                self.pos += 1;
                self.active.contains(name)
            }
            _ => false,
        }
    }
}

/// Evaluates `[A AND NOT B]` / `[(A OR B) AND NOT C]` conditional section headers from `.skin` files.
fn eval_skin_condition(expr: &str, active: &BTreeSet<String>) -> bool {
    let tokens = tokenize_skin_condition(expr);
    if tokens.is_empty() {
        return true;
    }
    let mut parser = CondParser {
        tokens: &tokens,
        pos: 0,
        active,
    };
    parser.parse_or()
}

fn parse_i32_list(raw: &str, max_len: usize) -> Vec<i32> {
    raw.split([',', ' ', '\t'])
        .filter(|t| !t.is_empty())
        .filter_map(|t| t.parse::<i32>().ok())
        .take(max_len)
        .collect()
}

/// Resolves `#RRGGBB`, `$System*`, or `$Immersive*` tokens with `|` fallback chaining.
pub fn resolve_color_token(token: &str, metro_palette: &BTreeMap<String, u32>) -> Option<u32> {
    for candidate in token.split('|').map(str::trim) {
        if let Some(hex) = candidate.strip_prefix('#') {
            if let Ok(val) = u32::from_str_radix(hex, 16) {
                return Some(val & 0x00FF_FFFF);
            }
        } else if let Some(sym) = candidate.strip_prefix('$') {
            if let Some(&val) = metro_palette.get(sym) {
                return Some(val & 0x00FF_FFFF);
            }
            if let Some(sys) = lookup_system_color(sym) {
                return Some(sys);
            }
        }
    }
    None
}

fn lookup_system_color(name: &str) -> Option<u32> {
    match name {
        "SystemScrollbar" => Some(0xC8C8C8),
        "SystemDesktop" => Some(0x004E98),
        "SystemActiveCaption" => Some(0x99B4D1),
        "SystemInactiveCaption" => Some(0xBFCDDB),
        "SystemMenu" => Some(0xF0F0F0),
        "SystemWindow" => Some(0xFFFFFF),
        "SystemWindowFrame" => Some(0x646464),
        "SystemMenuText" | "SystemWindowText" | "SystemBtnText" | "SystemCaptionText"
        | "SystemInfoText" => Some(0x000000),
        "SystemActiveBorder" => Some(0xB4B4B4),
        "SystemInactiveBorder" => Some(0xF4F7FC),
        "SystemAppWorkspace" => Some(0xABABAB),
        "SystemHighlight" | "SystemMenuHilight" => Some(0x3399FF),
        "SystemHighlightText" => Some(0xFFFFFF),
        "SystemBtnFace" | "SystemMenuBar" => Some(0xF0F0F0),
        "SystemBtnShadow" => Some(0xA0A0A0),
        "SystemGrayText" => Some(0x6D6D6D),
        "SystemInactiveCaptionText" => Some(0x434E54),
        "SystemBtnHighlight" => Some(0xFFFFFF),
        "System3DDkShadow" => Some(0x696969),
        "System3DLight" => Some(0xE3E3E3),
        "SystemInfoBk" => Some(0xFFFFE1),
        "SystemHotLight" => Some(0x0066CC),
        "SystemGradientActiveCaption" => Some(0xB9D1EA),
        "SystemGradientInactiveCaption" => Some(0xD7E4F2),
        _ => None,
    }
}

fn parse_color_quad(raw: &str, metro_palette: &BTreeMap<String, u32>, out: &mut [u32; 4]) {
    for (i, tok) in raw.split(',').take(4).enumerate() {
        if let Some(c) = resolve_color_token(tok.trim(), metro_palette) {
            out[i] = c;
        }
    }
}

// ============================================================================
// Part 2: OpenShellMenuEngine (Cascading Submenus, Jump Lists, Live Search)
// ============================================================================

/// Start Menu item node (supports nested cascading submenus).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItem {
    pub id: u32,
    pub label: String,
    pub path: String,
    pub keywords: Vec<String>,
    pub app_id: Option<String>,
    pub is_folder: bool,
    pub is_separator: bool,
    pub is_split: bool,
    pub is_new: bool,
    pub children: Vec<MenuItem>,
}

impl MenuItem {
    pub fn app(id: u32, label: &str, path: &str, app_id: Option<&str>) -> Self {
        Self {
            id,
            label: label.to_string(),
            path: path.to_string(),
            keywords: Vec::new(),
            app_id: app_id.map(ToString::to_string),
            is_folder: false,
            is_separator: false,
            is_split: false,
            is_new: false,
            children: Vec::new(),
        }
    }

    pub fn folder(id: u32, label: &str, children: Vec<MenuItem>) -> Self {
        Self {
            id,
            label: label.to_string(),
            path: String::new(),
            keywords: Vec::new(),
            app_id: None,
            is_folder: true,
            is_separator: false,
            is_split: false,
            is_new: false,
            children,
        }
    }

    pub fn with_keywords(mut self, kws: &[&str]) -> Self {
        self.keywords = kws.iter().map(|s| (*s).to_string()).collect();
        self
    }

    pub fn separator(id: u32) -> Self {
        Self {
            id,
            label: String::new(),
            path: String::new(),
            keywords: Vec::new(),
            app_id: None,
            is_folder: false,
            is_separator: true,
            is_split: false,
            is_new: false,
            children: Vec::new(),
        }
    }

    pub fn with_new(mut self, is_new: bool) -> Self {
        self.is_new = is_new;
        self
    }
}

/// Timing parameters controlling hover highlight fade and submenu open/close delays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HoverDelayConfig {
    /// Delay before hovering a folder opens its submenu (Open-Shell default: 200 ms).
    pub submenu_open_delay_ms: u32,
    /// Delay before hovering a non-folder closes deeper submenus (default: 300 ms).
    pub submenu_close_delay_ms: u32,
    /// Duration of the smooth selection highlight fade-in/fade-out (default: 120 ms).
    pub highlight_fade_ms: u32,
    /// Duration of the cascading submenu quintic slide animation (default: 200 ms).
    pub slide_duration_ms: u32,
}

impl Default for HoverDelayConfig {
    fn default() -> Self {
        Self {
            submenu_open_delay_ms: 200,
            submenu_close_delay_ms: 300,
            highlight_fade_ms: 120,
            slide_duration_ms: 200,
        }
    }
}

/// Per-frame smooth hover highlight transition state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HoverTransition {
    pub from_index: Option<usize>,
    pub to_index: Option<usize>,
    pub elapsed_ms: u32,
    pub duration_ms: u32,
}

impl HoverTransition {
    pub const fn settled(index: Option<usize>) -> Self {
        Self {
            from_index: index,
            to_index: index,
            elapsed_ms: 0,
            duration_ms: 0,
        }
    }

    /// Cubic ease-out transition progress in fixed-point `0..=1000` (`1 - (1 - t)^3`).
    pub fn progress_permille(&self) -> u32 {
        if self.duration_ms == 0 || self.elapsed_ms >= self.duration_ms {
            return 1000;
        }
        let rem = u128::from(self.duration_ms - self.elapsed_ms);
        let dur = u128::from(self.duration_ms);
        let rem3 = rem.pow(3);
        let dur3 = dur.pow(3);
        let frac_rem = (rem3 * 1000) / dur3;
        1000u32.saturating_sub(frac_rem as u32)
    }

    /// Returns true while the highlight fade is still animating.
    pub fn is_active(&self) -> bool {
        self.duration_ms > 0 && self.elapsed_ms < self.duration_ms && self.from_index != self.to_index
    }

    /// Computes the 0..=255 highlight opacity for item `index`, smoothly fading out
    /// `from_index` while fading in `to_index`.
    pub fn alpha_for_index(&self, index: usize) -> u8 {
        if self.from_index == self.to_index {
            return if self.to_index == Some(index) { 255 } else { 0 };
        }
        let p = self.progress_permille();
        if self.to_index == Some(index) {
            ((p * 255 + 500) / 1000).min(255) as u8
        } else if self.from_index == Some(index) {
            (((1000 - p) * 255 + 500) / 1000).min(255) as u8
        } else {
            0
        }
    }
}

/// Event emitted when hover timers or fade transitions reach a state change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HoverEvent {
    SubmenuOpened { depth: usize, folder_item_id: u32 },
    SubmenuClosed { to_depth: usize },
    HighlightTransitionFinished { depth: usize, hovered_index: Option<usize> },
}

/// Result of activating a hovered menu item or selected search result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActivatedItem {
    SubmenuOpened { depth: usize, folder_item_id: u32 },
    AppLaunched { item_id: u32, path: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingSubmenuAction {
    None,
    Open {
        from_depth: usize,
        folder_item_id: u32,
        elapsed_ms: u32,
    },
    CloseTo {
        depth: usize,
        elapsed_ms: u32,
    },
}

/// Active cascading submenu frame on the menu stack.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CascadeFrame {
    pub depth: usize,
    pub parent_item_id: u32,
    pub hovered_index: Option<usize>,
    pub scroll_offset: usize,
    pub anim_elapsed_ms: u32,
    pub anim_duration_ms: u32,
}

impl CascadeFrame {
    /// Quintic ease-out slide fraction in fixed-point `0..=1000`
    /// matching `MenuPaint.cpp:3131-3132` (`1 - (1 - t)^5`).
    pub fn slide_progress_permille(&self) -> u32 {
        if self.anim_duration_ms == 0 || self.anim_elapsed_ms >= self.anim_duration_ms {
            return 1000;
        }
        let rem = u128::from(self.anim_duration_ms - self.anim_elapsed_ms);
        let dur = u128::from(self.anim_duration_ms);
        let rem5 = rem.pow(5);
        let dur5 = dur.pow(5);
        let frac_rem = (rem5 * 1000) / dur5;
        1000u32.saturating_sub(frac_rem as u32)
    }
}

/// Jump List category matching `CJumpGroup::TType` in `JumpLists.cpp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum JumpCategory {
    Pinned,
    Recent,
    Tasks,
}

/// Single Jump List destination entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListEntry {
    pub app_id: String,
    pub title: String,
    pub path: String,
    pub args: String,
    pub category: JumpCategory,
    pub is_separator: bool,
    pub hash: u32,
}

impl JumpListEntry {
    pub fn new(
        app_id: &str,
        title: &str,
        path: &str,
        args: &str,
        category: JumpCategory,
    ) -> Self {
        let mut h = fnv1a_upper(path, FNV_HASH0);
        if !args.is_empty() {
            h = fnv1a_upper(args, h);
        }
        Self {
            app_id: app_id.to_string(),
            title: title.to_string(),
            path: path.to_string(),
            args: args.to_string(),
            category,
            is_separator: false,
            hash: h,
        }
    }
}

/// Live search match tier ordered strictly: `Prefix` > `WordBoundary` > `Substring` > `Keyword`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MatchTier {
    Prefix = 3,
    WordBoundary = 2,
    Substring = 1,
    Keyword = 0,
}

/// Ranked live search result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    pub item_id: u32,
    pub label: String,
    pub path: String,
    pub tier: MatchTier,
    pub launch_rank: u32,
}

/// Options controlling live Start Menu search filtering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchFilterOptions {
    pub allow_subword: bool,
    pub include_folders: bool,
    pub include_path_matches: bool,
    pub deduplicate_by_path: bool,
    pub only_new: bool,
    pub max_results: Option<usize>,
}

impl Default for SearchFilterOptions {
    fn default() -> Self {
        Self {
            allow_subword: true,
            include_folders: false,
            include_path_matches: true,
            deduplicate_by_path: true,
            only_new: false,
            max_results: None,
        }
    }
}

/// Live search result enriched with highlight byte spans and match provenance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilteredSearchResult {
    pub result: SearchResult,
    pub matched_spans: Vec<(usize, usize)>,
    pub matched_via_path: bool,
    pub is_new: bool,
}

/// Incremental Start Menu search box state.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LiveSearchState {
    pub query: String,
    pub options: SearchFilterOptions,
    pub results: Vec<FilteredSearchResult>,
    pub selected_index: Option<usize>,
    pub autocomplete_prefix: Option<String>,
}

// ============================================================================
// Part 3: Win32 / Shell / DWM / UxTheme Compatibility Hooks for vibeDOS
// ============================================================================

/// Known folder IDs queried via `SHGetKnownFolderPath`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum KnownFolderId {
    StartMenu,
    CommonStartMenu,
    Programs,
    CommonPrograms,
    Desktop,
    Documents,
    ControlPanel,
    UserProfile,
}

/// `DWM_BLURBEHIND` mirror for `DwmEnableBlurBehindWindow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DwmBlurBehind {
    pub flags: u32,
    pub enable: bool,
    pub has_region: bool,
    pub transition_on_maximized: bool,
}

/// `ACCENT_STATE` values passed through `SetWindowCompositionAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum AccentState {
    Disabled = 0,
    EnableGradient = 1,
    EnableTransparentGradient = 2,
    EnableBlurBehind = 3,
    EnableAcrylicBlurBehind = 4,
}

/// `ACCENT_POLICY` payload for `WCA_ACCENT_POLICY = 0x13`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccentPolicy {
    pub accent_state: AccentState,
    pub accent_flags: u32,
    pub gradient_color_abgr: u32,
    pub animation_id: u32,
}

/// `WINCOMPATTRDATA` mirror for `user32.dll!SetWindowCompositionAttribute`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowCompositionAttrData {
    pub attrib: u32,
    pub policy: AccentPolicy,
}

pub const WCA_ACCENT_POLICY: u32 = 0x13;
pub const S_OK: u32 = 0x0000_0000;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const E_FAIL: u32 = 0x8000_4005;

/// Compatibility hooks implementing the exact Win32/Shell/DWM/UxTheme APIs
/// Open-Shell invokes at runtime inside vibeDOS.
#[derive(Debug, Clone)]
pub struct Win32CompatLayer {
    known_folders: BTreeMap<KnownFolderId, String>,
    pinned_start_items: Vec<String>,
    blur_windows: BTreeMap<u64, DwmBlurBehind>,
    composition_attrs: BTreeMap<u64, AccentPolicy>,
    open_themes: BTreeMap<u64, String>,
    next_theme_handle: u64,
}

impl Default for Win32CompatLayer {
    fn default() -> Self {
        let mut known_folders = BTreeMap::new();
        known_folders.insert(
            KnownFolderId::StartMenu,
            "C:\\Users\\Default\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu".to_string(),
        );
        known_folders.insert(
            KnownFolderId::CommonStartMenu,
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu".to_string(),
        );
        known_folders.insert(
            KnownFolderId::Programs,
            "C:\\Users\\Default\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs"
                .to_string(),
        );
        known_folders.insert(
            KnownFolderId::CommonPrograms,
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs".to_string(),
        );
        known_folders.insert(
            KnownFolderId::Desktop,
            "C:\\Users\\Default\\Desktop".to_string(),
        );
        known_folders.insert(
            KnownFolderId::Documents,
            "C:\\Users\\Default\\Documents".to_string(),
        );
        known_folders.insert(
            KnownFolderId::ControlPanel,
            "::{26EE0668-A00A-44D7-9371-BEB064C98683}".to_string(),
        );
        known_folders.insert(
            KnownFolderId::UserProfile,
            "C:\\Users\\Default".to_string(),
        );

        Self {
            known_folders,
            pinned_start_items: Vec::new(),
            blur_windows: BTreeMap::new(),
            composition_attrs: BTreeMap::new(),
            open_themes: BTreeMap::new(),
            next_theme_handle: 0x1000,
        }
    }
}

impl Win32CompatLayer {
    /// `shell32.dll!SHGetKnownFolderPath`.
    pub fn sh_get_known_folder_path(&self, id: KnownFolderId) -> Result<String, u32> {
        self.known_folders.get(&id).cloned().ok_or(E_FAIL)
    }

    /// Overrides a known folder path (e.g. for per-user profiles).
    pub fn set_known_folder_path(&mut self, id: KnownFolderId, path: &str) {
        self.known_folders.insert(id, path.to_string());
    }

    /// `IStartMenuPinnedList::Pin` (adds if not already pinned, case-insensitive).
    pub fn start_menu_pinned_list_pin(&mut self, item_path: &str) -> u32 {
        if item_path.is_empty() {
            return E_INVALIDARG;
        }
        if !self
            .pinned_start_items
            .iter()
            .any(|p| p.eq_ignore_ascii_case(item_path))
        {
            self.pinned_start_items.push(item_path.to_string());
        }
        S_OK
    }

    /// `IStartMenuPinnedList::RemoveFromList`.
    pub fn start_menu_pinned_list_unpin(&mut self, item_path: &str) -> u32 {
        let before = self.pinned_start_items.len();
        self.pinned_start_items
            .retain(|p| !p.eq_ignore_ascii_case(item_path));
        if self.pinned_start_items.len() < before {
            S_OK
        } else {
            E_FAIL
        }
    }

    pub fn start_menu_pinned_items(&self) -> &[String] {
        &self.pinned_start_items
    }

    /// `dwmapi.dll!DwmEnableBlurBehindWindow`.
    pub fn dwm_enable_blur_behind_window(&mut self, hwnd: u64, blur: DwmBlurBehind) -> u32 {
        if hwnd == 0 {
            return E_INVALIDARG;
        }
        self.blur_windows.insert(hwnd, blur);
        S_OK
    }

    pub fn blur_state(&self, hwnd: u64) -> Option<DwmBlurBehind> {
        self.blur_windows.get(&hwnd).copied()
    }

    /// `user32.dll!SetWindowCompositionAttribute` (`WCA_ACCENT_POLICY = 0x13`).
    pub fn set_window_composition_attribute(
        &mut self,
        hwnd: u64,
        data: WindowCompositionAttrData,
    ) -> bool {
        if hwnd == 0 || data.attrib != WCA_ACCENT_POLICY {
            return false;
        }
        self.composition_attrs.insert(hwnd, data.policy);
        true
    }

    pub fn composition_policy(&self, hwnd: u64) -> Option<AccentPolicy> {
        self.composition_attrs.get(&hwnd).copied()
    }

    /// `uxtheme.dll!OpenThemeData` (supports semicolon-separated fallback class lists).
    pub fn open_theme_data(&mut self, _hwnd: u64, class_list: &str) -> Option<u64> {
        let supported = [
            "window",
            "compositedwindow::window",
            "menu",
            "darkmode_explorer",
            "darkmode_explorer::treeview",
            "taskbar",
            "treeview",
            "explorer::treeview",
        ];
        for candidate in class_list.split(';').map(str::trim).filter(|s| !s.is_empty()) {
            let low = candidate.to_ascii_lowercase();
            if supported.iter().any(|s| *s == low) {
                let handle = self.next_theme_handle;
                self.next_theme_handle += 1;
                self.open_themes.insert(handle, candidate.to_string());
                return Some(handle);
            }
        }
        None
    }

    /// Returns the resolved UxTheme class name for an open theme handle.
    pub fn theme_class(&self, htheme: u64) -> Option<&str> {
        self.open_themes.get(&htheme).map(String::as_str)
    }

    /// Expands `%USERPROFILE%`, `%APPDATA%`, and `%PROGRAMDATA%` prefixes using known folders.
    pub fn expand_env_path(&self, path: &str) -> String {
        let upper = path.to_ascii_uppercase();
        if let Some(rest) = strip_prefix_ignore_ascii_case(path, &upper, "%USERPROFILE%") {
            if let Some(base) = self.known_folders.get(&KnownFolderId::UserProfile) {
                let mut out = base.clone();
                out.push_str(rest);
                return out;
            }
        }
        if let Some(rest) = strip_prefix_ignore_ascii_case(path, &upper, "%APPDATA%") {
            if let Some(base) = self.known_folders.get(&KnownFolderId::UserProfile) {
                let mut out = base.clone();
                out.push_str("\\AppData\\Roaming");
                out.push_str(rest);
                return out;
            }
        }
        if let Some(rest) = strip_prefix_ignore_ascii_case(path, &upper, "%PROGRAMDATA%") {
            if let Some(base) = self.known_folders.get(&KnownFolderId::CommonStartMenu) {
                if let Some(pd) = base.strip_suffix("\\Microsoft\\Windows\\Start Menu") {
                    let mut out = pd.to_string();
                    out.push_str(rest);
                    return out;
                }
            }
        }
        path.to_string()
    }

    /// `uxtheme.dll!CloseThemeData`.
    pub fn close_theme_data(&mut self, htheme: u64) -> u32 {
        if self.open_themes.remove(&htheme).is_some() {
            S_OK
        } else {
            E_INVALIDARG
        }
    }

    pub fn open_theme_count(&self) -> usize {
        self.open_themes.len()
    }
}

/// Complete Open-Shell Start Menu runtime engine.
#[derive(Debug, Clone)]
pub struct OpenShellMenuEngine {
    pub skin: OpenShellSkin,
    pub root_items: Vec<MenuItem>,
    pub cascade_stack: Vec<CascadeFrame>,
    pub jump_lists: BTreeMap<String, Vec<JumpListEntry>>,
    pub item_ranks: BTreeMap<u32, u32>,
    pub compat: Win32CompatLayer,
    hover_config: HoverDelayConfig,
    hover_transitions: Vec<HoverTransition>,
    pending_submenu: PendingSubmenuAction,
    live_search: LiveSearchState,
}

impl OpenShellMenuEngine {
    pub fn new(style: SkinStyle) -> Self {
        let hover_config = HoverDelayConfig::default();
        Self {
            skin: OpenShellSkin::preset(style),
            root_items: Vec::new(),
            cascade_stack: vec![CascadeFrame {
                depth: 0,
                parent_item_id: 0,
                hovered_index: None,
                scroll_offset: 0,
                anim_elapsed_ms: 0,
                anim_duration_ms: hover_config.slide_duration_ms,
            }],
            jump_lists: BTreeMap::new(),
            item_ranks: BTreeMap::new(),
            compat: Win32CompatLayer::default(),
            hover_config,
            hover_transitions: vec![HoverTransition::settled(None)],
            pending_submenu: PendingSubmenuAction::None,
            live_search: LiveSearchState::default(),
        }
    }

    pub fn set_items(&mut self, items: Vec<MenuItem>) {
        self.root_items = items;
        if !self.live_search.query.is_empty() {
            let q = self.live_search.query.clone();
            self.set_search_query(&q);
        }
    }

    /// Configures hover fade and submenu open/close delay timings.
    pub fn set_hover_config(&mut self, config: HoverDelayConfig) {
        self.hover_config = config;
    }

    pub fn hover_config(&self) -> HoverDelayConfig {
        self.hover_config
    }

    /// Returns the slice of `MenuItem`s displayed in the cascade frame at `depth`.
    pub fn items_at_depth(&self, depth: usize) -> Option<&[MenuItem]> {
        let frame = self.cascade_stack.get(depth)?;
        if depth == 0 {
            Some(&self.root_items)
        } else {
            find_item_by_id(&self.root_items, frame.parent_item_id).map(|i| i.children.as_slice())
        }
    }

    fn sync_hover_transitions_len(&mut self) {
        self.hover_transitions.truncate(self.cascade_stack.len());
        while self.hover_transitions.len() < self.cascade_stack.len() {
            let idx = self.hover_transitions.len();
            self.hover_transitions
                .push(HoverTransition::settled(self.cascade_stack[idx].hovered_index));
        }
    }

    /// Opens a cascading submenu for a folder item at `from_depth`.
    pub fn open_submenu(&mut self, from_depth: usize, folder_item_id: u32, anim_ms: u32) -> bool {
        if find_item_by_id(&self.root_items, folder_item_id)
            .map(|i| !i.is_folder)
            .unwrap_or(true)
        {
            return false;
        }
        self.cascade_stack.truncate(from_depth + 1);
        self.cascade_stack.push(CascadeFrame {
            depth: from_depth + 1,
            parent_item_id: folder_item_id,
            hovered_index: None,
            scroll_offset: 0,
            anim_elapsed_ms: 0,
            anim_duration_ms: anim_ms,
        });
        self.sync_hover_transitions_len();
        self.pending_submenu = PendingSubmenuAction::None;
        true
    }

    /// Closes cascading submenus deeper than `depth`.
    pub fn close_submenus_to(&mut self, depth: usize) {
        self.cascade_stack.truncate(depth + 1);
        self.sync_hover_transitions_len();
        self.pending_submenu = PendingSubmenuAction::None;
    }

    /// Updates pointer hover at `depth`, starting a smooth highlight fade transition and
    /// scheduling delayed submenu open/close behavior matching Open-Shell `MenuContainer.cpp`.
    /// Returns `false` if `depth` is out of bounds or `index` targets a separator/invalid item.
    pub fn hover_item(&mut self, depth: usize, index: Option<usize>) -> bool {
        let Some(items) = self.items_at_depth(depth) else {
            return false;
        };
        let target_folder_id = if let Some(idx) = index {
            let Some(item) = items.get(idx) else {
                return false;
            };
            if item.is_separator {
                return false;
            }
            if item.is_folder {
                Some(item.id)
            } else {
                None
            }
        } else {
            None
        };

        self.sync_hover_transitions_len();
        let prev = self.cascade_stack[depth].hovered_index;
        if prev != index {
            self.cascade_stack[depth].hovered_index = index;
            self.hover_transitions[depth] = HoverTransition {
                from_index: prev,
                to_index: index,
                elapsed_ms: 0,
                duration_ms: self.hover_config.highlight_fade_ms,
            };
        }

        // Schedule delayed submenu open for folders, or delayed close when leaving to a non-folder.
        if let Some(folder_id) = target_folder_id {
            let already_open = self
                .cascade_stack
                .get(depth + 1)
                .map(|f| f.parent_item_id == folder_id)
                .unwrap_or(false);
            if already_open {
                self.pending_submenu = PendingSubmenuAction::None;
            } else {
                self.pending_submenu = PendingSubmenuAction::Open {
                    from_depth: depth,
                    folder_item_id: folder_id,
                    elapsed_ms: 0,
                };
            }
        } else if self.cascade_stack.len() > depth + 1 {
            self.pending_submenu = PendingSubmenuAction::CloseTo {
                depth,
                elapsed_ms: 0,
            };
        } else {
            self.pending_submenu = PendingSubmenuAction::None;
        }
        true
    }

    /// Moves keyboard highlight to the next non-separator item at `depth` (wrapping around).
    pub fn hover_next(&mut self, depth: usize) -> Option<usize> {
        let next_idx = {
            let items = self.items_at_depth(depth)?;
            let len = items.len();
            if len == 0 {
                return None;
            }
            let start = self.cascade_stack[depth]
                .hovered_index
                .map(|i| (i + 1) % len)
                .unwrap_or(0);
            (0..len)
                .map(|offset| (start + offset) % len)
                .find(|&idx| !items[idx].is_separator)?
        };
        self.sync_hover_transitions_len();
        let prev = self.cascade_stack[depth].hovered_index;
        self.cascade_stack[depth].hovered_index = Some(next_idx);
        self.hover_transitions[depth] = HoverTransition {
            from_index: prev,
            to_index: Some(next_idx),
            elapsed_ms: 0,
            duration_ms: self.hover_config.highlight_fade_ms,
        };
        self.pending_submenu = PendingSubmenuAction::None;
        Some(next_idx)
    }

    /// Moves keyboard highlight to the previous non-separator item at `depth` (wrapping around).
    pub fn hover_prev(&mut self, depth: usize) -> Option<usize> {
        let prev_idx = {
            let items = self.items_at_depth(depth)?;
            let len = items.len();
            if len == 0 {
                return None;
            }
            let start = self.cascade_stack[depth]
                .hovered_index
                .map(|i| (i + len - 1) % len)
                .unwrap_or(len - 1);
            (0..len)
                .map(|offset| (start + len - offset) % len)
                .find(|&idx| !items[idx].is_separator)?
        };
        self.sync_hover_transitions_len();
        let prev = self.cascade_stack[depth].hovered_index;
        self.cascade_stack[depth].hovered_index = Some(prev_idx);
        self.hover_transitions[depth] = HoverTransition {
            from_index: prev,
            to_index: Some(prev_idx),
            elapsed_ms: 0,
            duration_ms: self.hover_config.highlight_fade_ms,
        };
        self.pending_submenu = PendingSubmenuAction::None;
        Some(prev_idx)
    }

    /// Adjusts `scroll_offset` on `cascade_stack[depth]` so `hovered_index` stays within `visible_rows`.
    pub fn ensure_hovered_visible(&mut self, depth: usize, visible_rows: usize) {
        if visible_rows == 0 {
            return;
        }
        let Some(frame) = self.cascade_stack.get_mut(depth) else {
            return;
        };
        let Some(hovered) = frame.hovered_index else {
            return;
        };
        if hovered < frame.scroll_offset {
            frame.scroll_offset = hovered;
        } else if hovered >= frame.scroll_offset + visible_rows {
            frame.scroll_offset = hovered + 1 - visible_rows;
        }
    }

    /// Activates the currently hovered item at `depth` (opens folder submenu immediately,
    /// or records a launch and returns `ActivatedItem::AppLaunched`).
    pub fn activate_hovered(&mut self, depth: usize) -> Option<ActivatedItem> {
        let hovered = self.cascade_stack.get(depth)?.hovered_index?;
        let (item_id, is_folder, is_separator, path) = {
            let item = self.items_at_depth(depth)?.get(hovered)?;
            (item.id, item.is_folder, item.is_separator, item.path.clone())
        };
        if is_separator {
            return None;
        }
        if is_folder {
            let anim_ms = self.hover_config.slide_duration_ms;
            if self.open_submenu(depth, item_id, anim_ms) {
                return Some(ActivatedItem::SubmenuOpened {
                    depth: depth + 1,
                    folder_item_id: item_id,
                });
            }
            None
        } else {
            self.record_launch(item_id);
            Some(ActivatedItem::AppLaunched { item_id, path })
        }
    }

    /// Returns the smooth 0..=255 highlight opacity for item `index` at `depth`.
    pub fn hover_alpha(&self, depth: usize, index: usize) -> u8 {
        if let Some(tr) = self.hover_transitions.get(depth) {
            tr.alpha_for_index(index)
        } else if self
            .cascade_stack
            .get(depth)
            .and_then(|f| f.hovered_index)
            == Some(index)
        {
            255
        } else {
            0
        }
    }

    /// Returns the current `HoverTransition` for `depth`, if present.
    pub fn hover_transition(&self, depth: usize) -> Option<&HoverTransition> {
        self.hover_transitions.get(depth)
    }

    /// Advances hover highlight fade transitions and pending submenu open/close timers by `dt_ms`.
    pub fn tick_hover_transitions(&mut self, dt_ms: u32) -> Vec<HoverEvent> {
        self.sync_hover_transitions_len();
        let mut events = Vec::new();
        for (depth, tr) in self.hover_transitions.iter_mut().enumerate() {
            if tr.is_active() {
                tr.elapsed_ms = tr.elapsed_ms.saturating_add(dt_ms).min(tr.duration_ms);
                if tr.elapsed_ms >= tr.duration_ms {
                    tr.from_index = tr.to_index;
                    events.push(HoverEvent::HighlightTransitionFinished {
                        depth,
                        hovered_index: tr.to_index,
                    });
                }
            }
        }

        match self.pending_submenu {
            PendingSubmenuAction::None => {}
            PendingSubmenuAction::Open {
                from_depth,
                folder_item_id,
                elapsed_ms,
            } => {
                let next_elapsed = elapsed_ms.saturating_add(dt_ms);
                if next_elapsed >= self.hover_config.submenu_open_delay_ms {
                    let anim_ms = self.hover_config.slide_duration_ms;
                    if self.open_submenu(from_depth, folder_item_id, anim_ms) {
                        events.push(HoverEvent::SubmenuOpened {
                            depth: from_depth + 1,
                            folder_item_id,
                        });
                    } else {
                        self.pending_submenu = PendingSubmenuAction::None;
                    }
                } else {
                    self.pending_submenu = PendingSubmenuAction::Open {
                        from_depth,
                        folder_item_id,
                        elapsed_ms: next_elapsed,
                    };
                }
            }
            PendingSubmenuAction::CloseTo { depth, elapsed_ms } => {
                let next_elapsed = elapsed_ms.saturating_add(dt_ms);
                if next_elapsed >= self.hover_config.submenu_close_delay_ms {
                    self.close_submenus_to(depth);
                    events.push(HoverEvent::SubmenuClosed { to_depth: depth });
                } else {
                    self.pending_submenu = PendingSubmenuAction::CloseTo {
                        depth,
                        elapsed_ms: next_elapsed,
                    };
                }
            }
        }

        events
    }

    /// Advances active cascade slide animations and hover transitions by `dt_ms`.
    pub fn tick_animations(&mut self, dt_ms: u32) {
        for frame in &mut self.cascade_stack {
            frame.anim_elapsed_ms = frame
                .anim_elapsed_ms
                .saturating_add(dt_ms)
                .min(frame.anim_duration_ms);
        }
        let _ = self.tick_hover_transitions(dt_ms);
    }

    /// Adds a Jump List entry, deduplicating by FNV-1a(upper(path), args).
    pub fn add_jump_entry(&mut self, entry: JumpListEntry) -> bool {
        let list = self.jump_lists.entry(entry.app_id.clone()).or_default();
        if list.iter().any(|e| e.hash == entry.hash && !entry.is_separator) {
            return false;
        }
        list.push(entry);
        true
    }

    /// Mirrors `IAutomaticDestinationList::PinItem(pItem, pinIndex)`:
    /// `pin_index == -1` pins the item; `pin_index == -2` unpins it back to Recent.
    pub fn pin_jump_item(&mut self, app_id: &str, path: &str, pin_index: i32) -> bool {
        let target_hash = fnv1a_upper(path, FNV_HASH0);
        let Some(list) = self.jump_lists.get_mut(app_id) else {
            return false;
        };
        if let Some(entry) = list
            .iter_mut()
            .find(|e| e.hash == target_hash || e.path.eq_ignore_ascii_case(path))
        {
            if pin_index == -1 {
                entry.category = JumpCategory::Pinned;
                return true;
            } else if pin_index == -2 {
                entry.category = JumpCategory::Recent;
                return true;
            }
        }
        false
    }

    /// Returns Jump List entries ordered by Pinned, then Recent, then Tasks.
    pub fn get_jump_list(&self, app_id: &str) -> Vec<JumpListEntry> {
        let mut out = self.jump_lists.get(app_id).cloned().unwrap_or_default();
        out.sort_by_key(|e| e.category);
        out
    }

    /// Records a launch for `item_id` (mirrors `CSearchManager::AddItemRank`).
    pub fn record_launch(&mut self, item_id: u32) {
        let count = self.item_ranks.entry(item_id).or_insert(0);
        *count = count.saturating_add(1);
    }

    /// Detects path autocomplete prefixes (`C:\...`, `\\server\...`, `%ENV%\...`)
    /// matching `ParseAutoCompletePath` in `SearchManager.cpp:80-106`.
    pub fn parse_autocomplete_path(query: &str) -> Option<&str> {
        let bytes = query.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            if let Some(pos) = query[2..].rfind('\\') {
                return Some(&query[..2 + pos]);
            }
            return Some(query);
        }
        if query.starts_with("\\\\") {
            if let Some(pos) = query[2..].rfind('\\') {
                return Some(&query[..2 + pos]);
            }
        }
        if query.starts_with('%') {
            if let Some(pos) = query[1..].rfind('\\') {
                return Some(&query[..1 + pos]);
            }
        }
        None
    }

    /// Live search across all items (flattening nested folders) with exact ranking:
    /// `Prefix` > `WordBoundary` > `Substring` > `Keyword`, then `launch_rank` descending,
    /// then label ascending.
    pub fn search(&self, query: &str, allow_subword: bool) -> Vec<SearchResult> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let tokens: Vec<String> = q
            .split_whitespace()
            .map(|t| t.to_ascii_lowercase())
            .collect();
        if tokens.is_empty() {
            return Vec::new();
        }

        let mut flat = Vec::new();
        collect_flat_items(&self.root_items, &mut flat);

        let mut results = Vec::new();
        for item in flat {
            if item.is_separator || item.is_folder {
                continue;
            }
            if let Some(tier) = classify_match(&item.label, &item.keywords, &tokens, allow_subword)
            {
                let launch_rank = self.item_ranks.get(&item.id).copied().unwrap_or(0);
                results.push(SearchResult {
                    item_id: item.id,
                    label: item.label.clone(),
                    path: item.path.clone(),
                    tier,
                    launch_rank,
                });
            }
        }

        results.sort_by(|a, b| {
            b.tier
                .cmp(&a.tier)
                .then_with(|| b.launch_rank.cmp(&a.launch_rank))
                .then_with(|| a.label.cmp(&b.label))
        });
        results
    }

    /// Filtered live search supporting quoted phrases, `-negation` exclusion terms,
    /// executable filename/path matching, path deduplication, highlight spans, and result limits.
    pub fn search_filtered(
        &self,
        query: &str,
        options: &SearchFilterOptions,
    ) -> Vec<FilteredSearchResult> {
        let parsed = parse_search_query(query);
        if parsed.positive.is_empty() {
            return Vec::new();
        }

        let mut flat = Vec::new();
        collect_flat_items(&self.root_items, &mut flat);

        let mut results = Vec::new();
        for item in flat {
            if item.is_separator {
                continue;
            }
            if item.is_folder && !options.include_folders {
                continue;
            }
            if options.only_new && !item.is_new {
                continue;
            }
            if matches_any_negation(&item.label, &item.keywords, &item.path, &parsed.negative) {
                continue;
            }

            let mut matched_via_path = false;
            let tier = match classify_match(
                &item.label,
                &item.keywords,
                &parsed.positive,
                options.allow_subword,
            ) {
                Some(t) => Some(t),
                None if options.include_path_matches && !item.path.is_empty() => {
                    let fname = path_basename(&item.path);
                    let stem = fname
                        .rsplit_once('.')
                        .map(|(s, _)| s)
                        .unwrap_or(fname);
                    if classify_match(stem, &[], &parsed.positive, options.allow_subword).is_some()
                        || classify_match(fname, &[], &parsed.positive, options.allow_subword)
                            .is_some()
                    {
                        matched_via_path = true;
                        Some(MatchTier::Keyword)
                    } else {
                        None
                    }
                }
                None => None,
            };

            if let Some(tier) = tier {
                let launch_rank = self.item_ranks.get(&item.id).copied().unwrap_or(0);
                let matched_spans = compute_match_spans(&item.label, &parsed.positive);
                results.push(FilteredSearchResult {
                    result: SearchResult {
                        item_id: item.id,
                        label: item.label.clone(),
                        path: item.path.clone(),
                        tier,
                        launch_rank,
                    },
                    matched_spans,
                    matched_via_path,
                    is_new: item.is_new,
                });
            }
        }

        results.sort_by(|a, b| {
            b.result
                .tier
                .cmp(&a.result.tier)
                .then_with(|| b.result.launch_rank.cmp(&a.result.launch_rank))
                .then_with(|| a.result.label.cmp(&b.result.label))
        });

        if options.deduplicate_by_path {
            let mut seen_paths = BTreeSet::new();
            results.retain(|r| {
                if r.result.path.is_empty() {
                    true
                } else {
                    seen_paths.insert(fnv1a_upper(&r.result.path, FNV_HASH0))
                }
            });
        }

        if let Some(limit) = options.max_results {
            results.truncate(limit);
        }

        results
    }

    /// Updates the live Start Menu search box query, filtering immediately, collapsing
    /// open cascading submenus while searching, and selecting the top result.
    pub fn set_search_query(&mut self, query: &str) -> &[FilteredSearchResult] {
        self.live_search.query = query.to_string();
        let trimmed = query.trim();
        if trimmed.is_empty() {
            self.live_search.results.clear();
            self.live_search.selected_index = None;
            self.live_search.autocomplete_prefix = None;
            return &self.live_search.results;
        }
        self.close_submenus_to(0);
        self.live_search.autocomplete_prefix =
            Self::parse_autocomplete_path(trimmed).map(ToString::to_string);
        self.live_search.results = self.search_filtered(trimmed, &self.live_search.options);
        self.live_search.selected_index = if self.live_search.results.is_empty() {
            None
        } else {
            Some(0)
        };
        &self.live_search.results
    }

    /// Updates live search filter options and re-filters immediately if a query is active.
    pub fn set_search_options(&mut self, options: SearchFilterOptions) {
        self.live_search.options = options;
        if !self.live_search.query.trim().is_empty() {
            let q = self.live_search.query.clone();
            self.set_search_query(&q);
        }
    }

    /// Clears the live search box and restores normal menu browsing.
    pub fn clear_search(&mut self) {
        self.live_search.query.clear();
        self.live_search.results.clear();
        self.live_search.selected_index = None;
        self.live_search.autocomplete_prefix = None;
    }

    pub fn live_search_state(&self) -> &LiveSearchState {
        &self.live_search
    }

    pub fn is_searching(&self) -> bool {
        !self.live_search.query.trim().is_empty()
    }

    /// Moves live search selection down by one result (wrapping around).
    pub fn select_next_search_result(&mut self) -> Option<usize> {
        let len = self.live_search.results.len();
        if len == 0 {
            self.live_search.selected_index = None;
            return None;
        }
        let next = self
            .live_search
            .selected_index
            .map(|i| (i + 1) % len)
            .unwrap_or(0);
        self.live_search.selected_index = Some(next);
        Some(next)
    }

    /// Moves live search selection up by one result (wrapping around).
    pub fn select_prev_search_result(&mut self) -> Option<usize> {
        let len = self.live_search.results.len();
        if len == 0 {
            self.live_search.selected_index = None;
            return None;
        }
        let prev = self
            .live_search
            .selected_index
            .map(|i| (i + len - 1) % len)
            .unwrap_or(len - 1);
        self.live_search.selected_index = Some(prev);
        Some(prev)
    }

    /// Launches the currently selected live search result and increments its launch rank.
    pub fn activate_selected_search_result(&mut self) -> Option<ActivatedItem> {
        let idx = self.live_search.selected_index?;
        let hit = self.live_search.results.get(idx)?;
        let item_id = hit.result.item_id;
        let path = hit.result.path.clone();
        self.record_launch(item_id);
        Some(ActivatedItem::AppLaunched { item_id, path })
    }

    /// Returns case-insensitive path autocomplete candidates from known folders,
    /// pinned Start Menu items, and menu item paths matching `query`.
    pub fn autocomplete_candidates(&self, query: &str) -> Vec<String> {
        let trimmed = query.trim();
        if trimmed.is_empty() || Self::parse_autocomplete_path(trimmed).is_none() {
            return Vec::new();
        }
        let expanded = self.compat.expand_env_path(trimmed);
        let needle = expanded.to_ascii_lowercase();

        let mut pool = Vec::new();
        for id in [
            KnownFolderId::StartMenu,
            KnownFolderId::CommonStartMenu,
            KnownFolderId::Programs,
            KnownFolderId::CommonPrograms,
            KnownFolderId::Desktop,
            KnownFolderId::Documents,
            KnownFolderId::UserProfile,
        ] {
            if let Ok(p) = self.compat.sh_get_known_folder_path(id) {
                pool.push(p);
            }
        }
        for p in self.compat.start_menu_pinned_items() {
            pool.push(p.clone());
        }
        let mut flat = Vec::new();
        collect_flat_items(&self.root_items, &mut flat);
        for item in flat {
            if !item.path.is_empty() {
                pool.push(item.path.clone());
            }
        }

        let mut seen = BTreeSet::new();
        let mut out = Vec::new();
        for cand in pool {
            if cand.to_ascii_lowercase().starts_with(&needle)
                && seen.insert(fnv1a_upper(&cand, FNV_HASH0))
            {
                out.push(cand);
            }
        }
        out.sort();
        out
    }
}

fn strip_prefix_ignore_ascii_case<'a>(raw: &'a str, upper: &str, prefix: &str) -> Option<&'a str> {
    if upper.starts_with(prefix) {
        Some(&raw[prefix.len()..])
    } else {
        None
    }
}

struct ParsedSearchQuery {
    positive: Vec<String>,
    negative: Vec<String>,
}

fn parse_search_query(query: &str) -> ParsedSearchQuery {
    let mut positive = Vec::new();
    let mut negative = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut is_neg = false;

    let flush = |cur: &mut String,
                 is_neg: &mut bool,
                 positive: &mut Vec<String>,
                 negative: &mut Vec<String>| {
        if !cur.is_empty() {
            let tok = cur.to_ascii_lowercase();
            if *is_neg {
                negative.push(tok);
            } else {
                positive.push(tok);
            }
            cur.clear();
        }
        *is_neg = false;
    };

    for ch in query.trim().chars() {
        match ch {
            '"' => {
                if in_quotes {
                    in_quotes = false;
                    flush(&mut cur, &mut is_neg, &mut positive, &mut negative);
                } else {
                    if !cur.is_empty() {
                        flush(&mut cur, &mut is_neg, &mut positive, &mut negative);
                    }
                    in_quotes = true;
                }
            }
            c if c.is_whitespace() && !in_quotes => {
                flush(&mut cur, &mut is_neg, &mut positive, &mut negative);
            }
            '-' if !in_quotes && cur.is_empty() && !is_neg => {
                is_neg = true;
            }
            c => cur.push(c),
        }
    }
    flush(&mut cur, &mut is_neg, &mut positive, &mut negative);
    ParsedSearchQuery { positive, negative }
}

fn path_basename(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

fn matches_any_negation(label: &str, keywords: &[String], path: &str, negative: &[String]) -> bool {
    if negative.is_empty() {
        return false;
    }
    let low_label = label.to_ascii_lowercase();
    let low_path = path.to_ascii_lowercase();
    negative.iter().any(|neg| {
        low_label.contains(neg.as_str())
            || low_path.contains(neg.as_str())
            || keywords
                .iter()
                .any(|k| k.to_ascii_lowercase().contains(neg.as_str()))
    })
}

fn compute_match_spans(label: &str, tokens: &[String]) -> Vec<(usize, usize)> {
    let low = label.to_ascii_lowercase();
    let mut spans: Vec<(usize, usize)> = Vec::new();
    for tok in tokens {
        if tok.is_empty() {
            continue;
        }
        // Prefer word-boundary match position when available, else first substring occurrence.
        let mut best: Option<usize> = None;
        let mut search_from = 0usize;
        while let Some(rel) = low[search_from..].find(tok.as_str()) {
            let pos = search_from + rel;
            let at_boundary = pos == 0
                || low[..pos]
                    .chars()
                    .next_back()
                    .map(is_word_delimiter)
                    .unwrap_or(true);
            if at_boundary {
                best = Some(pos);
                break;
            }
            if best.is_none() {
                best = Some(pos);
            }
            search_from = pos + 1;
        }
        if let Some(start) = best {
            spans.push((start, start + tok.len()));
        }
    }
    spans.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (s, e) in spans {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 {
                last.1 = last.1.max(e);
                continue;
            }
        }
        merged.push((s, e));
    }
    merged
}

fn find_item_by_id<'a>(items: &'a [MenuItem], id: u32) -> Option<&'a MenuItem> {
    for item in items {
        if item.id == id {
            return Some(item);
        }
        if let Some(found) = find_item_by_id(&item.children, id) {
            return Some(found);
        }
    }
    None
}

fn collect_flat_items<'a>(items: &'a [MenuItem], out: &mut Vec<&'a MenuItem>) {
    for item in items {
        out.push(item);
        if !item.children.is_empty() {
            collect_flat_items(&item.children, out);
        }
    }
}

/// Word boundary delimiters from `SearchManager.cpp:1482`.
fn is_word_delimiter(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t' | '.' | ',' | '$' | '&' | '[' | ']' | '{' | '}' | '(' | ')' | ';' | '|' | '-' | '_'
    )
}

fn classify_match(
    label: &str,
    keywords: &[String],
    tokens: &[String],
    allow_subword: bool,
) -> Option<MatchTier> {
    let low = label.to_ascii_lowercase();
    let words: Vec<&str> = low
        .split(is_word_delimiter)
        .filter(|w| !w.is_empty())
        .collect();

    // Check Prefix: single-token or multi-token prefix on the full label.
    if tokens.len() == 1 && low.starts_with(&tokens[0]) {
        return Some(MatchTier::Prefix);
    }

    // Check WordBoundary: every token matches the start of some word in `label`.
    let all_word_boundary = tokens
        .iter()
        .all(|tok| words.iter().any(|w| w.starts_with(tok.as_str())));
    if all_word_boundary {
        if low.starts_with(&tokens[0]) {
            return Some(MatchTier::Prefix);
        }
        return Some(MatchTier::WordBoundary);
    }

    // Check Substring (when enabled): every token appears anywhere in `label`.
    if allow_subword && tokens.iter().all(|tok| low.contains(tok.as_str())) {
        return Some(MatchTier::Substring);
    }

    // Check Keywords fallback.
    if !keywords.is_empty() {
        let joined: Vec<String> = keywords.iter().map(|k| k.to_ascii_lowercase()).collect();
        let kw_match = tokens
            .iter()
            .all(|tok| joined.iter().any(|k| k.contains(tok.as_str())));
        if kw_match {
            return Some(MatchTier::Keyword);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skin_presets_match_exact_margins_and_opacities() {
        let classic = OpenShellSkin::preset(SkinStyle::Classic);
        assert_eq!(classic.main_opacity, SkinOpacity::Solid);
        assert_eq!(classic.main_padding, SkinMargins::new(0, 2, 2, 2));

        let xp = OpenShellSkin::preset(SkinStyle::WinXpLuna);
        assert_eq!(xp.main_opacity, SkinOpacity::Alpha);
        assert_eq!(xp.submenu_opacity, SkinOpacity::Region);
        assert_eq!(xp.user_frame.bitmap_id, 19);
        assert_eq!(xp.main2_shadow.glow_color, 0x0C50B1);
        assert_eq!(xp.main2_shadow.glow_size, 2);

        let aero = OpenShellSkin::preset(SkinStyle::Win7Aero);
        assert_eq!(aero.main_opacity, SkinOpacity::Glass);
        assert_eq!(aero.main2_opacity, SkinOpacity::FullGlass);
        assert!(aero.user_frame.outside_menu);
        assert_eq!(aero.main_slices.slices_x[..6], [13, 1, 6, 0, 1, 7]);
        assert_eq!(aero.main_slices.slices_y[..3], [13, 360, 12]);

        let win8 = OpenShellSkin::preset(SkinStyle::Win8Metro);
        assert_eq!(win8.main2_shadow.shadow_colors[0], Some(0x404040));

        let win10 = OpenShellSkin::preset(SkinStyle::Win10Fluent);
        assert_eq!(win10.version, 3);
        assert_eq!(win10.main_opacity, SkinOpacity::Region);
        assert_eq!(win10.main_padding.scale_pct, [100, 100, 88, 100]);
    }

    #[test]
    fn skin_parser_handles_conditional_sections_and_metro_tokens() {
        let src = r#"
; Sample Open-Shell .skin7 excerpt
Version=3
Main_opacity=glass
Main2_opacity=fullglass
Main_bitmap_slices_X=13,1,6,0,1,7
Main_bitmap_slices_Y=13,360,12
Main_font="Segoe UI",normal,-9
Main_text_color=$StartPrimaryText|#112233,#FFFFFF,#7F7F7F,#7F7F7F
OPTION LARGE_FONT=#7006,0
OPTION GLASS_SHADOW=#7024,0
[LARGE_FONT]
Main_font="Segoe UI",bold,-11,100%
[GLASS_SHADOW AND NOT OPAQUE]
Main2_text_shadow_color=#404040,#404040,#000000,#000000
[OPAQUE]
Main_opacity=region
"#;
        let mut opts = BTreeSet::new();
        opts.insert("LARGE_FONT".to_string());
        opts.insert("GLASS_SHADOW".to_string());
        let mut palette = BTreeMap::new();
        palette.insert("StartPrimaryText".to_string(), 0xFAFAFA);

        let skin = OpenShellSkin::parse(src, SkinStyle::Win7Aero, &opts, &palette);
        assert_eq!(skin.version, 3);
        assert_eq!(skin.main_opacity, SkinOpacity::Glass);
        assert_eq!(skin.main_font.style, FontStyle::Bold);
        assert_eq!(skin.main_font.point_size, -11);
        assert_eq!(skin.main_text_colors[0], 0xFAFAFA);
        assert_eq!(skin.main2_shadow.shadow_colors[0], Some(0x404040));
    }

    #[test]
    fn dpi_scaling_fake_glass_and_3tint_blend() {
        let aero = OpenShellSkin::preset(SkinStyle::Win7Aero);
        let dwm = DwmColorizationParams::default();
        let eval_96 = aero.evaluate(96, true, &dwm);
        assert_eq!(eval_96.small_icon_px, 16);
        assert_eq!(eval_96.large_icon_px, 32);
        assert_eq!(eval_96.main_font_px, 12);
        assert!(!eval_96.fake_glass);

        // 144 DPI (150%) + glass disabled triggers FakeGlass downgrade.
        let eval_144 = aero.evaluate(144, false, &dwm);
        assert_eq!(eval_144.small_icon_px, 24);
        assert_eq!(eval_144.large_icon_px, 48);
        assert!(eval_144.fake_glass);
        assert_eq!(eval_144.effective_main_opacity, SkinOpacity::Alpha);
        assert_eq!(eval_144.effective_main2_opacity, SkinOpacity::FullAlpha);

        // FakeGlass alpha curve boosts mid-tones strongly (128 -> ~222).
        let remapped = fake_glass_remap_alpha(128);
        assert!((218..=226).contains(&remapped));
        assert_eq!(fake_glass_remap_alpha(0), 0);
        assert_eq!(fake_glass_remap_alpha(255), 255);

        // 3-channel mask blend with pure green channel selects tint2.
        let blended = blend_color_3tint(
            0x000000,
            0x00FF00,
            None,
            0xFF11_2233,
            0x0000_0000,
            eval_96.glass_tint,
        );
        assert_eq!(blended, 0x112233);
    }

    #[test]
    fn nine_slice_clamps_small_destinations() {
        let patches = compute_nine_slice(30, 30, 0, 0, 100, 40, SkinMargins::new(4, 4, 4, 4));
        assert_eq!(patches.len(), 9);
        // Center patch spans x=[4..96], y=[4..36] -> w=92, h=32.
        assert_eq!(patches[4].dst, [4, 4, 92, 32]);

        // Destination narrower than left+right (6 < 8): center column collapses cleanly.
        let narrow = compute_nine_slice(30, 30, 0, 0, 6, 40, SkinMargins::new(4, 4, 4, 4));
        assert_eq!(narrow.len(), 6);
    }

    #[test]
    fn cascading_submenus_and_quintic_slide_animation() {
        let mut engine = OpenShellMenuEngine::new(SkinStyle::Win7Aero);
        engine.set_items(vec![
            MenuItem::folder(
                1,
                "Accessories",
                vec![MenuItem::folder(
                    2,
                    "System Tools",
                    vec![MenuItem::app(3, "Disk Cleanup", "cleanmgr.exe", None)],
                )],
            ),
            MenuItem::app(4, "Notepad", "notepad.exe", None),
        ]);

        assert!(engine.open_submenu(0, 1, 200));
        assert!(engine.open_submenu(1, 2, 200));
        assert_eq!(engine.cascade_stack.len(), 3);
        // Cannot open submenu on a non-folder item.
        assert!(!engine.open_submenu(0, 4, 200));

        // Halfway through 200ms quintic ease-out: 1 - 0.5^5 = 0.96875 -> 969 permille.
        engine.tick_animations(100);
        let prog = engine.cascade_stack[2].slide_progress_permille();
        assert!((965..=972).contains(&prog));

        engine.tick_animations(150);
        assert_eq!(engine.cascade_stack[2].slide_progress_permille(), 1000);

        engine.close_submenus_to(0);
        assert_eq!(engine.cascade_stack.len(), 1);
    }

    #[test]
    fn jump_lists_pinning_unpinning_and_deduplication() {
        let mut engine = OpenShellMenuEngine::new(SkinStyle::Win7Aero);
        let e1 = JumpListEntry::new(
            "Microsoft.Notepad",
            "readme.txt",
            "C:\\Docs\\readme.txt",
            "",
            JumpCategory::Recent,
        );
        let e1_dup = JumpListEntry::new(
            "Microsoft.Notepad",
            "README.TXT",
            "c:\\docs\\README.txt",
            "",
            JumpCategory::Recent,
        );
        let e2 = JumpListEntry::new(
            "Microsoft.Notepad",
            "notes.txt",
            "C:\\Docs\\notes.txt",
            "",
            JumpCategory::Recent,
        );
        assert!(engine.add_jump_entry(e1));
        assert!(!engine.add_jump_entry(e1_dup));
        assert!(engine.add_jump_entry(e2));

        // Pin notes.txt (-1) -> moves ahead of Recent items.
        assert!(engine.pin_jump_item("Microsoft.Notepad", "C:\\Docs\\notes.txt", -1));
        let list = engine.get_jump_list("Microsoft.Notepad");
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].title, "notes.txt");
        assert_eq!(list[0].category, JumpCategory::Pinned);

        // Unpin (-2) -> returns to Recent.
        assert!(engine.pin_jump_item("Microsoft.Notepad", "C:\\Docs\\notes.txt", -2));
        let list2 = engine.get_jump_list("Microsoft.Notepad");
        assert_eq!(list2[0].category, JumpCategory::Recent);
    }

    #[test]
    fn live_search_ranking_order_and_autocomplete() {
        let mut engine = OpenShellMenuEngine::new(SkinStyle::Win7Aero);
        engine.set_items(vec![
            MenuItem::app(1, "NotePad", "notepad.exe", None),
            MenuItem::app(2, "Sticky Notes", "stikynot.exe", None),
            MenuItem::app(3, "OneNote", "onenote.exe", None),
            MenuItem::app(4, "WordPad", "wordpad.exe", None).with_keywords(&["notes", "editor"]),
        ]);

        let res = engine.search("note", true);
        assert_eq!(res.len(), 4);
        assert_eq!(res[0].item_id, 1); // Prefix ("NotePad")
        assert_eq!(res[0].tier, MatchTier::Prefix);
        assert_eq!(res[1].item_id, 2); // WordBoundary ("Sticky Notes")
        assert_eq!(res[1].tier, MatchTier::WordBoundary);
        assert_eq!(res[2].item_id, 3); // Substring ("OneNote")
        assert_eq!(res[2].tier, MatchTier::Substring);
        assert_eq!(res[3].item_id, 4); // Keyword ("WordPad")
        assert_eq!(res[3].tier, MatchTier::Keyword);

        // With subword disabled, "OneNote" is filtered out.
        let strict = engine.search("note", false);
        assert_eq!(strict.len(), 3);
        assert!(!strict.iter().any(|r| r.item_id == 3));

        // Path autocomplete detection.
        assert_eq!(
            OpenShellMenuEngine::parse_autocomplete_path("C:\\Windows\\Sys"),
            Some("C:\\Windows")
        );
        assert_eq!(
            OpenShellMenuEngine::parse_autocomplete_path("\\\\server\\share\\file"),
            Some("\\\\server\\share")
        );
        assert_eq!(
            OpenShellMenuEngine::parse_autocomplete_path("%APPDATA%\\OpenShell"),
            Some("%APPDATA%")
        );
        assert_eq!(OpenShellMenuEngine::parse_autocomplete_path("notepad"), None);
    }

    #[test]
    fn win32_compat_hooks_for_vibedos() {
        let mut compat = Win32CompatLayer::default();

        // SHGetKnownFolderPath
        let sm = compat
            .sh_get_known_folder_path(KnownFolderId::StartMenu)
            .expect("StartMenu path");
        assert!(sm.ends_with("Start Menu"));

        // IStartMenuPinnedList
        assert_eq!(compat.start_menu_pinned_list_pin("C:\\Windows\\notepad.exe"), S_OK);
        assert_eq!(compat.start_menu_pinned_list_pin("c:\\windows\\NOTEPAD.EXE"), S_OK);
        assert_eq!(compat.start_menu_pinned_items().len(), 1);
        assert_eq!(compat.start_menu_pinned_list_unpin("C:\\Windows\\notepad.exe"), S_OK);
        assert!(compat.start_menu_pinned_items().is_empty());

        // DwmEnableBlurBehindWindow
        let blur = DwmBlurBehind {
            flags: 3,
            enable: true,
            has_region: true,
            transition_on_maximized: false,
        };
        assert_eq!(compat.dwm_enable_blur_behind_window(0x1234, blur), S_OK);
        assert_eq!(compat.blur_state(0x1234), Some(blur));

        // SetWindowCompositionAttribute
        let attr = WindowCompositionAttrData {
            attrib: WCA_ACCENT_POLICY,
            policy: AccentPolicy {
                accent_state: AccentState::EnableBlurBehind,
                accent_flags: 0x13,
                gradient_color_abgr: 0xCC20_1810,
                animation_id: 0,
            },
        };
        assert!(compat.set_window_composition_attribute(0x1234, attr));
        assert_eq!(
            compat.composition_policy(0x1234).map(|p| p.accent_state),
            Some(AccentState::EnableBlurBehind)
        );

        // OpenThemeData / CloseThemeData (including semicolon-separated fallback list)
        let htheme = compat
            .open_theme_data(0x1234, "CompositedWindow::Window")
            .expect("theme handle");
        assert_eq!(compat.open_theme_count(), 1);
        assert_eq!(compat.theme_class(htheme), Some("CompositedWindow::Window"));
        assert_eq!(compat.close_theme_data(htheme), S_OK);
        assert_eq!(compat.open_theme_count(), 0);
        assert!(compat.open_theme_data(0x1234, "NonExistentClass").is_none());

        let fallback = compat
            .open_theme_data(0x1234, "UnknownClass;Explorer::TreeView;TreeView")
            .expect("fallback theme handle");
        assert_eq!(compat.theme_class(fallback), Some("Explorer::TreeView"));
        assert_eq!(compat.close_theme_data(fallback), S_OK);
    }

    #[test]
    fn real_skin_metrics_layout_and_split_slices() {
        let aero = OpenShellSkin::preset(SkinStyle::Win7Aero);
        let m96 = aero.item_metrics(96);
        let m144 = aero.item_metrics(144);
        assert_eq!(m96.icon_px, 32);
        assert_eq!(m96.submenu_icon_px, 16);
        assert!(m96.item_height_px >= 38);
        assert_eq!(m144.icon_px, 48);
        assert!(m144.item_height_px > m96.item_height_px);
        assert!(m144.left_column_width_px > m96.left_column_width_px);

        let layout = aero.compute_menu_layout(96, 8, 6, true);
        assert!(layout.menu_width_px > layout.split_x);
        assert!(layout.left_pane_rect[2] == m96.left_column_width_px);
        assert!(layout.right_pane_rect[0] > layout.split_x);
        let search_rect = layout.search_box_rect.expect("search box rect");
        assert_eq!(search_rect[2], m96.left_column_width_px);
        assert_eq!(search_rect[3], m96.search_box_height_px);
        // Win7Aero has user_frame.outside_menu = true so frame sits above top border (y < 0).
        assert!(layout.user_picture_rect[1] < 0);

        // Classic uses negative frame_pos_x (-10) to anchor from the right edge.
        let classic = OpenShellSkin::preset(SkinStyle::Classic);
        let classic_layout = classic.compute_menu_layout(96, 5, 4, false);
        assert!(classic_layout.search_box_rect.is_none());
        assert!(classic_layout.user_picture_rect[0] > 0);
        assert!(
            classic_layout.user_picture_rect[0] + classic_layout.user_picture_rect[2]
                < classic_layout.menu_width_px
        );

        // 6x3 split-slice expansion for WinXpLuna main menu background.
        let xp = OpenShellSkin::preset(SkinStyle::WinXpLuna);
        let patches = compute_split_slice(0, 0, 420, 400, 230, xp.main_slices);
        assert_eq!(patches.len(), 18);
        // Total destination area covered across all 18 patches equals 420 * 400.
        let area: i32 = patches.iter().map(|p| p.dst[2] * p.dst[3]).sum();
        assert_eq!(area, 420 * 400);

        // EvaluatedSkinMetrics helpers.
        let dwm = DwmColorizationParams::default();
        let eval = aero.evaluate(96, true, &dwm);
        assert!(eval.item_height_px(true) > eval.item_height_px(false));
        assert!(eval.separator_height_px() >= 7);
        assert!(eval.arrow_size_px() >= 8);
    }

    #[test]
    fn skin_parser_evaluates_parenthesized_conditions_and_extended_directives() {
        let src = r#"
OPTION DARK=#1,0
OPTION COMPACT=#2,0
OPTION LEGACY=#3,0
Main_background=$SystemInfoBk
Main2_text_shadow_offset=2,3
User_bitmap_alpha=210
[(DARK OR COMPACT) AND NOT LEGACY]
Main_background=$SystemHotLight
[NOT (DARK AND COMPACT)]
Submenu_background=$SystemBtnShadow
"#;
        let mut opts = BTreeSet::new();
        opts.insert("compact".to_string()); // lowercase should normalize to COMPACT
        let palette = BTreeMap::new();
        let skin = OpenShellSkin::parse(src, SkinStyle::Win10Fluent, &opts, &palette);

        assert_eq!(skin.main_background, 0x0066CC); // $SystemHotLight matched (DARK OR COMPACT) AND NOT LEGACY
        assert_eq!(skin.submenu_background, 0xA0A0A0); // $SystemBtnShadow matched NOT (DARK AND COMPACT)
        assert_eq!(skin.main2_shadow.offset_x, 2);
        assert_eq!(skin.main2_shadow.offset_y, 3);
        assert_eq!(skin.user_frame.alpha, 210);
    }

    #[test]
    fn hover_transitions_fade_delays_and_keyboard_navigation() {
        let mut engine = OpenShellMenuEngine::new(SkinStyle::Win7Aero);
        engine.set_items(vec![
            MenuItem::folder(
                10,
                "Accessories",
                vec![MenuItem::app(11, "Paint", "mspaint.exe", None)],
            ),
            MenuItem::separator(12),
            MenuItem::app(13, "Notepad", "notepad.exe", None),
            MenuItem::app(14, "Calculator", "calc.exe", None),
        ]);

        // Hovering a separator is rejected.
        assert!(!engine.hover_item(0, Some(1)));
        assert_eq!(engine.cascade_stack[0].hovered_index, None);

        // Hovering folder index 0 starts highlight fade and schedules submenu open (200 ms).
        assert!(engine.hover_item(0, Some(0)));
        assert_eq!(engine.hover_alpha(0, 0), 0);

        let ev_half = engine.tick_hover_transitions(60);
        assert!(ev_half.is_empty());
        let mid_alpha = engine.hover_alpha(0, 0);
        assert!(mid_alpha > 180 && mid_alpha < 255);
        assert_eq!(engine.cascade_stack.len(), 1); // submenu not open yet at 60 ms

        let ev_fade_done = engine.tick_hover_transitions(60);
        assert!(ev_fade_done.contains(&HoverEvent::HighlightTransitionFinished {
            depth: 0,
            hovered_index: Some(0),
        }));
        assert_eq!(engine.hover_alpha(0, 0), 255);
        assert_eq!(engine.cascade_stack.len(), 1); // still waiting at 120 ms

        // At 200 ms total, submenu opens automatically.
        let ev_open = engine.tick_hover_transitions(80);
        assert!(ev_open.contains(&HoverEvent::SubmenuOpened {
            depth: 1,
            folder_item_id: 10,
        }));
        assert_eq!(engine.cascade_stack.len(), 2);

        // Move hover to Notepad (index 2): outgoing item 0 fades out while item 2 fades in,
        // and deeper submenu schedules close after 300 ms.
        assert!(engine.hover_item(0, Some(2)));
        let _ = engine.tick_hover_transitions(60);
        assert!(engine.hover_alpha(0, 0) > 0 && engine.hover_alpha(0, 0) < 100);
        assert!(engine.hover_alpha(0, 2) > 180 && engine.hover_alpha(0, 2) < 255);
        assert_eq!(engine.cascade_stack.len(), 2);

        let ev_close = engine.tick_hover_transitions(240);
        assert!(ev_close.contains(&HoverEvent::SubmenuClosed { to_depth: 0 }));
        assert_eq!(engine.cascade_stack.len(), 1);

        // Keyboard navigation skips separator and wraps around.
        assert_eq!(engine.hover_next(0), Some(3));
        assert_eq!(engine.hover_next(0), Some(0)); // wrapped to 0
        assert_eq!(engine.hover_next(0), Some(2)); // skipped separator at 1
        assert_eq!(engine.hover_prev(0), Some(0)); // skipped separator at 1 backwards

        // Activate folder immediately opens submenu without waiting for delay.
        assert_eq!(
            engine.activate_hovered(0),
            Some(ActivatedItem::SubmenuOpened {
                depth: 1,
                folder_item_id: 10,
            })
        );
        assert_eq!(engine.cascade_stack.len(), 2);

        // Scroll visibility tracking.
        engine.cascade_stack[0].hovered_index = Some(3);
        engine.ensure_hovered_visible(0, 2);
        assert_eq!(engine.cascade_stack[0].scroll_offset, 2);
    }

    #[test]
    fn live_search_filtering_spans_negation_dedup_and_autocomplete() {
        let mut engine = OpenShellMenuEngine::new(SkinStyle::Win10Fluent);
        engine.set_items(vec![
            MenuItem::folder(
                1,
                "System Tools",
                vec![
                    MenuItem::app(2, "Disk Cleanup", "C:\\Windows\\System32\\cleanmgr.exe", None),
                    MenuItem::app(3, "Calculator", "C:\\Windows\\System32\\calc.exe", None)
                        .with_new(true),
                ],
            ),
            MenuItem::app(4, "NotePad", "C:\\Windows\\notepad.exe", None),
            MenuItem::app(5, "NotePad (Common)", "c:\\windows\\NOTEPAD.EXE", None),
            MenuItem::app(6, "Sticky Notes", "C:\\Windows\\System32\\StikyNot.exe", None),
        ]);

        // Open a submenu first to verify live search collapses it.
        assert!(engine.open_submenu(0, 1, 200));
        assert_eq!(engine.cascade_stack.len(), 2);

        // Negation filters out Sticky Notes; deduplication collapses duplicate notepad.exe path.
        {
            let hits = engine.set_search_query("note -sticky");
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].result.item_id, 4);
            assert_eq!(hits[0].matched_spans, vec![(0, 4)]);
        }
        assert_eq!(engine.cascade_stack.len(), 1);
        assert!(engine.is_searching());
        assert_eq!(engine.live_search_state().selected_index, Some(0));

        // Executable filename matching ("calc" matches Calculator via calc.exe).
        let calc_hits = engine.set_search_query("calc");
        assert_eq!(calc_hits.len(), 1);
        assert_eq!(calc_hits[0].result.item_id, 3);
        assert_eq!(calc_hits[0].result.tier, MatchTier::Prefix); // label "Calculator" also starts with calc

        let mgr_hits = engine.set_search_query("cleanmgr");
        assert_eq!(mgr_hits.len(), 1);
        assert_eq!(mgr_hits[0].result.item_id, 2);
        assert!(mgr_hits[0].matched_via_path);

        // Quoted phrase matching.
        let phrase_hits = engine.set_search_query("\"disk clean\"");
        assert_eq!(phrase_hits.len(), 1);
        assert_eq!(phrase_hits[0].result.item_id, 2);
        assert_eq!(phrase_hits[0].matched_spans, vec![(0, 10)]);

        // Filter options: only_new and max_results.
        engine.set_search_options(SearchFilterOptions {
            only_new: true,
            ..SearchFilterOptions::default()
        });
        let new_hits = engine.set_search_query("c");
        assert_eq!(new_hits.len(), 1);
        assert_eq!(new_hits[0].result.item_id, 3);
        assert!(new_hits[0].is_new);

        // Launch selected search result increments rank.
        assert_eq!(
            engine.activate_selected_search_result(),
            Some(ActivatedItem::AppLaunched {
                item_id: 3,
                path: "C:\\Windows\\System32\\calc.exe".to_string(),
            })
        );
        assert_eq!(engine.item_ranks.get(&3), Some(&1));

        engine.clear_search();
        assert!(!engine.is_searching());
        assert!(engine.live_search_state().results.is_empty());

        // Path autocomplete candidates (including %USERPROFILE% expansion).
        let win_cands = engine.autocomplete_candidates("C:\\Windows\\System32\\");
        assert_eq!(win_cands.len(), 3);
        let env_cands = engine.autocomplete_candidates("%USERPROFILE%\\D");
        assert!(env_cands.iter().any(|p| p.ends_with("\\Desktop")));
        assert!(env_cands.iter().any(|p| p.ends_with("\\Documents")));
    }
}
