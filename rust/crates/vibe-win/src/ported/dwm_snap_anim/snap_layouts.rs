//! Exact Windows 11 Snap Layouts flyout (`udwm.dll` / `ShellExperienceHost`)
//! with strict Win11-only edition gating, per-zone hit-testing, work-area target
//! rect computation, and RGBA32 Mica card rendering.
//!
//! PORT-REF: udwm.dll:CSnapLayoutsFlyout:ComputeLayoutZones
//! PORT-REF: udwm.dll:CSnapLayoutsFlyout:RenderMicaCard

use super::anim::Rect;
use super::snap::{Rgba, WindowsEdition};

/// Corner radius in logical pixels for the Windows 11 Snap Layouts Mica card.
pub const SNAP_LAYOUTS_CARD_RADIUS_PX: i32 = 8;

/// Corner radius in logical pixels for each preview zone tile inside the flyout.
pub const SNAP_LAYOUTS_SLOT_RADIUS_PX: i32 = 4;

/// Default hover delay over the Maximize caption button before opening (ms).
pub const SNAP_LAYOUTS_HOVER_DELAY_MS: u32 = 500;

/// Windows 11 Light theme accent fill (`#0067C0`) for the hovered zone.
pub const WIN11_SNAP_ACCENT_LIGHT: Rgba = Rgba::new(0x00, 0x67, 0xC0, 0xFF);

/// Windows 11 Dark theme accent fill (`#60CDFF`) for the hovered zone.
pub const WIN11_SNAP_ACCENT_DARK: Rgba = Rgba::new(0x60, 0xCD, 0xFF, 0xFF);

/// Canonical Windows 11 Snap Layout templates displayed in the 3x2 Maximize hover flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapLayoutTemplate {
    /// 50% / 50% two-column split.
    Split5050,
    /// 66% / 33% asymmetric two-column split.
    Split6633,
    /// 33% / 33% / 33% three-column split.
    ThreeColumns,
    /// 1+2 right-stack: 50% left, 25% top-right, 25% bottom-right.
    OnePlusTwoRight,
    /// 2x2 four-quadrant grid (25% each).
    Quad2x2,
    /// 25% left, 50% center, 25% right.
    ThreeCenterWide,
}

impl SnapLayoutTemplate {
    /// All 6 canonical Windows 11 Snap Layout templates in flyout grid order.
    pub const ALL: [SnapLayoutTemplate; 6] = [
        Self::Split5050,
        Self::Split6633,
        Self::ThreeColumns,
        Self::OnePlusTwoRight,
        Self::Quad2x2,
        Self::ThreeCenterWide,
    ];

    /// Number of snap zones in this layout template.
    pub const fn zone_count(self) -> usize {
        match self {
            Self::Split5050 | Self::Split6633 => 2,
            Self::ThreeColumns | Self::OnePlusTwoRight | Self::ThreeCenterWide => 3,
            Self::Quad2x2 => 4,
        }
    }
}

/// Computes the exact work-area target rectangles for all zones in `template`,
/// strictly gated to `WindowsEdition::Win11`.
///
/// Returns `None` for Windows 10 and all earlier editions. Every returned rectangle
/// lies strictly within `work_area` (never overlapping the taskbar) and tiles
/// `work_area` with zero gaps and zero overlap.
pub fn snap_layout_target_rects(
    edition: WindowsEdition,
    template: SnapLayoutTemplate,
    work_area: Rect,
) -> Option<Vec<Rect>> {
    if !edition.supports_snap_layouts() {
        return None;
    }
    Some(compute_template_rects(template, work_area))
}

