//! 1:1 pixel-exact Windows `uDWM.dll` / `dwmcore.dll` window frame renderer.
//!
//! Supports:
//! - Windows 7 Aero Glass: `7px` rounded top corners, 3-layer border (outer
//!   `rgba(0,0,0,0.55)`, middle specular `rgba(255,255,255,0.65)`, inner client
//!   inset `rgba(0,0,0,0.35)`), soft white caption text halo, joined
//!   `29/27/49 x 20 px` glass caption button pill (`border-radius: 0 0 4px 4px`)
//!   with cyan Min/Max hover bloom and crimson Close glow.
//! - Windows 11 Mica: `8px` rounded corners, `1px` specular top rim,
//!   wallpaper-sampled Mica backdrop tint, and `46 x 32 px` caption buttons
//!   with `#e81123` Close hover.
//! - Windows 10 Acrylic: luminosity + procedural grain backdrop, `1px` accent
//!   border, and `46 x 32 px` caption buttons with `#e81123` Close hover.
//! - Classic Win32 fallback frame.
//!
//! All renderers accept an optional `dirty: Option<Rect>` for bit-exact partial
//! dirty-rect recomposition.

use super::aero_blur::{
    BlurScratch, ColorizationParams, Rect, Rgba8, Surface, apply_win7_aero_glass_pixel,
    apply_win10_acrylic_pixel, apply_win11_mica_pixel, box_blur_3pass_dirty,
};

/// Active DWM visual style profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DwmStyle {
    AeroGlass7,
    Acrylic10,
    Mica11,
    Classic,
}

/// Interactive state of a caption button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ButtonState {
    #[default]
    Normal,
    Hover,
    Pressed,
    Disabled,
}

/// Caption button states for Minimize, Maximize/Restore, and Close.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptionButtonStates {
    pub minimize: ButtonState,
    pub maximize: ButtonState,
    pub close: ButtonState,
}

/// Window frame specification passed to `uDWM` frame renderers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowFrameSpec {
    /// Outer window bounds in desktop surface coordinates.
    pub bounds: Rect,
    /// Whether the window is the foreground active window.
    pub active: bool,
    /// Maximized windows square off rounded corners.
    pub maximized: bool,
    /// Whether Minimize and Maximize buttons are shown.
    pub has_minimize: bool,
    pub has_maximize: bool,
    /// Per-button hover/pressed states.
    pub buttons: CaptionButtonStates,
    /// Pixel width of the titlebar caption text (drives Win 7 white glow halo).
    pub title_width: u32,
    /// Dark mode flag for Windows 10 Acrylic and Windows 11 Mica.
    pub dark_mode: bool,
    /// DWM colorization / afterglow / blur balance parameters.
    pub colorization: ColorizationParams,
}

impl WindowFrameSpec {
    pub fn win7_default(bounds: Rect, active: bool) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title_width: 140,
            dark_mode: false,
            colorization: if active {
                ColorizationParams::win7_sky_active()
            } else {
                ColorizationParams::win7_sky_inactive()
            },
        }
    }

    pub fn win11_mica(bounds: Rect, active: bool, dark_mode: bool) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title_width: 140,
            dark_mode,
            colorization: if dark_mode {
                ColorizationParams::win11_mica_dark()
            } else {
                ColorizationParams::win11_mica_light()
            },
        }
    }

    pub fn win10_acrylic(bounds: Rect, active: bool, dark_mode: bool) -> Self {
        Self {
            bounds,
            active,
            maximized: false,
            has_minimize: true,
            has_maximize: true,
            buttons: CaptionButtonStates::default(),
            title_width: 140,
            dark_mode,
            colorization: if dark_mode {
                ColorizationParams::win10_acrylic_dark()
            } else {
                ColorizationParams::win10_acrylic_light()
            },
        }
    }
}

/// Exact pixel geometry computed for a window frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameMetrics {
    pub corner_radius_top: u32,
    pub corner_radius_bottom: u32,
    pub border_left: u32,
    pub border_right: u32,
    pub border_bottom: u32,
    pub titlebar_height: u32,
    pub client_rect: Rect,
    pub min_btn: Rect,
    pub max_btn: Rect,
    pub close_btn: Rect,
    pub caption_pill: Rect,
}

