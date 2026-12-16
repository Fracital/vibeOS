// PORT-REF: dwm.exe:c_ref/dwm_win81.c:CWin81DesktopManager
// PORT-REF: uDWM.dll:c_ref/dwm_win81.c:dwm_win81_apply_split_ratio
// PORT-REF: uDWM.dll:c_ref/dwm_win81.c:dwm_win81_detect_vertical_pair
// PORT-REF: uDWM.dll:c_ref/dwm_win81.c:dwm_win81_drag_vertical_pair

//! 1:1 Rust port of Windows 8.1 `dwm.exe` / `uDWM.dll` compositor and Metro
//! variable-ratio split-screen window manager.
//!
//! Features:
//! - Authentic Windows 8.1 Metro flat frame metrics (0px corner radius, 1px border,
//!   centered 30px titlebar text, 28x20 min/max buttons, 45x20 `#C75050` close button,
//!   22px draggable split divider gutter with 3-dot grip handle, zero Aero glass blur).
//! - Variable-ratio side-by-side Snap (50/50, 30/70, 70/30, and free continuous drag)
//!   plus Maximize snap.
//! - Automatic split-screen border detection (within `<= 8px` snap tolerance or 22px
//!   Metro divider gutter) and synchronized two-window divider drag enforcing minimum
//!   pane dimensions and work-area bounds.
//! - Magnetic border docking when dragging a free window flush against another window.

#![forbid(unsafe_code)]

/// Integer rectangle in desktop client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win81Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Win81Rect {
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
        self.w > 0
            && self.h > 0
            && px >= self.x
            && px < self.x + self.w
            && py >= self.y
            && py < self.y + self.h
    }
}

/// Authentic Windows 8.1 Metro DWM frame metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win81FrameMetrics {
    pub corner_radius_px: i32,
    pub border_thickness_px: i32,
    pub titlebar_height_px: i32,
    pub title_centered: bool,
    pub min_btn_width_px: i32,
    pub min_btn_height_px: i32,
    pub max_btn_width_px: i32,
    pub max_btn_height_px: i32,
    pub close_btn_width_px: i32,
    pub close_btn_height_px: i32,
    pub close_btn_bg_rgb: u32,
    pub close_btn_hover_rgb: u32,
    pub divider_gutter_width_px: i32,
    pub divider_bg_rgb: u32,
    pub divider_dot_rgb: u32,
    pub snap_border_tolerance_px: i32,
    pub aero_glass_blur: bool,
}

impl Win81FrameMetrics {
    pub const AUTHENTIC: Self = Self {
        corner_radius_px: 0,
        border_thickness_px: 1,
        titlebar_height_px: 30,
        title_centered: true,
        min_btn_width_px: 28,
        min_btn_height_px: 20,
        max_btn_width_px: 28,
        max_btn_height_px: 20,
        close_btn_width_px: 45,
        close_btn_height_px: 20,
        close_btn_bg_rgb: 0xC75050,
        close_btn_hover_rgb: 0xE04343,
        divider_gutter_width_px: 22,
        divider_bg_rgb: 0x1F1F1F,
        divider_dot_rgb: 0xFFFFFF,
        snap_border_tolerance_px: 8,
        aero_glass_blur: false,
    };
}

/// Active snap state for a Windows 8.1 window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win81SnapZone {
    None,
    Left,
    Right,
    Maximized,
}

/// Preset or continuous variable split ratio in Windows 8.1 Metro Snap.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Win81SplitRatio {
    FiftyFifty,
    ThirtySeventy,
    SeventyThirty,
    Custom(f32),
}

impl Win81SplitRatio {
    pub fn as_fraction(self) -> f32 {
        match self {
            Self::FiftyFifty => 0.50,
            Self::ThirtySeventy => 0.30,
            Self::SeventyThirty => 0.70,
            Self::Custom(r) => r.clamp(0.15, 0.85),
        }
    }
}

/// Axis of a detected shared split-screen border between two windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win81SplitAxis {
    Vertical,
    Horizontal,
}

/// Tracked top-level window managed by `DwmWin81Compositor`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81Window {
    pub id: u32,
    pub rect: Win81Rect,
    pub restore_rect: Win81Rect,
    pub min_width: i32,
    pub min_height: i32,
    pub visible: bool,
    pub minimized: bool,
    pub snap_zone: Win81SnapZone,
    pub z_order: u32,
}

