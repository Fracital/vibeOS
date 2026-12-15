//! Edge snapping engine (`SnapEngine`), keyboard snap state machine,
//! restore-on-drag-off, animated snap preview ghost overlay, Snap Assist,
//! and side-by-side shared-edge divider resizing.

use super::aero_shake::{AeroShakeDetector, AeroShakeEvent};
use super::animator::cubic_ease_out;
use super::types::{
    ManagedWindow, Point, Rect, SnapPreviewStyle, SnapZone, WinEdition, WindowId, WindowState,
};

/// Animated snap preview ghost overlay expanding from cursor to target zone.
#[derive(Debug, Clone, PartialEq)]
pub struct SnapPreviewOverlay {
    pub zone: SnapZone,
    pub style: SnapPreviewStyle,
    pub origin_rect: Rect,
    pub target_rect: Rect,
    pub current_rect: Rect,
    pub elapsed_ms: u32,
    pub duration_ms: u32,
    pub opacity: f32,
    pub corner_radius: u16,
}

impl SnapPreviewOverlay {
    pub fn new(zone: SnapZone, cursor: Point, target_rect: Rect, style: SnapPreviewStyle) -> Self {
        let origin_rect = Rect::new(cursor.x - 16, cursor.y - 16, 32, 32);
        let corner_radius = match style {
            SnapPreviewStyle::AeroGlass7 => 4,
            SnapPreviewStyle::Frosted10 => 0,
            SnapPreviewStyle::RoundedAcrylic11 => 8,
        };
        let duration_ms = match style {
            SnapPreviewStyle::AeroGlass7 => 180,
            SnapPreviewStyle::Frosted10 => 150,
            SnapPreviewStyle::RoundedAcrylic11 => 160,
        };
        Self {
            zone,
            style,
            origin_rect,
            target_rect,
            current_rect: origin_rect,
            elapsed_ms: 0,
            duration_ms,
            opacity: 0.0,
            corner_radius,
        }
    }

    /// Advance the expanding preview animation by `dt_ms` using DWM cubic-bezier ease-out.
    pub fn advance(&mut self, dt_ms: u32) {
        self.elapsed_ms = self.elapsed_ms.saturating_add(dt_ms).min(self.duration_ms);
        let t = if self.duration_ms == 0 {
            1.0
        } else {
            self.elapsed_ms as f32 / self.duration_ms as f32
        };
        let eased = cubic_ease_out(t);
        self.current_rect = if self.elapsed_ms >= self.duration_ms {
            self.target_rect
        } else {
            self.origin_rect.lerp(self.target_rect, eased)
        };
        self.opacity = match self.style {
            SnapPreviewStyle::AeroGlass7 => 0.42 * eased,
            SnapPreviewStyle::Frosted10 => 0.35 * eased,
            SnapPreviewStyle::RoundedAcrylic11 => 0.48 * eased,
        };
    }

    pub fn progress(&self) -> f32 {
        if self.duration_ms == 0 {
            1.0
        } else {
            (self.elapsed_ms as f32 / self.duration_ms as f32).clamp(0.0, 1.0)
        }
    }
}

/// Candidate thumbnail entry presented by Win 10/11 Snap Assist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapAssistCandidate {
    pub window_id: WindowId,
    pub title: String,
    pub icon_id: u32,
}

/// Active Snap Assist picker in the complementary zone after snapping a window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapAssistState {
    pub anchor_window: WindowId,
    pub anchor_zone: SnapZone,
    pub target_zone: SnapZone,
    pub target_rect: Rect,
    pub candidates: Vec<SnapAssistCandidate>,
    pub selected_index: Option<usize>,
}

/// Shared vertical divider between two side-by-side snapped windows (Win 10/11).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SharedEdgeDivider {
    pub left_window: WindowId,
    pub right_window: WindowId,
    pub divider_x: i32,
    pub work_area: Rect,
    pub hit_width: i32,
}

impl SharedEdgeDivider {
    /// Returns true if `pt` lies within the draggable shared divider bar.
    pub fn hit_test(&self, pt: Point) -> bool {
        let half = (self.hit_width / 2).max(1);
        pt.x >= self.divider_x - half
            && pt.x <= self.divider_x + half
            && pt.y >= self.work_area.y
            && pt.y < self.work_area.bottom()
    }
}

