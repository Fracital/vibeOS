//! 1:1 Rust port of Windows 10 `dwm.exe` / `uDWM.dll`
//! (10.0.19041 / 20H1-22H2 Desktop Window Manager).
//!
//! Reference: `c_ref/dwm_win10.c`.
//!
//! Implements:
//! - Windows 10 square 0px-radius 1px accent frame metrics, 32px flat Fluent
//!   titlebar, 46x32 Segoe MDL2 caption buttons, and Acrylic backdrop parameters.
//! - 2x2 Quadrant Aero Snap (`LeftHalf`, `RightHalf`, `TopLeft`, `TopRight`,
//!   `BottomLeft`, `BottomRight`, `Maximize`) and `SnapAssist` overlay state.
//! - Automatic split-screen shared-border detection (`<= 8px` tolerance),
//!   synchronized lockstep divider drag resizing both paired windows while
//!   enforcing `min_width`/`min_height` and workarea bounds, magnetic border
//!   docking when dragging a window edge flush against another window, and
//!   clean detach on titlebar drag.

#![forbid(unsafe_code)]

/// Default Windows 10 corner radius (strictly square 0px).
pub const DWM_WIN10_CORNER_RADIUS_PX: i32 = 0;
/// Visible 1px colored accent border width.
pub const DWM_WIN10_BORDER_WIDTH_PX: i32 = 1;
/// Invisible outer resize grab margin around non-maximized windows.
pub const DWM_WIN10_INVISIBLE_RESIZE_PX: i32 = 7;
/// Standard flat Fluent titlebar height.
pub const DWM_WIN10_TITLEBAR_HEIGHT_PX: i32 = 32;
/// Standard Segoe MDL2 caption button width (Minimize, Maximize, Close).
pub const DWM_WIN10_CAPTION_BTN_WIDTH_PX: i32 = 46;
/// Standard Segoe MDL2 caption button height.
pub const DWM_WIN10_CAPTION_BTN_HEIGHT_PX: i32 = 32;
/// Maximum gap (px) between two adjacent window borders to detect a split pair.
pub const DWM_WIN10_SPLIT_TOLERANCE_PX: i32 = 8;
/// Half-width (px) of the interactive split divider hit zone.
pub const DWM_WIN10_DIVIDER_HIT_HALF_PX: i32 = 6;
/// Visual width (px) of the Win10 split-screen divider bar when active.
pub const DWM_WIN10_DIVIDER_BAR_WIDTH_PX: i32 = 8;
/// Minimum shared overlap span (px) required to treat two adjacent edges as a split.
pub const DWM_WIN10_MIN_SHARED_SPAN_PX: i32 = 32;
/// Default Windows 10 active accent color (`#0078D7` as 0xAARRGGBB).
pub const DWM_WIN10_ACCENT_ACTIVE_ARGB: u32 = 0xFF00_78D7;
/// Default Windows 10 inactive 1px border color (`#AAAAAA` as 0xAARRGGBB).
pub const DWM_WIN10_BORDER_INACTIVE_ARGB: u32 = 0xFFAA_AAAA;
/// Default Windows 10 Close button hover color (`#E81123` as 0xAARRGGBB).
pub const DWM_WIN10_CLOSE_HOVER_ARGB: u32 = 0xFFE8_1123;
/// Default Acrylic tint opacity (`0xCC` = 80%).
pub const DWM_WIN10_ACRYLIC_TINT_OPACITY: u8 = 0xCC;
/// Default Acrylic Gaussian blur radius (px).
pub const DWM_WIN10_ACRYLIC_BLUR_RADIUS_PX: i32 = 30;
/// Screen-edge threshold (px) for triggering Aero Snap preview during titlebar drag.
pub const DWM_WIN10_EDGE_SNAP_MARGIN_PX: i32 = 16;
/// Corner threshold (px) for triggering 2x2 Quadrant Aero Snap.
pub const DWM_WIN10_CORNER_SNAP_MARGIN_PX: i32 = 48;

/// 2D integer rectangle in desktop workarea coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Win10Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Win10Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[inline]
    pub const fn right(&self) -> i32 {
        self.x + self.width
    }

    #[inline]
    pub const fn bottom(&self) -> i32 {
        self.y + self.height
    }

    #[inline]
    pub const fn contains_point(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Windows 10 2x2 Quadrant Aero Snap zones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10SnapZone {
    None,
    LeftHalf,
    RightHalf,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
    Maximize,
}

/// Axis of a shared split-screen border between two windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10SplitAxis {
    /// Left and Right windows sharing a vertical divider (`x = divider_pos`).
    Vertical,
    /// Top and Bottom windows sharing a horizontal divider (`y = divider_pos`).
    Horizontal,
}