fn compute_template_rects(template: SnapLayoutTemplate, bounds: Rect) -> Vec<Rect> {
    let x = bounds.x;
    let y = bounds.y;
    let w = bounds.w.max(0);
    let h = bounds.h.max(0);

    match template {
        SnapLayoutTemplate::Split5050 => {
            let left_w = w / 2;
            let right_w = w - left_w;
            vec![
                Rect::new(x, y, left_w, h),
                Rect::new(x + left_w, y, right_w, h),
            ]
        }
        SnapLayoutTemplate::Split6633 => {
            let left_w = (w * 2) / 3;
            let right_w = w - left_w;
            vec![
                Rect::new(x, y, left_w, h),
                Rect::new(x + left_w, y, right_w, h),
            ]
        }
        SnapLayoutTemplate::ThreeColumns => {
            let col1 = w / 3;
            let col2 = w / 3;
            let col3 = w - col1 - col2;
            vec![
                Rect::new(x, y, col1, h),
                Rect::new(x + col1, y, col2, h),
                Rect::new(x + col1 + col2, y, col3, h),
            ]
        }
        SnapLayoutTemplate::OnePlusTwoRight => {
            let left_w = w / 2;
            let right_w = w - left_w;
            let top_h = h / 2;
            let bottom_h = h - top_h;
            vec![
                Rect::new(x, y, left_w, h),
                Rect::new(x + left_w, y, right_w, top_h),
                Rect::new(x + left_w, y + top_h, right_w, bottom_h),
            ]
        }
        SnapLayoutTemplate::Quad2x2 => {
            let left_w = w / 2;
            let right_w = w - left_w;
            let top_h = h / 2;
            let bottom_h = h - top_h;
            vec![
                Rect::new(x, y, left_w, top_h),
                Rect::new(x + left_w, y, right_w, top_h),
                Rect::new(x, y + top_h, left_w, bottom_h),
                Rect::new(x + left_w, y + top_h, right_w, bottom_h),
            ]
        }
        SnapLayoutTemplate::ThreeCenterWide => {
            let left_w = w / 4;
            let center_w = w / 2;
            let right_w = w - left_w - center_w;
            vec![
                Rect::new(x, y, left_w, h),
                Rect::new(x + left_w, y, center_w, h),
                Rect::new(x + left_w + center_w, y, right_w, h),
            ]
        }
    }
}

fn clamp_rect_to_work_area(rect: Rect, work_area: Rect) -> Rect {
    let w = rect.w.min(work_area.w).max(0);
    let h = rect.h.min(work_area.h).max(0);
    let max_x = work_area.right().saturating_sub(w).max(work_area.x);
    let max_y = work_area.bottom().saturating_sub(h).max(work_area.y);
    Rect::new(
        rect.x.clamp(work_area.x, max_x),
        rect.y.clamp(work_area.y, max_y),
        w,
        h,
    )
}

/// One interactive zone tile inside a Windows 11 Snap Layouts flyout thumbnail.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapLayoutZoneRect {
    pub template: SnapLayoutTemplate,
    pub zone_index: usize,
    /// Hit-testable preview tile rectangle in screen coordinates.
    pub preview_rect: Rect,
    /// Exact work-area target rectangle applied when this zone is clicked.
    pub target_rect: Rect,
}

/// One template thumbnail grid inside the Snap Layouts flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapLayoutTemplateGrid {
    pub template: SnapLayoutTemplate,
    pub bounds: Rect,
    pub zones: Vec<SnapLayoutZoneRect>,
}

/// Windows 11 Maximize-hover Snap Layouts flyout controller.
#[derive(Debug, Clone, Default)]
pub struct DwmSnapLayoutsFlyout {
    pub open: bool,
    pub hover_delay_ms: u32,
    hover_elapsed_ms: u32,
    pub popup_rect: Rect,
    pub hovered_zone: Option<(SnapLayoutTemplate, usize)>,
    pub grids: Vec<SnapLayoutTemplateGrid>,
}

impl DwmSnapLayoutsFlyout {
    pub fn new() -> Self {
        Self {
            open: false,
            hover_delay_ms: SNAP_LAYOUTS_HOVER_DELAY_MS,
            hover_elapsed_ms: 0,
            popup_rect: Rect::default(),
            hovered_zone: None,
            grids: Vec::new(),
        }
    }

    /// Opens a Snap Layouts flyout immediately anchored below `maximize_button`,
    /// strictly gated to `WindowsEdition::Win11`.
    ///
    /// Returns `None` for Windows 10 and all earlier editions.
    pub fn try_open(
        edition: WindowsEdition,
        maximize_button: Rect,
        work_area: Rect,
    ) -> Option<Self> {
        if !edition.supports_snap_layouts() {
            return None;
        }
        let mut flyout = Self::new();
        flyout.populate(maximize_button, work_area);
        Some(flyout)
    }

    /// Advances hover dwell time while the cursor rests over a window's Maximize button.
    ///
    /// Strictly gated to `WindowsEdition::Win11`: returns `false` and closes the flyout
    /// on Windows 10 and all earlier editions.
    pub fn on_maximize_hover(
        &mut self,
        edition: WindowsEdition,
        maximize_button: Rect,
        work_area: Rect,
        dt_ms: u32,
    ) -> bool {
        if !edition.supports_snap_layouts() {
            self.close();
            return false;
        }
        if self.open {
            return true;
        }
        self.hover_elapsed_ms = self.hover_elapsed_ms.saturating_add(dt_ms);
        if self.hover_elapsed_ms >= self.hover_delay_ms {
            self.populate(maximize_button, work_area);
            return true;
        }
        false
    }