/// Keyboard shortcuts handled by `SnapEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SnapKeyCommand {
    WinLeft,
    WinRight,
    WinUp,
    WinDown,
    WinShiftUp,
    WinHome,
    WinD,
    WinM,
    WinShiftM,
}

/// Outcome of a keyboard snap command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SnapKeyOutcome {
    Ignored,
    WindowUpdated(WindowId, WindowState),
    ShowDesktopToggled { active: bool, affected: Vec<WindowId> },
    MinimizeAll(Vec<WindowId>),
    RestoreAll(Vec<WindowId>),
    AeroShake(AeroShakeEvent),
}

#[derive(Debug, Clone, Copy)]
struct DragSession {
    window_id: WindowId,
    start_cursor: Point,
    grab_offset_x: i32,
    grab_offset_y: i32,
    pre_drag_bounds: Rect,
    started_snapped_or_max: bool,
    unsnapped_during_drag: bool,
}

/// Core Windows edge-snapping, keyboard-snapping, Snap Assist, and shared-divider engine.
#[derive(Debug, Clone)]
pub struct SnapEngine {
    pub edition: WinEdition,
    pub work_area: Rect,
    /// Distance in pixels from left/right/top edges that activates edge snap (default 8px).
    pub edge_threshold: i32,
    /// Distance in pixels from screen corners that activates 25% quadrant snap (default 32px).
    pub corner_threshold: i32,
    /// Drag distance in pixels required to pull a snapped/maximized window off its edge.
    pub drag_off_threshold: i32,

    preview: Option<SnapPreviewOverlay>,
    snap_assist: Option<SnapAssistState>,
    shared_divider: Option<SharedEdgeDivider>,
    drag_session: Option<DragSession>,

    show_desktop_active: bool,
    pre_show_desktop_states: Vec<(WindowId, WindowState)>,
    pre_minimize_all_states: Vec<(WindowId, WindowState)>,
}

impl SnapEngine {
    pub fn new(edition: WinEdition, work_area: Rect) -> Self {
        Self {
            edition,
            work_area,
            edge_threshold: 8,
            corner_threshold: 32,
            drag_off_threshold: 6,
            preview: None,
            snap_assist: None,
            shared_divider: None,
            drag_session: None,
            show_desktop_active: false,
            pre_show_desktop_states: Vec::new(),
            pre_minimize_all_states: Vec::new(),
        }
    }

    pub fn preview(&self) -> Option<&SnapPreviewOverlay> {
        self.preview.as_ref()
    }

    pub fn snap_assist(&self) -> Option<&SnapAssistState> {
        self.snap_assist.as_ref()
    }

    pub fn shared_divider(&self) -> Option<SharedEdgeDivider> {
        self.shared_divider
    }

    pub fn is_show_desktop_active(&self) -> bool {
        self.show_desktop_active
    }

    /// Detect which edge or corner snap zone corresponds to `cursor` on the current edition.
    pub fn detect_zone_at_cursor(&self, cursor: Point) -> Option<SnapZone> {
        if !self.edition.supports_aero_snap()
            || self.work_area.width <= 0
            || self.work_area.height <= 0
        {
            return None;
        }

        let wa = self.work_area;
        let near_left = cursor.x <= wa.x + self.edge_threshold;
        let near_right = cursor.x >= wa.right() - 1 - self.edge_threshold;
        let near_top = cursor.y <= wa.y + self.edge_threshold;
        let near_bottom = cursor.y >= wa.bottom() - 1 - self.edge_threshold;

        if self.edition.supports_corner_snap() {
            let in_left_corner = cursor.x <= wa.x + self.corner_threshold;
            let in_right_corner = cursor.x >= wa.right() - 1 - self.corner_threshold;
            let in_top_corner = cursor.y <= wa.y + self.corner_threshold;
            let in_bottom_corner = cursor.y >= wa.bottom() - 1 - self.corner_threshold;

            if (near_left && in_top_corner) || (near_top && in_left_corner) {
                return Some(SnapZone::TopLeftQuarter);
            }
            if (near_right && in_top_corner) || (near_top && in_right_corner) {
                return Some(SnapZone::TopRightQuarter);
            }
            if (near_left && in_bottom_corner) || (near_bottom && in_left_corner) {
                return Some(SnapZone::BottomLeftQuarter);
            }
            if (near_right && in_bottom_corner) || (near_bottom && in_right_corner) {
                return Some(SnapZone::BottomRightQuarter);
            }
        }

        if near_left {
            return Some(SnapZone::LeftHalf);
        }
        if near_right {
            return Some(SnapZone::RightHalf);
        }
        if near_top {
            return Some(SnapZone::TopMaximize);
        }

        None
    }