/// Which edge of a window is being resized during an edge drag.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10ResizeEdge {
    Left,
    Right,
    Top,
    Bottom,
}

/// Windows 10 `uDWM.dll` frame metrics and Acrylic backdrop parameters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10FrameMetrics {
    pub corner_radius: i32,
    pub border_width: i32,
    pub invisible_resize_border: i32,
    pub titlebar_height: i32,
    pub caption_btn_width: i32,
    pub caption_btn_height: i32,
    pub active_accent_argb: u32,
    pub inactive_border_argb: u32,
    pub close_hover_argb: u32,
    pub acrylic_tint_opacity: u8,
    pub acrylic_blur_radius: i32,
}

impl Default for Win10FrameMetrics {
    fn default() -> Self {
        Self {
            corner_radius: DWM_WIN10_CORNER_RADIUS_PX,
            border_width: DWM_WIN10_BORDER_WIDTH_PX,
            invisible_resize_border: DWM_WIN10_INVISIBLE_RESIZE_PX,
            titlebar_height: DWM_WIN10_TITLEBAR_HEIGHT_PX,
            caption_btn_width: DWM_WIN10_CAPTION_BTN_WIDTH_PX,
            caption_btn_height: DWM_WIN10_CAPTION_BTN_HEIGHT_PX,
            active_accent_argb: DWM_WIN10_ACCENT_ACTIVE_ARGB,
            inactive_border_argb: DWM_WIN10_BORDER_INACTIVE_ARGB,
            close_hover_argb: DWM_WIN10_CLOSE_HOVER_ARGB,
            acrylic_tint_opacity: DWM_WIN10_ACRYLIC_TINT_OPACITY,
            acrylic_blur_radius: DWM_WIN10_ACRYLIC_BLUR_RADIUS_PX,
        }
    }
}

/// Caption button hit-test rectangles for a Windows 10 top-level window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10CaptionButtons {
    pub minimize: Win10Rect,
    pub maximize: Win10Rect,
    pub close: Win10Rect,
}

/// Managed Windows 10 top-level window (`CTopLevelWindow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10TopLevelWindow {
    pub hwnd: u32,
    pub rect: Win10Rect,
    pub restore_rect: Win10Rect,
    pub min_width: i32,
    pub min_height: i32,
    pub snap_zone: Win10SnapZone,
    pub visible: bool,
    pub minimized: bool,
    pub active: bool,
    pub acrylic_enabled: bool,
    pub z_order: i32,
}

impl Win10TopLevelWindow {
    pub fn new(hwnd: u32, rect: Win10Rect) -> Self {
        Self {
            hwnd,
            rect,
            restore_rect: rect,
            min_width: 240,
            min_height: 160,
            snap_zone: Win10SnapZone::None,
            visible: true,
            minimized: false,
            active: false,
            acrylic_enabled: false,
            z_order: 0,
        }
    }

    /// Returns the 3 Segoe MDL2 46x32 caption button rects flush to the top-right
    /// of the window frame (inside the 1px border).
    pub fn caption_buttons(&self, metrics: &Win10FrameMetrics) -> Win10CaptionButtons {
        let bw = metrics.caption_btn_width;
        let bh = metrics.caption_btn_height.min(self.rect.height.max(1));
        let top = self.rect.y + metrics.border_width;
        let right = self.rect.right() - metrics.border_width;
        let close = Win10Rect::new(right - bw, top, bw, bh);
        let maximize = Win10Rect::new(close.x - bw, top, bw, bh);
        let minimize = Win10Rect::new(maximize.x - bw, top, bw, bh);
        Win10CaptionButtons {
            minimize,
            maximize,
            close,
        }
    }
}

/// A detected adjacent split-screen pair sharing a vertical or horizontal border.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10SplitPair {
    /// Left window (for `Vertical`) or Top window (for `Horizontal`).
    pub primary_hwnd: u32,
    /// Right window (for `Vertical`) or Bottom window (for `Horizontal`).
    pub secondary_hwnd: u32,
    pub axis: Win10SplitAxis,
    /// Shared divider coordinate (`x` for `Vertical`, `y` for `Horizontal`).
    pub divider_pos: i32,
    /// Overlap span start (`y` for `Vertical`, `x` for `Horizontal`).
    pub span_start: i32,
    /// Overlap span end (`y` for `Vertical`, `x` for `Horizontal`).
    pub span_end: i32,
}

