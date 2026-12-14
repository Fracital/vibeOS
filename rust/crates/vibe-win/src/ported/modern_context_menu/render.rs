//! RGBA32 software renderer and WCAG contrast verifier for modern (Win10/Win11)
//! and legacy (Classic/XP/Win7) context menus.

use alloc::vec;
use alloc::vec::Vec;

use super::{
    ContextMenuState, MenuEra, MenuIcon, MenuItem, MenuMetrics, MenuTheme, OpenMenuLevel, Rect,
    Rgba, TooltipState,
};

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
    let expected = (width as usize).saturating_mul(height as usize).saturating_mul(4);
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
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 {
            return;
        }
        self.fill_rect(Rect::new(rect.x, rect.y, rect.w, 1), color);
        self.fill_rect(Rect::new(rect.x, rect.bottom() - 1, rect.w, 1), color);
        if rect.h > 2 {
            self.fill_rect(Rect::new(rect.x, rect.y + 1, 1, rect.h - 2), color);
            self.fill_rect(
                Rect::new(rect.right() - 1, rect.y + 1, 1, rect.h - 2),
                color,
            );
        }
    }

    /// Anti-aliased rounded rectangle fill using a corner signed-distance field.
    fn fill_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 {
            return;
        }
        if radius <= 0 {
            self.fill_rect(rect, color);
            return;
        }
        let r = radius.min(rect.w / 2).min(rect.h / 2) as f32;
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.width);
        let y1 = rect.bottom().min(self.height);

        let left = rect.x as f32 + r;
        let right = rect.right() as f32 - r;
        let top = rect.y as f32 + r;
        let bottom = rect.bottom() as f32 - r;

        for py in y0..y1 {
            let cy = py as f32 + 0.5;
            let dy = if cy < top {
                top - cy
            } else if cy > bottom {
                cy - bottom
            } else {
                0.0
            };
            for px in x0..x1 {
                let cx = px as f32 + 0.5;
                let dx = if cx < left {
                    left - cx
                } else if cx > right {
                    cx - right
                } else {
                    0.0
                };
                if dx == 0.0 || dy == 0.0 {
                    self.blend_pixel(px, py, color);
                } else {
                    let dist = sqrt_f32(dx * dx + dy * dy);
                    let cov = (r + 0.5 - dist).clamp(0.0, 1.0);
                    if cov > 0.0 {
                        let a = ((color.a as f32) * cov + 0.5) as u8;
                        self.blend_pixel(px, py, color.with_alpha(a));
                    }
                }
            }
        }
    }

    /// Anti-aliased 1px rounded rectangle border stroke.
    fn stroke_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if color.a == 0 || rect.w <= 0 || rect.h <= 0 {
            return;
        }
        if radius <= 0 {
            self.stroke_rect(rect, color);
            return;
        }
        let r = radius.min(rect.w / 2).min(rect.h / 2) as f32;
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.width);
        let y1 = rect.bottom().min(self.height);

        let left = rect.x as f32 + r;
        let right = rect.right() as f32 - r;
        let top = rect.y as f32 + r;
        let bottom = rect.bottom() as f32 - r;

        for py in y0..y1 {
            let cy = py as f32 + 0.5;
            let dy = if cy < top {
                top - cy
            } else if cy > bottom {
                cy - bottom
            } else {
                0.0
            };
            for px in x0..x1 {
                let cx = px as f32 + 0.5;
                let dx = if cx < left {
                    left - cx
                } else if cx > right {
                    cx - right
                } else {
                    0.0
                };

                let signed_dist = if dx > 0.0 && dy > 0.0 {
                    sqrt_f32(dx * dx + dy * dy) - r
                } else {
                    let d_left = rect.x as f32 - cx;
                    let d_right = cx - rect.right() as f32;
                    let d_top = rect.y as f32 - cy;
                    let d_bottom = cy - rect.bottom() as f32;
                    d_left.max(d_right).max(d_top).max(d_bottom)
                };

                // 1px stroke centered inside the outer edge: signed_dist in [-1.0, 0.0].
                if signed_dist <= 0.5 && signed_dist >= -1.5 {
                    let outer = (0.5 - signed_dist).clamp(0.0, 1.0);
                    let inner = (signed_dist + 1.5).clamp(0.0, 1.0);
                    let cov = outer.min(inner);
                    if cov > 0.0 {
                        let a = ((color.a as f32) * cov + 0.5) as u8;
                        self.blend_pixel(px, py, color.with_alpha(a));
                    }
                }
            }
        }
    }

    /// Multi-layer soft drop shadow around a rectangle.
    fn draw_drop_shadow(
        &mut self,
        rect: Rect,
        radius: i32,
        blur: i32,
        offset_y: i32,
        color: Rgba,
    ) {
        if blur <= 0 || color.a == 0 {
            return;
        }
        // Render 4 concentric translucent layers for a smooth Gaussian-like falloff.
        let layers = [
            (blur, 0.16_f32),
            ((blur * 2) / 3, 0.24_f32),
            (blur / 3, 0.34_f32),
            (1, 0.42_f32),
        ];
        for (spread, weight) in layers {
            if spread <= 0 {
                continue;
            }
            let alpha = ((color.a as f32) * weight * 0.45) as u8;
            if alpha == 0 {
                continue;
            }
            let sr = Rect::new(
                rect.x - spread,
                rect.y - spread + offset_y,
                rect.w + spread * 2,
                rect.h + spread * 2,
            );
            self.fill_rounded_rect(sr, radius + spread / 2, color.with_alpha(alpha));
        }
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, color: Rgba, advance: i32, bold: bool) {
        let mut pen_x = x;
        for ch in text.chars() {
            draw_glyph(self, pen_x, y, ch, color, bold);
            pen_x += advance;
        }
    }
}