    /// Compute the exact desktop rectangle for `zone` inside `work_area`.
    pub fn zone_rect(&self, zone: SnapZone, current_bounds: Rect) -> Rect {
        let wa = self.work_area;
        let left_w = wa.width / 2;
        let right_w = wa.width - left_w;
        let top_h = wa.height / 2;
        let bottom_h = wa.height - top_h;

        match zone {
            SnapZone::LeftHalf => Rect::new(wa.x, wa.y, left_w, wa.height),
            SnapZone::RightHalf => Rect::new(wa.x + left_w, wa.y, right_w, wa.height),
            SnapZone::TopMaximize => wa,
            SnapZone::TopLeftQuarter => Rect::new(wa.x, wa.y, left_w, top_h),
            SnapZone::TopRightQuarter => Rect::new(wa.x + left_w, wa.y, right_w, top_h),
            SnapZone::BottomLeftQuarter => Rect::new(wa.x, wa.y + top_h, left_w, bottom_h),
            SnapZone::BottomRightQuarter => {
                Rect::new(wa.x + left_w, wa.y + top_h, right_w, bottom_h)
            }
            SnapZone::VerticalMaximize => {
                Rect::new(current_bounds.x, wa.y, current_bounds.width, wa.height)
            }
            SnapZone::CustomSlot { rect, .. } => rect,
        }
    }

    /// Apply a snap zone directly to `win`, capturing `restore_bounds` if leaving `Normal`.
    pub fn apply_snap(&mut self, win: &mut ManagedWindow, zone: SnapZone) -> bool {
        if !win.resizable && !matches!(zone, SnapZone::TopMaximize) {
            return false;
        }
        if matches!(zone, SnapZone::TopMaximize) && !win.maximizable {
            return false;
        }
        win.capture_restore_bounds_if_normal();
        let target = self.zone_rect(zone, win.bounds);
        win.bounds = target;
        win.state = match zone {
            SnapZone::TopMaximize => WindowState::Maximized,
            SnapZone::VerticalMaximize => WindowState::VerticalMaximized,
            other => WindowState::Snapped(other),
        };
        win.visible = true;
        true
    }

    /// Toggle Vertical Maximize (double-clicking the top or bottom resize border).
    /// Stretches top-to-bottom of `work_area` while preserving X and width.
    pub fn toggle_vertical_maximize(&mut self, win: &mut ManagedWindow) -> bool {
        if !self.edition.supports_aero_snap() || !win.resizable {
            return false;
        }
        if win.state == WindowState::VerticalMaximized {
            win.bounds = win.restore_bounds;
            win.state = WindowState::Normal;
            true
        } else {
            self.apply_snap(win, SnapZone::VerticalMaximize)
        }
    }

    /// Begin dragging `win` from its title bar at `cursor`.
    pub fn begin_drag(&mut self, win: &ManagedWindow, cursor: Point) {
        self.snap_assist = None;
        self.preview = None;
        self.drag_session = Some(DragSession {
            window_id: win.id,
            start_cursor: cursor,
            grab_offset_x: cursor.x - win.bounds.x,
            grab_offset_y: cursor.y - win.bounds.y,
            pre_drag_bounds: win.bounds,
            started_snapped_or_max: win.state.is_snapped_or_maximized(),
            unsnapped_during_drag: false,
        });
    }

