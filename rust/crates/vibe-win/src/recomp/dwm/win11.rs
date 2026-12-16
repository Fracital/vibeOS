#![forbid(unsafe_code)]

//! Exact 1:1 Rust port of Windows 11 `dwm.exe` / `uDWM.dll` compositor and
//! Snap Arrange manager (`c_ref/dwm_win11.c`).
//!
//! PORT-REF: dwm.exe:uDWM/CTopLevelWindow
//! PORT-REF: dwm.exe:uDWM/CDesktopManager
//! PORT-REF: dwm.exe:uDWM/CSnapArrangeManager
//! PORT-REF: dwm.exe:dwmapi/DwmGetWindowAttribute
//! PORT-REF: dwm.exe:dwmapi/DwmExtendFrameIntoClientArea

pub const WIN11_CORNER_RADIUS_PX: i32 = 8;
pub const WIN11_TITLEBAR_HEIGHT_PX: i32 = 32;
pub const WIN11_CAPTION_BUTTON_W_PX: i32 = 46;
pub const WIN11_CAPTION_BUTTON_H_PX: i32 = 32;
pub const WIN11_SPLIT_SNAP_TOLERANCE_PX: i32 = 8;
pub const WIN11_MIN_SHARED_SPAN_PX: i32 = 32;
pub const WIN11_DIVIDER_PILL_THICKNESS_PX: i32 = 4;
pub const WIN11_DIVIDER_PILL_LENGTH_PX: i32 = 48;
pub const WIN11_SNAP_EDGE_THRESHOLD_PX: i32 = 16;

/// Axis-aligned desktop rectangle in physical client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct WindowRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl WindowRect {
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
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// DWM extended frame margins (`DwmExtendFrameIntoClientArea`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct DwmMargins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl DwmMargins {
    pub const SHEET_OF_GLASS: Self = Self {
        left: -1,
        right: -1,
        top: -1,
        bottom: -1,
    };
}

/// Windows 11 DWM system backdrop material (`DWMWA_SYSTEMBACKDROP_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win11BackdropKind {
    None = 1,
    Mica = 2,
    Acrylic = 3,
    MicaAlt = 4,
}

/// Subset of `DWMWINDOWATTRIBUTE` queried/set on Windows 11 top-level windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DwmWindowAttribute {
    NcRenderingEnabled,
    ExtendedFrameBounds,
    WindowCornerPreference,
    SystemBackdropType,
}

/// Windows 11 Fluent frame metrics, backdrop parameters, and elevation shadow.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win11FrameMetrics {
    pub corner_radius_px: i32,
    pub titlebar_height_px: i32,
    pub caption_button_w_px: i32,
    pub caption_button_h_px: i32,
    pub shadow_radius_px: i32,
    pub shadow_offset_y_px: i32,
    pub shadow_alpha: u8,
    pub mica_tint_opacity_pct: u8,
    pub acrylic_blur_radius_px: i32,
    pub backdrop: Win11BackdropKind,
}

impl Win11FrameMetrics {
    pub const fn for_window(maximized: bool, backdrop: Win11BackdropKind) -> Self {
        Self {
            corner_radius_px: if maximized { 0 } else { WIN11_CORNER_RADIUS_PX },
            titlebar_height_px: WIN11_TITLEBAR_HEIGHT_PX,
            caption_button_w_px: WIN11_CAPTION_BUTTON_W_PX,
            caption_button_h_px: WIN11_CAPTION_BUTTON_H_PX,
            shadow_radius_px: if maximized { 0 } else { 28 },
            shadow_offset_y_px: if maximized { 0 } else { 10 },
            shadow_alpha: if maximized { 0 } else { 72 },
            mica_tint_opacity_pct: match backdrop {
                Win11BackdropKind::Mica => 80,
                Win11BackdropKind::MicaAlt => 88,
                Win11BackdropKind::Acrylic => 65,
                Win11BackdropKind::None => 100,
            },
            acrylic_blur_radius_px: match backdrop {
                Win11BackdropKind::Acrylic => 30,
                _ => 0,
            },
            backdrop,
        }
    }
}