impl FrameMetrics {
    /// Compute exact per-style `uDWM` frame and caption button geometry.
    pub fn for_style(style: DwmStyle, bounds: Rect, maximized: bool) -> Self {
        match style {
            DwmStyle::AeroGlass7 => {
                let border = if maximized { 0 } else { 8 };
                let titlebar_h = 30i32;
                let pill_h = 20i32;
                let close_w = 49i32;
                let max_w = 27i32;
                let min_w = 29i32;
                let right_inset = if maximized { 0 } else { 7 };
                let top_inset = 1i32;

                let close_x = bounds.right() - right_inset - close_w;
                let max_x = close_x - max_w;
                let min_x = max_x - min_w;
                let btn_y = bounds.y + top_inset;

                let close_btn = Rect::new(close_x, btn_y, close_w, pill_h);
                let max_btn = Rect::new(max_x, btn_y, max_w, pill_h);
                let min_btn = Rect::new(min_x, btn_y, min_w, pill_h);
                let caption_pill = Rect::new(min_x, btn_y, min_w + max_w + close_w, pill_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - titlebar_h - border).max(0),
                );

                Self {
                    corner_radius_top: if maximized { 0 } else { 7 },
                    corner_radius_bottom: 0,
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
            DwmStyle::Mica11 => {
                let border = if maximized { 0 } else { 1 };
                let titlebar_h = 32i32;
                let btn_w = 46i32;
                let btn_h = 32i32;
                let close_x = bounds.right() - border - btn_w;
                let max_x = close_x - btn_w;
                let min_x = max_x - btn_w;
                let btn_y = bounds.y + border;

                let close_btn = Rect::new(close_x, btn_y, btn_w, btn_h);
                let max_btn = Rect::new(max_x, btn_y, btn_w, btn_h);
                let min_btn = Rect::new(min_x, btn_y, btn_w, btn_h);
                let caption_pill = Rect::new(min_x, btn_y, btn_w * 3, btn_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - titlebar_h - border).max(0),
                );

                Self {
                    corner_radius_top: if maximized { 0 } else { 8 },
                    corner_radius_bottom: if maximized { 0 } else { 8 },
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
            DwmStyle::Acrylic10 => {
                let border = if maximized { 0 } else { 1 };
                let titlebar_h = 32i32;
                let btn_w = 46i32;
                let btn_h = 32i32;
                let close_x = bounds.right() - border - btn_w;
                let max_x = close_x - btn_w;
                let min_x = max_x - btn_w;
                let btn_y = bounds.y + border;

                let close_btn = Rect::new(close_x, btn_y, btn_w, btn_h);
                let max_btn = Rect::new(max_x, btn_y, btn_w, btn_h);
                let min_btn = Rect::new(min_x, btn_y, btn_w, btn_h);
                let caption_pill = Rect::new(min_x, btn_y, btn_w * 3, btn_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - titlebar_h - border).max(0),
                );

                Self {
                    corner_radius_top: 0,
                    corner_radius_bottom: 0,
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
            DwmStyle::Classic => {
                let border = if maximized { 0 } else { 3 };
                let titlebar_h = 20i32;
                let btn_w = 16i32;
                let btn_h = 14i32;
                let btn_y = bounds.y + border + 2;
                let close_x = bounds.right() - border - 2 - btn_w;
                let max_x = close_x - 2 - btn_w;
                let min_x = max_x - btn_w;

                let close_btn = Rect::new(close_x, btn_y, btn_w, btn_h);
                let max_btn = Rect::new(max_x, btn_y, btn_w, btn_h);
                let min_btn = Rect::new(min_x, btn_y, btn_w, btn_h);
                let caption_pill = Rect::new(min_x, btn_y, close_btn.right() - min_x, btn_h);

                let client_rect = Rect::new(
                    bounds.x + border,
                    bounds.y + border + titlebar_h,
                    (bounds.w - border * 2).max(0),
                    (bounds.h - border * 2 - titlebar_h).max(0),
                );

                Self {
                    corner_radius_top: 0,
                    corner_radius_bottom: 0,
                    border_left: border as u32,
                    border_right: border as u32,
                    border_bottom: border as u32,
                    titlebar_height: titlebar_h as u32,
                    client_rect,
                    min_btn,
                    max_btn,
                    close_btn,
                    caption_pill,
                }
            }
        }
    }
}

/// Signed distance to a rounded rectangle with independent top and bottom corner radii.
/// Negative values are inside the shape, positive values are outside.
#[inline]
fn rounded_rect_sdf(px: f32, py: f32, w: f32, h: f32, r_top: f32, r_bottom: f32) -> f32 {
    let cx = px - w * 0.5;
    let cy = py - h * 0.5;
    let r = if cy < 0.0 { r_top } else { r_bottom };
    let qx = cx.abs() - (w * 0.5 - r);
    let qy = cy.abs() - (h * 0.5 - r);
    let out_dist = qx.max(0.0).hypot(qy.max(0.0));
    let in_dist = qx.max(qy).min(0.0);
    out_dist + in_dist - r
}

/// Convert signed distance to anti-aliased pixel coverage in `[0.0, 1.0]`.
#[inline]
fn sdf_coverage(sdf: f32) -> f32 {
    (0.5 - sdf).clamp(0.0, 1.0)
}

/// Compute a 1px ring coverage around a given inward inset `inset_px` from the rounded boundary.
#[inline]
fn sdf_ring_coverage(sdf: f32, inset_px: f32) -> f32 {
    // Band spans [-(inset_px + 1.0), -inset_px] in signed distance.
    let outer = (0.5 - (sdf + inset_px)).clamp(0.0, 1.0);
    let inner = (0.5 - (sdf + inset_px + 1.0)).clamp(0.0, 1.0);
    (outer - inner).clamp(0.0, 1.0)
}

/// Draw crisp 1px glyph strokes clipped to `clip`.
fn draw_caption_glyph(
    out: &mut Surface,
    btn: Rect,
    clip: Rect,
    kind: u8, // 0 = min, 1 = max, 2 = close
    fg: Rgba8,
    shadow: Option<Rgba8>,
) {
    let cx = btn.x + btn.w / 2;
    let cy = btn.y + btn.h / 2;

    let mut put = |x: i32, y: i32| {
        if let Some(sh) = shadow {
            let sx = x;
            let sy = y + 1;
            if clip.contains(sx, sy) {
                out.blend_pixel(sx, sy, sh);
            }
        }
        if clip.contains(x, y) {
            out.blend_pixel(x, y, fg);
        }
    };

    match kind {
        // Minimize bar: 9px wide, 2px tall
        0 => {
            for dx in -4..=4 {
                put(cx + dx, cy + 2);
                put(cx + dx, cy + 3);
            }
        }
        // Maximize square: 9x8 with 2px top bar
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
        // Close X: crisp 9x9 diagonal cross
        _ => {
            for d in -4..=4 {
                put(cx + d, cy + d);
                put(cx + d, cy - d);
            }
        }
    }
}

/// Render the Windows 7 joined `29/27/49 x 20 px` glass caption button pill (`border-radius: 0 0 4px 4px`).
fn draw_win7_caption_pill(
    out: &mut Surface,
    metrics: &FrameMetrics,
    spec: &WindowFrameSpec,
    clip: Rect,
) {
    let pill = metrics.caption_pill;
    let draw_rect = pill.intersect(clip);
    if draw_rect.is_empty() {
        return;
    }

    let pw = pill.w as f32;
    let ph = pill.h as f32;

    for y in draw_rect.y..draw_rect.bottom() {
        let ly = (y - pill.y) as f32 + 0.5;
        let ny = ly / ph;
        for x in draw_rect.x..draw_rect.right() {
            let lx = (x - pill.x) as f32 + 0.5;
            // Top corners square (0px), bottom corners rounded 4px.
            let sdf = rounded_rect_sdf(lx, ly, pw, ph, 0.0, 4.0);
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

            // Split glass highlight: bright upper half (y < 50%), deeper lower half.
            let upper = ny < 0.5;
            let base = if in_close {
                match btn_state {
                    ButtonState::Hover => {
                        if upper {
                            Rgba8::new(248, 126, 110, 235)
                        } else {
                            Rgba8::new(212, 42, 28, 240)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(190, 58, 46, 242)
                        } else {
                            Rgba8::new(146, 24, 18, 245)
                        }
                    }
                    _ => {
                        if spec.active {
                            if upper {
                                Rgba8::new(224, 114, 102, 200)
                            } else {
                                Rgba8::new(186, 62, 50, 212)
                            }
                        } else if upper {
                            Rgba8::new(255, 255, 255, 86)
                        } else {
                            Rgba8::new(160, 178, 198, 72)
                        }
                    }
                }
            } else {
                match btn_state {
                    ButtonState::Hover => {
                        if upper {
                            Rgba8::new(166, 232, 255, 215)
                        } else {
                            Rgba8::new(42, 168, 235, 224)
                        }
                    }
                    ButtonState::Pressed => {
                        if upper {
                            Rgba8::new(98, 178, 226, 225)
                        } else {
                            Rgba8::new(24, 118, 184, 232)
                        }
                    }
                    _ => {
                        if upper {
                            Rgba8::new(255, 255, 255, 108)
                        } else {
                            Rgba8::new(112, 152, 192, 96)
                        }
                    }
                }
            };

            let alpha = ((base.a as f32) * cov + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(base.r, base.g, base.b, alpha));

            // Radial bloom glow on hover (cyan for Min/Max, crimson for Close).
            if btn_state == ButtonState::Hover {
                let bcx = btn_rect.x as f32 + btn_rect.w as f32 * 0.5;
                let bcy = btn_rect.y as f32 + btn_rect.h as f32 * 0.72;
                let dist = ((x as f32 + 0.5 - bcx) / (btn_rect.w as f32 * 0.55))
                    .hypot((y as f32 + 0.5 - bcy) / (btn_rect.h as f32 * 0.65));
                if dist < 1.0 {
                    let bloom = (1.0 - dist) * (1.0 - dist);
                    let glow = if in_close {
                        Rgba8::new(255, 92, 76, (bloom * 155.0 * cov) as u8)
                    } else {
                        Rgba8::new(72, 218, 255, (bloom * 150.0 * cov) as u8)
                    };
                    out.blend_pixel(x, y, glow);
                }
            }

            // Crisp 1px pill border and inter-button dividers.
            let ring = sdf_ring_coverage(sdf, 0.0);
            if ring > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring * 130.0) as u8));
            } else if x == metrics.max_btn.x || x == metrics.close_btn.x {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (96.0 * cov) as u8));
            } else if x == metrics.max_btn.x + 1 || x == metrics.close_btn.x + 1 {
                out.blend_pixel(x, y, Rgba8::new(255, 255, 255, (115.0 * cov) as u8));
            }
        }
    }

    let glyph_fg = Rgba8::new(255, 255, 255, 245);
    let glyph_sh = Some(Rgba8::new(0, 0, 0, 145));
    if spec.has_minimize {
        draw_caption_glyph(out, metrics.min_btn, draw_rect, 0, glyph_fg, glyph_sh);
    }
    if spec.has_maximize {
        draw_caption_glyph(out, metrics.max_btn, draw_rect, 1, glyph_fg, glyph_sh);
    }
    draw_caption_glyph(out, metrics.close_btn, draw_rect, 2, glyph_fg, glyph_sh);
}