impl Win10SplitPair {
    /// Returns the interactive hit-test rectangle for this split divider.
    pub const fn hit_rect(&self) -> Win10Rect {
        let half = DWM_WIN10_DIVIDER_HIT_HALF_PX;
        match self.axis {
            Win10SplitAxis::Vertical => Win10Rect::new(
                self.divider_pos - half,
                self.span_start,
                half * 2,
                self.span_end - self.span_start,
            ),
            Win10SplitAxis::Horizontal => Win10Rect::new(
                self.span_start,
                self.divider_pos - half,
                self.span_end - self.span_start,
                half * 2,
            ),
        }
    }

    /// Returns the visual Win10 split divider bar rectangle (8px wide/tall).
    pub const fn divider_bar_rect(&self) -> Win10Rect {
        let half = DWM_WIN10_DIVIDER_BAR_WIDTH_PX / 2;
        match self.axis {
            Win10SplitAxis::Vertical => Win10Rect::new(
                self.divider_pos - half,
                self.span_start,
                DWM_WIN10_DIVIDER_BAR_WIDTH_PX,
                self.span_end - self.span_start,
            ),
            Win10SplitAxis::Horizontal => Win10Rect::new(
                self.span_start,
                self.divider_pos - half,
                self.span_end - self.span_start,
                DWM_WIN10_DIVIDER_BAR_WIDTH_PX,
            ),
        }
    }
}

/// Active synchronized split-divider drag session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10ActiveSplitDrag {
    pub pair: Win10SplitPair,
    pub current_pos: i32,
}

/// Snap Assist overlay state shown in the complementary half/quadrant after snapping.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10SnapAssist {
    pub anchor_hwnd: u32,
    pub complementary_zone: Win10SnapZone,
    pub overlay_rect: Win10Rect,
}

/// Computes the exact workarea rectangle for a Windows 10 Aero Snap zone.
pub fn compute_win10_snap_rect(workarea: Win10Rect, zone: Win10SnapZone) -> Win10Rect {
    let half_w = workarea.width / 2;
    let rem_w = workarea.width - half_w;
    let half_h = workarea.height / 2;
    let rem_h = workarea.height - half_h;
    match zone {
        Win10SnapZone::LeftHalf => Win10Rect::new(workarea.x, workarea.y, half_w, workarea.height),
        Win10SnapZone::RightHalf => {
            Win10Rect::new(workarea.x + half_w, workarea.y, rem_w, workarea.height)
        }
        Win10SnapZone::TopLeft => Win10Rect::new(workarea.x, workarea.y, half_w, half_h),
        Win10SnapZone::TopRight => Win10Rect::new(workarea.x + half_w, workarea.y, rem_w, half_h),
        Win10SnapZone::BottomLeft => {
            Win10Rect::new(workarea.x, workarea.y + half_h, half_w, rem_h)
        }
        Win10SnapZone::BottomRight => {
            Win10Rect::new(workarea.x + half_w, workarea.y + half_h, rem_w, rem_h)
        }
        Win10SnapZone::Maximize | Win10SnapZone::None => workarea,
    }
}

/// Returns the complementary Snap Assist zone when a window snaps to `zone`.
pub const fn complementary_snap_zone(zone: Win10SnapZone) -> Option<Win10SnapZone> {
    match zone {
        Win10SnapZone::LeftHalf => Some(Win10SnapZone::RightHalf),
        Win10SnapZone::RightHalf => Some(Win10SnapZone::LeftHalf),
        Win10SnapZone::TopLeft => Some(Win10SnapZone::TopRight),
        Win10SnapZone::TopRight => Some(Win10SnapZone::TopLeft),
        Win10SnapZone::BottomLeft => Some(Win10SnapZone::BottomRight),
        Win10SnapZone::BottomRight => Some(Win10SnapZone::BottomLeft),
        Win10SnapZone::Maximize | Win10SnapZone::None => None,
    }
}