impl Win81Window {
    pub fn new(id: u32, rect: Win81Rect) -> Self {
        Self {
            id,
            rect,
            restore_rect: rect,
            min_width: 320,
            min_height: 200,
            visible: true,
            minimized: false,
            snap_zone: Win81SnapZone::None,
            z_order: id,
        }
    }

    pub fn with_min_size(mut self, min_width: i32, min_height: i32) -> Self {
        self.min_width = min_width.max(64);
        self.min_height = min_height.max(64);
        self
    }
}

/// Detected paired split-screen relationship between two adjacent windows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Win81SplitPair {
    pub first_id: u32,
    pub second_id: u32,
    pub axis: Win81SplitAxis,
    pub divider_pos: i32,
    pub gutter_width: i32,
    pub gutter_rect: Win81Rect,
    pub ratio: f32,
}

/// Active synchronized divider drag session.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Win81DividerDrag {
    pub pair: Win81SplitPair,
    pub start_pointer: (i32, i32),
    pub current_pos: i32,
}

/// Exact Windows 8.1 `dwm.exe` / `uDWM.dll` compositor state machine.
#[derive(Debug, Clone)]
pub struct DwmWin81Compositor {
    pub work_area: Win81Rect,
    pub metrics: Win81FrameMetrics,
    pub windows: Vec<Win81Window>,
    pub active_divider_drag: Option<Win81DividerDrag>,
}

impl DwmWin81Compositor {
    /// Creates a new Windows 8.1 DWM compositor for the given desktop work area.
    pub fn new(work_area: Win81Rect) -> Self {
        Self {
            work_area,
            metrics: Win81FrameMetrics::AUTHENTIC,
            windows: Vec::new(),
            active_divider_drag: None,
        }
    }

    /// Registers or replaces a window in the compositor.
    pub fn register_window(&mut self, win: Win81Window) {
        if let Some(slot) = self.windows.iter_mut().find(|w| w.id == win.id) {
            *slot = win;
        } else {
            self.windows.push(win);
        }
    }

    /// Removes a window from the compositor and cancels any active drag referencing it.
    pub fn unregister_window(&mut self, id: u32) -> bool {
        if let Some(drag) = self.active_divider_drag {
            if drag.pair.first_id == id || drag.pair.second_id == id {
                self.active_divider_drag = None;
            }
        }
        let before = self.windows.len();
        self.windows.retain(|w| w.id != id);
        self.windows.len() != before
    }

    pub fn window(&self, id: u32) -> Option<&Win81Window> {
        self.windows.iter().find(|w| w.id == id)
    }

    pub fn window_mut(&mut self, id: u32) -> Option<&mut Win81Window> {
        self.windows.iter_mut().find(|w| w.id == id)
    }

    /// Computes the preview snap rectangle for a window dragged to `(cursor_x, cursor_y)`.
    pub fn preview_snap_rect(&self, cursor_x: i32, cursor_y: i32) -> Option<(Win81SnapZone, Win81Rect)> {
        let wa = self.work_area;
        let edge = 12;
        if cursor_y <= wa.y + edge {
            return Some((Win81SnapZone::Maximized, wa));
        }
        let half_w = (wa.w - self.metrics.divider_gutter_width_px).max(2) / 2;
        if cursor_x <= wa.x + edge {
            return Some((
                Win81SnapZone::Left,
                Win81Rect::new(wa.x, wa.y, half_w, wa.h),
            ));
        }
        if cursor_x >= wa.right() - edge {
            let right_x = wa.x + half_w + self.metrics.divider_gutter_width_px;
            let right_w = (wa.right() - right_x).max(1);
            return Some((
                Win81SnapZone::Right,
                Win81Rect::new(right_x, wa.y, right_w, wa.h),
            ));
        }
        None
    }