/// Render a 1:1 pixel-exact Windows 7 `uDWM` Aero Glass window frame into `out`.
///
/// Only pixels inside `spec.bounds ∩ dirty` (or `spec.bounds` when `dirty` is `None`)
/// are recomposited. Returns the computed [`FrameMetrics`].
pub fn render_aero_frame(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::AeroGlass7, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    // 1. Fast O(1)-per-pixel 3-pass separable box blur (sigma = 5.0) over the dirty region.
    let mut blurred = Surface::new(desktop_bg.width, desktop_bg.height, Rgba8::default());
    box_blur_3pass_dirty(desktop_bg, &mut blurred, region, 5.0, scratch);

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    // 3-layer Aero border colors matching Windows 7 aero.msstyles:
    // outer hairline rgba(0,0,0,0.55), middle specular rgba(255,255,255,0.65),
    // inner client inset rgba(0,0,0,0.35).
    let outer_alpha = if spec.active { 140.0_f32 } else { 90.0_f32 }; // 0.55 * 255 = 140.25
    let middle_alpha = if spec.active { 166.0_f32 } else { 115.0_f32 }; // 0.65 * 255 = 165.75
    let client_inset_alpha = 89u8; // 0.35 * 255 = 89.25

    // Title text halo ellipse bounds (behind window title in titlebar).
    let halo_x0 = win.x + 26;
    let halo_x1 = (halo_x0 + spec.title_width as i32).min(metrics.caption_pill.x - 10);
    let halo_cy = win.y as f32 + 15.0;

    // 2. Shade non-client Aero Glass pixels + 3-layer border + white caption text halo.
    for y in region.y..region.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        for x in region.x..region.right() {
            // Skip interior of the client rect (client surface is composited separately).
            if metrics.client_rect.contains(x, y) {
                continue;
            }

            let lx = (x - win.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let bg_px = blurred.get_pixel(x, y);
            let glass = apply_win7_aero_glass_pixel(
                bg_px,
                &spec.colorization,
                x - win.x,
                y - win.y,
                win.h,
            );
            let glass_a = (cov * 255.0 + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(glass.r, glass.g, glass.b, glass_a));

            // Soft white caption text halo in the titlebar.
            if y >= win.y + 4 && y < win.y + 26 && halo_x1 > halo_x0 && x >= halo_x0 - 12 && x <= halo_x1 + 12 {
                let clamped_x = (x as f32).clamp(halo_x0 as f32, halo_x1 as f32);
                let dx = (x as f32 - clamped_x) / 12.0;
                let dy = (y as f32 + 0.5 - halo_cy) / 9.5;
                let d = dx.hypot(dy);
                if d < 1.0 {
                    let s = 1.0 - d;
                    let halo = s * s * if spec.active { 0.78 } else { 0.52 };
                    let ha = (halo * 255.0 * cov) as u8;
                    if ha > 0 {
                        out.blend_pixel(x, y, Rgba8::new(255, 255, 255, ha));
                    }
                }
            }

            // Layer 1: Outer 1px border hairline rgba(0, 0, 0, 0.55).
            let ring0 = sdf_ring_coverage(sdf, 0.0);
            if ring0 > 0.0 {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, (ring0 * outer_alpha + 0.5) as u8));
            }

            // Layer 2: Middle 1px specular rim rgba(255, 255, 255, 0.65).
            let ring1 = sdf_ring_coverage(sdf, 1.0);
            if ring1 > 0.0 {
                out.blend_pixel(
                    x,
                    y,
                    Rgba8::new(255, 255, 255, (ring1 * middle_alpha + 0.5) as u8),
                );
            }

            // Layer 3: Inner 1px client-area inset border rgba(0, 0, 0, 0.35).
            let cr = metrics.client_rect;
            let on_client_inset = !cr.is_empty()
                && ((x >= cr.x - 1
                    && x <= cr.right()
                    && (y == cr.y - 1 || y == cr.bottom()))
                    || (y >= cr.y - 1
                        && y <= cr.bottom()
                        && (x == cr.x - 1 || x == cr.right())));
            if on_client_inset {
                out.blend_pixel(x, y, Rgba8::new(0, 0, 0, client_inset_alpha));
            }
        }
    }

    // 3. Joined 29/27/49 x 20 px glass caption button pill.
    draw_win7_caption_pill(out, &metrics, spec, region);

    metrics
}