/// Windows 11 Snap Layout zones.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win11SnapZone {
    LeftHalf,
    RightHalf,
    TopLeftQuadrant,
    TopRightQuadrant,
    BottomLeftQuadrant,
    BottomRightQuadrant,
    LeftThird,
    CenterThird,
    RightThird,
    Maximize,
}

/// Orientation of a shared split-screen divider between two adjacent windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SplitOrientation {
    Vertical,
    Horizontal,
}

/// Edge of a single window being resized directly by the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowResizeEdge {
    Left,
    Right,
    Top,
    Bottom,
}

/// Detected pair of visible windows sharing an adjacent split-screen border.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SplitBorderPair {
    pub primary_id: u32,
    pub partner_id: u32,
    pub orientation: SplitOrientation,
    pub divider_pos: i32,
    pub span_start: i32,
    pub span_end: i32,
    pub pill_rect: WindowRect,
}

/// Active synchronized divider drag state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ActiveDividerDrag {
    pub pair: SplitBorderPair,
    pub start_cursor_x: i32,
    pub start_cursor_y: i32,
}

/// Snap Assist state offering the complementary zone after snapping a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapAssistState {
    pub anchor_window_id: u32,
    pub offered_zone: Win11SnapZone,
    pub preview_rect: WindowRect,
}

/// Top-level window tracked by Windows 11 DWM (`CTopLevelWindow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DwmWin11Window {
    pub id: u32,
    pub rect: WindowRect,
    pub restore_rect: WindowRect,
    pub min_width: i32,
    pub min_height: i32,
    pub visible: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub snap_zone: Option<Win11SnapZone>,
    pub backdrop: Win11BackdropKind,
    pub corner_radius: i32,
    pub extended_margins: DwmMargins,
    pub z_order: u32,
}

impl DwmWin11Window {
    pub fn new(id: u32, rect: WindowRect) -> Self {
        Self {
            id,
            rect,
            restore_rect: rect,
            min_width: 240,
            min_height: 160,
            visible: true,
            minimized: false,
            maximized: false,
            snap_zone: None,
            backdrop: Win11BackdropKind::Mica,
            corner_radius: WIN11_CORNER_RADIUS_PX,
            extended_margins: DwmMargins::default(),
            z_order: id,
        }
    }

    pub const fn frame_metrics(&self) -> Win11FrameMetrics {
        Win11FrameMetrics::for_window(self.maximized, self.backdrop)
    }
}

/// Windows 11 Desktop Window Manager & Snap Arrange Compositor (`CDesktopManager`).
#[derive(Debug, Clone)]
pub struct DwmWin11Compositor {
    pub workarea: WindowRect,
    windows: Vec<DwmWin11Window>,
    pub active_divider_drag: Option<ActiveDividerDrag>,
    pub snap_assist: Option<SnapAssistState>,
}

impl DwmWin11Compositor {
    pub fn new(workarea: WindowRect) -> Self {
        Self {
            workarea,
            windows: Vec::new(),
            active_divider_drag: None,
            snap_assist: None,
        }
    }

    pub fn set_workarea(&mut self, workarea: WindowRect) {
        self.workarea = workarea;
    }

    pub fn register_window(&mut self, win: DwmWin11Window) {
        if let Some(existing) = self.windows.iter_mut().find(|w| w.id == win.id) {
            *existing = win;
        } else {
            self.windows.push(win);
        }
    }

    pub fn remove_window(&mut self, win_id: u32) -> bool {
        if let Some(drag) = self.active_divider_drag {
            if drag.pair.primary_id == win_id || drag.pair.partner_id == win_id {
                self.active_divider_drag = None;
            }
        }
        if let Some(assist) = self.snap_assist {
            if assist.anchor_window_id == win_id {
                self.snap_assist = None;
            }
        }
        let before = self.windows.len();
        self.windows.retain(|w| w.id != win_id);
        self.windows.len() != before
    }

    pub fn window(&self, win_id: u32) -> Option<&DwmWin11Window> {
        self.windows.iter().find(|w| w.id == win_id)
    }

    pub fn window_mut(&mut self, win_id: u32) -> Option<&mut DwmWin11Window> {
        self.windows.iter_mut().find(|w| w.id == win_id)
    }

