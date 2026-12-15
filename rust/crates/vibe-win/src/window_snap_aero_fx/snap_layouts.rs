//! Windows 11 Snap Layouts flyout triggered by hovering the Maximize caption button.
//! Implements all 6 authentic layout grids with Win11-only edition gating,
//! hover zone hit-testing, click-to-snap, and RGBA32 Mica card rendering.

use super::types::{
    ManagedWindow, Point, Rect, SnapLayoutKind, SnapZone, WinEdition, WindowId, WindowState,
};

/// Corner radius in logical pixels for the Windows 11 Snap Layouts Mica card.
pub const SNAP_LAYOUTS_CARD_RADIUS_PX: i32 = 8;

/// Corner radius in logical pixels for each preview zone tile inside the flyout.
pub const SNAP_LAYOUTS_SLOT_RADIUS_PX: i32 = 4;

/// Windows 11 Light theme accent fill (`#0067C0`) for the hovered Snap Layout zone.
pub const WIN11_SNAP_ACCENT_LIGHT: [u8; 4] = [0x00, 0x67, 0xC0, 0xFF];

/// Windows 11 Dark theme accent fill (`#60CDFF`) for the hovered Snap Layout zone.
pub const WIN11_SNAP_ACCENT_DARK: [u8; 4] = [0x60, 0xCD, 0xFF, 0xFF];