/// Draw Windows 10/11 `46 x 32 px` modern caption buttons with `#e81123` Close hover.
fn draw_modern_caption_buttons(
    out: &mut Surface,
    metrics: &FrameMetrics,
    spec: &WindowFrameSpec,
    clip: Rect,
) {
    let win = spec.bounds;
    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    let buttons = [
        (0u8, metrics.min_btn, spec.buttons.minimize, spec.has_minimize),
        (1u8, metrics.max_btn, spec.buttons.maximize, spec.has_maximize),
        (2u8, metrics.close_btn, spec.buttons.close, true),
    ];

    for (kind, rect, state, enabled) in buttons {
        if !enabled {
            continue;
        }
        let draw_r = rect.intersect(clip);
        if draw_r.is_empty() {
            continue;
        }

        let is_close = kind == 2;
        let bg = match state {
            ButtonState::Hover => {
                if is_close {
                    // Exact Windows 10/11 Close hover crimson #e81123.
                    Some(Rgba8::new(0xe8, 0x11, 0x23, 255))
                } else if spec.dark_mode {
                    Some(Rgba8::new(255, 255, 255, 24))
                } else {
                    Some(Rgba8::new(0, 0, 0, 16))
                }
            }
            ButtonState::Pressed => {
                if is_close {
                    Some(Rgba8::new(0xf1, 0x70, 0x7a, 255))
                } else if spec.dark_mode {
                    Some(Rgba8::new(255, 255, 255, 16))
                } else {
                    Some(Rgba8::new(0, 0, 0, 28))
                }
            }
            _ => None,
        };

        if let Some(fill) = bg {
            for y in draw_r.y..draw_r.bottom() {
                let ly = (y - win.y) as f32 + 0.5;
                for x in draw_r.x..draw_r.right() {
                    let lx = (x - win.x) as f32 + 0.5;
                    let cov = sdf_coverage(rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot));
                    if cov > 0.0 {
                        let a = ((fill.a as f32) * cov + 0.5) as u8;
                        out.blend_pixel(x, y, Rgba8::new(fill.r, fill.g, fill.b, a));
                    }
                }
            }
        }

        let glyph_fg = if is_close && matches!(state, ButtonState::Hover | ButtonState::Pressed) {
            Rgba8::new(255, 255, 255, 255)
        } else if spec.dark_mode {
            if spec.active {
                Rgba8::new(255, 255, 255, 235)
            } else {
                Rgba8::new(158, 158, 158, 220)
            }
        } else if spec.active {
            Rgba8::new(24, 24, 24, 240)
        } else {
            Rgba8::new(138, 138, 138, 220)
        };

        draw_caption_glyph(out, rect, draw_r, kind, glyph_fg, None);
    }
}