    /// Update an active title-bar drag. Handles restore-on-drag-off when pulling a
    /// snapped or maximized window away from its edge, and updates the snap preview overlay.
    pub fn update_drag(
        &mut self,
        win: &mut ManagedWindow,
        cursor: Point,
        dt_ms: u32,
    ) -> Option<SnapZone> {
        let session = self.drag_session.as_mut()?;
        if session.window_id != win.id {
            return None;
        }

        let dist_x = (cursor.x - session.start_cursor.x).abs();
        let dist_y = (cursor.y - session.start_cursor.y).abs();

        if session.started_snapped_or_max && !session.unsnapped_during_drag {
            if dist_x >= self.drag_off_threshold || dist_y >= self.drag_off_threshold {
                // Restore exact pre-snap width/height centered proportionally under the cursor.
                let pre = session.pre_drag_bounds;
                let restore = win.restore_bounds;
                let ratio_x = if pre.width > 0 {
                    ((session.start_cursor.x - pre.x) as f32 / pre.width as f32).clamp(0.1, 0.9)
                } else {
                    0.5
                };
                let new_grab_x = (restore.width as f32 * ratio_x).round() as i32;
                let new_grab_y = session.grab_offset_y.clamp(4, 28);

                let max_y = (self.work_area.bottom() - 28).max(self.work_area.y);
                let restored_y = (cursor.y - new_grab_y).clamp(self.work_area.y, max_y);
                win.bounds = Rect::new(
                    cursor.x - new_grab_x,
                    restored_y,
                    restore.width,
                    restore.height,
                );
                win.state = WindowState::Normal;

                session.grab_offset_x = new_grab_x;
                session.grab_offset_y = new_grab_y;
                session.unsnapped_during_drag = true;

                // Pulling one window away invalidates any shared divider referencing it.
                if let Some(div) = self.shared_divider {
                    if div.left_window == win.id || div.right_window == win.id {
                        self.shared_divider = None;
                    }
                }
            }
        } else {
            win.bounds.x = cursor.x - session.grab_offset_x;
            win.bounds.y = cursor.y - session.grab_offset_y;
        }

        let detected = self.detect_zone_at_cursor(cursor);
        match detected {
            Some(zone) => {
                let target = self.zone_rect(zone, win.bounds);
                let style = self.edition.default_preview_style();
                let needs_new = self
                    .preview
                    .as_ref()
                    .map(|p| p.zone != zone)
                    .unwrap_or(true);
                if needs_new {
                    self.preview = Some(SnapPreviewOverlay::new(zone, cursor, target, style));
                }
                if let Some(prev) = self.preview.as_mut() {
                    prev.advance(dt_ms);
                }
            }
            None => {
                self.preview = None;
            }
        }

        detected
    }

    /// Commit the active drag. If a snap preview is active, snaps the window and
    /// opens Win 10/11 Snap Assist when applicable.
    pub fn end_drag(
        &mut self,
        win: &mut ManagedWindow,
        other_windows: &[ManagedWindow],
    ) -> Option<SnapZone> {
        self.drag_session = None;
        let zone = self.preview.take().map(|p| p.zone)?;
        if !self.apply_snap(win, zone) {
            return None;
        }
        self.maybe_open_snap_assist(win.id, zone, other_windows);
        Some(zone)
    }

    /// Open Win 10/11 Snap Assist in the complementary zone if eligible candidate windows exist.
    fn maybe_open_snap_assist(
        &mut self,
        anchor_id: WindowId,
        anchor_zone: SnapZone,
        other_windows: &[ManagedWindow],
    ) {
        if !self.edition.supports_snap_assist() {
            self.snap_assist = None;
            return;
        }

        let target_zone = match anchor_zone {
            SnapZone::LeftHalf => SnapZone::RightHalf,
            SnapZone::RightHalf => SnapZone::LeftHalf,
            SnapZone::TopLeftQuarter => SnapZone::TopRightQuarter,
            SnapZone::TopRightQuarter => SnapZone::TopLeftQuarter,
            SnapZone::BottomLeftQuarter => SnapZone::BottomRightQuarter,
            SnapZone::BottomRightQuarter => SnapZone::BottomLeftQuarter,
            _ => {
                self.snap_assist = None;
                return;
            }
        };

        let candidates: Vec<SnapAssistCandidate> = other_windows
            .iter()
            .filter(|w| {
                w.id != anchor_id
                    && w.visible
                    && w.resizable
                    && w.state != WindowState::Minimized
            })
            .map(|w| SnapAssistCandidate {
                window_id: w.id,
                title: w.title.clone(),
                icon_id: w.icon_id,
            })
            .collect();

        if candidates.is_empty() {
            self.snap_assist = None;
            return;
        }

        let target_rect = self.zone_rect(target_zone, Rect::default());
        self.snap_assist = Some(SnapAssistState {
            anchor_window: anchor_id,
            anchor_zone,
            target_zone,
            target_rect,
            candidates,
            selected_index: Some(0),
        });
    }