    /// Snaps a single window to `Left`, `Right`, `Maximized`, or restores on `None`.
    pub fn snap_window(&mut self, id: u32, zone: Win81SnapZone) -> bool {
        let wa = self.work_area;
        let gutter = self.metrics.divider_gutter_width_px;
        let Some(win) = self.window_mut(id) else {
            return false;
        };
        if win.snap_zone == Win81SnapZone::None && zone != Win81SnapZone::None {
            win.restore_rect = win.rect;
        }
        match zone {
            Win81SnapZone::None => {
                win.rect = win.restore_rect;
                win.snap_zone = Win81SnapZone::None;
            }
            Win81SnapZone::Maximized => {
                win.rect = wa;
                win.snap_zone = Win81SnapZone::Maximized;
            }
            Win81SnapZone::Left => {
                let half_w = ((wa.w - gutter) / 2).max(win.min_width.min(wa.w));
                win.rect = Win81Rect::new(wa.x, wa.y, half_w, wa.h);
                win.snap_zone = Win81SnapZone::Left;
            }
            Win81SnapZone::Right => {
                let left_w = (wa.w - gutter) / 2;
                let rx = wa.x + left_w + gutter;
                let rw = (wa.right() - rx).max(1);
                win.rect = Win81Rect::new(rx, wa.y, rw, wa.h);
                win.snap_zone = Win81SnapZone::Right;
            }
        }
        true
    }

    /// Snaps two windows side-by-side with an authentic Windows 8.1 variable split ratio
    /// (`50/50`, `30/70`, `70/30`, or `Custom(f32)`) separated by the 22px Metro gutter.
    pub fn snap_pair_with_ratio(
        &mut self,
        left_id: u32,
        right_id: u32,
        ratio: Win81SplitRatio,
    ) -> Option<Win81SplitPair> {
        if left_id == right_id {
            return None;
        }
        let wa = self.work_area;
        let gutter = self.metrics.divider_gutter_width_px;
        let usable_w = wa.w - gutter;
        if usable_w < 2 {
            return None;
        }

        let left_idx = self.windows.iter().position(|w| w.id == left_id)?;
        let right_idx = self.windows.iter().position(|w| w.id == right_id)?;

        if self.windows[left_idx].snap_zone == Win81SnapZone::None {
            self.windows[left_idx].restore_rect = self.windows[left_idx].rect;
        }
        if self.windows[right_idx].snap_zone == Win81SnapZone::None {
            self.windows[right_idx].restore_rect = self.windows[right_idx].rect;
        }

        let mut min_l = self.windows[left_idx].min_width.max(64);
        let mut min_r = self.windows[right_idx].min_width.max(64);
        if min_l + min_r > usable_w {
            min_l = usable_w / 2;
            min_r = usable_w - min_l;
        }

        let desired_l = ((usable_w as f32) * ratio.as_fraction()).round() as i32;
        let left_w = desired_l.clamp(min_l, usable_w - min_r);
        let right_w = usable_w - left_w;

        self.windows[left_idx].rect = Win81Rect::new(wa.x, wa.y, left_w, wa.h);
        self.windows[left_idx].snap_zone = Win81SnapZone::Left;
        self.windows[left_idx].minimized = false;
        self.windows[left_idx].visible = true;

        self.windows[right_idx].rect = Win81Rect::new(wa.x + left_w + gutter, wa.y, right_w, wa.h);
        self.windows[right_idx].snap_zone = Win81SnapZone::Right;
        self.windows[right_idx].minimized = false;
        self.windows[right_idx].visible = true;

        let divider_pos = wa.x + left_w + gutter / 2;
        Some(Win81SplitPair {
            first_id: left_id,
            second_id: right_id,
            axis: Win81SplitAxis::Vertical,
            divider_pos,
            gutter_width: gutter,
            gutter_rect: Win81Rect::new(wa.x + left_w, wa.y, gutter, wa.h),
            ratio: left_w as f32 / usable_w as f32,
        })
    }

