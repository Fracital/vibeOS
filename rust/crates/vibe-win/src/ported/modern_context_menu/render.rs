#![forbid(unsafe_code)]

//! RGBA32 software renderer and WCAG contrast verifier for modern
//! (Win8.1/Win10/Win11) and legacy (Classic/XP/Win7) context menus.

use alloc::vec;
use alloc::vec::Vec;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_layers_rgba32, draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32,
    stroke_rounded_rect_sdf_rgba32, CornerRadii, ElevationPreset, Rect as SdfRect, Rgba as SdfRgba,
    ShadowLayer,
};

use super::{
    ContextMenuState, MenuEra, MenuIcon, MenuItem, MenuMetrics, MenuTheme, OpenMenuLevel, Rect,
    Rgba, TooltipState,
};

/// Half-width for 1.5px anti-aliased Fluent vector icon and indicator strokes.
const ICON_STROKE_HALF: f32 = 0.75;

#[inline]
const fn to_sdf_rect(r: Rect) -> SdfRect {
    SdfRect::new(r.x, r.y, r.w, r.h)
}

#[inline]
const fn to_sdf_rgba(c: Rgba) -> SdfRgba {
    SdfRgba::new(c.r, c.g, c.b, c.a)
}

/// WCAG 2.1 contrast verification summary for a [`MenuEra`] theme.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ContrastReport {
    pub era: MenuEra,
    pub text_on_surface: f64,
    pub hover_text_on_hover: f64,
    pub shortcut_on_surface: f64,
    pub passes_aa: bool,
}

/// Verifies WCAG 2.1 AA contrast (`>= 4.5:1`) for normal text, hovered text,
/// and shortcut hint text on the given [`MenuEra`].
pub fn verify_theme_wcag_contrast(era: MenuEra) -> ContrastReport {
    let theme = MenuTheme::for_era(era);
    // Composite translucent Win11 cards against a representative desktop backdrop.
    let backdrop = if era.is_dark() {
        Rgba::from_hex(0x202020)
    } else {
        Rgba::from_hex(0xE8EEF5)
    };
    let eff_surface = theme.surface.blend_over(backdrop);
    let eff_hover = theme.hover_fill.blend_over(eff_surface);

    let text_on_surface = theme.text.contrast_ratio(eff_surface);
    let hover_text_on_hover = theme.text_hover.contrast_ratio(eff_hover);
    let shortcut_on_surface = theme.shortcut_text.contrast_ratio(eff_surface);

    let passes_aa =
        text_on_surface >= 4.5 && hover_text_on_hover >= 4.5 && shortcut_on_surface >= 4.5;

    ContrastReport {
        era,
        text_on_surface,
        hover_text_on_hover,
        shortcut_on_surface,
        passes_aa,
    }
}

/// Renders all open context menu levels (and any active Win11 quick-action
/// tooltip) directly onto an existing RGBA32 pixel buffer (`width * height * 4`).
pub fn render_context_menu_rgba32(
    state: &ContextMenuState,
    pixels: &mut [u8],
    width: u32,
    height: u32,
) {
    if !state.open || width == 0 || height == 0 {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if pixels.len() < expected {
        return;
    }

    let mut canvas = Canvas {
        pixels,
        width: width as i32,
        height: height as i32,
    };

    let theme = state.theme();
    let metrics = state.metrics();

    for (level_idx, level) in state.levels.iter().enumerate() {
        let Some(items) = state.items_at_level(level_idx) else {
            continue;
        };
        render_level(
            &mut canvas,
            state,
            level_idx,
            level,
            items,
            &theme,
            &metrics,
        );
    }

    if let Some(tip) = state.active_tooltip() {
        render_tooltip(&mut canvas, &tip, &theme, &metrics);
    }
}

/// Allocates an RGBA32 buffer filled with `bg`, renders the menu into it, and returns it.
pub fn render_context_menu_to_vec(
    state: &ContextMenuState,
    width: u32,
    height: u32,
    bg: Rgba,
) -> Vec<u8> {
    let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
    for chunk in pixels.chunks_exact_mut(4) {
        chunk[0] = bg.r;
        chunk[1] = bg.g;
        chunk[2] = bg.b;
        chunk[3] = bg.a;
    }
    render_context_menu_rgba32(state, &mut pixels, width, height);
    pixels
}

struct Canvas<'a> {
    pixels: &'a mut [u8],
    width: i32,
    height: i32,
}