    /// Select a candidate from Snap Assist, snapping it into the complementary zone.
    /// When snapping a side-by-side pair (`LeftHalf` + `RightHalf`), registers a
    /// `SharedEdgeDivider` so both windows resize together when dragging the seam.
    pub fn pick_snap_assist(
        &mut self,
        candidate_index: usize,
        windows: &mut [ManagedWindow],
    ) -> Option<WindowId> {
        let assist = self.snap_assist.take()?;
        let candidate = assist.candidates.get(candidate_index)?;
        let chosen_id = candidate.window_id;

        if let Some(win) = windows.iter_mut().find(|w| w.id == chosen_id) {
            self.apply_snap(win, assist.target_zone);
        } else {
            return None;
        }

        match (assist.anchor_zone, assist.target_zone) {
            (SnapZone::LeftHalf, SnapZone::RightHalf) => {
                self.shared_divider = Some(SharedEdgeDivider {
                    left_window: assist.anchor_window,
                    right_window: chosen_id,
                    divider_x: self.work_area.x + self.work_area.width / 2,
                    work_area: self.work_area,
                    hit_width: 10,
                });
            }
            (SnapZone::RightHalf, SnapZone::LeftHalf) => {
                self.shared_divider = Some(SharedEdgeDivider {
                    left_window: chosen_id,
                    right_window: assist.anchor_window,
                    divider_x: self.work_area.x + self.work_area.width / 2,
                    work_area: self.work_area,
                    hit_width: 10,
                });
            }
            _ => {}
        }

        Some(chosen_id)
    }

    /// Dismiss Snap Assist without snapping a second window.
    pub fn dismiss_snap_assist(&mut self) {
        self.snap_assist = None;
    }

    /// Drag the shared divider between two side-by-side snapped windows to `new_x`,
    /// clamping to both windows' minimum widths and resizing both windows simultaneously.
    pub fn resize_shared_divider(
        &mut self,
        new_x: i32,
        windows: &mut [ManagedWindow],
    ) -> bool {
        let Some(mut div) = self.shared_divider else {
            return false;
        };

        let left_min = windows
            .iter()
            .find(|w| w.id == div.left_window)
            .map(|w| w.min_size.0.max(100))
            .unwrap_or(200);
        let right_min = windows
            .iter()
            .find(|w| w.id == div.right_window)
            .map(|w| w.min_size.0.max(100))
            .unwrap_or(200);

        let min_x = div.work_area.x + left_min;
        let max_x = div.work_area.right() - right_min;
        if min_x > max_x {
            return false;
        }

        let clamped_x = new_x.clamp(min_x, max_x);
        div.divider_x = clamped_x;

        let left_w = clamped_x - div.work_area.x;
        let right_w = div.work_area.right() - clamped_x;

        let mut updated = 0;
        for w in windows.iter_mut() {
            if w.id == div.left_window {
                w.bounds = Rect::new(div.work_area.x, div.work_area.y, left_w, div.work_area.height);
                updated += 1;
            } else if w.id == div.right_window {
                w.bounds = Rect::new(clamped_x, div.work_area.y, right_w, div.work_area.height);
                updated += 1;
            }
        }

        self.shared_divider = Some(div);
        updated == 2
    }