/// Detects whether two visible non-minimized windows share an adjacent vertical
/// or horizontal border within `DWM_WIN10_SPLIT_TOLERANCE_PX` (8px).
pub fn detect_shared_border(
    a: &Win10TopLevelWindow,
    b: &Win10TopLevelWindow,
) -> Option<Win10SplitPair> {
    if a.hwnd == b.hwnd || !a.visible || !b.visible || a.minimized || b.minimized {
        return None;
    }

    // Vertical shared border: a on left, b on right
    let v_gap = (b.rect.x - a.rect.right()).abs();
    let y_start = a.rect.y.max(b.rect.y);
    let y_end = a.rect.bottom().min(b.rect.bottom());
    if v_gap <= DWM_WIN10_SPLIT_TOLERANCE_PX && (y_end - y_start) >= DWM_WIN10_MIN_SHARED_SPAN_PX {
        return Some(Win10SplitPair {
            primary_hwnd: a.hwnd,
            secondary_hwnd: b.hwnd,
            axis: Win10SplitAxis::Vertical,
            divider_pos: (a.rect.right() + b.rect.x) / 2,
            span_start: y_start,
            span_end: y_end,
        });
    }

    // Horizontal shared border: a on top, b on bottom
    let h_gap = (b.rect.y - a.rect.bottom()).abs();
    let x_start = a.rect.x.max(b.rect.x);
    let x_end = a.rect.right().min(b.rect.right());
    if h_gap <= DWM_WIN10_SPLIT_TOLERANCE_PX && (x_end - x_start) >= DWM_WIN10_MIN_SHARED_SPAN_PX {
        return Some(Win10SplitPair {
            primary_hwnd: a.hwnd,
            secondary_hwnd: b.hwnd,
            axis: Win10SplitAxis::Horizontal,
            divider_pos: (a.rect.bottom() + b.rect.y) / 2,
            span_start: x_start,
            span_end: x_end,
        });
    }

    None
}

/// Windows 10 `dwm.exe` / `uDWM.dll` compositor state machine.
#[derive(Debug, Clone)]
pub struct DwmWin10Compositor {
    pub workarea: Win10Rect,
    pub metrics: Win10FrameMetrics,
    pub windows: Vec<Win10TopLevelWindow>,
    pub snap_assist: Option<Win10SnapAssist>,
    pub snap_preview_zone: Option<Win10SnapZone>,
    pub active_split_drag: Option<Win10ActiveSplitDrag>,
}

impl DwmWin10Compositor {
    pub fn new(workarea: Win10Rect) -> Self {
        Self {
            workarea,
            metrics: Win10FrameMetrics::default(),
            windows: Vec::new(),
            snap_assist: None,
            snap_preview_zone: None,
            active_split_drag: None,
        }
    }

    /// Registers or replaces a managed top-level window.
    pub fn add_window(&mut self, win: Win10TopLevelWindow) {
        if let Some(existing) = self.windows.iter_mut().find(|w| w.hwnd == win.hwnd) {
            *existing = win;
        } else {
            self.windows.push(win);
        }
    }

    pub fn get_window(&self, hwnd: u32) -> Option<&Win10TopLevelWindow> {
        self.windows.iter().find(|w| w.hwnd == hwnd)
    }

    pub fn get_window_mut(&mut self, hwnd: u32) -> Option<&mut Win10TopLevelWindow> {
        self.windows.iter_mut().find(|w| w.hwnd == hwnd)
    }

    /// Computes which 2x2 Quadrant / half-screen / maximize snap zone a cursor
    /// at `(cursor_x, cursor_y)` triggers while dragging a titlebar.
    pub fn snap_zone_for_cursor(&self, cursor_x: i32, cursor_y: i32) -> Win10SnapZone {
        let wa = self.workarea;
        let near_left = cursor_x <= wa.x + DWM_WIN10_EDGE_SNAP_MARGIN_PX;
        let near_right = cursor_x >= wa.right() - DWM_WIN10_EDGE_SNAP_MARGIN_PX;
        let near_top = cursor_y <= wa.y + DWM_WIN10_EDGE_SNAP_MARGIN_PX;
        let in_top_corner = cursor_y <= wa.y + DWM_WIN10_CORNER_SNAP_MARGIN_PX;
        let in_bottom_corner = cursor_y >= wa.bottom() - DWM_WIN10_CORNER_SNAP_MARGIN_PX;

        if near_left {
            if in_top_corner {
                return Win10SnapZone::TopLeft;
            }
            if in_bottom_corner {
                return Win10SnapZone::BottomLeft;
            }
            return Win10SnapZone::LeftHalf;
        }
        if near_right {
            if in_top_corner {
                return Win10SnapZone::TopRight;
            }
            if in_bottom_corner {
                return Win10SnapZone::BottomRight;
            }
            return Win10SnapZone::RightHalf;
        }
        if near_top {
            return Win10SnapZone::Maximize;
        }
        Win10SnapZone::None
    }

    /// Updates the translucent Aero Snap preview while dragging a titlebar.
    pub fn update_drag_snap_preview(&mut self, cursor_x: i32, cursor_y: i32) -> Option<Win10Rect> {
        let zone = self.snap_zone_for_cursor(cursor_x, cursor_y);
        if zone == Win10SnapZone::None {
            self.snap_preview_zone = None;
            None
        } else {
            self.snap_preview_zone = Some(zone);
            Some(compute_win10_snap_rect(self.workarea, zone))
        }
    }