/// Pure-core Newton-Raphson square root for `f32`.
fn sqrt_f32(v: f32) -> f32 {
    if v <= 0.0 {
        return 0.0;
    }
    let mut x = v;
    for _ in 0..6 {
        x = 0.5 * (x + v / x);
    }
    x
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

    // 1. Multi-layer drop shadow.
    canvas.draw_drop_shadow(
        rect,
        metrics.corner_radius,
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
            canvas.fill_rounded_rect(pill, metrics.row_pill_radius, theme.hover_fill);
            if theme.hover_border.a > 0 {
                canvas.stroke_rounded_rect(pill, metrics.row_pill_radius, theme.hover_border);
            }
            if level.keyboard_focus && (theme.era.is_win10() || theme.era.is_win11()) {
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

        // Draw item label (vertically centered 9px glyph height).
        let text_y = rect.y + row.rect.y + (row.rect.h - 9) / 2;
        if !item.enabled && theme.text_disabled_highlight.a > 0 {
            canvas.draw_text(
                rect.x + row.label_x + 1,
                text_y + 1,
                &item.label,
                theme.text_disabled_highlight,
                metrics.glyph_advance,
                item.default_bold,
            );
        }
        canvas.draw_text(
            rect.x + row.label_x,
            text_y,
            &item.label,
            fg_text,
            metrics.glyph_advance,
            item.default_bold,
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
        } else if let Some(shortcut) = &item.shortcut {
            let fg_shortcut = if !item.enabled {
                theme.text_disabled
            } else if is_active {
                theme.shortcut_text_hover
            } else {
                theme.shortcut_text
            };
            let sw = (shortcut.chars().count() as i32) * metrics.glyph_advance;
            let sx = rect.x + row.shortcut_right_x - sw;
            canvas.draw_text(sx, text_y, shortcut, fg_shortcut, metrics.glyph_advance, false);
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
        // Sleek Win10/Win11 thin `>` chevron (4px half-height).
        for i in 0..=3 {
            canvas.blend_pixel(cx - 2 + i, cy - 3 + i, color);
            canvas.blend_pixel(cx - 2 + i, cy + 3 - i, color);
        }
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
    let text_w = (tip.text.chars().count() as i32) * metrics.glyph_advance;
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
    canvas.draw_drop_shadow(rect, 4, 6, 2, theme.shadow_color);
    canvas.fill_rounded_rect(rect, 4, theme.tooltip_bg);
    canvas.stroke_rounded_rect(rect, 4, theme.tooltip_border);
    canvas.draw_text(
        rect.x + 7,
        rect.y + (h - 9) / 2,
        &tip.text,
        theme.tooltip_text,
        metrics.glyph_advance,
        false,
    );
}

/// Draws a crisp 16x16 monochrome icon at `(x, y)`.
fn draw_icon(canvas: &mut Canvas<'_>, x: i32, y: i32, icon: MenuIcon, color: Rgba) {
    let px = |c: &mut Canvas<'_>, dx: i32, dy: i32| {
        c.blend_pixel(x + dx, y + dy, color);
    };
    let hline = |c: &mut Canvas<'_>, dx: i32, dy: i32, len: i32| {
        for i in 0..len {
            c.blend_pixel(x + dx + i, y + dy, color);
        }
    };
    let vline = |c: &mut Canvas<'_>, dx: i32, dy: i32, len: i32| {
        for i in 0..len {
            c.blend_pixel(x + dx, y + dy + i, color);
        }
    };
    let box_outline = |c: &mut Canvas<'_>, dx: i32, dy: i32, w: i32, h: i32| {
        hline(c, dx, dy, w);
        hline(c, dx, dy + h - 1, w);
        vline(c, dx, dy, h);
        vline(c, dx + w - 1, dy, h);
    };

    match icon {
        MenuIcon::None => {}
        MenuIcon::Cut => {
            // Scissors: two bottom rings + crossed blades.
            box_outline(canvas, 2, 10, 4, 4);
            box_outline(canvas, 10, 10, 4, 4);
            for i in 0..8 {
                px(canvas, 5 + i, 10 - i);
                px(canvas, 10 - i, 10 - i);
            }
        }
        MenuIcon::Copy | MenuIcon::CopyPath => {
            // Two overlapping document sheets.
            box_outline(canvas, 5, 2, 8, 10);
            vline(canvas, 3, 5, 9);
            hline(canvas, 3, 13, 8);
            px(canvas, 4, 5);
            px(canvas, 10, 12);
        }
        MenuIcon::Paste => {
            box_outline(canvas, 3, 3, 10, 11);
            hline(canvas, 6, 2, 4);
            hline(canvas, 5, 7, 6);
            hline(canvas, 5, 10, 5);
        }
        MenuIcon::Rename => {
            // Text box + I-beam cursor.
            box_outline(canvas, 2, 4, 12, 8);
            vline(canvas, 10, 2, 12);
            hline(canvas, 9, 2, 3);
            hline(canvas, 9, 13, 3);
            hline(canvas, 4, 8, 4);
        }
        MenuIcon::Share => {
            // Box with upward-right share arrow.
            vline(canvas, 2, 6, 8);
            hline(canvas, 2, 13, 11);
            vline(canvas, 12, 9, 5);
            for i in 0..6 {
                px(canvas, 7 + i, 8 - i);
            }
            hline(canvas, 9, 2, 4);
            vline(canvas, 12, 2, 4);
        }
        MenuIcon::Delete => {
            // Trash can with lid and vertical ribs.
            hline(canvas, 6, 2, 4);
            hline(canvas, 3, 4, 10);
            box_outline(canvas, 4, 5, 8, 9);
            vline(canvas, 6, 7, 5);
            vline(canvas, 9, 7, 5);
        }
        MenuIcon::Open => {
            box_outline(canvas, 2, 3, 12, 10);
            hline(canvas, 2, 5, 12);
            hline(canvas, 5, 8, 6);
        }
        MenuIcon::Folder | MenuIcon::NewFolder => {
            hline(canvas, 2, 3, 5);
            px(canvas, 7, 4);
            box_outline(canvas, 2, 4, 12, 9);
            if icon == MenuIcon::NewFolder {
                hline(canvas, 6, 8, 5);
                vline(canvas, 8, 6, 5);
            }
        }
        MenuIcon::Properties | MenuIcon::Settings => {
            box_outline(canvas, 3, 2, 10, 12);
            hline(canvas, 5, 5, 6);
            hline(canvas, 5, 8, 6);
            hline(canvas, 5, 11, 4);
        }
        MenuIcon::Refresh => {
            hline(canvas, 5, 3, 6);
            vline(canvas, 3, 5, 6);
            hline(canvas, 5, 12, 6);
            vline(canvas, 12, 5, 5);
            hline(canvas, 10, 5, 3);
            vline(canvas, 12, 3, 3);
        }
        MenuIcon::Sort => {
            vline(canvas, 5, 3, 10);
            px(canvas, 4, 4);
            px(canvas, 6, 4);
            vline(canvas, 10, 3, 10);
            px(canvas, 9, 11);
            px(canvas, 11, 11);
        }
        MenuIcon::View => {
            box_outline(canvas, 2, 3, 5, 4);
            box_outline(canvas, 9, 3, 5, 4);
            box_outline(canvas, 2, 9, 5, 4);
            box_outline(canvas, 9, 9, 5, 4);
        }
        MenuIcon::Terminal => {
            box_outline(canvas, 2, 3, 12, 10);
            px(canvas, 4, 6);
            px(canvas, 5, 7);
            px(canvas, 6, 8);
            px(canvas, 5, 9);
            px(canvas, 4, 10);
            hline(canvas, 8, 10, 4);
        }
        MenuIcon::Edit => {
            for i in 0..8 {
                px(canvas, 4 + i, 11 - i);
                px(canvas, 5 + i, 11 - i);
            }
            hline(canvas, 3, 12, 3);
        }
        MenuIcon::Checkmark => {
            for i in 0..3 {
                px(canvas, 3 + i, 8 + i);
            }
            for i in 0..6 {
                px(canvas, 6 + i, 10 - i);
            }
        }
        MenuIcon::RadioBullet => {
            for dy in 6..10 {
                for dx in 6..10 {
                    px(canvas, dx, dy);
                }
            }
        }
        MenuIcon::ShowMore => {
            // Classic menu window + pop-out arrow.
            box_outline(canvas, 2, 4, 9, 9);
            hline(canvas, 4, 7, 5);
            hline(canvas, 4, 10, 5);
            hline(canvas, 9, 2, 5);
            vline(canvas, 13, 2, 5);
            for i in 0..4 {
                px(canvas, 9 + i, 6 - i);
            }
        }
        MenuIcon::Pin => {
            hline(canvas, 5, 3, 6);
            vline(canvas, 6, 4, 4);
            vline(canvas, 9, 4, 4);
            hline(canvas, 4, 8, 8);
            vline(canvas, 7, 9, 5);
        }
        MenuIcon::Compress => {
            box_outline(canvas, 3, 2, 10, 12);
            for i in (3..12).step_by(2) {
                px(canvas, 7, i);
                px(canvas, 8, i + 1);
            }
        }
        MenuIcon::Personalize => {
            box_outline(canvas, 2, 3, 12, 10);
            for i in 0..5 {
                px(canvas, 4 + i, 10 - i);
            }
            hline(canvas, 9, 6, 3);
        }
        MenuIcon::Display => {
            box_outline(canvas, 2, 3, 12, 8);
            vline(canvas, 7, 11, 2);
            vline(canvas, 8, 11, 2);
            hline(canvas, 5, 13, 6);
        }
    }
}

/// Renders a crisp 5x7 uppercase/lowercase bitmap glyph (scaled to 9px line box)
/// with optional 1px bold faux-stroke for default menu items.
fn draw_glyph(canvas: &mut Canvas<'_>, x: i32, y: i32, ch: char, color: Rgba, bold: bool) {
    let rows = glyph_5x7(ch);
    for (row_idx, &bits) in rows.iter().enumerate() {
        for col in 0..5 {
            if (bits & (1 << (4 - col))) != 0 {
                canvas.blend_pixel(x + col, y + 1 + row_idx as i32, color);
                if bold {
                    canvas.blend_pixel(x + col + 1, y + 1 + row_idx as i32, color);
                }
            }
        }
    }
}

/// Compact 5x7 bitmap font covering printable ASCII used in menu labels and shortcuts.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x11, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x11, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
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
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x11, 0x11],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x11, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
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
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '>' => [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        _ => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
    }
}