    pub fn windows(&self) -> &[DwmWin11Window] {
        &self.windows
    }

    /// `dwmapi.dll!DwmExtendFrameIntoClientArea`
    pub fn dwm_extend_frame_into_client_area(&mut self, win_id: u32, margins: DwmMargins) -> bool {
        let Some(win) = self.window_mut(win_id) else {
            return false;
        };
        win.extended_margins = margins;
        true
    }

    /// `dwmapi.dll!DwmSetWindowAttribute`
    pub fn dwm_set_window_attribute(
        &mut self,
        win_id: u32,
        attr: DwmWindowAttribute,
        value: i32,
    ) -> bool {
        let Some(win) = self.window_mut(win_id) else {
            return false;
        };
        match attr {
            DwmWindowAttribute::WindowCornerPreference => {
                win.corner_radius = value.clamp(0, 16);
                true
            }
            DwmWindowAttribute::SystemBackdropType => {
                win.backdrop = match value {
                    1 => Win11BackdropKind::None,
                    2 => Win11BackdropKind::Mica,
                    3 => Win11BackdropKind::Acrylic,
                    4 => Win11BackdropKind::MicaAlt,
                    _ => return false,
                };
                true
            }
            _ => false,
        }
    }

    /// `dwmapi.dll!DwmGetWindowAttribute`
    pub fn dwm_get_window_attribute(&self, win_id: u32, attr: DwmWindowAttribute) -> Option<i32> {
        let win = self.window(win_id)?;
        match attr {
            DwmWindowAttribute::NcRenderingEnabled => Some(1),
            DwmWindowAttribute::WindowCornerPreference => {
                Some(if win.maximized { 0 } else { win.corner_radius })
            }
            DwmWindowAttribute::SystemBackdropType => Some(win.backdrop as i32),
            DwmWindowAttribute::ExtendedFrameBounds => Some(win.rect.w),
        }
    }

    /// Compute the exact desktop rectangle for any Windows 11 Snap Zone.
    pub fn snap_zone_rect(&self, zone: Win11SnapZone) -> WindowRect {
        let wa = self.workarea;
        let half_w = wa.w / 2;
        let half_h = wa.h / 2;
        let third_w = wa.w / 3;
        match zone {
            Win11SnapZone::LeftHalf => WindowRect::new(wa.x, wa.y, half_w, wa.h),
            Win11SnapZone::RightHalf => WindowRect::new(wa.x + half_w, wa.y, wa.w - half_w, wa.h),
            Win11SnapZone::TopLeftQuadrant => WindowRect::new(wa.x, wa.y, half_w, half_h),
            Win11SnapZone::TopRightQuadrant => {
                WindowRect::new(wa.x + half_w, wa.y, wa.w - half_w, half_h)
            }
            Win11SnapZone::BottomLeftQuadrant => {
                WindowRect::new(wa.x, wa.y + half_h, half_w, wa.h - half_h)
            }
            Win11SnapZone::BottomRightQuadrant => {
                WindowRect::new(wa.x + half_w, wa.y + half_h, wa.w - half_w, wa.h - half_h)
            }
            Win11SnapZone::LeftThird => WindowRect::new(wa.x, wa.y, third_w, wa.h),
            Win11SnapZone::CenterThird => WindowRect::new(wa.x + third_w, wa.y, third_w, wa.h),
            Win11SnapZone::RightThird => {
                WindowRect::new(wa.x + third_w * 2, wa.y, wa.w - third_w * 2, wa.h)
            }
            Win11SnapZone::Maximize => wa,
        }
    }