    fn populate(&mut self, maximize_button: Rect, work_area: Rect) {
        const COLS: i32 = 3;
        const ROWS: i32 = 2;
        const THUMB_W: i32 = 88;
        const THUMB_H: i32 = 54;
        const GAP: i32 = 12;
        const PAD: i32 = 12;
        const INNER_GAP: i32 = 3;

        let popup_w = PAD * 2 + COLS * THUMB_W + (COLS - 1) * GAP;
        let popup_h = PAD * 2 + ROWS * THUMB_H + (ROWS - 1) * GAP;

        let raw_popup = Rect::new(
            maximize_button.right() - popup_w,
            maximize_button.bottom() + 4,
            popup_w,
            popup_h,
        );
        let popup_rect = clamp_rect_to_work_area(raw_popup, work_area);

        let mut grids = Vec::with_capacity(SnapLayoutTemplate::ALL.len());
        for (idx, &template) in SnapLayoutTemplate::ALL.iter().enumerate() {
            let col = (idx as i32) % COLS;
            let row = (idx as i32) / COLS;
            let gx = popup_rect.x + PAD + col * (THUMB_W + GAP);
            let gy = popup_rect.y + PAD + row * (THUMB_H + GAP);
            let grid_bounds = Rect::new(gx, gy, THUMB_W, THUMB_H);

            let target_rects = compute_template_rects(template, work_area);
            let preview_rects = compute_template_rects(template, grid_bounds);

            let zones = target_rects
                .into_iter()
                .zip(preview_rects)
                .enumerate()
                .map(|(zone_index, (target_rect, raw_prev))| {
                    let preview_rect = Rect::new(
                        raw_prev.x + INNER_GAP / 2,
                        raw_prev.y + INNER_GAP / 2,
                        (raw_prev.w - INNER_GAP).max(4),
                        (raw_prev.h - INNER_GAP).max(4),
                    );
                    SnapLayoutZoneRect {
                        template,
                        zone_index,
                        preview_rect,
                        target_rect,
                    }
                })
                .collect();

            grids.push(SnapLayoutTemplateGrid {
                template,
                bounds: grid_bounds,
                zones,
            });
        }

        self.open = true;
        self.popup_rect = popup_rect;
        self.hovered_zone = None;
        self.grids = grids;
    }

    /// Pure hit-test returning the zone at `(x, y)` without mutating hover state.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<SnapLayoutZoneRect> {
        if !self.open {
            return None;
        }
        for grid in &self.grids {
            for &zone in &grid.zones {
                if zone.preview_rect.contains(x, y) {
                    return Some(zone);
                }
            }
        }
        None
    }

    /// Updates `hovered_zone` for pointer coordinates `(x, y)`.
    pub fn on_pointer_move(&mut self, x: i32, y: i32) -> Option<(SnapLayoutTemplate, usize)> {
        if let Some(zone) = self.hit_test(x, y) {
            self.hovered_zone = Some((zone.template, zone.zone_index));
            return self.hovered_zone;
        }
        self.hovered_zone = None;
        None
    }

    /// Commits the currently hovered zone, closes the flyout, and returns the exact
    /// work-area target rectangle.
    pub fn commit_hovered(&mut self) -> Option<Rect> {
        let (template, zone_index) = self.hovered_zone?;
        let target = self
            .grids
            .iter()
            .find(|g| g.template == template)
            .and_then(|g| g.zones.get(zone_index))
            .map(|z| z.target_rect)?;
        self.close();
        Some(target)
    }

    /// Renders this flyout as an RGBA32 Mica card with 8 px rounded corners, subtle 1 px
    /// border, and hovered zone accent fill (`#0067C0` light / `#60CDFF` dark).
    ///
    /// Strictly gated to `WindowsEdition::Win11`: returns `None` and writes zero pixels
    /// for Windows 10 and all earlier editions, or when the flyout is closed.
    pub fn render_rgba32(
        &self,
        rgba: &mut [u8],
        width: u32,
        height: u32,
        edition: WindowsEdition,
        dark_mode: bool,
    ) -> Option<Rect> {
        render_snap_layouts_flyout_rgba32(self, rgba, width, height, edition, dark_mode)
    }

    /// Closes the flyout and clears hover state.
    pub fn close(&mut self) {
        self.open = false;
        self.hover_elapsed_ms = 0;
        self.hovered_zone = None;
        self.grids.clear();
    }
}

