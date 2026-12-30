//! Authentic Windows OS visual effects and taskbar flyout renderers for `vibe-box`.
//!
//! Renders 1:1 era-exact overlays directly onto [`vibe_win::dwm_exact::Surface`] across
//! Windows 95, XP, Vista, 7, 8/8.1, 10, and 11 using metrics from
//! [`crate::win_exact_metrics`] and state/layout primitives from
//! [`vibe_win::window_snap_aero_fx`], [`vibe_win::taskbar_flyouts_exact`], and
//! [`vibe_win::system_overlays_exact`].

use crate::win_exact_metrics::{SystemNonClientMetrics, UiGlyph, draw_ui_glyph, draw_ui_glyph_centered};
use vibe_win::dwm_exact::{
    ColorizationParams, Rect, Rgba8, Surface, acrylic_noise_grain, apply_win7_aero_glass_pixel,
    apply_win10_acrylic_pixel, apply_win11_mica_pixel, win7_glass_reflection_streak,
};
use vibe_win::native_win_host::WindowsEdition;
use vibe_win::system_overlays_exact::{
    HardwareOsdState, OsdStyle, WindowsEdition as OverlayEdition,
};
use vibe_win::taskbar_flyouts_exact::{
    CalendarDate, ClockCalendarFlyout, ClockTime, QuickTileId, VolumeIconLevel,
    WindowsEdition as FlyoutEdition, month_name,
};
use vibe_win::window_snap_aero_fx::{
    AltTabStyle, Rect as FxRect, SnapLayoutKind, SnapPreviewStyle, WinEdition as SnapEdition,
    layout_slot_rects,
};

/// Win 11 primary accent blue (`#0067C0`).
pub const WIN11_ACCENT_BLUE: Rgba8 = Rgba8::new(0x00, 0x67, 0xC0, 255);
/// Win 10 primary accent blue (`#0078D7`).
pub const WIN10_ACCENT_BLUE: Rgba8 = Rgba8::new(0x00, 0x78, 0xD7, 255);
/// Win 7 Aero Sky glass accent (`#74B8FC`).
pub const WIN7_AERO_BLUE: Rgba8 = Rgba8::new(0x74, 0xB8, 0xFC, 255);

/// Single window entry passed to [`render_alt_tab_overlay`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AltTabItem {
    pub title: String,
    pub accent: Rgba8,
    pub is_minimized: bool,
}

impl AltTabItem {
    pub fn new(title: impl Into<String>, accent: Rgba8) -> Self {
        Self {
            title: title.into(),
            accent,
            is_minimized: false,
        }
    }
}

/// Maps `vibe_win::native_win_host::WindowsEdition` to `window_snap_aero_fx::WinEdition`.
#[inline]
fn to_snap_edition(edition: WindowsEdition) -> SnapEdition {
    match edition {
        WindowsEdition::Win101
        | WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::WinNt4 => SnapEdition::Win95,
        WindowsEdition::Win98 | WindowsEdition::WinMe => SnapEdition::Win98,
        WindowsEdition::Win2000 => SnapEdition::Win2000,
        WindowsEdition::WinXp => SnapEdition::WinXp,
        WindowsEdition::WinVista => SnapEdition::WinVista,
        WindowsEdition::Win7 => SnapEdition::Win7,
        WindowsEdition::Win8 | WindowsEdition::Win81 => SnapEdition::Win8,
        WindowsEdition::Win10 => SnapEdition::Win10,
        WindowsEdition::Win11 => SnapEdition::Win11,
    }
}

/// Maps `vibe_win::native_win_host::WindowsEdition` to `taskbar_flyouts_exact::WindowsEdition`.
#[inline]
fn to_flyout_edition(edition: WindowsEdition) -> FlyoutEdition {
    match edition {
        WindowsEdition::Win101
        | WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::WinNt4 => FlyoutEdition::Win95,
        WindowsEdition::Win98 => FlyoutEdition::Win98,
        WindowsEdition::WinMe => FlyoutEdition::WinMe,
        WindowsEdition::Win2000 => FlyoutEdition::Win2000,
        WindowsEdition::WinXp => FlyoutEdition::WinXp,
        WindowsEdition::WinVista => FlyoutEdition::WinVista,
        WindowsEdition::Win7 => FlyoutEdition::Win7,
        WindowsEdition::Win8 => FlyoutEdition::Win8,
        WindowsEdition::Win81 => FlyoutEdition::Win81,
        WindowsEdition::Win10 => FlyoutEdition::Win10,
        WindowsEdition::Win11 => FlyoutEdition::Win11,
    }
}

/// Maps `vibe_win::native_win_host::WindowsEdition` to `system_overlays_exact::WindowsEdition`.
#[inline]
fn to_overlay_edition(edition: WindowsEdition) -> OverlayEdition {
    match edition {
        WindowsEdition::Win101
        | WindowsEdition::Win31
        | WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => OverlayEdition::WinXP,
        WindowsEdition::WinVista => OverlayEdition::WinVista,
        WindowsEdition::Win7 => OverlayEdition::Win7,
        WindowsEdition::Win8 | WindowsEdition::Win81 => OverlayEdition::Win8_1,
        WindowsEdition::Win10 => OverlayEdition::Win10,
        WindowsEdition::Win11 => OverlayEdition::Win11,
    }
}