    /// Hit-test a dragged titlebar cursor position against Win11 screen edge/corner Snap Zones.
    pub fn hit_test_snap_zone(&self, cursor_x: i32, cursor_y: i32) -> Option<Win11SnapZone> {
        let wa = self.workarea;
        let near_left = cursor_x <= wa.x + WIN11_SNAP_EDGE_THRESHOLD_PX;
        let near_right = cursor_x >= wa.right() - WIN11_SNAP_EDGE_THRESHOLD_PX;
        let near_top = cursor_y <= wa.y + WIN11_SNAP_EDGE_THRESHOLD_PX;
        let near_bottom = cursor_y >= wa.bottom() - WIN11_SNAP_EDGE_THRESHOLD_PX;

        if near_left && near_top {
            Some(Win11SnapZone::TopLeftQuadrant)
        } else if near_right && near_top {
            Some(Win11SnapZone::TopRightQuadrant)
        } else if near_left && near_bottom {
            Some(Win11SnapZone::BottomLeftQuadrant)
        } else if near_right && near_bottom {
            Some(Win11SnapZone::BottomRightQuadrant)
        } else if near_left {
            Some(Win11SnapZone::LeftHalf)
        } else if near_right {
            Some(Win11SnapZone::RightHalf)
        } else if near_top {
            Some(Win11SnapZone::Maximize)
        } else {
            None
        }
    }

    /// Snap a window into a Win11 Snap Zone and open Snap Assist for the complementary zone.
    pub fn snap_window(&mut self, win_id: u32, zone: Win11SnapZone) -> Option<WindowRect> {
        let target = self.snap_zone_rect(zone);
        let win = self.window_mut(win_id)?;
        if win.snap_zone.is_none() && !win.maximized {
            win.restore_rect = win.rect;
        }
        win.rect = target;
        win.minimized = false;
        win.maximized = zone == Win11SnapZone::Maximize;
        win.snap_zone = Some(zone);

        let complement = match zone {
            Win11SnapZone::LeftHalf => Some(Win11SnapZone::RightHalf),
            Win11SnapZone::RightHalf => Some(Win11SnapZone::LeftHalf),
            Win11SnapZone::TopLeftQuadrant => Some(Win11SnapZone::TopRightQuadrant),
            Win11SnapZone::TopRightQuadrant => Some(Win11SnapZone::TopLeftQuadrant),
            Win11SnapZone::BottomLeftQuadrant => Some(Win11SnapZone::BottomRightQuadrant),
            Win11SnapZone::BottomRightQuadrant => Some(Win11SnapZone::BottomLeftQuadrant),
            _ => None,
        };
        self.snap_assist = complement.map(|offered_zone| SnapAssistState {
            anchor_window_id: win_id,
            offered_zone,
            preview_rect: self.snap_zone_rect(offered_zone),
        });
        Some(target)
    }

    /// Accept the active Snap Assist offer with a partner window.
    pub fn accept_snap_assist(&mut self, partner_win_id: u32) -> Option<WindowRect> {
        let assist = self.snap_assist.take()?;
        if partner_win_id == assist.anchor_window_id {
            return None;
        }
        let target = assist.preview_rect;
        let win = self.window_mut(partner_win_id)?;
        if win.snap_zone.is_none() && !win.maximized {
            win.restore_rect = win.rect;
        }
        win.rect = target;
        win.minimized = false;
        win.maximized = false;
        win.snap_zone = Some(assist.offered_zone);
        Some(target)
    }

    /// Detach a window from its snap/split group when the user drags its titlebar,
    /// restoring its pre-snap dimensions without disturbing its split partner.
    pub fn begin_titlebar_drag(&mut self, win_id: u32) -> bool {
        if let Some(drag) = self.active_divider_drag {
            if drag.pair.primary_id == win_id || drag.pair.partner_id == win_id {
                self.active_divider_drag = None;
            }
        }
        let Some(win) = self.window_mut(win_id) else {
            return false;
        };
        let was_snapped = win.snap_zone.is_some() || win.maximized;
        if was_snapped {
            win.rect.w = win.restore_rect.w.max(win.min_width);
            win.rect.h = win.restore_rect.h.max(win.min_height);
            win.snap_zone = None;
            win.maximized = false;
        }
        was_snapped
    }

    /// Automatically detect all pairs of visible non-minimized windows that share
    /// an adjacent vertical or horizontal border (within `<= 8px` tolerance).
    pub fn detect_split_pairs(&self) -> Vec<SplitBorderPair> {
        let mut pairs = Vec::new();
        for i in 0..self.windows.len() {
            let a = &self.windows[i];
            if !a.visible || a.minimized {
                continue;
            }
            for j in (i + 1)..self.windows.len() {
                let b = &self.windows[j];
                if !b.visible || b.minimized {
                    continue;
                }
                if let Some(pair) = Self::check_adjacent_pair(a, b) {
                    pairs.push(pair);
                } else if let Some(pair) = Self::check_adjacent_pair(b, a) {
                    pairs.push(pair);
                }
            }
        }
        pairs
    }

