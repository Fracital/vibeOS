//! Windows 11 Snap Layouts flyout triggered by hovering the Maximize caption button.
//! Implements all 6 authentic layout grids with hover zone hit-testing and click-to-snap.

use super::types::{ManagedWindow, Point, Rect, SnapLayoutKind, SnapZone, WinEdition, WindowId, WindowState};

/// Compute the desktop work-area rectangles for every slot in a Snap Layout grid.
pub fn layout_slot_rects(kind: SnapLayoutKind, work_area: Rect) -> Vec<Rect> {
    let x = work_area.x;
    let y = work_area.y;
    let w = work_area.width;
    let h = work_area.height;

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

    /// Update the highlighted zone based on pointer position inside the flyout.
    pub fn on_pointer_move(&mut self, pt: Point) -> Option<(SnapLayoutKind, usize)> {
        if !self.open {
            return None;
        }
        for grid in &self.grids {
            for slot in &grid.slots {
                if slot.preview_rect.contains_point(pt) {
                    self.hovered_slot = Some((slot.layout, slot.slot_index));
                    return self.hovered_slot;
                }
            }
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

    /// Close the flyout and reset hover tracking.
    pub fn close(&mut self) {
        self.open = false;
        self.hover_elapsed_ms = 0;
        self.hovered_slot = None;
        self.anchor_window = None;
        self.grids.clear();
    }
}