#[inline]
fn clamp_alpha_f32(alpha: f32) -> f32 {
    if alpha.is_finite() {
        alpha.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[inline]
fn scale_alpha(a: u8, factor: f32) -> u8 {
    ((a as f32 * factor) + 0.5).clamp(0.0, 255.0) as u8
}

/// Signed distance from `(px, py)` to a rounded rectangle centered at `(cx, cy)` with half-extents `(hx, hy)`.
#[inline]
fn sd_rounded_box(px: f32, py: f32, cx: f32, cy: f32, hx: f32, hy: f32, r: f32) -> f32 {
    let rad = r.max(0.0).min(hx.min(hy));
    let qx = (px - cx).abs() - (hx - rad);
    let qy = (py - cy).abs() - (hy - rad);
    let out_dist = qx.max(0.0).hypot(qy.max(0.0));
    let in_dist = qx.max(qy).min(0.0);
    out_dist + in_dist - rad
}

#[inline]
fn dist_point_to_segment(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let abx = bx - ax;
    let aby = by - ay;
    let len2 = abx * abx + aby * aby;
    if len2 <= 1e-6 {
        return (px - ax).hypot(py - ay);
    }
    let t = (((px - ax) * abx + (py - ay) * aby) / len2).clamp(0.0, 1.0);
    (px - (ax + abx * t)).hypot(py - (ay + aby * t))
}

fn blend_rect(surface: &mut Surface, rect: Rect, color: Rgba8) {
    if color.a == 0 {
        return;
    }
    let r = rect.clamp_to_bounds(surface.width, surface.height);
    if r.is_empty() {
        return;
    }
    if color.a == 255 {
        surface.fill_rect(r, color);
        return;
    }
    for y in r.y..r.bottom() {
        for x in r.x..r.right() {
            surface.blend_pixel(x, y, color);
        }
    }
}

fn fill_rounded_rect(surface: &mut Surface, rect: Rect, radius: f32, color: Rgba8) {
    if rect.is_empty() || color.a == 0 {
        return;
    }
    if radius <= 0.25 {
        blend_rect(surface, rect, color);
        return;
    }
    let clipped = rect.clamp_to_bounds(surface.width, surface.height);
    if clipped.is_empty() {
        return;
    }
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;

    for y in clipped.y..clipped.bottom() {
        let fy = y as f32 + 0.5;
        for x in clipped.x..clipped.right() {
            let fx = x as f32 + 0.5;
            let d = sd_rounded_box(fx, fy, cx, cy, hx, hy, radius);
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.002 {
                let a = scale_alpha(color.a, cov);
                if a > 0 {
                    surface.blend_pixel(x, y, Rgba8::new(color.r, color.g, color.b, a));
                }
            }
        }
    }
}

fn stroke_rounded_rect(
    surface: &mut Surface,
    rect: Rect,
    radius: f32,
    thickness: f32,
    color: Rgba8,
) {
    if rect.is_empty() || color.a == 0 || thickness <= 0.0 {
        return;
    }
    let clipped = rect.expand(1).clamp_to_bounds(surface.width, surface.height);
    if clipped.is_empty() {
        return;
    }
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;
    let half_t = thickness * 0.5;
    let mid_hx = (hx - half_t).max(0.0);
    let mid_hy = (hy - half_t).max(0.0);
    let mid_r = (radius - half_t).max(0.0);

    for y in clipped.y..clipped.bottom() {
        let fy = y as f32 + 0.5;
        for x in clipped.x..clipped.right() {
            let fx = x as f32 + 0.5;
            let d = sd_rounded_box(fx, fy, cx, cy, mid_hx, mid_hy, mid_r).abs() - half_t;
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.002 {
                let a = scale_alpha(color.a, cov);
                if a > 0 {
                    surface.blend_pixel(x, y, Rgba8::new(color.r, color.g, color.b, a));
                }
            }
        }
    }
}

fn draw_drop_shadow(
    surface: &mut Surface,
    rect: Rect,
    radius: f32,
    spread: i32,
    offset_y: i32,
    max_alpha: u8,
) {
    if rect.is_empty() || spread <= 0 || max_alpha == 0 {
        return;
    }
    let shadow_rect = Rect::new(rect.x, rect.y + offset_y, rect.w, rect.h);
    let region = shadow_rect
        .expand(spread)
        .clamp_to_bounds(surface.width, surface.height);
    if region.is_empty() {
        return;
    }
    let cx = shadow_rect.x as f32 + shadow_rect.w as f32 * 0.5;
    let cy = shadow_rect.y as f32 + shadow_rect.h as f32 * 0.5;
    let hx = shadow_rect.w as f32 * 0.5;
    let hy = shadow_rect.h as f32 * 0.5;
    let inv_spread = 1.0 / (spread as f32).max(1.0);

    for y in region.y..region.bottom() {
        let fy = y as f32 + 0.5;
        for x in region.x..region.right() {
            let fx = x as f32 + 0.5;
            let d = sd_rounded_box(fx, fy, cx, cy, hx, hy, radius);
            if d > 0.0 && d < spread as f32 {
                let t = 1.0 - (d * inv_spread);
                let falloff = t * t;
                let a = scale_alpha(max_alpha, falloff);
                if a > 0 {
                    surface.blend_pixel(x, y, Rgba8::new(0, 0, 0, a));
                }
            }
        }
    }
}

fn fill_rounded_aero_glass(
    surface: &mut Surface,
    rect: Rect,
    radius: f32,
    params: &ColorizationParams,
    alpha: f32,
) {
    let clipped = rect.clamp_to_bounds(surface.width, surface.height);
    if clipped.is_empty() || alpha <= 0.001 {
        return;
    }
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;

    for y in clipped.y..clipped.bottom() {
        let fy = y as f32 + 0.5;
        let ly = y - rect.y;
        for x in clipped.x..clipped.right() {
            let fx = x as f32 + 0.5;
            let d = sd_rounded_box(fx, fy, cx, cy, hx, hy, radius);
            let cov = (0.5 - d).clamp(0.0, 1.0) * alpha;
            if cov <= 0.002 {
                continue;
            }
            let bg = surface.get_pixel(x, y);
            let glass = apply_win7_aero_glass_pixel(bg, params, x - rect.x, ly, rect.w.max(1));
            let streak = win7_glass_reflection_streak(x - rect.x, ly, rect.w.max(1));
            let boost = (streak * 28.0) as u8;
            let tinted = Rgba8::new(
                glass.r.saturating_add(boost),
                glass.g.saturating_add(boost),
                glass.b.saturating_add(boost),
                scale_alpha(255, cov),
            );
            surface.blend_pixel(x, y, tinted);
        }
    }
}

fn fill_rounded_acrylic(
    surface: &mut Surface,
    rect: Rect,
    radius: f32,
    params: &ColorizationParams,
    dark_mode: bool,
    alpha: f32,
) {
    let clipped = rect.clamp_to_bounds(surface.width, surface.height);
    if clipped.is_empty() || alpha <= 0.001 {
        return;
    }
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;

    for y in clipped.y..clipped.bottom() {
        let fy = y as f32 + 0.5;
        for x in clipped.x..clipped.right() {
            let fx = x as f32 + 0.5;
            let d = sd_rounded_box(fx, fy, cx, cy, hx, hy, radius);
            let cov = (0.5 - d).clamp(0.0, 1.0) * alpha;
            if cov <= 0.002 {
                continue;
            }
            let bg = surface.get_pixel(x, y);
            let acr = apply_win10_acrylic_pixel(bg, params, x, y, dark_mode);
            surface.blend_pixel(x, y, Rgba8::new(acr.r, acr.g, acr.b, scale_alpha(255, cov)));
        }
    }
}

fn fill_rounded_mica(
    surface: &mut Surface,
    rect: Rect,
    radius: f32,
    params: &ColorizationParams,
    dark_mode: bool,
    alpha: f32,
) {
    let clipped = rect.clamp_to_bounds(surface.width, surface.height);
    if clipped.is_empty() || alpha <= 0.001 {
        return;
    }
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;

    for y in clipped.y..clipped.bottom() {
        let fy = y as f32 + 0.5;
        for x in clipped.x..clipped.right() {
            let fx = x as f32 + 0.5;
            let d = sd_rounded_box(fx, fy, cx, cy, hx, hy, radius);
            let cov = (0.5 - d).clamp(0.0, 1.0) * alpha;
            if cov <= 0.002 {
                continue;
            }
            let bg = surface.get_pixel(x, y);
            let mica = apply_win11_mica_pixel(bg, params, true, dark_mode);
            surface.blend_pixel(x, y, Rgba8::new(mica.r, mica.g, mica.b, scale_alpha(255, cov)));
        }
    }
}

fn draw_bevel_rect(surface: &mut Surface, rect: Rect, raised: bool, fill: Rgba8) {
    if rect.is_empty() {
        return;
    }
    blend_rect(surface, rect, fill);
    let (tl_outer, tl_inner, br_inner, br_outer) = if raised {
        (
            Rgba8::new(255, 255, 255, 255),
            Rgba8::new(223, 223, 223, 255),
            Rgba8::new(128, 128, 128, 255),
            Rgba8::new(64, 64, 64, 255),
        )
    } else {
        (
            Rgba8::new(128, 128, 128, 255),
            Rgba8::new(64, 64, 64, 255),
            Rgba8::new(223, 223, 223, 255),
            Rgba8::new(255, 255, 255, 255),
        )
    };
    // Outer top & left
    blend_rect(surface, Rect::new(rect.x, rect.y, rect.w, 1), tl_outer);
    blend_rect(surface, Rect::new(rect.x, rect.y, 1, rect.h), tl_outer);
    // Outer bottom & right
    blend_rect(surface, Rect::new(rect.x, rect.bottom() - 1, rect.w, 1), br_outer);
    blend_rect(surface, Rect::new(rect.right() - 1, rect.y, 1, rect.h), br_outer);

    if rect.w >= 4 && rect.h >= 4 {
        blend_rect(surface, Rect::new(rect.x + 1, rect.y + 1, rect.w - 2, 1), tl_inner);
        blend_rect(surface, Rect::new(rect.x + 1, rect.y + 1, 1, rect.h - 2), tl_inner);
        blend_rect(surface, Rect::new(rect.x + 1, rect.bottom() - 2, rect.w - 2, 1), br_inner);
        blend_rect(surface, Rect::new(rect.right() - 2, rect.y + 1, 1, rect.h - 2), br_inner);
    }
}

fn draw_aa_circle(surface: &mut Surface, cx: f32, cy: f32, radius: f32, color: Rgba8) {
    if radius <= 0.0 || color.a == 0 {
        return;
    }
    let min_x = (cx - radius - 1.5).floor() as i32;
    let min_y = (cy - radius - 1.5).floor() as i32;
    let max_x = (cx + radius + 1.5).ceil() as i32;
    let max_y = (cy + radius + 1.5).ceil() as i32;
    let bounds = Rect::new(min_x, min_y, max_x - min_x, max_y - min_y)
        .clamp_to_bounds(surface.width, surface.height);
    for y in bounds.y..bounds.bottom() {
        let fy = y as f32 + 0.5;
        for x in bounds.x..bounds.right() {
            let fx = x as f32 + 0.5;
            let d = (fx - cx).hypot(fy - cy) - radius;
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.002 {
                let a = scale_alpha(color.a, cov);
                if a > 0 {
                    surface.blend_pixel(x, y, Rgba8::new(color.r, color.g, color.b, a));
                }
            }
        }
    }
}

fn stroke_aa_circle(
    surface: &mut Surface,
    cx: f32,
    cy: f32,
    radius: f32,
    thickness: f32,
    color: Rgba8,
) {
    if radius <= 0.0 || thickness <= 0.0 || color.a == 0 {
        return;
    }
    let pad = thickness * 0.5 + 1.5;
    let min_x = (cx - radius - pad).floor() as i32;
    let min_y = (cy - radius - pad).floor() as i32;
    let max_x = (cx + radius + pad).ceil() as i32;
    let max_y = (cy + radius + pad).ceil() as i32;
    let bounds = Rect::new(min_x, min_y, max_x - min_x, max_y - min_y)
        .clamp_to_bounds(surface.width, surface.height);
    let half_t = thickness * 0.5;

    for y in bounds.y..bounds.bottom() {
        let fy = y as f32 + 0.5;
        for x in bounds.x..bounds.right() {
            let fx = x as f32 + 0.5;
            let d = ((fx - cx).hypot(fy - cy) - radius).abs() - half_t;
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.002 {
                let a = scale_alpha(color.a, cov);
                if a > 0 {
                    surface.blend_pixel(x, y, Rgba8::new(color.r, color.g, color.b, a));
                }
            }
        }
    }
}

fn draw_aa_line(
    surface: &mut Surface,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    thickness: f32,
    color: Rgba8,
) {
    if thickness <= 0.0 || color.a == 0 {
        return;
    }
    let pad = thickness * 0.5 + 1.5;
    let min_x = x0.min(x1) - pad;
    let min_y = y0.min(y1) - pad;
    let max_x = x0.max(x1) + pad;
    let max_y = y0.max(y1) + pad;
    let bounds = Rect::new(
        min_x.floor() as i32,
        min_y.floor() as i32,
        (max_x.ceil() - min_x.floor()) as i32,
        (max_y.ceil() - min_y.floor()) as i32,
    )
    .clamp_to_bounds(surface.width, surface.height);
    let half_t = thickness * 0.5;

    for y in bounds.y..bounds.bottom() {
        let fy = y as f32 + 0.5;
        for x in bounds.x..bounds.right() {
            let fx = x as f32 + 0.5;
            let d = dist_point_to_segment(fx, fy, x0, y0, x1, y1) - half_t;
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.002 {
                let a = scale_alpha(color.a, cov);
                if a > 0 {
                    surface.blend_pixel(x, y, Rgba8::new(color.r, color.g, color.b, a));
                }
            }
        }
    }
}

// ============================================================================
// 1. Snap Preview Overlay
// ============================================================================

/// Renders the era-exact window snap preview ghost overlay onto `surface`.
///
/// - Win 7 (`AeroGlass7`): translucent Aero glass outline + inner white bevel + soft blue tint.
/// - Win 10 (`Frosted10`): crisp thin frosted translucent rectangle with 1px light border.
/// - Win 11 (`RoundedAcrylic11`): 8px rounded Acrylic preview card with subtle border and drop shadow.
pub fn render_snap_preview_overlay(
    surface: &mut Surface,
    edition: WindowsEdition,
    rect: Rect,
    alpha: f32,
) {
    let alpha = clamp_alpha_f32(alpha);
    if alpha <= 0.001 || rect.is_empty() || surface.width == 0 || surface.height == 0 {
        return;
    }

    let style = to_snap_edition(edition).default_preview_style();
    match style {
        SnapPreviewStyle::AeroGlass7 => {
            let radius = 4.0_f32;
            draw_drop_shadow(surface, rect, radius, 8, 2, scale_alpha(72, alpha));

            let params = ColorizationParams::win7_sky_active();
            fill_rounded_aero_glass(surface, rect, radius, &params, 0.42 * alpha);

            // Soft sky-blue inner wash.
            fill_rounded_rect(
                surface,
                rect,
                radius,
                Rgba8::new(
                    WIN7_AERO_BLUE.r,
                    WIN7_AERO_BLUE.g,
                    WIN7_AERO_BLUE.b,
                    scale_alpha(58, alpha),
                ),
            );

            // Outer dark hairline border.
            stroke_rounded_rect(
                surface,
                rect,
                radius,
                1.0,
                Rgba8::new(16, 48, 86, scale_alpha(150, alpha)),
            );

            // Inner white bevel rim (1px inset).
            if rect.w > 4 && rect.h > 4 {
                let inner = Rect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
                stroke_rounded_rect(
                    surface,
                    inner,
                    (radius - 1.0).max(0.0),
                    1.5,
                    Rgba8::new(255, 255, 255, scale_alpha(200, alpha)),
                );
            }
        }
        SnapPreviewStyle::Frosted10 => {
            let clipped = rect.clamp_to_bounds(surface.width, surface.height);
            if clipped.is_empty() {
                return;
            }
            let base_a = scale_alpha(64, alpha);
            for y in clipped.y..clipped.bottom() {
                for x in clipped.x..clipped.right() {
                    let grain = acrylic_noise_grain(x, y);
                    let r = (232i32 + grain as i32 * 2).clamp(0, 255) as u8;
                    let g = (240i32 + grain as i32 * 2).clamp(0, 255) as u8;
                    let b = (250i32 + grain as i32 * 2).clamp(0, 255) as u8;
                    surface.blend_pixel(x, y, Rgba8::new(r, g, b, base_a));
                }
            }
            // Crisp 1px light border.
            stroke_rounded_rect(
                surface,
                rect,
                0.0,
                1.0,
                Rgba8::new(255, 255, 255, scale_alpha(220, alpha)),
            );
            // Subtle inner dark contrast hairline.
            if rect.w > 4 && rect.h > 4 {
                let inner = Rect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
                stroke_rounded_rect(
                    surface,
                    inner,
                    0.0,
                    1.0,
                    Rgba8::new(0, 0, 0, scale_alpha(48, alpha)),
                );
            }
        }
        SnapPreviewStyle::RoundedAcrylic11 => {
            let pad = if rect.w > 24 && rect.h > 24 { 6 } else { 0 };
            let card = Rect::new(
                rect.x + pad,
                rect.y + pad,
                (rect.w - pad * 2).max(1),
                (rect.h - pad * 2).max(1),
            );
            let radius = 8.0_f32;
            draw_drop_shadow(surface, card, radius, 12, 4, scale_alpha(96, alpha));

            let params = ColorizationParams::win10_acrylic_light();
            fill_rounded_acrylic(surface, card, radius, &params, false, 0.56 * alpha);

            // Subtle frosted veil + 1px light Acrylic edge.
            fill_rounded_rect(
                surface,
                card,
                radius,
                Rgba8::new(255, 255, 255, scale_alpha(46, alpha)),
            );
            stroke_rounded_rect(
                surface,
                card,
                radius,
                1.0,
                Rgba8::new(255, 255, 255, scale_alpha(180, alpha)),
            );
        }
    }
}

// ============================================================================
// 2. Windows 11 Snap Layouts Flyout (6 Grids)
// ============================================================================

/// Renders the Windows 11 6-grid Snap Layouts popup anchored below `(anchor_x, anchor_y)`.
///
/// Renders all 6 authentic layout grids (`50/50`, `66/33`, `33/33/33`, `50+25/25`,
/// `4-quadrant`, `25/50/25`) using [`vibe_win::window_snap_aero_fx::layout_slot_rects`],
/// filling `(hovered_layout, hovered_zone)` with `#0067C0`.
/// Returns the rendered popup [`Rect`].
pub fn render_snap_layouts_flyout(
    surface: &mut Surface,
    light_mode: bool,
    anchor_x: i32,
    anchor_y: i32,
    hovered_layout: Option<SnapLayoutKind>,
    hovered_zone: Option<usize>,
) -> Rect {
    if surface.width == 0 || surface.height == 0 {
        return Rect::default();
    }

    const COLS: i32 = 3;
    const ROWS: i32 = 2;
    const THUMB_W: i32 = 88;
    const THUMB_H: i32 = 54;
    const GAP: i32 = 12;
    const PAD: i32 = 12;
    const INNER_GAP: i32 = 4;

    let popup_w = PAD * 2 + COLS * THUMB_W + (COLS - 1) * GAP;
    let popup_h = PAD * 2 + ROWS * THUMB_H + (ROWS - 1) * GAP;

    let max_x = (surface.width as i32 - popup_w - 4).max(0);
    let max_y = (surface.height as i32 - popup_h - 4).max(0);
    let px = (anchor_x - popup_w).clamp(4.min(max_x), max_x);
    let py = (anchor_y + 4).clamp(4.min(max_y), max_y);
    let popup = Rect::new(px, py, popup_w, popup_h);

    // Drop shadow + 8px rounded Mica/Acrylic card.
    draw_drop_shadow(surface, popup, 8.0, 14, 6, 84);
    let (card_bg, card_border, slot_bg, slot_border) = if light_mode {
        (
            Rgba8::new(0xF3, 0xF3, 0xF3, 244),
            Rgba8::new(0x00, 0x00, 0x00, 34),
            Rgba8::new(0xE2, 0xE2, 0xE2, 255),
            Rgba8::new(0x8A, 0x8A, 0x8A, 255),
        )
    } else {
        (
            Rgba8::new(0x2C, 0x2C, 0x2C, 244),
            Rgba8::new(0xFF, 0xFF, 0xFF, 32),
            Rgba8::new(0x42, 0x42, 0x42, 255),
            Rgba8::new(0x7A, 0x7A, 0x7A, 255),
        )
    };

    let mica_params = if light_mode {
        ColorizationParams::win11_mica_light()
    } else {
        ColorizationParams::win10_acrylic_dark()
    };
    fill_rounded_mica(surface, popup, 8.0, &mica_params, !light_mode, 0.88);
    fill_rounded_rect(surface, popup, 8.0, card_bg);
    stroke_rounded_rect(surface, popup, 8.0, 1.0, card_border);

    for (idx, &kind) in SnapLayoutKind::ALL.iter().enumerate() {
        let col = (idx as i32) % COLS;
        let row = (idx as i32) / COLS;
        let gx = popup.x + PAD + col * (THUMB_W + GAP);
        let gy = popup.y + PAD + row * (THUMB_H + GAP);
        let fx_bounds = FxRect::new(gx, gy, THUMB_W, THUMB_H);

        let slots = layout_slot_rects(kind, fx_bounds);
        for (slot_idx, raw) in slots.into_iter().enumerate() {
            let slot_rect = Rect::new(
                raw.x + INNER_GAP / 2,
                raw.y + INNER_GAP / 2,
                (raw.width - INNER_GAP).max(4),
                (raw.height - INNER_GAP).max(4),
            );
            let is_hovered = hovered_layout == Some(kind) && hovered_zone == Some(slot_idx);
            if is_hovered {
                fill_rounded_rect(surface, slot_rect, 4.0, WIN11_ACCENT_BLUE);
                stroke_rounded_rect(
                    surface,
                    slot_rect,
                    4.0,
                    1.0,
                    Rgba8::new(255, 255, 255, 190),
                );
            } else {
                fill_rounded_rect(surface, slot_rect, 4.0, slot_bg);
                stroke_rounded_rect(surface, slot_rect, 4.0, 1.0, slot_border);
            }
        }
    }

    popup
}

// ============================================================================
// 3. Clock & Calendar Flyout
// ============================================================================

/// Renders an era-exact Clock & Calendar taskbar flyout anchored above the taskbar.
///
/// - Win 95/XP: Classic 3D beveled calendar dialog with sunken day grid and time readout.
/// - Win 7: Aero Glass outer border + white card with calendar grid and analog clock face.
/// - Win 10: Dark Acrylic card with large live digital clock, calendar grid, and agenda footer.
/// - Win 11: Light Mica rounded card with `#0067C0` Today circle pill and Focus timer bar.
#[allow(clippy::too_many_arguments)]
pub fn render_clock_calendar_flyout<F>(
    surface: &mut Surface,
    edition: WindowsEdition,
    work_w: i32,
    work_h: i32,
    year: i32,
    month: u8,
    day: u8,
    hour: u8,
    min: u8,
    sec: u8,
    mut draw_text: F,
) -> Rect
where
    F: FnMut(&mut Surface, i32, i32, f32, &str, Rgba8, i32),
{
    if surface.width == 0 || surface.height == 0 || work_w <= 0 || work_h <= 0 {
        return Rect::default();
    }

    let flyout_ed = to_flyout_edition(edition);
    let today = CalendarDate::new(year, month.clamp(1, 12), day.clamp(1, 31));
    let clock = ClockTime::new(hour % 24, min % 60, sec % 60, false);
    let model = ClockCalendarFlyout::new(flyout_ed, today, clock);
    let cells = model.build_month_grid();
    let time_str = clock.format_hms();
    let month_year = format!("{} {}", month_name(today.month), today.year);
    const WEEKDAYS: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

    match edition {
        WindowsEdition::Win11 => {
            let w = 336.min(work_w - 8).max(180);
            let h = 424.min(work_h - 8).max(240);
            let x = (work_w - w - 12).max(4);
            let y = (work_h - h - 12).max(4);
            let card = Rect::new(x, y, w, h);

            draw_drop_shadow(surface, card, 12.0, 16, 6, 86);
            fill_rounded_mica(surface, card, 12.0, &ColorizationParams::win11_mica_light(), false, 0.90);
            fill_rounded_rect(surface, card, 12.0, Rgba8::new(0xF3, 0xF3, 0xF3, 240));
            stroke_rounded_rect(surface, card, 12.0, 1.0, Rgba8::new(0x00, 0x00, 0x00, 28));

            let fg = Rgba8::new(0x1B, 0x1B, 0x1B, 255);
            let muted = Rgba8::new(0x66, 0x66, 0x66, 255);
            let divider = Rgba8::new(0x00, 0x00, 0x00, 22);

            // Header date strip.
            let date_line = format!("{} {}, {}", month_name(today.month), today.day, today.year);
            draw_text(surface, card.x + 18, card.y + 16, 13.0, &date_line, fg, card.right() - 48);
            draw_text(
                surface,
                card.x + 18,
                card.y + 34,
                11.0,
                &time_str,
                muted,
                card.right() - 48,
            );
            // Collapse chevron pill on top-right.
            let chev_box = Rect::new(card.right() - 40, card.y + 14, 26, 26);
            fill_rounded_rect(surface, chev_box, 5.0, Rgba8::new(255, 255, 255, 200));
            stroke_rounded_rect(surface, chev_box, 5.0, 1.0, divider);
            draw_ui_glyph_centered(surface, UiGlyph::ChevronDown, chev_box, 12, 1.3, fg);

            blend_rect(surface, Rect::new(card.x + 1, card.y + 56, card.w - 2, 1), divider);

            // Month & nav arrows.
            draw_text(surface, card.x + 18, card.y + 68, 13.5, &month_year, fg, card.right() - 72);
            draw_ui_glyph_centered(
                surface,
                UiGlyph::ChevronUp,
                Rect::new(card.right() - 66, card.y + 66, 22, 22),
                11,
                1.3,
                muted,
            );
            draw_ui_glyph_centered(
                surface,
                UiGlyph::ChevronDown,
                Rect::new(card.right() - 38, card.y + 66, 22, 22),
                11,
                1.3,
                muted,
            );

            // Weekday row + 6x7 day grid.
            let grid_x = card.x + 16;
            let grid_y = card.y + 98;
            let cell_w = (card.w - 32) / 7;
            let cell_h = 38;
            for (c, label) in WEEKDAYS.iter().enumerate() {
                let cx = grid_x + c as i32 * cell_w + (cell_w - 14) / 2;
                draw_text(surface, cx, grid_y, 11.0, label, fg, grid_x + (c as i32 + 1) * cell_w);
            }

            let days_y = grid_y + 22;
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let rx = grid_x + col * cell_w;
                let ry = days_y + row * cell_h;
                let center_x = rx as f32 + cell_w as f32 * 0.5;
                let center_y = ry as f32 + cell_h as f32 * 0.5;

                let text_col = if cell.is_today {
                    draw_aa_circle(surface, center_x, center_y, 15.5, WIN11_ACCENT_BLUE);
                    Rgba8::new(255, 255, 255, 255)
                } else if cell.in_current_month {
                    fg
                } else {
                    Rgba8::new(0x9A, 0x9A, 0x9A, 255)
                };
                let num = cell.date.day.to_string();
                let tx = rx + (cell_w - (num.len() as i32 * 7)) / 2;
                draw_text(surface, tx, ry + 11, 12.0, &num, text_col, rx + cell_w);
            }

            // Bottom Focus timer bar (Win 11 exclusive).
            let footer_y = card.bottom() - 56;
            blend_rect(surface, Rect::new(card.x + 1, footer_y, card.w - 2, 1), divider);
            fill_rounded_rect(
                surface,
                Rect::new(card.x + 1, footer_y + 1, card.w - 2, 54),
                10.0,
                Rgba8::new(0xEA, 0xEA, 0xEA, 180),
            );
            // Minus / duration / Plus controls.
            let minus_btn = Rect::new(card.x + 16, footer_y + 14, 26, 26);
            fill_rounded_rect(surface, minus_btn, 5.0, Rgba8::new(255, 255, 255, 220));
            stroke_rounded_rect(surface, minus_btn, 5.0, 1.0, divider);
            blend_rect(surface, Rect::new(minus_btn.x + 8, minus_btn.y + 12, 10, 2), fg);

            draw_text(surface, card.x + 50, footer_y + 19, 12.0, "30 mins", fg, card.x + 118);

            let plus_btn = Rect::new(card.x + 116, footer_y + 14, 26, 26);
            fill_rounded_rect(surface, plus_btn, 5.0, Rgba8::new(255, 255, 255, 220));
            stroke_rounded_rect(surface, plus_btn, 5.0, 1.0, divider);
            draw_ui_glyph_centered(surface, UiGlyph::Plus, plus_btn, 12, 1.4, fg);

            // Accent Focus pill button.
            let focus_btn = Rect::new(card.right() - 96, footer_y + 13, 80, 28);
            fill_rounded_rect(surface, focus_btn, 5.0, WIN11_ACCENT_BLUE);
            draw_text(
                surface,
                focus_btn.x + 22,
                focus_btn.y + 7,
                12.0,
                "Focus",
                Rgba8::new(255, 255, 255, 255),
                focus_btn.right() - 4,
            );

            card
        }
        WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
            let w = 360.min(work_w - 4).max(200);
            let h = 440.min(work_h - 4).max(240);
            let x = (work_w - w).max(0);
            let y = (work_h - h).max(0);
            let card = Rect::new(x, y, w, h);

            fill_rounded_acrylic(surface, card, 0.0, &ColorizationParams::win10_acrylic_dark(), true, 0.94);
            blend_rect(surface, card, Rgba8::new(0x1F, 0x1F, 0x1F, 218));
            stroke_rounded_rect(surface, card, 0.0, 1.0, Rgba8::new(255, 255, 255, 34));

            let fg = Rgba8::new(255, 255, 255, 255);
            let accent = Rgba8::new(0x4C, 0xC2, 0xFF, 255);
            let muted = Rgba8::new(0x9E, 0x9E, 0x9E, 255);
            let divider = Rgba8::new(255, 255, 255, 28);

            // Top large live digital clock + accent date.
            draw_text(surface, card.x + 22, card.y + 18, 28.0, &time_str, fg, card.right() - 16);
            let date_line = format!("{} {}, {}", month_name(today.month), today.day, today.year);
            draw_text(surface, card.x + 22, card.y + 56, 13.0, &date_line, accent, card.right() - 16);

            blend_rect(surface, Rect::new(card.x + 1, card.y + 84, card.w - 2, 1), divider);

            // Month header + up/down chevrons.
            draw_text(surface, card.x + 22, card.y + 98, 14.0, &month_year, fg, card.right() - 76);
            draw_ui_glyph_centered(
                surface,
                UiGlyph::ChevronUp,
                Rect::new(card.right() - 68, card.y + 94, 24, 24),
                12,
                1.3,
                fg,
            );
            draw_ui_glyph_centered(
                surface,
                UiGlyph::ChevronDown,
                Rect::new(card.right() - 38, card.y + 94, 24, 24),
                12,
                1.3,
                fg,
            );

            // Calendar grid.
            let grid_x = card.x + 18;
            let grid_y = card.y + 130;
            let cell_w = (card.w - 36) / 7;
            let cell_h = 38;
            for (c, label) in WEEKDAYS.iter().enumerate() {
                let cx = grid_x + c as i32 * cell_w + (cell_w - 14) / 2;
                draw_text(surface, cx, grid_y, 11.5, label, fg, grid_x + (c as i32 + 1) * cell_w);
            }

            let days_y = grid_y + 22;
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let rx = grid_x + col * cell_w;
                let ry = days_y + row * cell_h;
                let tile = Rect::new(rx + 2, ry + 2, cell_w - 4, cell_h - 4);
                let text_col = if cell.is_today {
                    blend_rect(surface, tile, WIN10_ACCENT_BLUE);
                    stroke_rounded_rect(surface, tile, 0.0, 1.0, Rgba8::new(255, 255, 255, 160));
                    fg
                } else if cell.in_current_month {
                    fg
                } else {
                    muted
                };
                let num = cell.date.day.to_string();
                let tx = rx + (cell_w - (num.len() as i32 * 7)) / 2;
                draw_text(surface, tx, ry + 11, 12.5, &num, text_col, rx + cell_w);
            }

            // Bottom agenda strip.
            let agenda_y = card.bottom() - 52;
            blend_rect(surface, Rect::new(card.x + 1, agenda_y, card.w - 2, 1), divider);
            draw_text(surface, card.x + 22, agenda_y + 16, 12.0, "No events", muted, card.right() - 22);

            card
        }
        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            let w = 342.min(work_w - 8).max(240);
            let h = 256.min(work_h - 8).max(180);
            let x = (work_w - w - 10).max(4);
            let y = (work_h - h - 10).max(4);
            let outer = Rect::new(x, y, w, h);

            // Aero Glass outer chrome frame.
            draw_drop_shadow(surface, outer, 6.0, 10, 4, 88);
            fill_rounded_aero_glass(surface, outer, 6.0, &ColorizationParams::win7_sky_active(), 0.92);
            stroke_rounded_rect(surface, outer, 6.0, 1.0, Rgba8::new(24, 52, 82, 190));
            stroke_rounded_rect(
                surface,
                Rect::new(outer.x + 1, outer.y + 1, outer.w - 2, outer.h - 2),
                5.0,
                1.0,
                Rgba8::new(255, 255, 255, 175),
            );

            // White inner client card.
            let inner = Rect::new(outer.x + 8, outer.y + 8, outer.w - 16, outer.h - 16);
            blend_rect(surface, inner, Rgba8::new(255, 255, 255, 255));
            stroke_rounded_rect(surface, inner, 0.0, 1.0, Rgba8::new(140, 165, 192, 255));

            let fg = Rgba8::new(30, 57, 91, 255);
            let muted = Rgba8::new(140, 148, 160, 255);

            // Top blue date link.
            let top_date = format!("{} {}, {}", month_name(today.month), today.day, today.year);
            draw_text(
                surface,
                inner.x + 14,
                inner.y + 10,
                12.0,
                &top_date,
                Rgba8::new(0x00, 0x66, 0xCC, 255),
                inner.right() - 12,
            );

            // Left calendar pane.
            let cal_x = inner.x + 12;
            let cal_y = inner.y + 34;
            draw_text(surface, cal_x + 28, cal_y, 11.5, &month_year, fg, cal_x + 168);
            let cell_w = 24;
            let cell_h = 20;
            let wk_y = cal_y + 18;
            for (c, label) in WEEKDAYS.iter().enumerate() {
                draw_text(surface, cal_x + c as i32 * cell_w + 4, wk_y, 10.0, label, fg, cal_x + 172);
            }
            blend_rect(surface, Rect::new(cal_x, wk_y + 14, cell_w * 7, 1), Rgba8::new(210, 220, 232, 255));

            let days_y = wk_y + 18;
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let rx = cal_x + col * cell_w;
                let ry = days_y + row * cell_h;
                if cell.is_today {
                    let pill = Rect::new(rx + 1, ry + 1, cell_w - 2, cell_h - 2);
                    fill_rounded_rect(surface, pill, 2.0, Rgba8::new(212, 234, 255, 255));
                    stroke_rounded_rect(surface, pill, 2.0, 1.0, Rgba8::new(102, 167, 232, 255));
                }
                let text_col = if cell.in_current_month { fg } else { muted };
                let num = cell.date.day.to_string();
                draw_text(surface, rx + 5, ry + 3, 10.5, &num, text_col, rx + cell_w);
            }

            // Right analog clock face.
            let clk_cx = (inner.right() - 68) as f32;
            let clk_cy = (inner.y + 104) as f32;
            let clk_r = 50.0_f32;
            draw_aa_circle(surface, clk_cx, clk_cy, clk_r, Rgba8::new(244, 248, 252, 255));
            stroke_aa_circle(surface, clk_cx, clk_cy, clk_r, 2.0, Rgba8::new(112, 146, 184, 255));
            stroke_aa_circle(surface, clk_cx, clk_cy, clk_r - 2.5, 1.0, Rgba8::new(214, 228, 244, 255));

            // 12 hour tick marks.
            for h_idx in 0..12 {
                let ang = (h_idx as f32) * std::f32::consts::TAU / 12.0 - std::f32::consts::FRAC_PI_2;
                let inner_r = if h_idx % 3 == 0 { clk_r - 9.0 } else { clk_r - 6.0 };
                let outer_r = clk_r - 3.5;
                let thick = if h_idx % 3 == 0 { 1.8 } else { 1.0 };
                draw_aa_line(
                    surface,
                    clk_cx + ang.cos() * inner_r,
                    clk_cy + ang.sin() * inner_r,
                    clk_cx + ang.cos() * outer_r,
                    clk_cy + ang.sin() * outer_r,
                    thick,
                    Rgba8::new(56, 84, 118, 255),
                );
            }

            // Clock hands using ClockTime::analog_angles_deg().
            let (hour_deg, min_deg, sec_deg) = clock.analog_angles_deg();
            let to_rad = |deg: f32| (deg - 90.0).to_radians();
            let hr_a = to_rad(hour_deg);
            let mn_a = to_rad(min_deg);
            let sc_a = to_rad(sec_deg);
            draw_aa_line(
                surface,
                clk_cx,
                clk_cy,
                clk_cx + hr_a.cos() * (clk_r * 0.50),
                clk_cy + hr_a.sin() * (clk_r * 0.50),
                2.6,
                Rgba8::new(24, 48, 78, 255),
            );
            draw_aa_line(
                surface,
                clk_cx,
                clk_cy,
                clk_cx + mn_a.cos() * (clk_r * 0.72),
                clk_cy + mn_a.sin() * (clk_r * 0.72),
                1.8,
                Rgba8::new(34, 68, 108, 255),
            );
            draw_aa_line(
                surface,
                clk_cx,
                clk_cy,
                clk_cx + sc_a.cos() * (clk_r * 0.78),
                clk_cy + sc_a.sin() * (clk_r * 0.78),
                1.0,
                Rgba8::new(204, 42, 42, 255),
            );
            draw_aa_circle(surface, clk_cx, clk_cy, 3.0, Rgba8::new(34, 68, 108, 255));

            // Digital readout below analog clock.
            draw_text(
                surface,
                inner.right() - 110,
                inner.y + 164,
                12.0,
                &time_str,
                fg,
                inner.right() - 8,
            );

            // Bottom settings link bar.
            let link_y = inner.bottom() - 26;
            blend_rect(surface, Rect::new(inner.x + 1, link_y, inner.w - 2, 1), Rgba8::new(224, 232, 240, 255));
            draw_text(
                surface,
                inner.x + 14,
                link_y + 6,
                11.0,
                "Change date and time settings...",
                Rgba8::new(0x00, 0x66, 0xCC, 255),
                inner.right() - 10,
            );

            outer
        }
        _ => {
            // Classic Win 95 / 98 / Me / 2000 / XP beveled calendar dialog.
            let w = 228.min(work_w - 8).max(160);
            let h = 216.min(work_h - 8).max(150);
            let x = (work_w - w - 8).max(4);
            let y = (work_h - h - 8).max(4);
            let card = Rect::new(x, y, w, h);

            let face = if edition == WindowsEdition::WinXp {
                Rgba8::new(0xEC, 0xE9, 0xD8, 255)
            } else {
                Rgba8::new(0xD4, 0xD0, 0xC8, 255)
            };
            let title_bg = if edition == WindowsEdition::WinXp {
                Rgba8::new(0x00, 0x54, 0xE3, 255)
            } else {
                Rgba8::new(0x0A, 0x24, 0x6A, 255)
            };
            draw_bevel_rect(surface, card, true, face);

            // Title bar.
            let bar = Rect::new(card.x + 4, card.y + 4, card.w - 8, 20);
            blend_rect(surface, bar, title_bg);
            draw_text(
                surface,
                bar.x + 6,
                bar.y + 3,
                11.0,
                &month_year,
                Rgba8::new(255, 255, 255, 255),
                bar.right() - 4,
            );

            // Sunken white calendar grid.
            let inset = Rect::new(card.x + 8, card.y + 30, card.w - 16, 152);
            draw_bevel_rect(surface, inset, false, Rgba8::new(255, 255, 255, 255));
            let cell_w = (inset.w - 8) / 7;
            let cell_h = 20;
            let fg = Rgba8::new(0, 0, 0, 255);
            let muted = Rgba8::new(128, 128, 128, 255);

            for (c, label) in WEEKDAYS.iter().enumerate() {
                draw_text(
                    surface,
                    inset.x + 4 + c as i32 * cell_w + 3,
                    inset.y + 4,
                    10.0,
                    label,
                    title_bg,
                    inset.right() - 2,
                );
            }
            for (idx, cell) in cells.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let rx = inset.x + 4 + col * cell_w;
                let ry = inset.y + 22 + row * cell_h;
                let text_col = if cell.is_today {
                    blend_rect(surface, Rect::new(rx + 1, ry + 1, cell_w - 2, cell_h - 2), title_bg);
                    Rgba8::new(255, 255, 255, 255)
                } else if cell.in_current_month {
                    fg
                } else {
                    muted
                };
                let num = cell.date.day.to_string();
                draw_text(surface, rx + 5, ry + 3, 10.0, &num, text_col, rx + cell_w);
            }

            // Bottom live time readout.
            draw_text(surface, card.x + 10, card.bottom() - 24, 11.0, &time_str, fg, card.right() - 8);
            card
        }
    }
}