impl<'a> Canvas<'a> {
    #[inline]
    fn blend_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.width || y >= self.height || color.a == 0 {
            return;
        }
        let off = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if color.a == 255 {
            self.pixels[off] = color.r;
            self.pixels[off + 1] = color.g;
            self.pixels[off + 2] = color.b;
            self.pixels[off + 3] = 255;
            return;
        }
        let dst = Rgba::new(
            self.pixels[off],
            self.pixels[off + 1],
            self.pixels[off + 2],
            self.pixels[off + 3],
        );
        let out = color.blend_over(dst);
        self.pixels[off] = out.r;
        self.pixels[off + 1] = out.g;
        self.pixels[off + 2] = out.b;
        self.pixels[off + 3] = out.a;
    }

    fn fill_rect(&mut self, rect: Rect, color: Rgba) {
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.width);
        let y1 = rect.bottom().min(self.height);
        for py in y0..y1 {
            for px in x0..x1 {
                self.blend_pixel(px, py, color);
            }
        }
    }

    fn stroke_rect(&mut self, rect: Rect, color: Rgba) {
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 || self.width <= 0 || self.height <= 0 {
            return;
        }
        stroke_rounded_rect_sdf_rgba32(
            self.pixels,
            self.width as u32,
            self.height as u32,
            to_sdf_rect(rect),
            CornerRadii::ZERO,
            1.0,
            to_sdf_rgba(color),
        );
    }

    /// Subpixel anti-aliased rounded rectangle fill via the shared DWM SDF primitive.
    fn fill_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 || self.width <= 0 || self.height <= 0 {
            return;
        }
        let radii = if radius > 0 {
            CornerRadii::uniform(radius as f32)
        } else {
            CornerRadii::ZERO
        };
        fill_rounded_rect_sdf_rgba32(
            self.pixels,
            self.width as u32,
            self.height as u32,
            to_sdf_rect(rect),
            radii,
            to_sdf_rgba(color),
        );
    }

    /// Vertical gradient rounded rectangle fill (used by Win 7 Aero glossy hover pills).
    fn fill_vertical_gradient_rounded_rect(
        &mut self,
        rect: Rect,
        radius: i32,
        top: Rgba,
        bottom: Rgba,
    ) {
        if rect.w <= 0 || rect.h <= 0 || self.width <= 0 || self.height <= 0 {
            return;
        }
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.width);
        let y1 = rect.bottom().min(self.height);
        let h_denom = (rect.h - 1).max(1) as f32;
        let r = radius.max(0) as f32;

        for py in y0..y1 {
            let t = ((py - rect.y) as f32 / h_denom).clamp(0.0, 1.0);
            let cr = (top.r as f32 + (bottom.r as f32 - top.r as f32) * t + 0.5) as u8;
            let cg = (top.g as f32 + (bottom.g as f32 - top.g as f32) * t + 0.5) as u8;
            let cb = (top.b as f32 + (bottom.b as f32 - top.b as f32) * t + 0.5) as u8;
            let ca = (top.a as f32 + (bottom.a as f32 - top.a as f32) * t + 0.5) as u8;
            let ly = (py - rect.y) as f32 + 0.5;
            for px in x0..x1 {
                let lx = (px - rect.x) as f32 + 0.5;
                let dist = sd_rounded_box(lx, ly, 0.0, 0.0, rect.w as f32, rect.h as f32, r);
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = ((ca as f32) * cov + 0.5) as u8;
                    if a > 0 {
                        self.blend_pixel(px, py, Rgba::new(cr, cg, cb, a));
                    }
                }
            }
        }
    }

    /// Single-pass anti-aliased 1px rounded rectangle border stroke via the shared DWM SDF primitive.
    fn stroke_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 || self.width <= 0 || self.height <= 0 {
            return;
        }
        let radii = if radius > 0 {
            CornerRadii::uniform(radius as f32)
        } else {
            CornerRadii::ZERO
        };
        stroke_rounded_rect_sdf_rgba32(
            self.pixels,
            self.width as u32,
            self.height as u32,
            to_sdf_rect(rect),
            radii,
            1.0,
            to_sdf_rgba(color),
        );
    }

    /// Smooth analytic Gaussian elevation shadow around a menu panel.
    fn draw_drop_shadow(
        &mut self,
        rect: Rect,
        radius: i32,
        era: MenuEra,
        blur: i32,
        offset_y: i32,
        color: Rgba,
    ) {
        if blur <= 0
            || color.a == 0
            || rect.w <= 0
            || rect.h <= 0
            || self.width <= 0
            || self.height <= 0
        {
            return;
        }
        let radii = if radius > 0 {
            CornerRadii::uniform(radius as f32)
        } else {
            CornerRadii::ZERO
        };
        match era {
            MenuEra::Win11Light | MenuEra::Win11Dark => {
                draw_elevation_shadow_rgba32(
                    self.pixels,
                    self.width as u32,
                    self.height as u32,
                    to_sdf_rect(rect),
                    radii,
                    ElevationPreset::Win11MenuFlyout,
                );
            }
            MenuEra::Win10Light | MenuEra::Win10Dark => {
                draw_elevation_shadow_rgba32(
                    self.pixels,
                    self.width as u32,
                    self.height as u32,
                    to_sdf_rect(rect),
                    radii,
                    ElevationPreset::Win10FluentMenu,
                );
            }
            _ => {
                let layer =
                    ShadowLayer::new(0.0, offset_y as f32, blur as f32, to_sdf_rgba(color));
                draw_elevation_layers_rgba32(
                    self.pixels,
                    self.width as u32,
                    self.height as u32,
                    to_sdf_rect(rect),
                    radii,
                    &[layer],
                );
            }
        }
    }

    /// Smooth analytic Gaussian elevation shadow for floating tooltips.
    fn draw_tooltip_shadow(&mut self, rect: Rect, radius: i32, blur: f32, offset_y: f32, color: Rgba) {
        if blur <= 0.0
            || color.a == 0
            || rect.w <= 0
            || rect.h <= 0
            || self.width <= 0
            || self.height <= 0
        {
            return;
        }
        let radii = if radius > 0 {
            CornerRadii::uniform(radius as f32)
        } else {
            CornerRadii::ZERO
        };
        let layer = ShadowLayer::new(0.0, offset_y, blur, to_sdf_rgba(color));
        draw_elevation_layers_rgba32(
            self.pixels,
            self.width as u32,
            self.height as u32,
            to_sdf_rect(rect),
            radii,
            &[layer],
        );
    }

    /// Single-pass anti-aliased SDF rasterizer over `[origin_x, origin_x + w) x [origin_y, origin_y + h)`.
    ///
    /// Evaluating the combined icon or glyph SDF in one pass guarantees smooth edges
    /// and zero double-blended pixels at stroke joints and intersections.
    fn fill_sdf_aa(
        &mut self,
        origin_x: i32,
        origin_y: i32,
        w: i32,
        h: i32,
        color: Rgba,
        sdf: impl Fn(f32, f32) -> f32,
    ) {
        if color.a == 0 || w <= 0 || h <= 0 {
            return;
        }
        let x0 = origin_x.max(0);
        let y0 = origin_y.max(0);
        let x1 = (origin_x + w).min(self.width);
        let y1 = (origin_y + h).min(self.height);
        for py in y0..y1 {
            let ly = (py - origin_y) as f32 + 0.5;
            for px in x0..x1 {
                let lx = (px - origin_x) as f32 + 0.5;
                let dist = sdf(lx, ly);
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let a = ((color.a as f32) * cov + 0.5) as u8;
                    if a > 0 {
                        self.blend_pixel(px, py, color.with_alpha(a));
                    }
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_text(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: Rgba,
        _advance: i32,
        bold: bool,
        max_x: i32,
    ) {
        let style = crate::ported::text_render::TextStyle::new(11.0, bold, false, false);
        crate::ported::text_render::draw_text_rgba32(
            self.pixels,
            self.width.max(0) as usize,
            x,
            y + 1,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            max_x.min(self.width),
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_text_with_mnemonic(
        &mut self,
        x: i32,
        y: i32,
        label: &str,
        color: Rgba,
        advance: i32,
        bold: bool,
        max_x: i32,
    ) {
        let clip_x = max_x.min(self.width);
        let parsed = super::parse_mnemonic(label);
        self.draw_text(x, y, &parsed.display_text, color, advance, bold, clip_x);

        if let Some(ch_idx) = parsed.mnemonic_char_index {
            let (prefix_w, glyph_w) =
                measure_mnemonic_underline_span(&parsed.display_text, ch_idx, advance, bold);
            let ul_x = x + prefix_w;
            let ul_w = glyph_w.max(3).min((clip_x - ul_x).max(0));
            if ul_w > 0 {
                self.fill_rect(Rect::new(ul_x, y + 10, ul_w, 1), color);
            }
        }
    }
}

fn measure_text_px_for_style(text: &str, advance: i32, bold: bool) -> i32 {
    if crate::ported::text_render::has_host_text_renderer() {
        crate::ported::text_render::measure_text_px(
            text,
            crate::ported::text_render::TextStyle::new(11.0, bold, false, false),
        )
    } else {
        (text.chars().count() as i32) * advance
    }
}

fn measure_mnemonic_underline_span(
    display_text: &str,
    ch_idx: usize,
    advance: i32,
    bold: bool,
) -> (i32, i32) {
    let mut byte_start = display_text.len();
    let mut byte_end = display_text.len();
    for (i, (b, ch)) in display_text.char_indices().enumerate() {
        if i == ch_idx {
            byte_start = b;
            byte_end = b + ch.len_utf8();
            break;
        }
    }
    let prefix = &display_text[..byte_start];
    let ch_slice = &display_text[byte_start..byte_end];
    if crate::ported::text_render::has_host_text_renderer() {
        let style = crate::ported::text_render::TextStyle::new(11.0, bold, false, false);
        let prefix_w = crate::ported::text_render::measure_text_px(prefix, style);
        let total_w = crate::ported::text_render::measure_text_px(&display_text[..byte_end], style);
        let glyph_w = (total_w - prefix_w)
            .max(crate::ported::text_render::measure_text_px(ch_slice, style))
            .max(advance.min(5));
        (prefix_w, glyph_w)
    } else {
        ((ch_idx as i32) * advance, (advance - 1).max(4))
    }
}

/// Unsigned distance from point `(px, py)` to line segment `(ax, ay)-(bx, by)`.
#[inline]
fn sd_segment(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let pax = px - ax;
    let pay = py - ay;
    let bax = bx - ax;
    let bay = by - ay;
    let denom = bax * bax + bay * bay;
    let h = if denom > 0.0 {
        ((pax * bax + pay * bay) / denom).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let dx = pax - bax * h;
    let dy = pay - bay * h;
    (dx * dx + dy * dy).sqrt()
}

/// Signed distance to a round-capped stroke segment of width `2.0 * half_w`.
#[inline]
fn sd_stroke_segment(
    px: f32,
    py: f32,
    ax: f32,
    ay: f32,
    bx: f32,
    by: f32,
    half_w: f32,
) -> f32 {
    sd_segment(px, py, ax, ay, bx, by) - half_w
}

/// Signed distance to a filled circle centered at `(cx, cy)` with radius `r`.
#[inline]
fn sd_circle(px: f32, py: f32, cx: f32, cy: f32, r: f32) -> f32 {
    let dx = px - cx;
    let dy = py - cy;
    (dx * dx + dy * dy).sqrt() - r
}

/// Signed distance to a stroked circular ring centered at `(cx, cy)` with radius `r`.
#[inline]
fn sd_ring(px: f32, py: f32, cx: f32, cy: f32, r: f32, half_w: f32) -> f32 {
    sd_circle(px, py, cx, cy, r).abs() - half_w
}

/// Signed distance to an axis-aligned rounded box `[x0, x1] x [y0, y1]` with radius `r`.
#[inline]
fn sd_rounded_box(px: f32, py: f32, x0: f32, y0: f32, x1: f32, y1: f32, r: f32) -> f32 {
    let hw = (x1 - x0) * 0.5;
    let hh = (y1 - y0) * 0.5;
    let cx = x0 + hw;
    let cy = y0 + hh;
    let cr = r.clamp(0.0, hw.min(hh));
    let qx = (px - cx).abs() - (hw - cr);
    let qy = (py - cy).abs() - (hh - cr);
    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - cr
}

/// Signed distance to a stroked rounded box outline of width `2.0 * half_w`.
#[inline]
fn sd_stroke_rounded_box(
    px: f32,
    py: f32,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    r: f32,
    half_w: f32,
) -> f32 {
    sd_rounded_box(px, py, x0, y0, x1, y1, r).abs() - half_w
}

fn render_level(
    canvas: &mut Canvas<'_>,
    state: &ContextMenuState,
    level_idx: usize,
    level: &OpenMenuLevel,
    items: &[MenuItem],
    theme: &MenuTheme,
    metrics: &MenuMetrics,
) {
    let rect = level.rect;

    // 1. Smooth SDF Gaussian elevation drop shadow.
    canvas.draw_drop_shadow(
        rect,
        metrics.corner_radius,
        theme.era,
        metrics.shadow_radius,
        metrics.shadow_offset_y,
        theme.shadow_color,
    );

    // 2. Card surface + outer border / bevel.
    canvas.fill_rounded_rect(rect, metrics.corner_radius, theme.surface);
    match theme.era {
        MenuEra::Classic => {
            // 2px 3D raised bevel (EDGE_RAISED).
            canvas.fill_rect(Rect::new(rect.x, rect.y, rect.w - 1, 1), theme.bevel_light);
            canvas.fill_rect(Rect::new(rect.x, rect.y, 1, rect.h - 1), theme.bevel_light);
            canvas.fill_rect(
                Rect::new(rect.x, rect.bottom() - 1, rect.w, 1),
                theme.bevel_dark_shadow,
            );
            canvas.fill_rect(
                Rect::new(rect.right() - 1, rect.y, 1, rect.h),
                theme.bevel_dark_shadow,
            );
            canvas.fill_rect(
                Rect::new(rect.x + 1, rect.y + 1, rect.w - 3, 1),
                theme.bevel_mid_light,
            );
            canvas.fill_rect(
                Rect::new(rect.x + 1, rect.y + 1, 1, rect.h - 3),
                theme.bevel_mid_light,
            );
            canvas.fill_rect(
                Rect::new(rect.x + 1, rect.bottom() - 2, rect.w - 2, 1),
                theme.bevel_shadow,
            );
            canvas.fill_rect(
                Rect::new(rect.right() - 2, rect.y + 1, 1, rect.h - 2),
                theme.bevel_shadow,
            );
        }
        MenuEra::Win7 => {
            canvas.stroke_rect(rect, theme.border);
            canvas.stroke_rect(
                Rect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2),
                theme.inner_border,
            );
        }
        MenuEra::Win81Metro => {
            canvas.stroke_rect(rect, theme.border);
        }
        _ => {
            canvas.stroke_rounded_rect(rect, metrics.corner_radius, theme.border);
        }
    }

    // 3. Win7 vertical icon gutter separator.
    if let Some(gx) = metrics.gutter_separator_x {
        let top = rect.y + 3;
        let h = (rect.h - 6).max(0);
        canvas.fill_rect(Rect::new(rect.x + gx, top, 1, h), theme.gutter_separator_left);
        canvas.fill_rect(
            Rect::new(rect.x + gx + 1, top, 1, h),
            theme.gutter_separator_right,
        );
    }

    // 4. Windows 11 top 44px quick-action icon bar (root level only).
    if level_idx == 0 && theme.era.is_win11() && !level.layout.quick_actions.is_empty() {
        for qa_layout in &level.layout.quick_actions {
            let Some(btn) = state.model.quick_actions.get(qa_layout.index) else {
                continue;
            };
            let btn_rect = Rect::new(
                rect.x + qa_layout.rect.x,
                rect.y + qa_layout.rect.y,
                qa_layout.rect.w,
                qa_layout.rect.h,
            );
            let is_hovered = level.hovered_quick_action == Some(qa_layout.index) && btn.enabled;
            if is_hovered {
                canvas.fill_rounded_rect(btn_rect, metrics.quick_btn_radius, theme.hover_fill);
                if level.keyboard_focus {
                    canvas.stroke_rounded_rect(
                        btn_rect,
                        metrics.quick_btn_radius,
                        theme.focus_ring,
                    );
                }
            }
            let icon_color = if !btn.enabled {
                theme.icon_disabled_tint
            } else if is_hovered {
                theme.icon_hover_tint
            } else {
                theme.icon_tint
            };
            draw_icon(
                canvas,
                rect.x + qa_layout.icon_rect.x,
                rect.y + qa_layout.icon_rect.y,
                btn.icon,
                icon_color,
            );
        }

        if let Some(sep) = level.layout.quick_bar_separator_rect {
            draw_separator(
                canvas,
                Rect::new(rect.x + sep.x, rect.y + sep.y, sep.w, sep.h),
                theme,
                metrics,
            );
        }
    }

    // 5. Vertical menu rows.
    for row in &level.layout.rows {
        let Some(item) = items.get(row.item_index) else {
            continue;
        };
        if row.is_separator {
            draw_separator(
                canvas,
                Rect::new(rect.x + row.rect.x, rect.y + row.rect.y, row.rect.w, row.rect.h),
                theme,
                metrics,
            );
            continue;
        }

        let is_active = item.enabled
            && (level.hovered_item == Some(row.item_index)
                || level.opened_submenu_item == Some(row.item_index));
        let pill = Rect::new(
            rect.x + row.pill_rect.x,
            rect.y + row.pill_rect.y,
            row.pill_rect.w,
            row.pill_rect.h,
        );

        if is_active {
            if theme.era == MenuEra::Win7 {
                // Glossy Aero blue hover pill (#EDF5FC -> #D8ECFA) with crisp #A8D8EB border.
                canvas.fill_vertical_gradient_rounded_rect(
                    pill,
                    metrics.row_pill_radius,
                    Rgba::from_hex(0xEDF5FC),
                    Rgba::from_hex(0xD8ECFA),
                );
            } else {
                canvas.fill_rounded_rect(pill, metrics.row_pill_radius, theme.hover_fill);
            }
            if theme.hover_border.a > 0 {
                canvas.stroke_rounded_rect(pill, metrics.row_pill_radius, theme.hover_border);
            }
            if level.keyboard_focus
                && (theme.era.is_win81() || theme.era.is_win10() || theme.era.is_win11())
            {
                canvas.stroke_rounded_rect(pill, metrics.row_pill_radius, theme.focus_ring);
            }
        }

        let fg_text = if !item.enabled {
            theme.text_disabled
        } else if is_active {
            theme.text_hover
        } else {
            theme.text
        };

        let fg_icon = if !item.enabled {
            theme.icon_disabled_tint
        } else if is_active {
            theme.icon_hover_tint
        } else {
            theme.icon_tint
        };

        // Draw checkmark / radio bullet or item icon in the left 16x16 gutter.
        let icon = if item.radio {
            MenuIcon::RadioBullet
        } else if item.checked {
            MenuIcon::Checkmark
        } else {
            item.icon
        };
        if icon != MenuIcon::None {
            draw_icon(
                canvas,
                rect.x + row.icon_rect.x,
                rect.y + row.icon_rect.y,
                icon,
                fg_icon,
            );
        }

        // Compute guaranteed non-overlapping horizontal clip bound for the label.
        let shortcut_info = if item.is_submenu() {
            None
        } else {
            item.shortcut.as_deref().map(|s| {
                let sw = measure_text_px_for_style(s, metrics.glyph_advance, false);
                let sx = rect.x + row.shortcut_right_x - sw;
                (s, sx)
            })
        };
        let label_max_x = if item.is_submenu() {
            (rect.x + row.chevron_rect.x - 4).max(rect.x + row.label_x)
        } else if let Some((_, sx)) = shortcut_info {
            (sx - metrics.shortcut_gap).max(rect.x + row.label_x)
        } else {
            (rect.x + row.pill_rect.right() - metrics.right_text_padding).max(rect.x + row.label_x)
        };

        // Draw item label (vertically centered 9px glyph height) with `&` mnemonic underline.
        let text_y = rect.y + row.rect.y + (row.rect.h - 9) / 2;
        if !item.enabled && theme.text_disabled_highlight.a > 0 {
            canvas.draw_text_with_mnemonic(
                rect.x + row.label_x + 1,
                text_y + 1,
                &item.label,
                theme.text_disabled_highlight,
                metrics.glyph_advance,
                item.default_bold,
                label_max_x + 1,
            );
        }
        canvas.draw_text_with_mnemonic(
            rect.x + row.label_x,
            text_y,
            &item.label,
            fg_text,
            metrics.glyph_advance,
            item.default_bold,
            label_max_x,
        );

        // Right-aligned shortcut hint or submenu chevron.
        if item.is_submenu() {
            draw_chevron(
                canvas,
                rect.x + row.chevron_rect.x + row.chevron_rect.w / 2,
                rect.y + row.rect.y + row.rect.h / 2,
                fg_icon,
                theme.era.has_modern_chevron(),
            );
        } else if let Some((shortcut, sx)) = shortcut_info {
            let fg_shortcut = if !item.enabled {
                theme.text_disabled
            } else if is_active {
                theme.shortcut_text_hover
            } else {
                theme.shortcut_text
            };
            let shortcut_max_x = (rect.x + row.pill_rect.right() - 2).max(sx);
            if !item.enabled && theme.text_disabled_highlight.a > 0 {
                canvas.draw_text(
                    sx + 1,
                    text_y + 1,
                    shortcut,
                    theme.text_disabled_highlight,
                    metrics.glyph_advance,
                    false,
                    shortcut_max_x + 1,
                );
            }
            canvas.draw_text(
                sx,
                text_y,
                shortcut,
                fg_shortcut,
                metrics.glyph_advance,
                false,
                shortcut_max_x,
            );
        }
    }
}

fn draw_separator(canvas: &mut Canvas<'_>, rect: Rect, theme: &MenuTheme, metrics: &MenuMetrics) {
    let mid_y = rect.y + rect.h / 2;
    let left_x = match metrics.gutter_separator_x {
        Some(gx) => rect.x + gx + 4,
        None => rect.x + metrics.padding_x + 2,
    };
    let right_x = rect.right() - metrics.padding_x - 2;
    let w = (right_x - left_x).max(0);
    canvas.fill_rect(Rect::new(left_x, mid_y, w, 1), theme.separator_primary);
    if theme.separator_secondary.a > 0 {
        canvas.fill_rect(Rect::new(left_x, mid_y + 1, w, 1), theme.separator_secondary);
    }
}

fn draw_chevron(canvas: &mut Canvas<'_>, cx: i32, cy: i32, color: Rgba, modern_thin: bool) {
    if modern_thin {
        // Crisp 1.5px anti-aliased Win10/Win11 `>` submenu chevron.
        canvas.fill_sdf_aa(cx - 5, cy - 5, 10, 10, color, |lx, ly| {
            let d1 = sd_stroke_segment(lx, ly, 3.25, 1.5, 6.75, 5.0, ICON_STROKE_HALF);
            let d2 = sd_stroke_segment(lx, ly, 6.75, 5.0, 3.25, 8.5, ICON_STROKE_HALF);
            d1.min(d2)
        });
    } else {
        // Classic/XP/Win7 filled right-pointing triangle.
        for col in 0..4 {
            let half = 3 - col;
            for dy in -half..=half {
                canvas.blend_pixel(cx - 2 + col, cy + dy, color);
            }
        }
    }
}

fn render_tooltip(
    canvas: &mut Canvas<'_>,
    tip: &TooltipState,
    theme: &MenuTheme,
    metrics: &MenuMetrics,
) {
    let text_w = measure_text_px_for_style(&tip.text, metrics.glyph_advance, false);
    let w = text_w + 14;
    let h = 24;
    let mut x = tip.anchor.x + (tip.anchor.w - w) / 2;
    let mut y = tip.anchor.y - h - 6;
    if y < 2 {
        y = tip.anchor.bottom() + 6;
    }
    if x < 2 {
        x = 2;
    }
    if x + w > canvas.width - 2 {
        x = (canvas.width - w - 2).max(2);
    }
    let rect = Rect::new(x, y, w, h);
    canvas.draw_tooltip_shadow(rect, 4, 6.0, 2.0, theme.shadow_color);
    canvas.fill_rounded_rect(rect, 4, theme.tooltip_bg);
    canvas.stroke_rounded_rect(rect, 4, theme.tooltip_border);
    canvas.draw_text(
        rect.x + 7,
        rect.y + (h - 9) / 2,
        &tip.text,
        theme.tooltip_text,
        metrics.glyph_advance,
        false,
        rect.right() - 4,
    );
}

/// Draws a crisp 16x16 anti-aliased 1.5px vector icon at `(x, y)`.
fn draw_icon(canvas: &mut Canvas<'_>, x: i32, y: i32, icon: MenuIcon, color: Rgba) {
    let hw = ICON_STROKE_HALF;

    match icon {
        MenuIcon::None => {}
        MenuIcon::Cut => {
            // Fluent scissors: two circular bottom rings + crossed diagonal blades.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let r1 = sd_ring(lx, ly, 4.25, 11.75, 2.25, hw);
                let r2 = sd_ring(lx, ly, 11.75, 11.75, 2.25, hw);
                let b1 = sd_stroke_segment(lx, ly, 5.75, 10.0, 12.25, 2.5, hw);
                let b2 = sd_stroke_segment(lx, ly, 10.25, 10.0, 3.75, 2.5, hw);
                r1.min(r2).min(b1).min(b2)
            });
        }
        MenuIcon::Copy | MenuIcon::CopyPath => {
            // Two overlapping rounded document sheets with clean front occlusion.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let front_box = sd_rounded_box(lx, ly, 5.25, 2.25, 13.25, 11.75, 1.5);
                let front_stroke = front_box.abs() - hw;
                let back_stroke = sd_stroke_rounded_box(lx, ly, 2.75, 4.75, 10.75, 13.75, 1.5, hw);
                let back_clipped = back_stroke.max(-front_box);
                front_stroke.min(back_clipped)
            });
        }
        MenuIcon::Paste => {
            // Rounded clipboard with top clasp and two document lines.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let board = sd_stroke_rounded_box(lx, ly, 3.0, 3.5, 13.0, 13.75, 1.5, hw);
                let clasp = sd_stroke_rounded_box(lx, ly, 5.75, 2.0, 10.25, 4.25, 0.75, hw);
                let l1 = sd_stroke_segment(lx, ly, 5.25, 7.75, 10.75, 7.75, hw);
                let l2 = sd_stroke_segment(lx, ly, 5.25, 10.5, 9.5, 10.5, hw);
                board.min(clasp).min(l1).min(l2)
            });
        }
        MenuIcon::Rename => {
            // Fluent rename: rounded text box broken cleanly by a vertical I-beam cursor.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let box_s = sd_stroke_rounded_box(lx, ly, 2.25, 4.75, 13.75, 11.25, 1.5, hw);
                let box_gapped = box_s.max(1.65 - (lx - 10.5).abs());
                let stem = sd_stroke_segment(lx, ly, 10.5, 2.25, 10.5, 13.75, hw);
                let top_s = sd_stroke_segment(lx, ly, 8.75, 2.25, 12.25, 2.25, hw);
                let bot_s = sd_stroke_segment(lx, ly, 8.75, 13.75, 12.25, 13.75, hw);
                let text_bar = sd_stroke_segment(lx, ly, 4.5, 8.0, 7.25, 8.0, hw);
                box_gapped.min(stem).min(top_s).min(bot_s).min(text_bar)
            });
        }
        MenuIcon::Share => {
            // Fluent share: open-corner rounded box + upward-right arrow.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let tray = sd_stroke_rounded_box(lx, ly, 2.25, 5.25, 12.25, 13.75, 1.75, hw);
                let cutout = sd_rounded_box(lx, ly, 7.25, 2.0, 15.0, 8.75, 0.0);
                let tray_open = tray.max(-cutout);
                let shaft = sd_stroke_segment(lx, ly, 7.25, 8.75, 13.25, 2.75, hw);
                let head_h = sd_stroke_segment(lx, ly, 9.25, 2.75, 13.25, 2.75, hw);
                let head_v = sd_stroke_segment(lx, ly, 13.25, 2.75, 13.25, 6.75, hw);
                tray_open.min(shaft).min(head_h).min(head_v)
            });
        }
        MenuIcon::Delete => {
            // Fluent trash can: top handle, lid bar, rounded bin body, and two vertical ribs.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let handle = sd_stroke_segment(lx, ly, 6.0, 2.25, 10.0, 2.25, hw);
                let lid = sd_stroke_segment(lx, ly, 2.75, 4.25, 13.25, 4.25, hw);
                let body = sd_stroke_rounded_box(lx, ly, 4.0, 4.25, 12.0, 13.75, 1.5, hw);
                let rib_l = sd_stroke_segment(lx, ly, 6.5, 6.75, 6.5, 11.25, hw);
                let rib_r = sd_stroke_segment(lx, ly, 9.5, 6.75, 9.5, 11.25, hw);
                handle.min(lid).min(body).min(rib_l).min(rib_r)
            });
        }
        MenuIcon::Open => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let frame = sd_stroke_rounded_box(lx, ly, 2.25, 3.0, 13.75, 13.0, 1.5, hw);
                let bar = sd_stroke_segment(lx, ly, 2.25, 5.75, 13.75, 5.75, hw);
                let content = sd_stroke_segment(lx, ly, 5.25, 9.25, 10.75, 9.25, hw);
                frame.min(bar).min(content)
            });
        }
        MenuIcon::Folder | MenuIcon::NewFolder => {
            let is_new = icon == MenuIcon::NewFolder;
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let tab = sd_stroke_segment(lx, ly, 2.25, 3.25, 6.5, 3.25, hw);
                let slope = sd_stroke_segment(lx, ly, 6.5, 3.25, 8.0, 4.75, hw);
                let body = sd_stroke_rounded_box(lx, ly, 2.25, 4.75, 13.75, 13.0, 1.25, hw);
                let mut d = tab.min(slope).min(body);
                if is_new {
                    let plus_h = sd_stroke_segment(lx, ly, 6.0, 8.75, 10.0, 8.75, hw);
                    let plus_v = sd_stroke_segment(lx, ly, 8.0, 6.75, 8.0, 10.75, hw);
                    d = d.min(plus_h).min(plus_v);
                }
                d
            });
        }
        MenuIcon::Properties | MenuIcon::Settings => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let frame = sd_stroke_rounded_box(lx, ly, 3.0, 2.25, 13.0, 13.75, 1.5, hw);
                let l1 = sd_stroke_segment(lx, ly, 5.25, 5.5, 10.75, 5.5, hw);
                let l2 = sd_stroke_segment(lx, ly, 5.25, 8.25, 10.75, 8.25, hw);
                let l3 = sd_stroke_segment(lx, ly, 5.25, 11.0, 9.0, 11.0, hw);
                frame.min(l1).min(l2).min(l3)
            });
        }
        MenuIcon::Refresh => {
            // Smooth circular refresh arrow with open top-right gap + arrowhead.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let ring = sd_ring(lx, ly, 8.0, 8.0, 4.75, hw);
                let gap = sd_rounded_box(lx, ly, 9.5, 1.0, 15.0, 6.5, 0.0);
                let arc = ring.max(-gap);
                let ah1 = sd_stroke_segment(lx, ly, 9.75, 5.5, 12.75, 5.5, hw);
                let ah2 = sd_stroke_segment(lx, ly, 12.75, 2.5, 12.75, 5.5, hw);
                arc.min(ah1).min(ah2)
            });
        }
        MenuIcon::Sort => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let up_stem = sd_stroke_segment(lx, ly, 5.25, 3.0, 5.25, 13.0, hw);
                let up_l = sd_stroke_segment(lx, ly, 3.25, 5.0, 5.25, 3.0, hw);
                let up_r = sd_stroke_segment(lx, ly, 7.25, 5.0, 5.25, 3.0, hw);
                let dn_stem = sd_stroke_segment(lx, ly, 10.75, 3.0, 10.75, 13.0, hw);
                let dn_l = sd_stroke_segment(lx, ly, 8.75, 11.0, 10.75, 13.0, hw);
                let dn_r = sd_stroke_segment(lx, ly, 12.75, 11.0, 10.75, 13.0, hw);
                up_stem
                    .min(up_l)
                    .min(up_r)
                    .min(dn_stem)
                    .min(dn_l)
                    .min(dn_r)
            });
        }
        MenuIcon::View => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let tl = sd_stroke_rounded_box(lx, ly, 2.5, 2.75, 6.75, 6.75, 1.0, hw);
                let tr = sd_stroke_rounded_box(lx, ly, 9.25, 2.75, 13.5, 6.75, 1.0, hw);
                let bl = sd_stroke_rounded_box(lx, ly, 2.5, 9.25, 6.75, 13.25, 1.0, hw);
                let br = sd_stroke_rounded_box(lx, ly, 9.25, 9.25, 13.5, 13.25, 1.0, hw);
                tl.min(tr).min(bl).min(br)
            });
        }
        MenuIcon::Terminal => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let frame = sd_stroke_rounded_box(lx, ly, 2.25, 3.0, 13.75, 13.0, 1.5, hw);
                let p1 = sd_stroke_segment(lx, ly, 4.75, 6.25, 7.0, 8.25, hw);
                let p2 = sd_stroke_segment(lx, ly, 7.0, 8.25, 4.75, 10.25, hw);
                let cur = sd_stroke_segment(lx, ly, 8.5, 10.25, 11.5, 10.25, hw);
                frame.min(p1).min(p2).min(cur)
            });
        }
        MenuIcon::Edit => {
            // Smooth diagonal pencil stroke + tip.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let body = sd_stroke_segment(lx, ly, 4.5, 11.5, 12.25, 3.75, hw * 1.25);
                let tip = sd_stroke_segment(lx, ly, 3.0, 13.0, 4.5, 11.5, hw);
                body.min(tip)
            });
        }
        MenuIcon::Checkmark => {
            // Crisp 1.5px anti-aliased checkmark vector stroke.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let d1 = sd_stroke_segment(lx, ly, 3.0, 8.25, 6.25, 11.5, hw);
                let d2 = sd_stroke_segment(lx, ly, 6.25, 11.5, 13.0, 4.5, hw);
                d1.min(d2)
            });
        }
        MenuIcon::RadioBullet => {
            // Smooth anti-aliased filled circular radio dot.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| sd_circle(lx, ly, 8.0, 8.0, 2.75));
        }
        MenuIcon::ShowMore => {
            // Classic menu card + smooth pop-out arrow.
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let card = sd_stroke_rounded_box(lx, ly, 2.25, 4.5, 10.5, 13.25, 1.25, hw);
                let l1 = sd_stroke_segment(lx, ly, 4.25, 7.5, 8.25, 7.5, hw);
                let l2 = sd_stroke_segment(lx, ly, 4.25, 10.25, 8.25, 10.25, hw);
                let shaft = sd_stroke_segment(lx, ly, 9.25, 6.75, 13.5, 2.5, hw);
                let ah_h = sd_stroke_segment(lx, ly, 9.75, 2.5, 13.5, 2.5, hw);
                let ah_v = sd_stroke_segment(lx, ly, 13.5, 2.5, 13.5, 6.25, hw);
                card.min(l1).min(l2).min(shaft).min(ah_h).min(ah_v)
            });
        }
        MenuIcon::Pin => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let top = sd_stroke_segment(lx, ly, 5.25, 3.0, 10.75, 3.0, hw);
                let left = sd_stroke_segment(lx, ly, 6.25, 3.0, 5.75, 8.25, hw);
                let right = sd_stroke_segment(lx, ly, 9.75, 3.0, 10.25, 8.25, hw);
                let base = sd_stroke_segment(lx, ly, 4.0, 8.25, 12.0, 8.25, hw);
                let needle = sd_stroke_segment(lx, ly, 8.0, 8.25, 8.0, 13.5, hw);
                top.min(left).min(right).min(base).min(needle)
            });
        }
        MenuIcon::Compress => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let frame = sd_stroke_rounded_box(lx, ly, 3.0, 2.25, 13.0, 13.75, 1.5, hw);
                let z1 = sd_stroke_segment(lx, ly, 7.25, 4.25, 8.75, 5.25, hw);
                let z2 = sd_stroke_segment(lx, ly, 8.75, 6.75, 7.25, 7.75, hw);
                let z3 = sd_stroke_segment(lx, ly, 7.25, 9.25, 8.75, 10.25, hw);
                frame.min(z1).min(z2).min(z3)
            });
        }
        MenuIcon::Personalize => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let frame = sd_stroke_rounded_box(lx, ly, 2.25, 3.0, 13.75, 13.0, 1.5, hw);
                let brush = sd_stroke_segment(lx, ly, 4.75, 10.5, 9.25, 6.0, hw);
                let swatch = sd_stroke_segment(lx, ly, 9.25, 6.0, 11.75, 6.0, hw);
                frame.min(brush).min(swatch)
            });
        }
        MenuIcon::Display => {
            canvas.fill_sdf_aa(x, y, 16, 16, color, |lx, ly| {
                let screen = sd_stroke_rounded_box(lx, ly, 2.25, 2.75, 13.75, 10.5, 1.5, hw);
                let stand = sd_stroke_segment(lx, ly, 8.0, 10.5, 8.0, 13.25, hw);
                let foot = sd_stroke_segment(lx, ly, 5.0, 13.25, 11.0, 13.25, hw);
                screen.min(stand).min(foot)
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ported::modern_context_menu::{ContextMenuModel, ContextTarget, MenuKey};

    fn pixel_rgb(buf: &[u8], width: u32, x: i32, y: i32) -> [u8; 3] {
        let off = ((y as usize) * (width as usize) + (x as usize)) * 4;
        [buf[off], buf[off + 1], buf[off + 2]]
    }

    #[test]
    fn win11_panel_corners_and_elevation_shadow_are_smooth() {
        let model = ContextMenuModel::for_shell_item(MenuEra::Win11Light, ContextTarget::File);
        let mut state = ContextMenuState::new(MenuEra::Win11Light, model);
        state.open_at(32, 32, 480, 480);
        state.on_key_down(MenuKey::Down);

        let bg = Rgba::rgb(0x40, 0x80, 0xC0);
        let buf = render_context_menu_to_vec(&state, 480, 480, bg);
        let r = state.levels[0].rect;

        // Top-left corner pixel (r.x, r.y) is outside the 8px rounded corner,
        // so it must not be painted with the opaque light card surface.
        let corner = pixel_rgb(&buf, 480, r.x, r.y);
        assert!(
            corner[0] < 0xB0,
            "expected rounded top-left corner outside 8px arc, got {:?}",
            corner
        );

        // Along the 8px corner diagonal, there must be intermediate anti-aliased shades.
        let mut saw_aa = false;
        for d in 0..=8 {
            let px = pixel_rgb(&buf, 480, r.x + d, r.y + d);
            if px[0] > 0x60 && px[0] < 0xE0 {
                saw_aa = true;
            }
        }
        assert!(saw_aa, "expected smooth anti-aliased pixels on Win11 8px corner arc");

        // Directly below the bottom edge, the smooth elevation shadow should gently darken the backdrop.
        let below = pixel_rgb(&buf, 480, r.x + r.w / 2, r.bottom() + 2);
        assert!(
            below[0] < bg.r && below[2] < bg.b,
            "expected soft Win11 elevation shadow below panel: {:?} vs bg {:?}",
            below,
            [bg.r, bg.g, bg.b]
        );
    }

    #[test]
    fn vector_icons_checkmark_radio_and_chevron_have_subpixel_aa() {
        let icons = [
            MenuIcon::Cut,
            MenuIcon::Copy,
            MenuIcon::Rename,
            MenuIcon::Share,
            MenuIcon::Delete,
            MenuIcon::Checkmark,
            MenuIcon::RadioBullet,
        ];

        for icon in icons {
            let mut pixels = vec![0u8; 24 * 24 * 4];
            let mut canvas = Canvas {
                pixels: &mut pixels,
                width: 24,
                height: 24,
            };
            draw_icon(&mut canvas, 4, 4, icon, Rgba::WHITE);

            let mut opaque = 0usize;
            let mut partial = 0usize;
            for px in pixels.chunks_exact(4) {
                if px[3] == 255 {
                    opaque += 1;
                } else if px[3] > 0 {
                    partial += 1;
                }
            }
            assert!(
                opaque > 0 && partial > 0,
                "expected crisp anti-aliased strokes for {:?} (opaque={}, partial={})",
                icon,
                opaque,
                partial
            );
        }

        // Modern submenu chevron must also have smooth anti-aliased edges.
        let mut pixels = vec![0u8; 24 * 24 * 4];
        let mut canvas = Canvas {
            pixels: &mut pixels,
            width: 24,
            height: 24,
        };
        draw_chevron(&mut canvas, 12, 12, Rgba::WHITE, true);
        let partial = pixels
            .chunks_exact(4)
            .filter(|px| px[3] > 0 && px[3] < 255)
            .count();
        let opaque = pixels.chunks_exact(4).filter(|px| px[3] == 255).count();
        assert!(
            opaque > 0 && partial > 0,
            "expected smooth anti-aliased modern chevron (opaque={}, partial={})",
            opaque,
            partial
        );
    }

    #[test]
    fn all_six_eras_render_distinct_visuals_and_exact_corner_radii() {
        let eras = [
            MenuEra::Classic,
            MenuEra::Xp,
            MenuEra::Win7,
            MenuEra::Win81Metro,
            MenuEra::Win10Light,
            MenuEra::Win11Light,
        ];
        let bg = Rgba::rgb(0x28, 0x58, 0x88);
        let mut rendered: Vec<(MenuEra, Vec<u8>, Rect)> = Vec::new();

        for era in eras {
            let model = ContextMenuModel::for_shell_item(era, ContextTarget::File);
            let mut state = ContextMenuState::new(era, model);
            state.open_at(32, 32, 480, 480);
            state.on_key_down(MenuKey::Down);
            let r = state.levels[0].rect;
            let buf = render_context_menu_to_vec(&state, 480, 480, bg);

            // Verify non-empty rendering over background.
            let changed = buf
                .chunks_exact(4)
                .filter(|px| px[0] != bg.r || px[1] != bg.g || px[2] != bg.b)
                .count();
            assert!(
                changed > 5000,
                "expected non-empty visual for {:?}, got {} changed pixels",
                era,
                changed
            );

            // Verify sharp 0px corners on Classic and Win 8.1 Metro vs 8px rounded corners on Win 11.
            let top_left = pixel_rgb(&buf, 480, r.x, r.y);
            match era {
                MenuEra::Classic => {
                    assert_eq!(MenuMetrics::for_era(era).corner_radius, 0);
                    assert_eq!(
                        top_left,
                        [0xDF, 0xDF, 0xDF],
                        "Classic top-left corner must be sharp 0px raised bevel"
                    );
                    // Hovered first row uses solid #000080 navy bar.
                    let first_row = state.levels[0].layout.rows[0].pill_rect;
                    let hover_px = pixel_rgb(
                        &buf,
                        480,
                        r.x + first_row.x + first_row.w - 4,
                        r.y + first_row.y + first_row.h / 2,
                    );
                    assert_eq!(
                        hover_px,
                        [0x00, 0x00, 0x80],
                        "Classic hover bar must be solid #000080 navy"
                    );
                }
                MenuEra::Win81Metro => {
                    assert_eq!(MenuMetrics::for_era(era).corner_radius, 0);
                    assert_eq!(MenuMetrics::for_era(era).row_height, 32);
                    assert_eq!(
                        top_left,
                        [0xCC, 0xCC, 0xCC],
                        "Win 8.1 Metro top-left corner must be sharp 0px #CCCCCC border"
                    );
                }
                MenuEra::Win7 => {
                    assert_eq!(MenuMetrics::for_era(era).corner_radius, 0);
                    assert_eq!(
                        top_left,
                        [0x97, 0x97, 0x97],
                        "Win 7 Aero top-left corner must be sharp 1px #979797 border"
                    );
                    // Glossy vertical gradient on hovered pill: top pixel lighter than bottom pixel.
                    let first_row = state.levels[0].layout.rows[0].pill_rect;
                    let sample_x = r.x + first_row.x + first_row.w - 6;
                    let top_pill = pixel_rgb(&buf, 480, sample_x, r.y + first_row.y + 2);
                    let bot_pill =
                        pixel_rgb(&buf, 480, sample_x, r.y + first_row.y + first_row.h - 3);
                    assert!(
                        top_pill[0] > bot_pill[0],
                        "Win 7 Aero hover pill must have glossy top-to-bottom gradient: top={:?} bot={:?}",
                        top_pill,
                        bot_pill
                    );
                }
                MenuEra::Win11Light => {
                    assert_eq!(MenuMetrics::for_era(era).corner_radius, 8);
                    assert!(
                        top_left[0] < 0xA0,
                        "Win 11 top-left corner must be outside the 8px SDF rounded arc, got {:?}",
                        top_left
                    );
                }
                _ => {}
            }

            rendered.push((era, buf, r));
        }

        // Every pair of eras must produce distinct RGBA32 visuals.
        for i in 0..rendered.len() {
            for j in (i + 1)..rendered.len() {
                assert_ne!(
                    rendered[i].1, rendered[j].1,
                    "expected distinct RGBA32 buffers for {:?} vs {:?}",
                    rendered[i].0, rendered[j].0
                );
            }
        }
    }

    #[test]
    fn mnemonic_underline_renders_beneath_mnemonic_character() {
        let model_with = ContextMenuModel::new(
            ContextTarget::Custom,
            vec![MenuItem::action("&Restore", 1).with_shortcut("Alt+F4")],
        );
        let model_without = ContextMenuModel::new(
            ContextTarget::Custom,
            vec![MenuItem::action("Restore", 1).with_shortcut("Alt+F4")],
        );

        let mut st_with = ContextMenuState::new(MenuEra::Classic, model_with);
        st_with.open_at(16, 16, 320, 200);
        let mut st_without = ContextMenuState::new(MenuEra::Classic, model_without);
        st_without.open_at(16, 16, 320, 200);

        // Width must be identical because '&' is stripped during layout measurement.
        assert_eq!(st_with.levels[0].rect.w, st_without.levels[0].rect.w);

        let bg = Rgba::rgb(0x20, 0x20, 0x20);
        let buf_with = render_context_menu_to_vec(&st_with, 320, 200, bg);
        let buf_without = render_context_menu_to_vec(&st_without, 320, 200, bg);

        let r = st_with.levels[0].rect;
        let row = st_with.levels[0].layout.rows[0];
        let text_y = r.y + row.rect.y + (row.rect.h - 9) / 2;
        let ul_y = text_y + 10;
        let ul_x = r.x + row.label_x;

        // Underline row under 'R' must contain dark text color pixels in buf_with,
        // and must differ from buf_without.
        let mut underline_diffs = 0usize;
        for dx in 0..5 {
            let p_with = pixel_rgb(&buf_with, 320, ul_x + dx, ul_y);
            let p_without = pixel_rgb(&buf_without, 320, ul_x + dx, ul_y);
            if p_with != p_without {
                underline_diffs += 1;
            }
        }
        assert!(
            underline_diffs >= 3,
            "expected mnemonic underline pixels beneath 'R', got {} differing pixels",
            underline_diffs
        );
    }

    #[test]
    fn disabled_embossed_highlight_on_classic_xp_and_nested_submenu_render() {
        // Verify Classic and XP themes carry a non-transparent embossed highlight while Modern does not.
        assert!(MenuTheme::for_era(MenuEra::Classic).text_disabled_highlight.a > 0);
        assert!(MenuTheme::for_era(MenuEra::Xp).text_disabled_highlight.a > 0);
        assert_eq!(MenuTheme::for_era(MenuEra::Win11Light).text_disabled_highlight.a, 0);

        // Render desktop menu with nested submenu opened and verify both panels paint pixels.
        let model = crate::ported::modern_context_menu::build_desktop_context_menu(
            crate::ported::modern_context_menu::MenuEdition::Win11,
            false,
        );
        let mut state = ContextMenuState::new(MenuEra::Win11Light, model);
        state.open_at(24, 24, 640, 480);
        // Hover first item ("&View" submenu) and open its submenu via Right key.
        state.on_key_down(MenuKey::Down);
        state.on_key_down(MenuKey::Right);
        assert_eq!(state.levels.len(), 2, "expected nested submenu panel to open");

        let bg = Rgba::rgb(0x10, 0x30, 0x50);
        let buf = render_context_menu_to_vec(&state, 640, 480, bg);
        let sub_rect = state.levels[1].rect;
        let sub_center = pixel_rgb(&buf, 640, sub_rect.x + sub_rect.w / 2, sub_rect.y + sub_rect.h / 2);
        assert_ne!(
            sub_center,
            [bg.r, bg.g, bg.b],
            "expected opened nested submenu to render over backdrop"
        );
    }

    #[test]
    fn work_area_edge_flipping_all_corners_and_taskbar_boundaries() {
        let model = crate::ported::modern_context_menu::build_desktop_context_menu(
            crate::ported::modern_context_menu::MenuEdition::Win11,
            false,
        );
        let work_areas = [
            Rect::new(0, 0, 1024, 768),  // full viewport
            Rect::new(0, 0, 1024, 720),  // 48px bottom taskbar
            Rect::new(0, 48, 1024, 720), // 48px top taskbar
            Rect::new(64, 0, 960, 768),  // 64px left taskbar
            Rect::new(0, 0, 960, 768),   // 64px right taskbar
        ];

        for wa in work_areas {
            for (cx, cy) in [
                (0, 0),
                (1020, 0),
                (0, 760),
                (1020, 760),
                (wa.right() - 4, wa.bottom() - 4),
            ] {
                let mut state = ContextMenuState::new(MenuEra::Win11Light, model.clone());
                state.open_at_in_work_area(cx, cy, wa);
                let root = state.levels[0].rect;
                assert!(
                    root.x >= wa.x && root.right() <= wa.right(),
                    "root X out of work area {:?} for click ({cx},{cy}): {:?}",
                    wa,
                    root
                );
                assert!(
                    root.y >= wa.y && root.bottom() <= wa.bottom(),
                    "root Y out of work area {:?} for click ({cx},{cy}): {:?}",
                    wa,
                    root
                );

                // Open cascaded submenu and verify it also stays strictly inside work_area.
                state.on_key_down(MenuKey::Down);
                state.on_key_down(MenuKey::Right);
                assert_eq!(state.levels.len(), 2);
                let sub = state.levels[1].rect;
                assert!(
                    sub.x >= wa.x && sub.right() <= wa.right(),
                    "submenu X out of work area {:?}: {:?}",
                    wa,
                    sub
                );
                assert!(
                    sub.y >= wa.y && sub.bottom() <= wa.bottom(),
                    "submenu Y out of work area {:?}: {:?}",
                    wa,
                    sub
                );
            }
        }
    }

    #[test]
    fn non_overlapping_label_and_shortcut_columns_across_eras() {
        let items = vec![
            MenuItem::action("&Copy", 1).with_shortcut("Ctrl+C"),
            MenuItem::action("&Rename", 2).with_shortcut("F2"),
            MenuItem::action("&Delete", 3).with_shortcut("Del"),
            MenuItem::action("&Close Window", 4).with_shortcut("Alt+F4"),
        ];

        for era in MenuEra::ALL {
            let m = MenuMetrics::for_era(era);
            let layout = crate::ported::modern_context_menu::compute_menu_layout(era, &[], &items);
            for (item, row) in items.iter().zip(layout.rows.iter()) {
                let parsed = crate::ported::modern_context_menu::parse_mnemonic(&item.label);
                let label_w = measure_text_px_for_style(
                    &parsed.display_text,
                    m.glyph_advance,
                    item.default_bold,
                );
                let shortcut = item.shortcut.as_deref().unwrap();
                let shortcut_w = measure_text_px_for_style(shortcut, m.glyph_advance, false);
                let shortcut_left_x = row.shortcut_right_x - shortcut_w;
                assert!(
                    row.label_x + label_w + m.shortcut_gap <= shortcut_left_x,
                    "label/shortcut gap violated on {:?} for {:?}: label_end={}, shortcut_left={}",
                    era,
                    item.label,
                    row.label_x + label_w,
                    shortcut_left_x
                );
            }
        }
    }

    #[test]
    fn host_truetype_renderer_is_used_for_context_menu_text() {
        use core::sync::atomic::{AtomicUsize, Ordering};
        static CTX_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        static CTX_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            max_x: i32,
        ) {
            CTX_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
            let h = (buf.len() / (stride_px * 4)) as i32;
            let w = (text.chars().count() as i32 * 7).min((max_x - x).max(0));
            for dx in 0..w {
                let px = x + dx;
                let py = y + 3;
                if px >= 0 && px < stride_px as i32 && py >= 0 && py < h {
                    let off = ((py as usize) * stride_px + (px as usize)) * 4;
                    buf[off] = rgba[0];
                    buf[off + 1] = rgba[1];
                    buf[off + 2] = rgba[2];
                    buf[off + 3] = 255;
                }
            }
        }

        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            CTX_MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
            (text.chars().count() as i32) * 7
        }

        CTX_DRAW_CALLS.store(0, Ordering::SeqCst);
        CTX_MEASURE_CALLS.store(0, Ordering::SeqCst);

        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);

        let model = ContextMenuModel::new(
            crate::ported::modern_context_menu::ContextTarget::Desktop,
            vec![
                MenuItem::action("&Copy", 1).with_shortcut("Ctrl+C"),
                MenuItem::action("&Close", 2).with_shortcut("Alt+F4"),
            ],
        );
        let mut state = ContextMenuState::new(MenuEra::Classic, model);
        state.open_at(16, 16, 400, 200);
        let _buf = render_context_menu_to_vec(&state, 400, 200, Rgba::rgb(0x20, 0x20, 0x20));

        assert!(
            CTX_DRAW_CALLS.load(Ordering::SeqCst) >= 4,
            "expected host TrueType draw_text_rgba32 calls for labels and shortcuts"
        );
        assert!(
            CTX_MEASURE_CALLS.load(Ordering::SeqCst) >= 4,
            "expected host TrueType measure_text_px calls during layout and mnemonic span"
        );
    }
}