/// Render a 1:1 pixel-exact Windows 11 Mica window frame into `out`.
///
/// Features `8px` rounded corners, `1px` specular top rim, wallpaper-sampled Mica backdrop,
/// and `46 x 32 px` caption buttons with `#e81123` Close hover.
pub fn render_mica_frame(
    wallpaper: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::Mica11, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    // Heavy wallpaper blur for Mica tint sampling (sigma = 10.0).
    let mut blurred_wp = Surface::new(wallpaper.width, wallpaper.height, Rgba8::default());
    box_blur_3pass_dirty(wallpaper, &mut blurred_wp, region, 10.0, scratch);

    let w_f = win.w as f32;
    let h_f = win.h as f32;
    let r_top = metrics.corner_radius_top as f32;
    let r_bot = metrics.corner_radius_bottom as f32;

    let outer_border = if spec.dark_mode {
        Rgba8::new(117, 117, 117, 102)
    } else {
        Rgba8::new(0, 0, 0, 38)
    };
    let top_rim = if spec.dark_mode {
        Rgba8::new(255, 255, 255, 42)
    } else {
        Rgba8::new(255, 255, 255, 184)
    };

    for y in region.y..region.bottom() {
        let ly = (y - win.y) as f32 + 0.5;
        for x in region.x..region.right() {
            if metrics.client_rect.contains(x, y) {
                continue;
            }
            let lx = (x - win.x) as f32 + 0.5;
            let sdf = rounded_rect_sdf(lx, ly, w_f, h_f, r_top, r_bot);
            let cov = sdf_coverage(sdf);
            if cov <= 0.0 {
                continue;
            }

            let wp_px = blurred_wp.get_pixel(x, y);
            let mica = apply_win11_mica_pixel(wp_px, &spec.colorization, spec.active, spec.dark_mode);
            let a = (cov * 255.0 + 0.5) as u8;
            out.blend_pixel(x, y, Rgba8::new(mica.r, mica.g, mica.b, a));

            // 1px outer frame stroke.
            let ring0 = sdf_ring_coverage(sdf, 0.0);
            if ring0 > 0.0 {
                let ba = ((outer_border.a as f32) * ring0 + 0.5) as u8;
                out.blend_pixel(x, y, Rgba8::new(outer_border.r, outer_border.g, outer_border.b, ba));
            }

            // 1px specular top rim inside top edge.
            if y == win.y + 1 && x >= win.x + metrics.corner_radius_top as i32 && x < win.right() - metrics.corner_radius_top as i32 {
                out.blend_pixel(x, y, top_rim);
            }
        }
    }

    draw_modern_caption_buttons(out, &metrics, spec, region);
    metrics
}