    /// Process a Windows keyboard snap shortcut (`Win+Left/Right/Up/Down`,
    /// `Win+Shift+Up`, `Win+Home`, `Win+D`, `Win+M`, `Win+Shift+M`).
    pub fn handle_key_command(
        &mut self,
        cmd: SnapKeyCommand,
        focused_id: Option<WindowId>,
        windows: &mut [ManagedWindow],
        shake_detector: &mut AeroShakeDetector,
    ) -> SnapKeyOutcome {
        match cmd {
            SnapKeyCommand::WinD => return self.toggle_show_desktop(windows),
            SnapKeyCommand::WinM => return self.minimize_all(windows),
            SnapKeyCommand::WinShiftM => return self.restore_minimized_all(windows),
            SnapKeyCommand::WinHome => {
                let Some(fid) = focused_id else {
                    return SnapKeyOutcome::Ignored;
                };
                let ev = shake_detector.toggle_shake(fid, windows);
                return SnapKeyOutcome::AeroShake(ev);
            }
            _ => {}
        }

        if !self.edition.supports_aero_snap() {
            return SnapKeyOutcome::Ignored;
        }

        let Some(fid) = focused_id else {
            return SnapKeyOutcome::Ignored;
        };
        let Some(idx) = windows.iter().position(|w| w.id == fid) else {
            return SnapKeyOutcome::Ignored;
        };

        let corners = self.edition.supports_corner_snap();
        let current_state = windows[idx].state;

        match cmd {
            SnapKeyCommand::WinLeft => {
                match current_state {
                    WindowState::Normal | WindowState::Maximized | WindowState::VerticalMaximized => {
                        self.apply_snap(&mut windows[idx], SnapZone::LeftHalf);
                    }
                    WindowState::Snapped(SnapZone::RightHalf) => {
                        windows[idx].bounds = windows[idx].restore_bounds;
                        windows[idx].state = WindowState::Normal;
                    }
                    WindowState::Snapped(SnapZone::TopRightQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::TopLeftQuarter);
                    }
                    WindowState::Snapped(SnapZone::BottomRightQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::BottomLeftQuarter);
                    }
                    WindowState::Snapped(SnapZone::LeftHalf) => {
                        self.apply_snap(&mut windows[idx], SnapZone::RightHalf);
                    }
                    _ => {
                        self.apply_snap(&mut windows[idx], SnapZone::LeftHalf);
                    }
                }
                let snapped_zone = match windows[idx].state {
                    WindowState::Snapped(z) => Some(z),
                    _ => None,
                };
                if let Some(z) = snapped_zone {
                    let snapshot: Vec<ManagedWindow> = windows.to_vec();
                    self.maybe_open_snap_assist(fid, z, &snapshot);
                }
                SnapKeyOutcome::WindowUpdated(fid, windows[idx].state)
            }
            SnapKeyCommand::WinRight => {
                match current_state {
                    WindowState::Normal | WindowState::Maximized | WindowState::VerticalMaximized => {
                        self.apply_snap(&mut windows[idx], SnapZone::RightHalf);
                    }
                    WindowState::Snapped(SnapZone::LeftHalf) => {
                        windows[idx].bounds = windows[idx].restore_bounds;
                        windows[idx].state = WindowState::Normal;
                    }
                    WindowState::Snapped(SnapZone::TopLeftQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::TopRightQuarter);
                    }
                    WindowState::Snapped(SnapZone::BottomLeftQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::BottomRightQuarter);
                    }
                    WindowState::Snapped(SnapZone::RightHalf) => {
                        self.apply_snap(&mut windows[idx], SnapZone::LeftHalf);
                    }
                    _ => {
                        self.apply_snap(&mut windows[idx], SnapZone::RightHalf);
                    }
                }
                let snapped_zone = match windows[idx].state {
                    WindowState::Snapped(z) => Some(z),
                    _ => None,
                };
                if let Some(z) = snapped_zone {
                    let snapshot: Vec<ManagedWindow> = windows.to_vec();
                    self.maybe_open_snap_assist(fid, z, &snapshot);
                }
                SnapKeyOutcome::WindowUpdated(fid, windows[idx].state)
            }
            SnapKeyCommand::WinUp => {
                match current_state {
                    WindowState::Minimized => {
                        windows[idx].bounds = windows[idx].restore_bounds;
                        windows[idx].state = WindowState::Normal;
                    }
                    WindowState::Snapped(SnapZone::LeftHalf) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::TopLeftQuarter);
                    }
                    WindowState::Snapped(SnapZone::RightHalf) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::TopRightQuarter);
                    }
                    WindowState::Snapped(SnapZone::BottomLeftQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::LeftHalf);
                    }
                    WindowState::Snapped(SnapZone::BottomRightQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::RightHalf);
                    }
                    _ => {
                        self.apply_snap(&mut windows[idx], SnapZone::TopMaximize);
                    }
                }
                SnapKeyOutcome::WindowUpdated(fid, windows[idx].state)
            }
            SnapKeyCommand::WinDown => {
                match current_state {
                    WindowState::Maximized => {
                        windows[idx].bounds = windows[idx].restore_bounds;
                        windows[idx].state = WindowState::Normal;
                    }
                    WindowState::Snapped(SnapZone::TopLeftQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::LeftHalf);
                    }
                    WindowState::Snapped(SnapZone::TopRightQuarter) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::RightHalf);
                    }
                    WindowState::Snapped(SnapZone::LeftHalf) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::BottomLeftQuarter);
                    }
                    WindowState::Snapped(SnapZone::RightHalf) if corners => {
                        self.apply_snap(&mut windows[idx], SnapZone::BottomRightQuarter);
                    }
                    WindowState::Snapped(SnapZone::BottomLeftQuarter)
                    | WindowState::Snapped(SnapZone::BottomRightQuarter) => {
                        windows[idx].bounds = windows[idx].restore_bounds;
                        windows[idx].state = WindowState::Normal;
                    }
                    WindowState::Snapped(_) => {
                        windows[idx].bounds = windows[idx].restore_bounds;
                        windows[idx].state = WindowState::Normal;
                    }
                    WindowState::Normal | WindowState::VerticalMaximized => {
                        windows[idx].capture_restore_bounds_if_normal();
                        windows[idx].state = WindowState::Minimized;
                    }
                    WindowState::Minimized => {}
                }
                SnapKeyOutcome::WindowUpdated(fid, windows[idx].state)
            }
            SnapKeyCommand::WinShiftUp => {
                self.toggle_vertical_maximize(&mut windows[idx]);
                SnapKeyOutcome::WindowUpdated(fid, windows[idx].state)
            }
            _ => SnapKeyOutcome::Ignored,
        }
    }

    fn toggle_show_desktop(&mut self, windows: &mut [ManagedWindow]) -> SnapKeyOutcome {
        if self.show_desktop_active {
            let mut restored = Vec::new();
            for (wid, prev_state) in self.pre_show_desktop_states.drain(..) {
                if let Some(w) = windows.iter_mut().find(|w| w.id == wid) {
                    w.state = prev_state;
                    w.visible = true;
                    restored.push(wid);
                }
            }
            self.show_desktop_active = false;
            SnapKeyOutcome::ShowDesktopToggled {
                active: false,
                affected: restored,
            }
        } else {
            self.pre_show_desktop_states.clear();
            let mut minimized = Vec::new();
            for w in windows.iter_mut() {
                if w.visible && w.state != WindowState::Minimized {
                    self.pre_show_desktop_states.push((w.id, w.state));
                    w.state = WindowState::Minimized;
                    minimized.push(w.id);
                }
            }
            self.show_desktop_active = true;
            SnapKeyOutcome::ShowDesktopToggled {
                active: true,
                affected: minimized,
            }
        }
    }

    fn minimize_all(&mut self, windows: &mut [ManagedWindow]) -> SnapKeyOutcome {
        self.pre_minimize_all_states.clear();
        let mut minimized = Vec::new();
        for w in windows.iter_mut() {
            if w.visible && w.state != WindowState::Minimized {
                self.pre_minimize_all_states.push((w.id, w.state));
                w.state = WindowState::Minimized;
                minimized.push(w.id);
            }
        }
        SnapKeyOutcome::MinimizeAll(minimized)
    }

    fn restore_minimized_all(&mut self, windows: &mut [ManagedWindow]) -> SnapKeyOutcome {
        let mut restored = Vec::new();
        for (wid, prev_state) in self.pre_minimize_all_states.drain(..) {
            if let Some(w) = windows.iter_mut().find(|w| w.id == wid) {
                w.state = prev_state;
                w.visible = true;
                restored.push(wid);
            }
        }
        SnapKeyOutcome::RestoreAll(restored)
    }
}