// ============================================================================
// 4. Volume / Quick Settings Flyout
// ============================================================================

fn volume_level(volume_pct: u8, muted: bool) -> VolumeIconLevel {
    if muted || volume_pct == 0 {
        VolumeIconLevel::Muted
    } else if volume_pct <= 33 {
        VolumeIconLevel::Low
    } else if volume_pct <= 66 {
        VolumeIconLevel::Medium
    } else {
        VolumeIconLevel::High
    }
}

/// Renders an era-exact Volume (or Win 11 Quick Settings) flyout anchored above the taskbar.
///
/// - Classic / XP: Classic vertical 3D beveled volume slider with tick marks and Mute checkbox.
/// - Win 7: Aero Glass vertical mixer slider with speaker icon, VU fill bar, and Mixer link.
/// - Win 10: Dark Acrylic horizontal slider with audio device name and numeric readout.
/// - Win 11: Light Mica rounded Quick Settings card with 6 quick toggle pills + Brightness & Volume sliders.
pub fn render_volume_flyout<F>(
    surface: &mut Surface,
    edition: WindowsEdition,
    work_w: i32,
    work_h: i32,
    volume_pct: u8,
    muted: bool,
    mut draw_text: F,
) -> Rect
where
    F: FnMut(&mut Surface, i32, i32, f32, &str, Rgba8, i32),
{
    if surface.width == 0 || surface.height == 0 || work_w <= 0 || work_h <= 0 {
        return Rect::default();
    }

    let vol = volume_pct.min(100);
    let icon_level = volume_level(vol, muted);
    let osd_style = HardwareOsdState::new(to_overlay_edition(edition)).style();

    match edition {
        WindowsEdition::Win11 => {
            let w = 360.min(work_w - 8).max(220);
            let h = 356.min(work_h - 8).max(240);
            let x = (work_w - w - 12).max(4);
            let y = (work_h - h - 12).max(4);
            let card = Rect::new(x, y, w, h);

            draw_drop_shadow(surface, card, 12.0, 16, 6, 88);
            fill_rounded_mica(surface, card, 12.0, &ColorizationParams::win11_mica_light(), false, 0.90);
            fill_rounded_rect(surface, card, 12.0, Rgba8::new(0xF3, 0xF3, 0xF3, 242));
            stroke_rounded_rect(surface, card, 12.0, 1.0, Rgba8::new(0x00, 0x00, 0x00, 28));

            let fg = Rgba8::new(0x1B, 0x1B, 0x1B, 255);
            let divider = Rgba8::new(0x00, 0x00, 0x00, 20);

            // 3x2 grid of 6 Win 11 Quick Settings toggle pills.
            const TILES: [(QuickTileId, &str, bool); 6] = [
                (QuickTileId::Wifi, "Wi-Fi", true),
                (QuickTileId::Bluetooth, "Bluetooth", true),
                (QuickTileId::AirplaneMode, "Airplane", false),
                (QuickTileId::BatterySaver, "Battery", false),
                (QuickTileId::NightLight, "Night light", false),
                (QuickTileId::Accessibility, "Access", false),
            ];
            let pad = 18;
            let gap_x = 12;
            let gap_y = 14;
            let pill_w = (card.w - pad * 2 - gap_x * 2) / 3;
            let pill_h = 46;

            for (i, (tile_id, label, active)) in TILES.iter().enumerate() {
                let col = (i % 3) as i32;
                let row = (i / 3) as i32;
                let px = card.x + pad + col * (pill_w + gap_x);
                let py = card.y + 18 + row * (pill_h + gap_y + 18);
                let pill = Rect::new(px, py, pill_w, pill_h);

                if *active {
                    fill_rounded_rect(surface, pill, 6.0, WIN11_ACCENT_BLUE);
                } else {
                    fill_rounded_rect(surface, pill, 6.0, Rgba8::new(255, 255, 255, 235));
                    stroke_rounded_rect(surface, pill, 6.0, 1.0, divider);
                }

                let glyph_col = if *active {
                    Rgba8::new(255, 255, 255, 255)
                } else {
                    fg
                };
                let glyph = match tile_id {
                    QuickTileId::Wifi => UiGlyph::Wifi,
                    QuickTileId::Accessibility => UiGlyph::SettingsGear,
                    QuickTileId::BatterySaver => UiGlyph::Power,
                    QuickTileId::NightLight => UiGlyph::ActionCenter,
                    _ => UiGlyph::Checkmark,
                };
                draw_ui_glyph_centered(surface, glyph, pill, 16, 1.4, glyph_col);
                draw_text(
                    surface,
                    px + (pill_w - (label.len() as i32 * 6)).max(0) / 2,
                    py + pill_h + 4,
                    11.0,
                    label,
                    fg,
                    px + pill_w,
                );
            }

            // Brightness slider row.
            let bright_y = card.y + 186;
            let sun_cx = (card.x + 28) as f32;
            let sun_cy = (bright_y + 10) as f32;
            draw_aa_circle(surface, sun_cx, sun_cy, 4.0, fg);
            for ray in 0..8 {
                let ang = ray as f32 * std::f32::consts::FRAC_PI_4;
                draw_aa_line(
                    surface,
                    sun_cx + ang.cos() * 6.0,
                    sun_cy + ang.sin() * 6.0,
                    sun_cx + ang.cos() * 8.5,
                    sun_cy + ang.sin() * 8.5,
                    1.2,
                    fg,
                );
            }
            let track_x = card.x + 52;
            let track_w = (card.w - 86).max(40);
            draw_win11_slider(surface, track_x, bright_y + 8, track_w, 80, false);

            // Volume slider row.
            let vol_y = card.y + 236;
            draw_ui_glyph(surface, UiGlyph::Speaker, card.x + 19, vol_y + 1, 18, 1.4, fg);
            if icon_level == VolumeIconLevel::Muted {
                draw_aa_line(
                    surface,
                    (card.x + 21) as f32,
                    (vol_y + 3) as f32,
                    (card.x + 36) as f32,
                    (vol_y + 17) as f32,
                    1.6,
                    Rgba8::new(0xC4, 0x2B, 0x1C, 255),
                );
            }
            draw_win11_slider(surface, track_x, vol_y + 8, track_w, vol, muted);
            let pct_label = if muted { "0".to_string() } else { vol.to_string() };
            draw_text(surface, card.right() - 28, vol_y + 3, 11.5, &pct_label, fg, card.right() - 4);

            // Bottom footer strip (battery + Settings gear).
            let footer_y = card.bottom() - 48;
            blend_rect(surface, Rect::new(card.x + 1, footer_y, card.w - 2, 1), divider);
            fill_rounded_rect(
                surface,
                Rect::new(card.x + 1, footer_y + 1, card.w - 2, 46),
                10.0,
                Rgba8::new(0xEA, 0xEA, 0xEA, 200),
            );
            // Battery outline + 88% fill.
            let bat = Rect::new(card.x + 20, footer_y + 18, 22, 11);
            stroke_rounded_rect(surface, bat, 2.0, 1.2, fg);
            blend_rect(surface, Rect::new(bat.x + 2, bat.y + 2, 16, 7), fg);
            blend_rect(surface, Rect::new(bat.right(), bat.y + 3, 2, 5), fg);
            draw_text(surface, card.x + 48, footer_y + 16, 11.5, "88%", fg, card.x + 110);

            draw_ui_glyph_centered(
                surface,
                UiGlyph::SettingsGear,
                Rect::new(card.right() - 42, footer_y + 10, 28, 28),
                16,
                1.3,
                fg,
            );
            let _ = osd_style;
            card
        }
        WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
            let w = 360.min(work_w - 4).max(200);
            let h = 104.min(work_h - 4).max(80);
            let x = (work_w - w).max(0);
            let y = (work_h - h).max(0);
            let card = Rect::new(x, y, w, h);

            fill_rounded_acrylic(surface, card, 0.0, &ColorizationParams::win10_acrylic_dark(), true, 0.94);
            blend_rect(surface, card, Rgba8::new(0x1F, 0x1F, 0x1F, 224));
            stroke_rounded_rect(surface, card, 0.0, 1.0, Rgba8::new(255, 255, 255, 34));

            let fg = Rgba8::new(255, 255, 255, 255);
            draw_text(
                surface,
                card.x + 16,
                card.y + 14,
                13.0,
                "Speakers (vibeDOS High Definition Audio)",
                fg,
                card.right() - 34,
            );
            draw_ui_glyph_centered(
                surface,
                UiGlyph::ChevronUp,
                Rect::new(card.right() - 32, card.y + 12, 20, 20),
                11,
                1.3,
                fg,
            );

            // Speaker icon + horizontal Win 10 slider + percentage.
            let row_y = card.y + 56;
            draw_ui_glyph(surface, UiGlyph::Speaker, card.x + 16, row_y - 2, 22, 1.5, fg);
            if icon_level == VolumeIconLevel::Muted {
                draw_aa_line(
                    surface,
                    (card.x + 18) as f32,
                    (row_y) as f32,
                    (card.x + 36) as f32,
                    (row_y + 18) as f32,
                    1.8,
                    Rgba8::new(0xE8, 0x11, 0x23, 255),
                );
            }

            let track_x = card.x + 52;
            let track_w = (card.w - 110).max(40);
            let track_y = row_y + 8;
            blend_rect(surface, Rect::new(track_x, track_y, track_w, 2), Rgba8::new(118, 118, 118, 255));
            let eff_vol = if muted { 0 } else { vol };
            let fill_w = (track_w * eff_vol as i32) / 100;
            if fill_w > 0 {
                blend_rect(surface, Rect::new(track_x, track_y, fill_w, 2), WIN10_ACCENT_BLUE);
            }
            let thumb_x = track_x + fill_w - 4;
            let thumb_col = if muted {
                Rgba8::new(140, 140, 140, 255)
            } else {
                WIN10_ACCENT_BLUE
            };
            fill_rounded_rect(surface, Rect::new(thumb_x, track_y - 10, 8, 22), 4.0, thumb_col);

            let pct = eff_vol.to_string();
            draw_text(surface, card.right() - 44, row_y + 1, 16.0, &pct, fg, card.right() - 8);
            debug_assert_eq!(osd_style, OsdStyle::TopLeftVerticalWithSmtc);
            card
        }
        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            let w = 92.min(work_w - 8).max(68);
            let h = 224.min(work_h - 8).max(150);
            let x = (work_w - w - 14).max(4);
            let y = (work_h - h - 10).max(4);
            let outer = Rect::new(x, y, w, h);

            draw_drop_shadow(surface, outer, 6.0, 10, 4, 88);
            fill_rounded_aero_glass(surface, outer, 6.0, &ColorizationParams::win7_sky_active(), 0.92);
            stroke_rounded_rect(surface, outer, 6.0, 1.0, Rgba8::new(24, 52, 82, 190));
            stroke_rounded_rect(
                surface,
                Rect::new(outer.x + 1, outer.y + 1, outer.w - 2, outer.h - 2),
                5.0,
                1.0,
                Rgba8::new(255, 255, 255, 175),
            );

            let inner = Rect::new(outer.x + 7, outer.y + 7, outer.w - 14, outer.h - 14);
            blend_rect(surface, inner, Rgba8::new(255, 255, 255, 255));
            stroke_rounded_rect(surface, inner, 0.0, 1.0, Rgba8::new(140, 165, 192, 255));

            // Top speaker glyph.
            draw_ui_glyph_centered(
                surface,
                UiGlyph::Speaker,
                Rect::new(inner.x + (inner.w - 22) / 2, inner.y + 8, 22, 22),
                18,
                1.4,
                Rgba8::new(40, 72, 112, 255),
            );

            // Vertical recessed track + Aero green/blue level bar + metallic thumb.
            let track_x = inner.x + inner.w / 2 - 2;
            let track_y = inner.y + 38;
            let track_h = (inner.h - 104).max(40);
            draw_bevel_rect(surface, Rect::new(track_x, track_y, 5, track_h), false, Rgba8::new(232, 236, 240, 255));

            let eff_vol = if muted { 0 } else { vol };
            let fill_h = (track_h * eff_vol as i32) / 100;
            if fill_h > 0 {
                blend_rect(
                    surface,
                    Rect::new(track_x + 1, track_y + track_h - fill_h, 3, fill_h),
                    Rgba8::new(0x33, 0x99, 0xFF, 255),
                );
            }
            // Tick marks along right of slider.
            for t in 0..=8 {
                let ty = track_y + (track_h * t) / 8;
                blend_rect(surface, Rect::new(track_x + 9, ty, 5, 1), Rgba8::new(165, 175, 188, 255));
            }
            let thumb_y = track_y + track_h - fill_h - 5;
            let thumb = Rect::new(track_x - 8, thumb_y, 21, 10);
            fill_rounded_rect(surface, thumb, 2.0, Rgba8::new(236, 244, 252, 255));
            stroke_rounded_rect(surface, thumb, 2.0, 1.0, Rgba8::new(92, 134, 178, 255));

            // Mute button below slider.
            let mute_btn = Rect::new(inner.x + (inner.w - 26) / 2, track_y + track_h + 12, 26, 22);
            fill_rounded_rect(surface, mute_btn, 3.0, Rgba8::new(242, 246, 250, 255));
            stroke_rounded_rect(surface, mute_btn, 3.0, 1.0, Rgba8::new(172, 186, 202, 255));
            draw_ui_glyph_centered(surface, UiGlyph::Speaker, mute_btn, 14, 1.3, Rgba8::new(40, 72, 112, 255));
            if icon_level == VolumeIconLevel::Muted {
                draw_aa_line(
                    surface,
                    (mute_btn.x + 5) as f32,
                    (mute_btn.y + 4) as f32,
                    (mute_btn.right() - 5) as f32,
                    (mute_btn.bottom() - 4) as f32,
                    1.6,
                    Rgba8::new(208, 36, 36, 255),
                );
            }

            draw_text(
                surface,
                inner.x + (inner.w - 30) / 2,
                inner.bottom() - 20,
                11.0,
                "Mixer",
                Rgba8::new(0x00, 0x66, 0xCC, 255),
                inner.right() - 4,
            );
            outer
        }
        _ => {
            // Classic / XP vertical volume slider popup.
            let w = 84.min(work_w - 8).max(64);
            let h = 178.min(work_h - 8).max(128);
            let x = (work_w - w - 10).max(4);
            let y = (work_h - h - 8).max(4);
            let card = Rect::new(x, y, w, h);

            let face = if edition == WindowsEdition::WinXp {
                Rgba8::new(0xEC, 0xE9, 0xD8, 255)
            } else {
                Rgba8::new(0xD4, 0xD0, 0xC8, 255)
            };
            draw_bevel_rect(surface, card, true, face);
            let fg = Rgba8::new(0, 0, 0, 255);
            draw_text(surface, card.x + 18, card.y + 8, 11.0, "Volume", fg, card.right() - 6);

            let track_x = card.x + card.w / 2 - 2;
            let track_y = card.y + 30;
            let track_h = (card.h - 76).max(36);
            draw_bevel_rect(surface, Rect::new(track_x, track_y, 4, track_h), false, Rgba8::new(255, 255, 255, 255));

            for t in 0..=6 {
                let ty = track_y + (track_h * t) / 6;
                blend_rect(surface, Rect::new(track_x - 10, ty, 5, 1), Rgba8::new(112, 112, 112, 255));
                blend_rect(surface, Rect::new(track_x + 9, ty, 5, 1), Rgba8::new(112, 112, 112, 255));
            }
            let eff_vol = if muted { 0 } else { vol };
            let thumb_y = track_y + track_h - (track_h * eff_vol as i32) / 100 - 5;
            draw_bevel_rect(surface, Rect::new(track_x - 9, thumb_y, 22, 10), true, face);

            // Mute checkbox at bottom.
            let cb = Rect::new(card.x + 12, card.bottom() - 26, 13, 13);
            draw_bevel_rect(surface, cb, false, Rgba8::new(255, 255, 255, 255));
            if icon_level == VolumeIconLevel::Muted {
                draw_ui_glyph_centered(surface, UiGlyph::Checkmark, cb, 10, 1.5, fg);
            }
            draw_text(surface, cb.right() + 6, cb.y, 11.0, "Mute", fg, card.right() - 6);
            card
        }
    }
}