    fn check_adjacent_pair(a: &DwmWin11Window, b: &DwmWin11Window) -> Option<SplitBorderPair> {
        // Vertical shared border: `a` on left, `b` on right
        let v_top = a.rect.y.max(b.rect.y);
        let v_bot = a.rect.bottom().min(b.rect.bottom());
        if v_bot - v_top >= WIN11_MIN_SHARED_SPAN_PX
            && (a.rect.right() - b.rect.x).abs() <= WIN11_SPLIT_SNAP_TOLERANCE_PX
        {
            let div_x = (a.rect.right() + b.rect.x) / 2;
            let mid_y = (v_top + v_bot) / 2;
            let pill_h = WIN11_DIVIDER_PILL_LENGTH_PX.min((v_bot - v_top - 8).max(16));
            return Some(SplitBorderPair {
                primary_id: a.id,
                partner_id: b.id,
                orientation: SplitOrientation::Vertical,
                divider_pos: div_x,
                span_start: v_top,
                span_end: v_bot,
                pill_rect: WindowRect::new(
                    div_x - WIN11_DIVIDER_PILL_THICKNESS_PX / 2,
                    mid_y - pill_h / 2,
                    WIN11_DIVIDER_PILL_THICKNESS_PX,
                    pill_h,
                ),
            });
        }

        // Horizontal shared border: `a` on top, `b` on bottom
        let h_left = a.rect.x.max(b.rect.x);
        let h_right = a.rect.right().min(b.rect.right());
        if h_right - h_left >= WIN11_MIN_SHARED_SPAN_PX
            && (a.rect.bottom() - b.rect.y).abs() <= WIN11_SPLIT_SNAP_TOLERANCE_PX
        {
            let div_y = (a.rect.bottom() + b.rect.y) / 2;
            let mid_x = (h_left + h_right) / 2;
            let pill_w = WIN11_DIVIDER_PILL_LENGTH_PX.min((h_right - h_left - 8).max(16));
            return Some(SplitBorderPair {
                primary_id: a.id,
                partner_id: b.id,
                orientation: SplitOrientation::Horizontal,
                divider_pos: div_y,
                span_start: h_left,
                span_end: h_right,
                pill_rect: WindowRect::new(
                    mid_x - pill_w / 2,
                    div_y - WIN11_DIVIDER_PILL_THICKNESS_PX / 2,
                    pill_w,
                    WIN11_DIVIDER_PILL_THICKNESS_PX,
                ),
            });
        }

        None
    }

    /// Hit-test a pointer coordinate against all detected shared split-screen borders.
    pub fn hit_test_split_divider(&self, px: i32, py: i32) -> Option<SplitBorderPair> {
        let tol = WIN11_SPLIT_SNAP_TOLERANCE_PX;
        for pair in self.detect_split_pairs() {
            match pair.orientation {
                SplitOrientation::Vertical => {
                    if (px - pair.divider_pos).abs() <= tol
                        && py >= pair.span_start
                        && py <= pair.span_end
                    {
                        return Some(pair);
                    }
                }
                SplitOrientation::Horizontal => {
                    if (py - pair.divider_pos).abs() <= tol
                        && px >= pair.span_start
                        && px <= pair.span_end
                    {
                        return Some(pair);
                    }
                }
            }
        }
        None
    }

    /// Begin a synchronized divider drag if `(px, py)` hits a shared split-screen border.
    pub fn begin_divider_drag(&mut self, px: i32, py: i32) -> Option<SplitBorderPair> {
        let pair = self.hit_test_split_divider(px, py)?;
        self.active_divider_drag = Some(ActiveDividerDrag {
            pair,
            start_cursor_x: px,
            start_cursor_y: py,
        });
        Some(pair)
    }