/// Compute the desktop work-area rectangles for every slot in a Snap Layout grid.
/// All returned rectangles partition `work_area` with zero overlap and never
/// extend outside `work_area` (preserving taskbar exclusion).
pub fn layout_slot_rects(kind: SnapLayoutKind, work_area: Rect) -> Vec<Rect> {
    let x = work_area.x;
    let y = work_area.y;
    let w = work_area.width.max(0);
    let h = work_area.height.max(0);

    match kind {
        SnapLayoutKind::TwoEqual => {
            let left_w = w / 2;
            let right_w = w - left_w;
            vec![
                Rect::new(x, y, left_w, h),
                Rect::new(x + left_w, y, right_w, h),
            ]
        }
        SnapLayoutKind::TwoAsymmetric => {
            // 66% / 33% (2/3 and 1/3)
            let left_w = (w * 2) / 3;
            let right_w = w - left_w;
            vec![
                Rect::new(x, y, left_w, h),
                Rect::new(x + left_w, y, right_w, h),
            ]
        }
        SnapLayoutKind::ThreeColumns => {
            // 33% / 33% / 33%
            let col1 = w / 3;
            let col2 = w / 3;
            let col3 = w - col1 - col2;
            vec![
                Rect::new(x, y, col1, h),
                Rect::new(x + col1, y, col2, h),
                Rect::new(x + col1 + col2, y, col3, h),
            ]
        }
        SnapLayoutKind::HalfAndTwoQuarters => {
            // 50% left, 25% top-right, 25% bottom-right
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
        SnapLayoutKind::FourQuadrants => {
            // 25% / 25% / 25% / 25%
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
        SnapLayoutKind::ThreeCenterWide => {
            // 25% / 50% / 25%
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

/// Edition-gated wrapper around [`layout_slot_rects`].
/// Strictly returns `None` for Windows 10 and all earlier editions; only
/// `WinEdition::Win11` returns the Snap Layout slot rectangles.
pub fn layout_slot_rects_for_edition(
    edition: WinEdition,
    kind: SnapLayoutKind,
    work_area: Rect,
) -> Option<Vec<Rect>> {
    if !edition.supports_snap_layouts() {
        return None;
    }
    Some(layout_slot_rects(kind, work_area))
}

/// One interactive zone inside the Snap Layouts popup preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapLayoutSlot {
    pub layout: SnapLayoutKind,
    pub slot_index: usize,
    /// Clickable rectangle inside the flyout popup (screen coordinates).
    pub preview_rect: Rect,
    /// Actual desktop rectangle applied when the user clicks this slot.
    pub work_area_rect: Rect,
}

/// One of the 6 layout thumbnails inside the Snap Layouts flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapLayoutGrid {
    pub kind: SnapLayoutKind,
    pub bounds: Rect,
    pub slots: Vec<SnapLayoutSlot>,
}

/// Windows 11 Snap Layouts flyout state machine.
#[derive(Debug, Clone)]
pub struct SnapLayoutsFlyout {
    pub open: bool,
    /// Hover duration over the Maximize button before opening (default 500ms).
    pub hover_delay_ms: u32,
    hover_elapsed_ms: u32,
    pub anchor_window: Option<WindowId>,
    pub popup_rect: Rect,
    pub hovered_slot: Option<(SnapLayoutKind, usize)>,
    pub grids: Vec<SnapLayoutGrid>,
}

impl Default for SnapLayoutsFlyout {
    fn default() -> Self {
        Self::new()
    }
}

impl SnapLayoutsFlyout {
    pub fn new() -> Self {
        Self {
            open: false,
            hover_delay_ms: 500,
            hover_elapsed_ms: 0,
            anchor_window: None,
            popup_rect: Rect::default(),
            hovered_slot: None,
            grids: Vec::new(),
        }
    }

    /// Feed hover time while the cursor rests on a window's Maximize button.
    /// Returns true once the flyout is open (Windows 11 only).
    pub fn on_maximize_hover(
        &mut self,
        window_id: WindowId,
        button_rect: Rect,
        work_area: Rect,
        dt_ms: u32,
        edition: WinEdition,
    ) -> bool {
        if !edition.supports_snap_layouts() {
            self.close();
            return false;
        }

        if self.open && self.anchor_window == Some(window_id) {
            return true;
        }

        if self.anchor_window != Some(window_id) {
            self.anchor_window = Some(window_id);
            self.hover_elapsed_ms = 0;
        }

        self.hover_elapsed_ms = self.hover_elapsed_ms.saturating_add(dt_ms);
        if self.hover_elapsed_ms >= self.hover_delay_ms {
            self.open_at(window_id, button_rect, work_area);
            return true;
        }

        false
    }

    /// Open the flyout immediately anchored below `button_rect`, strictly gated to Windows 11.
    /// Returns `None` (and ensures the flyout stays closed) for Win10 and all earlier editions.
    pub fn open_for_edition(
        &mut self,
        window_id: WindowId,
        button_rect: Rect,
        work_area: Rect,
        edition: WinEdition,
    ) -> Option<Rect> {
        if !edition.supports_snap_layouts() {
            self.close();
            return None;
        }
        self.open_at(window_id, button_rect, work_area);
        Some(self.popup_rect)
    }

    /// Open the flyout immediately anchored below `button_rect`.
    pub fn open_at(&mut self, window_id: WindowId, button_rect: Rect, work_area: Rect) {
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
            button_rect.right() - popup_w,
            button_rect.bottom() + 4,
            popup_w,
            popup_h,
        );
        let popup_rect = raw_popup.clamp_to(work_area);

        let mut grids = Vec::with_capacity(6);
        for (idx, &kind) in SnapLayoutKind::ALL.iter().enumerate() {
            let col = (idx as i32) % COLS;
            let row = (idx as i32) / COLS;
            let gx = popup_rect.x + PAD + col * (THUMB_W + GAP);
            let gy = popup_rect.y + PAD + row * (THUMB_H + GAP);
            let grid_bounds = Rect::new(gx, gy, THUMB_W, THUMB_H);

            let target_rects = layout_slot_rects(kind, work_area);
            let preview_rects = layout_slot_rects(kind, grid_bounds);

            let slots = target_rects
                .into_iter()
                .zip(preview_rects)
                .enumerate()
                .map(|(slot_index, (work_area_rect, raw_prev))| {
                    // Inset each preview slot slightly to leave a crisp visual gap.
                    let preview_rect = Rect::new(
                        raw_prev.x + INNER_GAP / 2,
                        raw_prev.y + INNER_GAP / 2,
                        (raw_prev.width - INNER_GAP).max(4),
                        (raw_prev.height - INNER_GAP).max(4),
                    );
                    SnapLayoutSlot {
                        layout: kind,
                        slot_index,
                        preview_rect,
                        work_area_rect,
                    }
                })
                .collect();

            grids.push(SnapLayoutGrid {
                kind,
                bounds: grid_bounds,
                slots,
            });
        }

        self.open = true;
        self.anchor_window = Some(window_id);
        self.popup_rect = popup_rect;
        self.hovered_slot = None;
        self.grids = grids;
    }

    /// Pure hit-test returning the slot under `pt` without mutating hover state.
    pub fn hit_test(&self, pt: Point) -> Option<SnapLayoutSlot> {
        if !self.open {
            return None;
        }
        for grid in &self.grids {
            for &slot in &grid.slots {
                if slot.preview_rect.contains_point(pt) {
                    return Some(slot);
                }
            }
        }
        None
    }

    /// Look up the exact work-area target rectangle for a given `(kind, slot_index)`.
    pub fn target_rect_for_slot(&self, kind: SnapLayoutKind, slot_index: usize) -> Option<Rect> {
        self.grids
            .iter()
            .find(|g| g.kind == kind)
            .and_then(|g| g.slots.get(slot_index))
            .map(|s| s.work_area_rect)
    }

    /// Update the highlighted zone based on pointer position inside the flyout.
    pub fn on_pointer_move(&mut self, pt: Point) -> Option<(SnapLayoutKind, usize)> {
        if let Some(slot) = self.hit_test(pt) {
            self.hovered_slot = Some((slot.layout, slot.slot_index));
            return self.hovered_slot;
        }
        self.hovered_slot = None;
        None
    }

    /// Snap `win` into the currently hovered slot and close the flyout.
    /// Returns the applied rectangle if a slot was hovered.
    pub fn click_hovered(&mut self, win: &mut ManagedWindow) -> Option<Rect> {
        let (kind, slot_index) = self.hovered_slot?;
        let slot = self
            .grids
            .iter()
            .find(|g| g.kind == kind)
            .and_then(|g| g.slots.get(slot_index))
            .copied()?;

        win.capture_restore_bounds_if_normal();
        win.bounds = slot.work_area_rect;
        win.state = WindowState::Snapped(SnapZone::CustomSlot {
            layout: kind,
            slot_index,
            rect: slot.work_area_rect,
        });
        self.close();
        Some(slot.work_area_rect)
    }

    /// Render the Windows 11 Snap Layouts Mica card into an RGBA32 (`[R, G, B, A]`) framebuffer.
    ///
    /// Strictly gated to `WinEdition::Win11`: returns `None` and writes zero pixels on
    /// Windows 10 and all earlier editions, or when the flyout is closed.
    pub fn render_rgba32(
        &self,
        rgba: &mut [u8],
        width: u32,
        height: u32,
        edition: WinEdition,
        dark_mode: bool,
    ) -> Option<Rect> {
        render_snap_layouts_flyout_rgba32(self, rgba, width, height, edition, dark_mode)
    }

    /// Close the flyout and reset hover tracking.
    pub fn close(&mut self) {
        self.open = false;
        self.hover_elapsed_ms = 0;
        self.hovered_slot = None;
        self.anchor_window = None;
        self.grids.clear();
    }
}

/// Render an open Windows 11 Snap Layouts flyout as a crisp RGBA32 Mica card with
/// 8 px rounded corners, subtle 1 px border, 4 px rounded preview zone tiles, and
/// Win11 accent fill (`#0067C0` light / `#60CDFF` dark) on the hovered zone.
///
/// Strictly gated to `WinEdition::Win11`: returns `None` and leaves `rgba` untouched
/// on Windows 10 and all earlier editions.
pub fn render_snap_layouts_flyout_rgba32(
    flyout: &SnapLayoutsFlyout,
    rgba: &mut [u8],
    width: u32,
    height: u32,
    edition: WinEdition,
    dark_mode: bool,
) -> Option<Rect> {
    if !edition.supports_snap_layouts() || !flyout.open || flyout.grids.is_empty() {
        return None;
    }
    if width == 0 || height == 0 || flyout.popup_rect.width <= 0 || flyout.popup_rect.height <= 0 {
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
            [0x2C, 0x2C, 0x2C, 244],
            [0xFF, 0xFF, 0xFF, 32],
            [0x42, 0x42, 0x42, 255],
            [0x7A, 0x7A, 0x7A, 255],
            WIN11_SNAP_ACCENT_DARK,
            [0xFF, 0xFF, 0xFF, 220],
        )
    } else {
        (
            [0xF3, 0xF3, 0xF3, 244],
            [0x00, 0x00, 0x00, 34],
            [0xE2, 0xE2, 0xE2, 255],
            [0x8A, 0x8A, 0x8A, 255],
            WIN11_SNAP_ACCENT_LIGHT,
            [0xFF, 0xFF, 0xFF, 200],
        )
    };

    // 8 px rounded Mica card surface + subtle 1 px border.
    draw_rounded_card_rgba32(
        rgba,
        width,
        height,
        flyout.popup_rect,
        SNAP_LAYOUTS_CARD_RADIUS_PX as f32,
        card_bg,
        card_border,
    );

    // Zone preview tiles with 4 px rounded corners and accent fill on hovered zone.
    for grid in &flyout.grids {
        for slot in &grid.slots {
            let is_hovered = flyout.hovered_slot == Some((slot.layout, slot.slot_index));
            let (fill, border) = if is_hovered {
                (hover_fill, hover_border)
            } else {
                (slot_bg, slot_border)
            };
            draw_rounded_card_rgba32(
                rgba,
                width,
                height,
                slot.preview_rect,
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
    src: [u8; 4],
    coverage: f32,
) {
    if coverage <= 0.0 {
        return;
    }
    let a = ((src[3] as f32) * coverage).round().clamp(0.0, 255.0) as u32;
    if a == 0 {
        return;
    }
    let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
    if a == 255 {
        rgba[idx] = src[0];
        rgba[idx + 1] = src[1];
        rgba[idx + 2] = src[2];
        rgba[idx + 3] = 255;
        return;
    }
    let inv = 255 - a;
    rgba[idx] = ((src[0] as u32 * a + rgba[idx] as u32 * inv + 127) / 255) as u8;
    rgba[idx + 1] = ((src[1] as u32 * a + rgba[idx + 1] as u32 * inv + 127) / 255) as u8;
    rgba[idx + 2] = ((src[2] as u32 * a + rgba[idx + 2] as u32 * inv + 127) / 255) as u8;
    rgba[idx + 3] = (a + (rgba[idx + 3] as u32 * inv + 127) / 255).min(255) as u8;
}

fn draw_rounded_card_rgba32(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    radius: f32,
    fill: [u8; 4],
    border: [u8; 4],
) {
    if rect.width <= 0 || rect.height <= 0 {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }

    let hx = rect.width as f32 * 0.5;
    let hy = rect.height as f32 * 0.5;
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

            // Subtle 1 px border ring along the outer edge of the rounded rectangle.
            let inner_cov = (-0.5 - sdf).clamp(0.0, 1.0);
            let border_cov = (outer_cov - inner_cov).clamp(0.0, 1.0);
            if border_cov > 0.0 {
                blend_pixel_rgba32(rgba, width, px, py, border, border_cov);
            }
        }
    }
}