fn draw_win11_slider(surface: &mut Surface, x: i32, y: i32, width: i32, pct: u8, muted: bool) {
    let pct = pct.min(100);
    let track = Rect::new(x, y, width, 4);
    fill_rounded_rect(surface, track, 2.0, Rgba8::new(0x8A, 0x8A, 0x8A, 128));
    let eff = if muted { 0 } else { pct };
    let fill_w = (width * eff as i32) / 100;
    if fill_w > 0 {
        fill_rounded_rect(surface, Rect::new(x, y, fill_w, 4), 2.0, WIN11_ACCENT_BLUE);
    }
    let thumb_cx = (x + fill_w) as f32;
    let thumb_cy = (y + 2) as f32;
    draw_aa_circle(surface, thumb_cx, thumb_cy, 9.0, Rgba8::new(255, 255, 255, 255));
    stroke_aa_circle(surface, thumb_cx, thumb_cy, 9.0, 1.0, Rgba8::new(0, 0, 0, 38));
    let dot_col = if muted {
        Rgba8::new(140, 140, 140, 255)
    } else {
        WIN11_ACCENT_BLUE
    };
    draw_aa_circle(surface, thumb_cx, thumb_cy, 4.5, dot_col);
}

// ============================================================================
// 5. Alt+Tab Task Switcher Overlay
// ============================================================================