    /// Update an active synchronized divider drag, resizing BOTH paired windows
    /// proportionally in lockstep while clamping to `min_width`/`min_height` and `workarea`.
    pub fn update_divider_drag(&mut self, px: i32, py: i32) -> Option<SplitBorderPair> {
        let mut drag = self.active_divider_drag?;
        let wa = self.workarea;
        let idx_a = self.windows.iter().position(|w| w.id == drag.pair.primary_id)?;
        let idx_b = self.windows.iter().position(|w| w.id == drag.pair.partner_id)?;
        if idx_a == idx_b {
            return None;
        }

        match drag.pair.orientation {
            SplitOrientation::Vertical => {
                let a_x = self.windows[idx_a].rect.x;
                let a_min_w = self.windows[idx_a].min_width;
                let b_right = self.windows[idx_b].rect.right().min(wa.right());
                let b_min_w = self.windows[idx_b].min_width;
                let lo = (a_x + a_min_w).max(wa.x);
                let hi = b_right - b_min_w;
                if lo > hi {
                    return None;
                }
                let next_x = px.clamp(lo, hi);
                self.windows[idx_a].rect.w = next_x - a_x;
                self.windows[idx_b].rect.x = next_x;
                self.windows[idx_b].rect.w = b_right - next_x;
                drag.pair.divider_pos = next_x;
                drag.pair.pill_rect.x = next_x - drag.pair.pill_rect.w / 2;
            }
            SplitOrientation::Horizontal => {
                let a_y = self.windows[idx_a].rect.y;
                let a_min_h = self.windows[idx_a].min_height;
                let b_bottom = self.windows[idx_b].rect.bottom().min(wa.bottom());
                let b_min_h = self.windows[idx_b].min_height;
                let lo = (a_y + a_min_h).max(wa.y);
                let hi = b_bottom - b_min_h;
                if lo > hi {
                    return None;
                }
                let next_y = py.clamp(lo, hi);
                self.windows[idx_a].rect.h = next_y - a_y;
                self.windows[idx_b].rect.y = next_y;
                self.windows[idx_b].rect.h = b_bottom - next_y;
                drag.pair.divider_pos = next_y;
                drag.pair.pill_rect.y = next_y - drag.pair.pill_rect.h / 2;
            }
        }

        self.active_divider_drag = Some(drag);
        Some(drag.pair)
    }

    pub fn end_divider_drag(&mut self) -> Option<SplitBorderPair> {
        self.active_divider_drag.take().map(|d| d.pair)
    }