    /// Automatically detects all visible, non-minimized window pairs sharing an adjacent
    /// vertical or horizontal border (within `<= 8px` tolerance or separated by the 22px
    /// Windows 8.1 Metro split divider gutter).
    pub fn detect_shared_split_pairs(&self) -> Vec<Win81SplitPair> {
        let tol = self.metrics.snap_border_tolerance_px;
        let gutter = self.metrics.divider_gutter_width_px;
        let mut pairs = Vec::new();

        for i in 0..self.windows.len() {
            let a = &self.windows[i];
            if !a.visible || a.minimized {
                continue;
            }
            for j in 0..self.windows.len() {
                if i == j {
                    continue;
                }
                let b = &self.windows[j];
                if !b.visible || b.minimized {
                    continue;
                }

                // Vertical shared border: `a` is to the left of `b`.
                let ov_top = a.rect.y.max(b.rect.y);
                let ov_bot = a.rect.bottom().min(b.rect.bottom());
                if ov_bot - ov_top >= 48 {
                    let gap_x = b.rect.x - a.rect.right();
                    let flush = gap_x.abs() <= tol;
                    let metro_gutter = (gap_x - gutter).abs() <= tol;
                    if flush || metro_gutter {
                        let gw = if metro_gutter { gutter } else { gap_x.max(0) };
                        let center_x = a.rect.right() + gap_x / 2;
                        let hit_w = gutter.max(tol * 2);
                        let total_usable = (b.rect.right() - a.rect.x - gw).max(1);
                        pairs.push(Win81SplitPair {
                            first_id: a.id,
                            second_id: b.id,
                            axis: Win81SplitAxis::Vertical,
                            divider_pos: center_x,
                            gutter_width: gw,
                            gutter_rect: Win81Rect::new(
                                center_x - hit_w / 2,
                                ov_top,
                                hit_w,
                                ov_bot - ov_top,
                            ),
                            ratio: a.rect.w as f32 / total_usable as f32,
                        });
                    }
                }

                // Horizontal shared border: `a` is above `b`.
                let ov_left = a.rect.x.max(b.rect.x);
                let ov_right = a.rect.right().min(b.rect.right());
                if ov_right - ov_left >= 64 {
                    let gap_y = b.rect.y - a.rect.bottom();
                    if gap_y.abs() <= tol {
                        let gh = gap_y.max(0);
                        let center_y = a.rect.bottom() + gap_y / 2;
                        let hit_h = (tol * 2).max(12);
                        let total_usable = (b.rect.bottom() - a.rect.y - gh).max(1);
                        pairs.push(Win81SplitPair {
                            first_id: a.id,
                            second_id: b.id,
                            axis: Win81SplitAxis::Horizontal,
                            divider_pos: center_y,
                            gutter_width: gh,
                            gutter_rect: Win81Rect::new(
                                ov_left,
                                center_y - hit_h / 2,
                                ov_right - ov_left,
                                hit_h,
                            ),
                            ratio: a.rect.h as f32 / total_usable as f32,
                        });
                    }
                }
            }
        }
        pairs
    }

    /// Hit-tests `(px, py)` against any detected shared split-screen divider.
    pub fn hit_test_split_divider(&self, px: i32, py: i32) -> Option<Win81SplitPair> {
        self.detect_shared_split_pairs()
            .into_iter()
            .find(|p| p.gutter_rect.contains(px, py))
    }

    /// Begins a synchronized split-screen divider drag if `(px, py)` hits a shared border.
    pub fn begin_divider_drag(&mut self, px: i32, py: i32) -> Option<Win81SplitPair> {
        let pair = self.hit_test_split_divider(px, py)?;
        self.active_divider_drag = Some(Win81DividerDrag {
            pair,
            start_pointer: (px, py),
            current_pos: pair.divider_pos,
        });
        Some(pair)
    }