/// Render a 1:1 pixel-exact Windows 10 Acrylic window frame into `out`.
///
/// Features blurred backdrop + luminosity normalization + procedural noise grain,
/// `1px` accent border, and `46 x 32 px` caption buttons with `#e81123` Close hover.
pub fn render_acrylic_frame(
    desktop_bg: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::Acrylic10, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    let mut blurred = Surface::new(desktop_bg.width, desktop_bg.height, Rgba8::default());
    box_blur_3pass_dirty(desktop_bg, &mut blurred, region, 8.0, scratch);

    let border_col = if spec.active {
        Rgba8::new(0x00, 0x78, 0xd7, 255)
    } else if spec.dark_mode {
        Rgba8::new(0x4a, 0x4a, 0x4a, 255)
    } else {
        Rgba8::new(0xb8, 0xb8, 0xb8, 255)
    };

    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            if metrics.client_rect.contains(x, y) {
                continue;
            }
            let on_edge =
                x == win.x || x == win.right() - 1 || y == win.y || y == win.bottom() - 1;
            if on_edge && !spec.maximized {
                out.set_pixel(x, y, border_col);
                continue;
            }
            let bg_px = blurred.get_pixel(x, y);
            let acrylic = apply_win10_acrylic_pixel(bg_px, &spec.colorization, x, y, spec.dark_mode);
            out.set_pixel(x, y, acrylic);
        }
    }

    draw_modern_caption_buttons(out, &metrics, spec, region);
    metrics
}