    /// Resize a free window's border and magnetically dock it flush against an
    /// adjacent visible window's opposite border when within `<= 8px`, returning
    /// the newly formed `SplitBorderPair` if docked.
    pub fn dock_free_window_border(
        &mut self,
        win_id: u32,
        edge: WindowResizeEdge,
        new_pos: i32,
    ) -> Option<SplitBorderPair> {
        let wa = self.workarea;
        let idx = self.windows.iter().position(|w| w.id == win_id)?;
        let mut target_pos = new_pos;

        // Magnetic snap to any visible peer's opposite border within tolerance.
        let my_rect = self.windows[idx].rect;
        for (other_idx, other) in self.windows.iter().enumerate() {
            if other_idx == idx || !other.visible || other.minimized {
                continue;
            }
            match edge {
                WindowResizeEdge::Right => {
                    let overlap = my_rect.bottom().min(other.rect.bottom())
                        - my_rect.y.max(other.rect.y);
                    if overlap >= WIN11_MIN_SHARED_SPAN_PX
                        && (target_pos - other.rect.x).abs() <= WIN11_SPLIT_SNAP_TOLERANCE_PX
                    {
                        target_pos = other.rect.x;
                        break;
                    }
                }
                WindowResizeEdge::Left => {
                    let overlap = my_rect.bottom().min(other.rect.bottom())
                        - my_rect.y.max(other.rect.y);
                    if overlap >= WIN11_MIN_SHARED_SPAN_PX
                        && (target_pos - other.rect.right()).abs() <= WIN11_SPLIT_SNAP_TOLERANCE_PX
                    {
                        target_pos = other.rect.right();
                        break;
                    }
                }
                WindowResizeEdge::Bottom => {
                    let overlap = my_rect.right().min(other.rect.right())
                        - my_rect.x.max(other.rect.x);
                    if overlap >= WIN11_MIN_SHARED_SPAN_PX
                        && (target_pos - other.rect.y).abs() <= WIN11_SPLIT_SNAP_TOLERANCE_PX
                    {
                        target_pos = other.rect.y;
                        break;
                    }
                }
                WindowResizeEdge::Top => {
                    let overlap = my_rect.right().min(other.rect.right())
                        - my_rect.x.max(other.rect.x);
                    if overlap >= WIN11_MIN_SHARED_SPAN_PX
                        && (target_pos - other.rect.bottom()).abs() <= WIN11_SPLIT_SNAP_TOLERANCE_PX
                    {
                        target_pos = other.rect.bottom();
                        break;
                    }
                }
            }
        }

        let win = &mut self.windows[idx];
        match edge {
            WindowResizeEdge::Right => {
                let clamped = target_pos.clamp(win.rect.x + win.min_width, wa.right());
                win.rect.w = clamped - win.rect.x;
            }
            WindowResizeEdge::Left => {
                let right = win.rect.right();
                let clamped = target_pos.clamp(wa.x, right - win.min_width);
                win.rect.x = clamped;
                win.rect.w = right - clamped;
            }
            WindowResizeEdge::Bottom => {
                let clamped = target_pos.clamp(win.rect.y + win.min_height, wa.bottom());
                win.rect.h = clamped - win.rect.y;
            }
            WindowResizeEdge::Top => {
                let bottom = win.rect.bottom();
                let clamped = target_pos.clamp(wa.y, bottom - win.min_height);
                win.rect.y = clamped;
                win.rect.h = bottom - clamped;
            }
        }

        self.detect_split_pairs()
            .into_iter()
            .find(|p| p.primary_id == win_id || p.partner_id == win_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win11_snap_zones_and_snap_assist_layout_accurately() {
        let wa = WindowRect::new(0, 0, 1200, 720);
        let mut dwm = DwmWin11Compositor::new(wa);
        dwm.register_window(DwmWin11Window::new(1, WindowRect::new(80, 60, 500, 400)));
        dwm.register_window(DwmWin11Window::new(2, WindowRect::new(200, 100, 500, 400)));

        // Snap Left 50% -> Snap Assist offers Right 50%
        let left = dwm.snap_window(1, Win11SnapZone::LeftHalf).unwrap();
        assert_eq!(left, WindowRect::new(0, 0, 600, 720));
        assert_eq!(dwm.snap_assist.unwrap().offered_zone, Win11SnapZone::RightHalf);

        // Accept Snap Assist with window 2
        let right = dwm.accept_snap_assist(2).unwrap();
        assert_eq!(right, WindowRect::new(600, 0, 600, 720));
        assert!(dwm.snap_assist.is_none());

        // Verify 4 Quadrants, 3-Column, and Maximize zone geometry
        assert_eq!(
            dwm.snap_zone_rect(Win11SnapZone::TopLeftQuadrant),
            WindowRect::new(0, 0, 600, 360)
        );
        assert_eq!(
            dwm.snap_zone_rect(Win11SnapZone::BottomRightQuadrant),
            WindowRect::new(600, 360, 600, 360)
        );
        assert_eq!(
            dwm.snap_zone_rect(Win11SnapZone::CenterThird),
            WindowRect::new(400, 0, 400, 720)
        );
        assert_eq!(dwm.snap_zone_rect(Win11SnapZone::Maximize), wa);
    }

    #[test]
    fn automatic_adjacent_border_split_detection_and_synchronized_divider_drag() {
        let wa = WindowRect::new(0, 0, 1200, 720);
        let mut dwm = DwmWin11Compositor::new(wa);
        dwm.register_window(DwmWin11Window::new(1, WindowRect::new(0, 0, 598, 720)));
        dwm.register_window(DwmWin11Window::new(2, WindowRect::new(602, 0, 598, 720)));

        // Within 8px tolerance (gap = 4px) -> automatically detected as a vertical split pair
        let pairs = dwm.detect_split_pairs();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].orientation, SplitOrientation::Vertical);
        assert_eq!(pairs[0].divider_pos, 600);
        assert_eq!(pairs[0].pill_rect.w, WIN11_DIVIDER_PILL_THICKNESS_PX);

        // Drag shared divider from x=600 to x=750 -> both windows resize in lockstep
        assert!(dwm.begin_divider_drag(600, 360).is_some());
        let moved = dwm.update_divider_drag(750, 360).unwrap();
        assert_eq!(moved.divider_pos, 750);
        assert_eq!(dwm.window(1).unwrap().rect, WindowRect::new(0, 0, 750, 720));
        assert_eq!(dwm.window(2).unwrap().rect, WindowRect::new(750, 0, 450, 720));

        // Min-width clamping: dragging past right limit clamps to 1200 - 240 = 960
        let clamped = dwm.update_divider_drag(1150, 360).unwrap();
        assert_eq!(clamped.divider_pos, 960);
        assert_eq!(dwm.window(1).unwrap().rect.w, 960);
        assert_eq!(dwm.window(2).unwrap().rect.w, 240);

        dwm.end_divider_drag();
        assert!(dwm.active_divider_drag.is_none());
    }