    /// Updates an active synchronized divider drag, resizing BOTH paired windows in lockstep
    /// while respecting each window's `min_width`/`min_height` and `work_area` bounds.
    pub fn update_divider_drag(&mut self, px: i32, py: i32) -> Option<Win81SplitPair> {
        let mut drag = self.active_divider_drag?;
        let first_idx = self.windows.iter().position(|w| w.id == drag.pair.first_id)?;
        let second_idx = self.windows.iter().position(|w| w.id == drag.pair.second_id)?;
        let gw = drag.pair.gutter_width;

        match drag.pair.axis {
            Win81SplitAxis::Vertical => {
                let total_left = self.windows[first_idx].rect.x.max(self.work_area.x);
                let total_right = self.windows[second_idx]
                    .rect
                    .right()
                    .min(self.work_area.right());
                let usable = (total_right - total_left - gw).max(2);

                let mut min_l = self.windows[first_idx].min_width.max(64);
                let mut min_r = self.windows[second_idx].min_width.max(64);
                if min_l + min_r > usable {
                    min_l = usable / 2;
                    min_r = usable - min_l;
                }

                let desired_l = px - total_left - gw / 2;
                let new_left_w = desired_l.clamp(min_l, usable - min_r);
                let new_right_w = usable - new_left_w;

                self.windows[first_idx].rect.x = total_left;
                self.windows[first_idx].rect.w = new_left_w;
                self.windows[second_idx].rect.x = total_left + new_left_w + gw;
                self.windows[second_idx].rect.w = new_right_w;

                let center_x = total_left + new_left_w + gw / 2;
                let hit_w = self.metrics.divider_gutter_width_px;
                drag.current_pos = center_x;
                drag.pair.divider_pos = center_x;
                drag.pair.gutter_rect.x = center_x - hit_w / 2;
                drag.pair.ratio = new_left_w as f32 / usable as f32;
            }
            Win81SplitAxis::Horizontal => {
                let total_top = self.windows[first_idx].rect.y.max(self.work_area.y);
                let total_bot = self.windows[second_idx]
                    .rect
                    .bottom()
                    .min(self.work_area.bottom());
                let usable = (total_bot - total_top - gw).max(2);

                let mut min_t = self.windows[first_idx].min_height.max(64);
                let mut min_b = self.windows[second_idx].min_height.max(64);
                if min_t + min_b > usable {
                    min_t = usable / 2;
                    min_b = usable - min_t;
                }

                let desired_t = py - total_top - gw / 2;
                let new_top_h = desired_t.clamp(min_t, usable - min_b);
                let new_bot_h = usable - new_top_h;

                self.windows[first_idx].rect.y = total_top;
                self.windows[first_idx].rect.h = new_top_h;
                self.windows[second_idx].rect.y = total_top + new_top_h + gw;
                self.windows[second_idx].rect.h = new_bot_h;

                let center_y = total_top + new_top_h + gw / 2;
                let hit_h = (self.metrics.snap_border_tolerance_px * 2).max(12);
                drag.current_pos = center_y;
                drag.pair.divider_pos = center_y;
                drag.pair.gutter_rect.y = center_y - hit_h / 2;
                drag.pair.ratio = new_top_h as f32 / usable as f32;
            }
        }

        self.active_divider_drag = Some(drag);
        Some(drag.pair)
    }

    /// Ends the active synchronized divider drag and returns the final split pair.
    pub fn end_divider_drag(&mut self) -> Option<Win81SplitPair> {
        self.active_divider_drag.take().map(|d| d.pair)
    }

    /// Magnetically docks a dragged window's border flush against any adjacent window's
    /// border within `<= snap_border_tolerance_px`, automatically pairing them into a split.
    pub fn magnetic_dock_window(&mut self, id: u32, mut proposed: Win81Rect) -> Option<Win81Rect> {
        let tol = self.metrics.snap_border_tolerance_px;
        for other in &self.windows {
            if other.id == id || !other.visible || other.minimized {
                continue;
            }
            let v_overlap =
                proposed.bottom().min(other.rect.bottom()) - proposed.y.max(other.rect.y);
            if v_overlap >= 48 {
                if (proposed.x - other.rect.right()).abs() <= tol {
                    proposed.x = other.rect.right();
                } else if (proposed.right() - other.rect.x).abs() <= tol {
                    proposed.x = other.rect.x - proposed.w;
                }
            }
            let h_overlap =
                proposed.right().min(other.rect.right()) - proposed.x.max(other.rect.x);
            if h_overlap >= 64 {
                if (proposed.y - other.rect.bottom()).abs() <= tol {
                    proposed.y = other.rect.bottom();
                } else if (proposed.bottom() - other.rect.y).abs() <= tol {
                    proposed.y = other.rect.y - proposed.h;
                }
            }
        }
        let win = self.window_mut(id)?;
        win.rect = proposed;
        win.snap_zone = Win81SnapZone::None;
        Some(proposed)
    }

    /// Detaches a snapped or maximized window when dragged by its titlebar.
    pub fn detach_on_titlebar_drag(&mut self, id: u32, dx: i32, dy: i32) -> Option<Win81Rect> {
        if let Some(drag) = self.active_divider_drag {
            if drag.pair.first_id == id || drag.pair.second_id == id {
                self.active_divider_drag = None;
            }
        }
        let win = self.window_mut(id)?;
        if win.snap_zone != Win81SnapZone::None {
            let mut restored = win.restore_rect;
            restored.x += dx;
            restored.y += dy;
            win.rect = restored;
            win.snap_zone = Win81SnapZone::None;
        } else {
            win.rect.x += dx;
            win.rect.y += dy;
        }
        Some(win.rect)
    }