/// Renders an era-exact Alt+Tab task switcher overlay centered in `(screen_w, screen_h)`.
///
/// - Win 95/XP (`Classic95Xp`): 3D beveled dialog with 32x32 icon grid and sunken title bar.
/// - Win 7 (`AeroGlass7`): Aero Glass translucent card with live-style thumbnail cards and glow ring.
/// - Win 10/11 (`AcrylicMica10_11`): Acrylic/Mica rounded cards with accent selection ring and close glyph.
pub fn render_alt_tab_overlay<F>(
    surface: &mut Surface,
    edition: WindowsEdition,
    screen_w: i32,
    screen_h: i32,
    items: &[AltTabItem],
    selected_idx: usize,
    mut draw_text: F,
) -> Rect
where
    F: FnMut(&mut Surface, i32, i32, f32, &str, Rgba8, i32),
{
    if surface.width == 0 || surface.height == 0 || screen_w <= 0 || screen_h <= 0 || items.is_empty() {
        return Rect::default();
    }

    let sel = selected_idx.min(items.len() - 1);
    let style = to_snap_edition(edition).default_alt_tab_style();
    let nc = SystemNonClientMetrics::for_edition(edition);

    match style {
        AltTabStyle::Classic95Xp => {
            let cols = items.len().min(7) as i32;
            let rows = ((items.len() as i32) + cols - 1) / cols;
            let cell = 44;
            let pad = 14;
            let w = (pad * 2 + cols * cell).max(200).min(screen_w - 8);
            let h = (pad * 2 + rows * cell + 34).min(screen_h - 8);
            let x = (screen_w - w) / 2;
            let y = (screen_h - h) / 2;
            let box_rect = Rect::new(x, y, w, h);

            let face = if edition == WindowsEdition::WinXp {
                Rgba8::new(0xEC, 0xE9, 0xD8, 255)
            } else {
                Rgba8::new(0xD4, 0xD0, 0xC8, 255)
            };
            let sel_col = if edition == WindowsEdition::WinXp {
                Rgba8::new(0x31, 0x6A, 0xC5, 255)
            } else {
                Rgba8::new(0x0A, 0x24, 0x6A, 255)
            };
            draw_bevel_rect(surface, box_rect, true, face);

            let grid_w = cols * cell;
            let start_x = box_rect.x + (box_rect.w - grid_w) / 2;
            let start_y = box_rect.y + pad;

            for (i, item) in items.iter().enumerate() {
                let c = (i as i32) % cols;
                let r = (i as i32) / cols;
                let tx = start_x + c * cell;
                let ty = start_y + r * cell;
                let tile = Rect::new(tx + 2, ty + 2, cell - 4, cell - 4);
                if i == sel {
                    stroke_rounded_rect(surface, tile, 0.0, 2.0, sel_col);
                }
                // Crisp 28x24 miniature app window icon.
                let icon = Rect::new(tile.x + 6, tile.y + 8, 28, 24);
                draw_bevel_rect(surface, icon, true, Rgba8::new(255, 255, 255, 255));
                blend_rect(surface, Rect::new(icon.x + 2, icon.y + 2, icon.w - 4, 6), item.accent);
            }

            // Sunken title bar at bottom.
            let title_box = Rect::new(box_rect.x + 10, box_rect.bottom() - 32, box_rect.w - 20, 22);
            draw_bevel_rect(surface, title_box, false, face);
            draw_text(
                surface,
                title_box.x + 8,
                title_box.y + 4,
                11.0,
                &items[sel].title,
                Rgba8::new(0, 0, 0, 255),
                title_box.right() - 6,
            );

            box_rect
        }
        AltTabStyle::AeroGlass7 => {
            let visible = items.len().min(6);
            let card_w = 152;
            let card_h = 112;
            let gap = 12;
            let pad = 18;
            let w = (pad * 2 + visible as i32 * card_w + (visible as i32 - 1).max(0) * gap)
                .min(screen_w - 16)
                .max(180);
            let h = (pad * 2 + 28 + card_h).min(screen_h - 16).max(120);
            let x = (screen_w - w) / 2;
            let y = (screen_h - h) / 2;
            let container = Rect::new(x, y, w, h);

            let radius = nc.window_corner_radius.max(7) as f32;
            draw_drop_shadow(surface, container, radius, 14, 5, 108);
            fill_rounded_aero_glass(surface, container, radius, &ColorizationParams::win7_sky_active(), 0.90);
            stroke_rounded_rect(surface, container, radius, 1.0, Rgba8::new(20, 48, 78, 200));
            stroke_rounded_rect(
                surface,
                Rect::new(container.x + 1, container.y + 1, container.w - 2, container.h - 2),
                (radius - 1.0).max(0.0),
                1.0,
                Rgba8::new(255, 255, 255, 185),
            );

            // Top selected title with subtle white Aero halo.
            let title_x = container.x + 18;
            let title_y = container.y + 12;
            draw_text(
                surface,
                title_x + 1,
                title_y + 1,
                13.0,
                &items[sel].title,
                Rgba8::new(255, 255, 255, 140),
                container.right() - 16,
            );
            draw_text(
                surface,
                title_x,
                title_y,
                13.0,
                &items[sel].title,
                Rgba8::new(18, 32, 48, 255),
                container.right() - 16,
            );

            let row_y = container.y + 40;
            for (i, item) in items.iter().take(visible).enumerate() {
                let cx = container.x + pad + i as i32 * (card_w + gap);
                if cx + card_w > container.right() - 4 {
                    break;
                }
                let card = Rect::new(cx, row_y, card_w, card_h);
                if i == sel {
                    fill_rounded_rect(surface, card.expand(3), 5.0, Rgba8::new(142, 202, 255, 130));
                    stroke_rounded_rect(surface, card.expand(3), 5.0, 1.5, Rgba8::new(255, 255, 255, 225));
                }
                draw_thumbnail_card_preview(surface, card, 4.0, item, false, &mut draw_text);
            }

            container
        }
        AltTabStyle::AcrylicMica10_11 => {
            let is_win11 = edition == WindowsEdition::Win11;
            let visible = items.len().min(6);
            let card_w = 168;
            let card_h = 122;
            let gap = 14;
            let pad = 20;
            let w = (pad * 2 + visible as i32 * card_w + (visible as i32 - 1).max(0) * gap)
                .min(screen_w - 16)
                .max(200);
            let h = (pad * 2 + card_h).min(screen_h - 16).max(120);
            let x = (screen_w - w) / 2;
            let y = (screen_h - h) / 2;
            let container = Rect::new(x, y, w, h);

            let container_r = if is_win11 { 12.0 } else { 0.0 };
            let card_r = if is_win11 { 6.0 } else { 0.0 };
            let accent = if is_win11 { WIN11_ACCENT_BLUE } else { WIN10_ACCENT_BLUE };

            if is_win11 {
                draw_drop_shadow(surface, container, container_r, 18, 6, 110);
                fill_rounded_mica(
                    surface,
                    container,
                    container_r,
                    &ColorizationParams::win10_acrylic_dark(),
                    true,
                    0.90,
                );
                fill_rounded_rect(surface, container, container_r, Rgba8::new(0x20, 0x20, 0x20, 228));
                stroke_rounded_rect(surface, container, container_r, 1.0, Rgba8::new(255, 255, 255, 36));
            } else {
                fill_rounded_acrylic(
                    surface,
                    container,
                    0.0,
                    &ColorizationParams::win10_acrylic_dark(),
                    true,
                    0.92,
                );
                blend_rect(surface, container, Rgba8::new(0x18, 0x18, 0x18, 220));
                stroke_rounded_rect(surface, container, 0.0, 1.0, Rgba8::new(255, 255, 255, 30));
            }

            let row_y = container.y + pad;
            for (i, item) in items.iter().take(visible).enumerate() {
                let cx = container.x + pad + i as i32 * (card_w + gap);
                if cx + card_w > container.right() - 4 {
                    break;
                }
                let card = Rect::new(cx, row_y, card_w, card_h);
                draw_thumbnail_card_preview(surface, card, card_r, item, true, &mut draw_text);
                if i == sel {
                    stroke_rounded_rect(surface, card.expand(2), card_r + 1.0, 2.0, accent);
                    let close_box = Rect::new(card.right() - 22, card.y + 4, 18, 18);
                    draw_ui_glyph_centered(
                        surface,
                        UiGlyph::Close,
                        close_box,
                        9,
                        1.3,
                        Rgba8::new(255, 255, 255, 230),
                    );
                }
            }

            container
        }
    }
}