    /// Snaps `hwnd` into `zone`, saving its pre-snap `restore_rect`, and activates
    /// Snap Assist for the complementary zone when another eligible window exists.
    pub fn snap_window(&mut self, hwnd: u32, zone: Win10SnapZone) -> Option<Win10Rect> {
        self.snap_preview_zone = None;
        self.active_split_drag = None;
        let target_rect = compute_win10_snap_rect(self.workarea, zone);
        {
            let win = self.get_window_mut(hwnd)?;
            if win.snap_zone == Win10SnapZone::None && zone != Win10SnapZone::None {
                win.restore_rect = win.rect;
            }
            win.rect = target_rect;
            win.snap_zone = zone;
            win.minimized = false;
        }

        if let Some(comp) = complementary_snap_zone(zone) {
            let has_partner_candidate = self.windows.iter().any(|w| {
                w.hwnd != hwnd
                    && w.visible
                    && !w.minimized
                    && w.snap_zone != comp
            });
            if has_partner_candidate {
                self.snap_assist = Some(Win10SnapAssist {
                    anchor_hwnd: hwnd,
                    complementary_zone: comp,
                    overlay_rect: compute_win10_snap_rect(self.workarea, comp),
                });
            } else {
                self.snap_assist = None;
            }
        } else {
            self.snap_assist = None;
        }
        Some(target_rect)
    }

    /// Completes Snap Assist by snapping `chosen_hwnd` into the complementary zone
    /// and dismissing the Snap Assist overlay.
    pub fn apply_snap_assist(&mut self, chosen_hwnd: u32) -> Option<Win10Rect> {
        let assist = self.snap_assist.take()?;
        if chosen_hwnd == assist.anchor_hwnd {
            return None;
        }
        let target_rect = compute_win10_snap_rect(self.workarea, assist.complementary_zone);
        let win = self.get_window_mut(chosen_hwnd)?;
        if win.snap_zone == Win10SnapZone::None {
            win.restore_rect = win.rect;
        }
        win.rect = target_rect;
        win.snap_zone = assist.complementary_zone;
        win.minimized = false;
        Some(target_rect)
    }

    /// Detaches `hwnd` from any snapped/paired state on titlebar drag, restoring
    /// its pre-snap dimensions if it was snapped.
    pub fn detach_on_titlebar_drag(&mut self, hwnd: u32, new_x: i32, new_y: i32) -> bool {
        if let Some(drag) = self.active_split_drag {
            if drag.pair.primary_hwnd == hwnd || drag.pair.secondary_hwnd == hwnd {
                self.active_split_drag = None;
            }
        }
        self.snap_assist = None;
        let Some(win) = self.get_window_mut(hwnd) else {
            return false;
        };
        if win.snap_zone != Win10SnapZone::None {
            win.rect.width = win.restore_rect.width.max(win.min_width);
            win.rect.height = win.restore_rect.height.max(win.min_height);
            win.snap_zone = Win10SnapZone::None;
        }
        win.rect.x = new_x;
        win.rect.y = new_y;
        true
    }

    /// Returns all currently detected adjacent split-screen window pairs
    /// (windows sharing a vertical or horizontal border within `<= 8px`).
    pub fn detect_split_pairs(&self) -> Vec<Win10SplitPair> {
        let mut pairs = Vec::new();
        for i in 0..self.windows.len() {
            for j in 0..self.windows.len() {
                if i == j {
                    continue;
                }
                if let Some(pair) = detect_shared_border(&self.windows[i], &self.windows[j]) {
                    pairs.push(pair);
                }
            }
        }
        pairs
    }

    /// Hit-tests `(px, py)` against all detected shared split-screen borders.
    pub fn hit_test_split_divider(&self, px: i32, py: i32) -> Option<Win10SplitPair> {
        self.detect_split_pairs()
            .into_iter()
            .find(|pair| pair.hit_rect().contains_point(px, py))
    }

    /// Begins a synchronized split-divider drag if `(px, py)` hits a shared border.
    /// Aligns both windows flush to the shared divider on drag start.
    pub fn begin_split_divider_drag(&mut self, px: i32, py: i32) -> Option<Win10SplitPair> {
        let pair = self.hit_test_split_divider(px, py)?;
        self.snap_assist = None;
        self.active_split_drag = Some(Win10ActiveSplitDrag {
            pair,
            current_pos: pair.divider_pos,
        });
        let _ = self.update_split_divider_drag(pair.divider_pos);
        Some(pair)
    }