/// Renders an open [`DwmSnapLayoutsFlyout`] into an RGBA32 (`[R, G, B, A]`) framebuffer.
///
/// Strictly gated to `WindowsEdition::Win11`: returns `None` and leaves `rgba` untouched
/// on Windows 10 and all earlier editions.
pub fn render_snap_layouts_flyout_rgba32(
    flyout: &DwmSnapLayoutsFlyout,
    rgba: &mut [u8],
    width: u32,
    height: u32,
    edition: WindowsEdition,
    dark_mode: bool,
) -> Option<Rect> {
    if !edition.supports_snap_layouts() || !flyout.open || flyout.grids.is_empty() {
        return None;
    }
    if width == 0 || height == 0 || flyout.popup_rect.is_empty() {
        return None;
    }
    let expected_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))?;
    if rgba.len() < expected_len {
        return None;
    }

    let (card_bg, card_border, slot_bg, slot_border, hover_fill, hover_border) = if dark_mode {
        (
            Rgba::new(0x2C, 0x2C, 0x2C, 244),
            Rgba::new(0xFF, 0xFF, 0xFF, 32),
            Rgba::new(0x42, 0x42, 0x42, 255),
            Rgba::new(0x7A, 0x7A, 0x7A, 255),
            WIN11_SNAP_ACCENT_DARK,
            Rgba::new(0xFF, 0xFF, 0xFF, 220),
        )
    } else {
        (
            Rgba::new(0xF3, 0xF3, 0xF3, 244),
            Rgba::new(0x00, 0x00, 0x00, 34),
            Rgba::new(0xE2, 0xE2, 0xE2, 255),
            Rgba::new(0x8A, 0x8A, 0x8A, 255),
            WIN11_SNAP_ACCENT_LIGHT,
            Rgba::new(0xFF, 0xFF, 0xFF, 200),
        )
    };

    draw_rounded_card_rgba32(
        rgba,
        width,
        height,
        flyout.popup_rect,
        SNAP_LAYOUTS_CARD_RADIUS_PX as f32,
        card_bg,
        card_border,
    );

    for grid in &flyout.grids {
        for zone in &grid.zones {
            let is_hovered = flyout.hovered_zone == Some((zone.template, zone.zone_index));
            let (fill, border) = if is_hovered {
                (hover_fill, hover_border)
            } else {
                (slot_bg, slot_border)
            };
            draw_rounded_card_rgba32(
                rgba,
                width,
                height,
                zone.preview_rect,
                SNAP_LAYOUTS_SLOT_RADIUS_PX as f32,
                fill,
                border,
            );
        }
    }

    Some(flyout.popup_rect)
}

#[inline]
fn rounded_box_sdf(px: f32, py: f32, cx: f32, cy: f32, hx: f32, hy: f32, r: f32) -> f32 {
    let qx = (px - cx).abs() - (hx - r);
    let qy = (py - cy).abs() - (hy - r);
    let out_x = qx.max(0.0);
    let out_y = qy.max(0.0);
    let outside = (out_x * out_x + out_y * out_y).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - r
}

#[inline]
fn blend_pixel_rgba32(
    rgba: &mut [u8],
    width: u32,
    x: i32,
    y: i32,
    src: Rgba,
    coverage: f32,
) {
    if coverage <= 0.0 {
        return;
    }
    let a = ((src.a as f32) * coverage).round().clamp(0.0, 255.0) as u32;
    if a == 0 {
        return;
    }
    let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
    if a == 255 {
        rgba[idx] = src.r;
        rgba[idx + 1] = src.g;
        rgba[idx + 2] = src.b;
        rgba[idx + 3] = 255;
        return;
    }
    let inv = 255 - a;
    rgba[idx] = ((src.r as u32 * a + rgba[idx] as u32 * inv + 127) / 255) as u8;
    rgba[idx + 1] = ((src.g as u32 * a + rgba[idx + 1] as u32 * inv + 127) / 255) as u8;
    rgba[idx + 2] = ((src.b as u32 * a + rgba[idx + 2] as u32 * inv + 127) / 255) as u8;
    rgba[idx + 3] = (a + (rgba[idx + 3] as u32 * inv + 127) / 255).min(255) as u8;
}

fn draw_rounded_card_rgba32(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radius: f32,
    fill: Rgba,
    border: Rgba,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;
    let cx = rect.x as f32 + hx;
    let cy = rect.y as f32 + hy;
    let r = radius.clamp(0.0, hx.min(hy));

    for py in y0..y1 {
        let fy = py as f32 + 0.5;
        for px in x0..x1 {
            let fx = px as f32 + 0.5;
            let sdf = rounded_box_sdf(fx, fy, cx, cy, hx, hy, r);
            if sdf >= 0.5 {
                continue;
            }
            let outer_cov = (0.5 - sdf).clamp(0.0, 1.0);
            blend_pixel_rgba32(rgba, width, px, py, fill, outer_cov);

            let inner_cov = (-0.5 - sdf).clamp(0.0, 1.0);
            let border_cov = (outer_cov - inner_cov).clamp(0.0, 1.0);
            if border_cov > 0.0 {
                blend_pixel_rgba32(rgba, width, px, py, border, border_cov);
            }
        }
    }
}