fn draw_thumbnail_card_preview<F>(
    surface: &mut Surface,
    card: Rect,
    radius: f32,
    item: &AltTabItem,
    dark_chrome: bool,
    draw_text: &mut F,
) where
    F: FnMut(&mut Surface, i32, i32, f32, &str, Rgba8, i32),
{
    let header_h = 24;
    let card_bg = if dark_chrome {
        Rgba8::new(0x2D, 0x2D, 0x2D, 255)
    } else {
        Rgba8::new(242, 246, 252, 245)
    };
    let border_col = if dark_chrome {
        Rgba8::new(255, 255, 255, 28)
    } else {
        Rgba8::new(96, 128, 168, 200)
    };
    fill_rounded_rect(surface, card, radius, card_bg);
    stroke_rounded_rect(surface, card, radius, 1.0, border_col);

    // Small color badge + window title.
    let badge = Rect::new(card.x + 8, card.y + 6, 12, 12);
    fill_rounded_rect(surface, badge, 2.0, item.accent);
    let title_col = if dark_chrome {
        Rgba8::new(245, 245, 245, 255)
    } else {
        Rgba8::new(24, 38, 56, 255)
    };
    draw_text(
        surface,
        card.x + 25,
        card.y + 6,
        11.0,
        &item.title,
        title_col,
        card.right() - 24,
    );

    // Mini window body preview.
    let body = Rect::new(card.x + 6, card.y + header_h, card.w - 12, (card.h - header_h - 6).max(8));
    let body_bg = if item.is_minimized {
        Rgba8::new(226, 230, 236, 255)
    } else {
        Rgba8::new(252, 252, 254, 255)
    };
    fill_rounded_rect(surface, body, (radius - 2.0).max(0.0), body_bg);
    // Miniature titlebar + content bars inside thumbnail.
    blend_rect(surface, Rect::new(body.x, body.y, body.w, 12), item.accent);
    if body.h > 26 {
        blend_rect(surface, Rect::new(body.x + 8, body.y + 18, body.w - 28, 4), Rgba8::new(196, 204, 214, 255));
        blend_rect(surface, Rect::new(body.x + 8, body.y + 28, (body.w - 44).max(16), 4), Rgba8::new(212, 218, 226, 255));
    }
    if body.h > 42 {
        blend_rect(surface, Rect::new(body.x + 8, body.y + 38, (body.w - 36).max(16), 4), Rgba8::new(212, 218, 226, 255));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_EDITIONS: [WindowsEdition; 4] = [
        WindowsEdition::WinXp,
        WindowsEdition::Win7,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    fn count_changed_pixels(before: &Surface, after: &Surface) -> usize {
        before
            .pixels
            .chunks_exact(4)
            .zip(after.pixels.chunks_exact(4))
            .filter(|(a, b)| a != b)
            .count()
    }

    fn dummy_text_cb(
        surf: &mut Surface,
        x: i32,
        y: i32,
        px: f32,
        text: &str,
        col: Rgba8,
        max_x: i32,
    ) {
        let h = (px * 0.7).max(4.0) as i32;
        let w = (text.len() as i32 * 5).min((max_x - x).max(0));
        if w > 0 {
            blend_rect(surf, Rect::new(x, y, w, h), Rgba8::new(col.r, col.g, col.b, col.a / 2));
        }
    }

    #[test]
    fn snap_preview_renders_distinct_non_empty_pixels_across_editions() {
        let base = Surface::win7_harmony_wallpaper(640, 400);
        let target = Rect::new(0, 0, 320, 360);

        for ed in TEST_EDITIONS {
            let mut surf = base.clone();
            render_snap_preview_overlay(&mut surf, ed, target, 0.85);
            let changed = count_changed_pixels(&base, &surf);
            assert!(
                changed > 10_000,
                "edition {:?} snap preview must paint substantial region, got {changed}",
                ed
            );
        }

        // Alpha 0 and empty rects must be no-ops.
        let mut noop = base.clone();
        render_snap_preview_overlay(&mut noop, WindowsEdition::Win11, target, 0.0);
        render_snap_preview_overlay(&mut noop, WindowsEdition::Win11, Rect::new(0, 0, 0, 0), 1.0);
        render_snap_preview_overlay(&mut noop, WindowsEdition::Win11, target, f32::NAN);
        assert_eq!(count_changed_pixels(&base, &noop), 0);
    }

    #[test]
    fn snap_layouts_flyout_renders_light_and_dark_with_accent_hover() {
        let base = Surface::win7_harmony_wallpaper(640, 400);

        for light_mode in [true, false] {
            let mut plain = base.clone();
            let rect = render_snap_layouts_flyout(&mut plain, light_mode, 580, 40, None, None);
            assert!(rect.w > 250 && rect.h > 100);
            assert!(count_changed_pixels(&base, &plain) > 10_000);

            let mut hovered = base.clone();
            render_snap_layouts_flyout(
                &mut hovered,
                light_mode,
                580,
                40,
                Some(SnapLayoutKind::FourQuadrants),
                Some(2),
            );
            let hover_diff = count_changed_pixels(&plain, &hovered);
            assert!(
                hover_diff > 100,
                "hovered zone must highlight with accent blue (light={light_mode}, diff={hover_diff})"
            );

            // Verify #0067C0 accent pixels appear in hovered output.
            let has_accent = hovered.pixels.chunks_exact(4).any(|px| {
                px[0] == WIN11_ACCENT_BLUE.r
                    && px[1] == WIN11_ACCENT_BLUE.g
                    && px[2] == WIN11_ACCENT_BLUE.b
            });
            assert!(has_accent, "expected exact #0067C0 highlight pixels in Snap Layouts flyout");
        }
    }

    #[test]
    fn clock_calendar_flyout_renders_across_xp_7_10_11() {
        let base = Surface::win7_harmony_wallpaper(800, 600);
        for ed in TEST_EDITIONS {
            let mut surf = base.clone();
            let rect = render_clock_calendar_flyout(
                &mut surf,
                ed,
                800,
                552,
                2026,
                12,
                13,
                14,
                35,
                22,
                dummy_text_cb,
            );
            assert!(rect.w > 150 && rect.h > 150, "edition {:?} rect too small: {:?}", ed, rect);
            let changed = count_changed_pixels(&base, &surf);
            assert!(
                changed > 20_000,
                "edition {:?} clock/calendar flyout rendered too few pixels: {changed}",
                ed
            );
        }

        // Win 11 calendar must include #0067C0 Today circle pill and Focus button.
        let mut w11 = base.clone();
        render_clock_calendar_flyout(
            &mut w11,
            WindowsEdition::Win11,
            800,
            552,
            2026,
            12,
            13,
            14,
            35,
            22,
            dummy_text_cb,
        );
        let accent_count = w11
            .pixels
            .chunks_exact(4)
            .filter(|px| {
                px[0] == WIN11_ACCENT_BLUE.r
                    && px[1] == WIN11_ACCENT_BLUE.g
                    && px[2] == WIN11_ACCENT_BLUE.b
            })
            .count();
        assert!(accent_count > 500, "Win 11 calendar should render Today pill + Focus button in #0067C0");
    }

    #[test]
    fn volume_flyout_renders_across_xp_7_10_11_and_mute_changes_pixels() {
        let base = Surface::win7_harmony_wallpaper(800, 600);
        for ed in TEST_EDITIONS {
            let mut unmuted = base.clone();
            let rect = render_volume_flyout(
                &mut unmuted,
                ed,
                800,
                552,
                72,
                false,
                dummy_text_cb,
            );
            assert!(rect.w >= 64 && rect.h >= 80);
            let changed = count_changed_pixels(&base, &unmuted);
            assert!(
                changed > 8_000,
                "edition {:?} volume flyout rendered too few pixels: {changed}",
                ed
            );

            let mut muted = base.clone();
            render_volume_flyout(&mut muted, ed, 800, 552, 72, true, dummy_text_cb);
            assert!(
                count_changed_pixels(&unmuted, &muted) > 40,
                "edition {:?} muted state must visibly differ from unmuted",
                ed
            );
        }
    }

    #[test]
    fn alt_tab_overlay_renders_across_xp_7_10_11_and_handles_edge_cases() {
        let base = Surface::win7_harmony_wallpaper(960, 600);
        let items = vec![
            AltTabItem::new("File Explorer", Rgba8::new(0xE8, 0xB8, 0x38, 255)),
            AltTabItem::new("Notepad", Rgba8::new(0x00, 0x78, 0xD7, 255)),
            AltTabItem::new("Command Prompt", Rgba8::new(0x20, 0x20, 0x20, 255)),
            AltTabItem::new("Paint", Rgba8::new(0xC4, 0x2B, 0x1C, 255)),
        ];

        for ed in TEST_EDITIONS {
            let mut s0 = base.clone();
            let r0 = render_alt_tab_overlay(&mut s0, ed, 960, 600, &items, 0, dummy_text_cb);
            assert!(r0.w > 160 && r0.h > 80);
            assert!(count_changed_pixels(&base, &s0) > 10_000);

            let mut s1 = base.clone();
            render_alt_tab_overlay(&mut s1, ed, 960, 600, &items, 2, dummy_text_cb);
            assert!(
                count_changed_pixels(&s0, &s1) > 80,
                "edition {:?} changing selected_idx must visibly move selection highlight",
                ed
            );
        }

        // Empty items and out-of-range selected_idx must be safe.
        let mut empty = base.clone();
        let empty_rect = render_alt_tab_overlay(&mut empty, WindowsEdition::Win11, 960, 600, &[], 0, dummy_text_cb);
        assert!(empty_rect.is_empty());
        assert_eq!(count_changed_pixels(&base, &empty), 0);

        let mut oob = base.clone();
        render_alt_tab_overlay(&mut oob, WindowsEdition::Win11, 960, 600, &items, 999, dummy_text_cb);
        assert!(count_changed_pixels(&base, &oob) > 10_000);
    }

    #[test]
    fn all_renderers_are_bounds_safe_on_tiny_and_zero_surfaces() {
        let items = vec![AltTabItem::new("Test", WIN11_ACCENT_BLUE)];
        for (w, h) in [(0u32, 0u32), (16, 16), (64, 48)] {
            let mut surf = Surface::new(w, h, Rgba8::new(20, 40, 80, 255));
            for ed in TEST_EDITIONS {
                render_snap_preview_overlay(&mut surf, ed, Rect::new(-20, -10, 200, 200), 0.75);
                render_snap_layouts_flyout(&mut surf, true, 5, 5, Some(SnapLayoutKind::TwoEqual), Some(0));
                render_clock_calendar_flyout(&mut surf, ed, w as i32, h as i32, 2026, 0, 99, 99, 99, 99, dummy_text_cb);
                render_volume_flyout(&mut surf, ed, w as i32, h as i32, 250, true, dummy_text_cb);
                render_alt_tab_overlay(&mut surf, ed, w as i32, h as i32, &items, 5, dummy_text_cb);
            }
        }
    }
}