    #[test]
    fn horizontal_split_magnetic_docking_and_titlebar_detach() {
        let wa = WindowRect::new(0, 0, 1000, 800);
        let mut dwm = DwmWin11Compositor::new(wa);
        dwm.register_window(DwmWin11Window::new(10, WindowRect::new(0, 0, 1000, 350)));
        dwm.register_window(DwmWin11Window::new(20, WindowRect::new(0, 400, 1000, 400)));

        // Initially 50px apart -> not paired
        assert!(dwm.detect_split_pairs().is_empty());

        // Drag top window's bottom border to y=396 (within 8px of window 20's top y=400) -> magnetic dock!
        let docked = dwm
            .dock_free_window_border(10, WindowResizeEdge::Bottom, 396)
            .expect("expected magnetic dock into horizontal split pair");
        assert_eq!(docked.orientation, SplitOrientation::Horizontal);
        assert_eq!(dwm.window(10).unwrap().rect.bottom(), 400);

        // Synchronized horizontal divider drag
        assert!(dwm.begin_divider_drag(500, 400).is_some());
        dwm.update_divider_drag(500, 500).unwrap();
        assert_eq!(dwm.window(10).unwrap().rect.h, 500);
        assert_eq!(dwm.window(20).unwrap().rect.y, 500);
        assert_eq!(dwm.window(20).unwrap().rect.h, 300);
        dwm.end_divider_drag();

        // Titlebar drag detaches snapped window cleanly without disturbing partner
        dwm.snap_window(10, Win11SnapZone::LeftHalf);
        assert!(dwm.begin_titlebar_drag(10));
        assert!(dwm.window(10).unwrap().snap_zone.is_none());
        assert_eq!(dwm.window(20).unwrap().rect, WindowRect::new(0, 500, 1000, 300));
    }

    #[test]
    fn win11_dwm_attributes_and_frame_metrics() {
        let mut dwm = DwmWin11Compositor::new(WindowRect::new(0, 0, 1280, 720));
        dwm.register_window(DwmWin11Window::new(7, WindowRect::new(100, 100, 640, 480)));

        assert!(dwm.dwm_extend_frame_into_client_area(7, DwmMargins::SHEET_OF_GLASS));
        assert_eq!(
            dwm.dwm_get_window_attribute(7, DwmWindowAttribute::WindowCornerPreference),
            Some(WIN11_CORNER_RADIUS_PX)
        );
        assert!(dwm.dwm_set_window_attribute(
            7,
            DwmWindowAttribute::SystemBackdropType,
            Win11BackdropKind::Acrylic as i32
        ));
        let metrics = dwm.window(7).unwrap().frame_metrics();
        assert_eq!(metrics.corner_radius_px, 8);
        assert_eq!(metrics.titlebar_height_px, 32);
        assert_eq!(metrics.caption_button_w_px, 46);
        assert_eq!(metrics.acrylic_blur_radius_px, 30);

        // Maximized windows drop rounded corners to 0px
        dwm.snap_window(7, Win11SnapZone::Maximize);
        assert_eq!(
            dwm.dwm_get_window_attribute(7, DwmWindowAttribute::WindowCornerPreference),
            Some(0)
        );
    }
}