    /// Updates an active synchronized split-divider drag, resizing BOTH paired
    /// windows proportionally in lockstep while clamping to `min_width`/`min_height`
    /// and workarea bounds. Returns the clamped divider position.
    pub fn update_split_divider_drag(&mut self, requested_pos: i32) -> Option<i32> {
        let drag = self.active_split_drag?;
        let p_idx = self
            .windows
            .iter()
            .position(|w| w.hwnd == drag.pair.primary_hwnd)?;
        let s_idx = self
            .windows
            .iter()
            .position(|w| w.hwnd == drag.pair.secondary_hwnd)?;
        if p_idx == s_idx {
            return None;
        }

        let wa = self.workarea;
        let clamped = match drag.pair.axis {
            Win10SplitAxis::Vertical => {
                let left_edge = self.windows[p_idx].rect.x.max(wa.x);
                let right_edge = self.windows[s_idx].rect.right().min(wa.right());
                let min_pos = left_edge + self.windows[p_idx].min_width;
                let max_pos = right_edge - self.windows[s_idx].min_width;
                let pos = if min_pos > max_pos {
                    (left_edge + right_edge) / 2
                } else {
                    requested_pos.clamp(min_pos, max_pos)
                };
                self.windows[p_idx].rect.width = pos - self.windows[p_idx].rect.x;
                self.windows[s_idx].rect.x = pos;
                self.windows[s_idx].rect.width = right_edge - pos;
                pos
            }
            Win10SplitAxis::Horizontal => {
                let top_edge = self.windows[p_idx].rect.y.max(wa.y);
                let bottom_edge = self.windows[s_idx].rect.bottom().min(wa.bottom());
                let min_pos = top_edge + self.windows[p_idx].min_height;
                let max_pos = bottom_edge - self.windows[s_idx].min_height;
                let pos = if min_pos > max_pos {
                    (top_edge + bottom_edge) / 2
                } else {
                    requested_pos.clamp(min_pos, max_pos)
                };
                self.windows[p_idx].rect.height = pos - self.windows[p_idx].rect.y;
                self.windows[s_idx].rect.y = pos;
                self.windows[s_idx].rect.height = bottom_edge - pos;
                pos
            }
        };

        if let Some(active) = self.active_split_drag.as_mut() {
            active.current_pos = clamped;
            active.pair.divider_pos = clamped;
        }
        Some(clamped)
    }

    /// Ends the active synchronized split-divider drag.
    pub fn end_split_divider_drag(&mut self) {
        self.active_split_drag = None;
    }