    /// Renders the Windows 8.1 Metro 22px split divider gutter (`#1F1F1F`) with 3 centered
    /// white grip dots into an RGBA32 framebuffer for a given `Win81SplitPair`.
    pub fn render_divider_gutter_rgba32(
        &self,
        pair: &Win81SplitPair,
        buf: &mut [u8],
        width: u32,
        height: u32,
    ) {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 || buf.len() < w * h * 4 {
            return;
        }
        let bg = [
            ((self.metrics.divider_bg_rgb >> 16) & 0xFF) as u8,
            ((self.metrics.divider_bg_rgb >> 8) & 0xFF) as u8,
            (self.metrics.divider_bg_rgb & 0xFF) as u8,
            0xFF,
        ];
        let dot = [
            ((self.metrics.divider_dot_rgb >> 16) & 0xFF) as u8,
            ((self.metrics.divider_dot_rgb >> 8) & 0xFF) as u8,
            (self.metrics.divider_dot_rgb & 0xFF) as u8,
            0xFF,
        ];
        let fill = |buf: &mut [u8], r: Win81Rect, rgba: [u8; 4]| {
            let x0 = r.x.max(0) as usize;
            let y0 = r.y.max(0) as usize;
            let x1 = r.right().min(w as i32).max(0) as usize;
            let y1 = r.bottom().min(h as i32).max(0) as usize;
            for py in y0..y1 {
                let row = py * w * 4;
                for px in x0..x1 {
                    let i = row + px * 4;
                    buf[i..i + 4].copy_from_slice(&rgba);
                }
            }
        };

        fill(buf, pair.gutter_rect, bg);
        let cx = pair.gutter_rect.x + pair.gutter_rect.w / 2;
        let cy = pair.gutter_rect.y + pair.gutter_rect.h / 2;
        match pair.axis {
            Win81SplitAxis::Vertical => {
                for dy in [-10, 0, 10] {
                    fill(buf, Win81Rect::new(cx - 2, cy + dy - 2, 4, 4), dot);
                }
            }
            Win81SplitAxis::Horizontal => {
                for dx in [-10, 0, 10] {
                    fill(buf, Win81Rect::new(cx + dx - 2, cy - 2, 4, 4), dot);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win81_metro_frame_metrics_are_authentic() {
        let m = Win81FrameMetrics::AUTHENTIC;
        assert_eq!(m.corner_radius_px, 0);
        assert_eq!(m.border_thickness_px, 1);
        assert_eq!(m.titlebar_height_px, 30);
        assert!(m.title_centered);
        assert_eq!((m.min_btn_width_px, m.min_btn_height_px), (28, 20));
        assert_eq!((m.max_btn_width_px, m.max_btn_height_px), (28, 20));
        assert_eq!((m.close_btn_width_px, m.close_btn_height_px), (45, 20));
        assert_eq!(m.close_btn_bg_rgb, 0xC75050);
        assert_eq!(m.divider_gutter_width_px, 22);
        assert!(!m.aero_glass_blur);
    }

    #[test]
    fn win81_variable_ratio_snap_and_synchronized_divider_drag() {
        let wa = Win81Rect::new(0, 0, 1022, 600);
        let mut dwm = DwmWin81Compositor::new(wa);
        dwm.register_window(Win81Window::new(1, Win81Rect::new(40, 40, 420, 320)).with_min_size(300, 200));
        dwm.register_window(Win81Window::new(2, Win81Rect::new(200, 80, 420, 320)).with_min_size(300, 200));

        // 50/50 split with 22px Metro gutter -> 500 + 22 + 500 = 1022.
        let p50 = dwm.snap_pair_with_ratio(1, 2, Win81SplitRatio::FiftyFifty).unwrap();
        assert_eq!(dwm.window(1).unwrap().rect, Win81Rect::new(0, 0, 500, 600));
        assert_eq!(dwm.window(2).unwrap().rect, Win81Rect::new(522, 0, 500, 600));
        assert_eq!(p50.gutter_rect, Win81Rect::new(500, 0, 22, 600));

        // 30/70 split -> 300 + 22 + 700 = 1022.
        let _ = dwm.snap_pair_with_ratio(1, 2, Win81SplitRatio::ThirtySeventy).unwrap();
        assert_eq!(dwm.window(1).unwrap().rect.w, 300);
        assert_eq!(dwm.window(2).unwrap().rect.w, 700);

        // 70/30 split -> 700 + 22 + 300 = 1022.
        let p70 = dwm.snap_pair_with_ratio(1, 2, Win81SplitRatio::SeventyThirty).unwrap();
        assert_eq!(dwm.window(1).unwrap().rect.w, 700);
        assert_eq!(dwm.window(2).unwrap().rect.w, 300);

        // Drag the shared Metro divider gutter continuously to x = 411 (left=400, right=600).
        let started = dwm.begin_divider_drag(p70.divider_pos, 300).unwrap();
        assert_eq!((started.first_id, started.second_id), (1, 2));
        let updated = dwm.update_divider_drag(411, 300).unwrap();
        assert_eq!(dwm.window(1).unwrap().rect.w, 400);
        assert_eq!(dwm.window(2).unwrap().rect.x, 422);
        assert_eq!(dwm.window(2).unwrap().rect.w, 600);
        assert!((updated.ratio - 0.4).abs() < 0.01);

        // Clamp against min_width (300px) when dragged too far left.
        let _ = dwm.update_divider_drag(100, 300).unwrap();
        assert_eq!(dwm.window(1).unwrap().rect.w, 300);
        assert_eq!(dwm.window(2).unwrap().rect.w, 700);
        assert!(dwm.end_divider_drag().is_some());
    }

    #[test]
    fn win81_automatic_adjacent_border_detection_magnetic_dock_and_detach() {
        let wa = Win81Rect::new(0, 0, 1024, 600);
        let mut dwm = DwmWin81Compositor::new(wa);
        dwm.register_window(Win81Window::new(10, Win81Rect::new(20, 40, 360, 400)).with_min_size(200, 150));
        dwm.register_window(Win81Window::new(20, Win81Rect::new(500, 40, 360, 400)).with_min_size(200, 150));

        // Drag window 20 within 5px of window 10's right border (x=380) -> magnetically docks flush.
        let docked = dwm.magnetic_dock_window(20, Win81Rect::new(385, 40, 360, 400)).unwrap();
        assert_eq!(docked.x, 380);

        // Automatic shared-border detection finds the paired split and resizes both on divider drag.
        let pairs = dwm.detect_shared_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!((pairs[0].first_id, pairs[0].second_id), (10, 20));
        assert!(dwm.begin_divider_drag(380, 200).is_some());
        let _ = dwm.update_divider_drag(440, 200).unwrap();
        assert_eq!(dwm.window(10).unwrap().rect.w, 420);
        assert_eq!(dwm.window(20).unwrap().rect.x, 440);
        assert_eq!(dwm.window(20).unwrap().rect.w, 300);
        assert!(dwm.end_divider_drag().is_some());

        // Snap left then detach on titlebar drag restores original size.
        assert!(dwm.snap_window(10, Win81SnapZone::Left));
        assert_eq!(dwm.window(10).unwrap().snap_zone, Win81SnapZone::Left);
        let detached = dwm.detach_on_titlebar_drag(10, 30, 25).unwrap();
        assert_eq!(dwm.window(10).unwrap().snap_zone, Win81SnapZone::None);
        assert_eq!(detached.w, 420);
    }

    #[test]
    fn win81_divider_gutter_renders_grip_dots_rgba32() {
        let wa = Win81Rect::new(0, 0, 1022, 600);
        let mut dwm = DwmWin81Compositor::new(wa);
        dwm.register_window(Win81Window::new(1, Win81Rect::new(0, 0, 400, 300)));
        dwm.register_window(Win81Window::new(2, Win81Rect::new(400, 0, 400, 300)));
        let pair = dwm.snap_pair_with_ratio(1, 2, Win81SplitRatio::FiftyFifty).unwrap();

        let mut fb = vec![0u8; 1022 * 600 * 4];
        dwm.render_divider_gutter_rgba32(&pair, &mut fb, 1022, 600);
        // Gutter background pixel at (502, 10) is #1F1F1F.
        let bg_idx = (10 * 1022 + 502) * 4;
        assert_eq!(&fb[bg_idx..bg_idx + 4], &[0x1F, 0x1F, 0x1F, 0xFF]);
        // Center grip dot at (511, 300) is white #FFFFFF.
        let dot_idx = (300 * 1022 + 511) * 4;
        assert_eq!(&fb[dot_idx..dot_idx + 4], &[0xFF, 0xFF, 0xFF, 0xFF]);
    }
}