/// Render a Classic Win32 3D beveled frame into `out`.
pub fn render_classic_frame(
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
) -> FrameMetrics {
    let metrics = FrameMetrics::for_style(DwmStyle::Classic, spec.bounds, spec.maximized);
    let win = spec.bounds;
    let region = match dirty {
        Some(d) => win.intersect(d),
        None => win,
    }
    .clamp_to_bounds(out.width, out.height);

    if region.is_empty() {
        return metrics;
    }

    let face = Rgba8::new(0xc0, 0xc0, 0xc0, 255);
    let title_a = if spec.active {
        Rgba8::new(0x00, 0x00, 0x80, 255)
    } else {
        Rgba8::new(0x80, 0x80, 0x80, 255)
    };
    let title_b = if spec.active {
        Rgba8::new(0x10, 0x84, 0xd0, 255)
    } else {
        Rgba8::new(0xb5, 0xb5, 0xb5, 255)
    };

    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            if metrics.client_rect.contains(x, y) {
                continue;
            }
            if y >= win.y + metrics.border_left as i32
                && y < win.y + metrics.border_left as i32 + metrics.titlebar_height as i32
                && x >= win.x + metrics.border_left as i32
                && x < win.right() - metrics.border_right as i32
            {
                let t = ((x - win.x) as f32 / win.w.max(1) as f32).clamp(0.0, 1.0);
                out.set_pixel(x, y, title_a.lerp(title_b, t));
            } else {
                out.set_pixel(x, y, face);
            }
        }
    }

    metrics
}

/// Dispatch frame rendering by [`DwmStyle`].
pub fn render_window_frame(
    style: DwmStyle,
    backdrop: &Surface,
    out: &mut Surface,
    spec: &WindowFrameSpec,
    dirty: Option<Rect>,
    scratch: &mut BlurScratch,
) -> FrameMetrics {
    match style {
        DwmStyle::AeroGlass7 => render_aero_frame(backdrop, out, spec, dirty, scratch),
        DwmStyle::Acrylic10 => render_acrylic_frame(backdrop, out, spec, dirty, scratch),
        DwmStyle::Mica11 => render_mica_frame(backdrop, out, spec, dirty, scratch),
        DwmStyle::Classic => render_classic_frame(out, spec, dirty),
    }
}