    /// Resizes a single window's edge and magnetically docks it flush against any
    /// adjacent window border within `DWM_WIN10_SPLIT_TOLERANCE_PX` (8px), returning
    /// the newly formed `Win10SplitPair` if magnetic docking occurred.
    pub fn resize_window_edge_with_magnetic_dock(
        &mut self,
        hwnd: u32,
        edge: Win10ResizeEdge,
        requested_coord: i32,
    ) -> Option<Win10SplitPair> {
        let idx = self.windows.iter().position(|w| w.hwnd == hwnd)?;
        let wa = self.workarea;
        let win_rect = self.windows[idx].rect;
        let min_w = self.windows[idx].min_width;
        let min_h = self.windows[idx].min_height;

        // Check for a nearby partner window edge to magnetically snap flush against.
        let mut docked_coord = requested_coord;
        let mut partner_hwnd: Option<u32> = None;
        for other in &self.windows {
            if other.hwnd == hwnd || !other.visible || other.minimized {
                continue;
            }
            match edge {
                Win10ResizeEdge::Right => {
                    let overlap = win_rect.bottom().min(other.rect.bottom())
                        - win_rect.y.max(other.rect.y);
                    if overlap >= DWM_WIN10_MIN_SHARED_SPAN_PX
                        && (requested_coord - other.rect.x).abs() <= DWM_WIN10_SPLIT_TOLERANCE_PX
                    {
                        docked_coord = other.rect.x;
                        partner_hwnd = Some(other.hwnd);
                        break;
                    }
                }
                Win10ResizeEdge::Left => {
                    let overlap = win_rect.bottom().min(other.rect.bottom())
                        - win_rect.y.max(other.rect.y);
                    if overlap >= DWM_WIN10_MIN_SHARED_SPAN_PX
                        && (requested_coord - other.rect.right()).abs()
                            <= DWM_WIN10_SPLIT_TOLERANCE_PX
                    {
                        docked_coord = other.rect.right();
                        partner_hwnd = Some(other.hwnd);
                        break;
                    }
                }
                Win10ResizeEdge::Bottom => {
                    let overlap =
                        win_rect.right().min(other.rect.right()) - win_rect.x.max(other.rect.x);
                    if overlap >= DWM_WIN10_MIN_SHARED_SPAN_PX
                        && (requested_coord - other.rect.y).abs() <= DWM_WIN10_SPLIT_TOLERANCE_PX
                    {
                        docked_coord = other.rect.y;
                        partner_hwnd = Some(other.hwnd);
                        break;
                    }
                }
                Win10ResizeEdge::Top => {
                    let overlap =
                        win_rect.right().min(other.rect.right()) - win_rect.x.max(other.rect.x);
                    if overlap >= DWM_WIN10_MIN_SHARED_SPAN_PX
                        && (requested_coord - other.rect.bottom()).abs()
                            <= DWM_WIN10_SPLIT_TOLERANCE_PX
                    {
                        docked_coord = other.rect.bottom();
                        partner_hwnd = Some(other.hwnd);
                        break;
                    }
                }
            }
        }

        // Apply the resize clamped to min_width/min_height and workarea.
        let w = &mut self.windows[idx];
        match edge {
            Win10ResizeEdge::Right => {
                let new_right = docked_coord.clamp(w.rect.x + min_w, wa.right());
                w.rect.width = new_right - w.rect.x;
            }
            Win10ResizeEdge::Left => {
                let right = w.rect.right();
                let new_left = docked_coord.clamp(wa.x, right - min_w);
                w.rect.x = new_left;
                w.rect.width = right - new_left;
            }
            Win10ResizeEdge::Bottom => {
                let new_bottom = docked_coord.clamp(w.rect.y + min_h, wa.bottom());
                w.rect.height = new_bottom - w.rect.y;
            }
            Win10ResizeEdge::Top => {
                let bottom = w.rect.bottom();
                let new_top = docked_coord.clamp(wa.y, bottom - min_h);
                w.rect.y = new_top;
                w.rect.height = bottom - new_top;
            }
        }

        let partner = partner_hwnd?;
        let p_idx = self.windows.iter().position(|win| win.hwnd == partner)?;
        detect_shared_border(&self.windows[idx], &self.windows[p_idx])
            .or_else(|| detect_shared_border(&self.windows[p_idx], &self.windows[idx]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workarea() -> Win10Rect {
        Win10Rect::new(0, 0, 1920, 1040)
    }

    #[test]
    fn win10_frame_metrics_and_caption_buttons_are_exact() {
        let m = Win10FrameMetrics::default();
        assert_eq!(m.corner_radius, 0);
        assert_eq!(m.border_width, 1);
        assert_eq!(m.titlebar_height, 32);
        assert_eq!(m.caption_btn_width, 46);
        assert_eq!(m.caption_btn_height, 32);
        assert_eq!(m.active_accent_argb, 0xFF00_78D7);
        assert_eq!(m.close_hover_argb, 0xFFE8_1123);
        assert_eq!(m.acrylic_blur_radius, 30);

        let win = Win10TopLevelWindow::new(1, Win10Rect::new(100, 50, 800, 600));
        let btns = win.caption_buttons(&m);
        assert_eq!(btns.close, Win10Rect::new(853, 51, 46, 32));
        assert_eq!(btns.maximize, Win10Rect::new(807, 51, 46, 32));
        assert_eq!(btns.minimize, Win10Rect::new(761, 51, 46, 32));
    }

    #[test]
    fn quadrant_aero_snap_and_snap_assist_work_cleanly() {
        let mut comp = DwmWin10Compositor::new(workarea());
        comp.add_window(Win10TopLevelWindow::new(1, Win10Rect::new(80, 60, 700, 500)));
        comp.add_window(Win10TopLevelWindow::new(2, Win10Rect::new(220, 120, 640, 480)));

        // Cursor at top-left corner triggers TopLeft quadrant preview.
        assert_eq!(comp.snap_zone_for_cursor(4, 12), Win10SnapZone::TopLeft);
        assert_eq!(comp.snap_zone_for_cursor(1916, 1020), Win10SnapZone::BottomRight);
        assert_eq!(comp.snap_zone_for_cursor(960, 4), Win10SnapZone::Maximize);
        assert_eq!(comp.snap_zone_for_cursor(4, 520), Win10SnapZone::LeftHalf);

        let snapped = comp.snap_window(1, Win10SnapZone::TopLeft).unwrap();
        assert_eq!(snapped, Win10Rect::new(0, 0, 960, 520));
        let assist = comp.snap_assist.expect("Snap Assist should activate for TopRight");
        assert_eq!(assist.complementary_zone, Win10SnapZone::TopRight);
        assert_eq!(assist.overlay_rect, Win10Rect::new(960, 0, 960, 520));

        // Applying Snap Assist snaps window 2 into TopRight and dismisses overlay.
        let partner = comp.apply_snap_assist(2).unwrap();
        assert_eq!(partner, Win10Rect::new(960, 0, 960, 520));
        assert!(comp.snap_assist.is_none());
    }

    #[test]
    fn shared_border_split_detection_and_synchronized_divider_drag_with_min_clamping() {
        let mut comp = DwmWin10Compositor::new(workarea());
        let mut w1 = Win10TopLevelWindow::new(10, Win10Rect::new(0, 0, 956, 1040));
        w1.min_width = 320;
        let mut w2 = Win10TopLevelWindow::new(20, Win10Rect::new(962, 0, 958, 1040));
        w2.min_width = 360;
        comp.add_window(w1);
        comp.add_window(w2);

        // Gap is 6px (<= 8px tolerance), so shared vertical border is auto-detected.
        let pairs = comp.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].primary_hwnd, 10);
        assert_eq!(pairs[0].secondary_hwnd, 20);
        assert_eq!(pairs[0].axis, Win10SplitAxis::Vertical);
        assert_eq!(pairs[0].divider_pos, 959);

        // Begin divider drag at shared border and drag to x = 1200.
        let pair = comp.begin_split_divider_drag(959, 400).unwrap();
        assert_eq!(pair.primary_hwnd, 10);
        let pos = comp.update_split_divider_drag(1200).unwrap();
        assert_eq!(pos, 1200);
        assert_eq!(comp.get_window(10).unwrap().rect, Win10Rect::new(0, 0, 1200, 1040));
        assert_eq!(comp.get_window(20).unwrap().rect, Win10Rect::new(1200, 0, 720, 1040));

        // Dragging past secondary min_width (1920 - 360 = 1560) clamps cleanly.
        let clamped_right = comp.update_split_divider_drag(1850).unwrap();
        assert_eq!(clamped_right, 1560);
        assert_eq!(comp.get_window(10).unwrap().rect.width, 1560);
        assert_eq!(comp.get_window(20).unwrap().rect.width, 360);

        // Dragging past primary min_width (320) clamps cleanly.
        let clamped_left = comp.update_split_divider_drag(100).unwrap();
        assert_eq!(clamped_left, 320);
        assert_eq!(comp.get_window(10).unwrap().rect.width, 320);
        assert_eq!(comp.get_window(20).unwrap().rect.width, 1600);

        comp.end_split_divider_drag();
        assert!(comp.active_split_drag.is_none());
    }

    #[test]
    fn magnetic_border_docking_pairs_free_windows_and_titlebar_drag_detaches() {
        let mut comp = DwmWin10Compositor::new(workarea());
        comp.add_window(Win10TopLevelWindow::new(1, Win10Rect::new(100, 100, 400, 500)));
        comp.add_window(Win10TopLevelWindow::new(2, Win10Rect::new(600, 100, 500, 500)));
        assert!(comp.detect_split_pairs().is_empty());

        // Drag window 1's right edge within 5px of window 2's left edge (x = 600).
        let docked = comp
            .resize_window_edge_with_magnetic_dock(1, Win10ResizeEdge::Right, 595)
            .expect("magnetic docking should pair windows 1 and 2");
        assert_eq!(docked.primary_hwnd, 1);
        assert_eq!(docked.secondary_hwnd, 2);
        assert_eq!(docked.divider_pos, 600);
        assert_eq!(comp.get_window(1).unwrap().rect.right(), 600);

        // Synchronized drag now resizes both docked free windows in lockstep.
        assert!(comp.begin_split_divider_drag(600, 300).is_some());
        assert_eq!(comp.update_split_divider_drag(700), Some(700));
        assert_eq!(comp.get_window(1).unwrap().rect, Win10Rect::new(100, 100, 600, 500));
        assert_eq!(comp.get_window(2).unwrap().rect, Win10Rect::new(700, 100, 400, 500));

        // Detaching window 1 on titlebar drag clears the split drag cleanly.
        assert!(comp.detach_on_titlebar_drag(1, 50, 50));
        assert!(comp.active_split_drag.is_none());
    }

    #[test]
    fn horizontal_top_bottom_split_divider_drag_works() {
        let mut comp = DwmWin10Compositor::new(workarea());
        comp.add_window(Win10TopLevelWindow::new(1, Win10Rect::new(0, 0, 960, 520)));
        comp.add_window(Win10TopLevelWindow::new(2, Win10Rect::new(0, 520, 960, 520)));

        let pair = comp.begin_split_divider_drag(400, 520).unwrap();
        assert_eq!(pair.axis, Win10SplitAxis::Horizontal);
        assert_eq!(comp.update_split_divider_drag(640), Some(640));
        assert_eq!(comp.get_window(1).unwrap().rect.height, 640);
        assert_eq!(comp.get_window(2).unwrap().rect.y, 640);
        assert_eq!(comp.get_window(2).unwrap().rect.height, 400);
    }
}
