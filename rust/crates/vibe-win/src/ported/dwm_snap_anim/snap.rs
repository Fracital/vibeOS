//! Exact Windows `dwm.exe` / `udwm.dll` Aero Snap, quadrant snapping, tear-off math,
//! and work-area edge awareness.
//!
//! PORT-REF: udwm.dll:CAeroSnap:DetectSnapZone
//! PORT-REF: udwm.dll:CAeroSnapPreview:ComputeOverlay
//! PORT-REF: user32.dll:DefWindowProc:HandleWinArrowSnap

use super::anim::{DwmAnimEra, Rect, TransitionKind, WindowAnimMode, WindowTransition};

/// Corner quadrant hitbox width and height in logical pixels on Windows 8.1, 10, and 11.
pub const CORNER_SNAP_THRESHOLD: i32 = 24;

/// Edge trigger distance in logical pixels on Aero Snap editions (left `x <= 1`, right `x >= w - 2`, top `y <= 1`).
pub const EDGE_SNAP_THRESHOLD: i32 = 1;

/// Minimum horizontal pixels of a window title bar kept reachable inside the work area.
pub const MIN_VISIBLE_TITLEBAR_X: i32 = 48;

/// Per-edition Aero Snap capability matrix.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapCapability {
    /// Windows 1.0 through XP: no Aero Snap.
    None,
    /// Windows Vista, 7, and 8: Left half, Right half, and Top maximize only
    /// (no 4-corner quarter snap).
    EdgeHalfAndMaximize,
    /// Windows 8.1 and 10: Left/Right half, Top maximize, and 4-corner quarter snap.
    EdgeAndQuarterCorners,
    /// Windows 11: Left/Right half, Top maximize, 4-corner quarter snap,
    /// 8 px rounded Acrylic preview, and Snap Layouts.
    EdgeQuarterAndSnapLayouts,
}

impl SnapCapability {
    /// Maps a `WindowsEdition` to its exact Aero Snap capability level.
    pub const fn from_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win1
            | WindowsEdition::Win2
            | WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp => Self::None,
            WindowsEdition::WinVista | WindowsEdition::Win7 | WindowsEdition::Win8 => {
                Self::EdgeHalfAndMaximize
            }
            WindowsEdition::Win81 | WindowsEdition::Win10 => Self::EdgeAndQuarterCorners,
            WindowsEdition::Win11 => Self::EdgeQuarterAndSnapLayouts,
        }
    }

    /// Returns `true` when Left/Right half and Top maximize edge snapping are active.
    pub const fn supports_edge_snap(self) -> bool {
        !matches!(self, Self::None)
    }

    /// Returns `true` when 4-corner quarter snapping is active (Windows 8.1, 10, and 11).
    pub const fn supports_quarter_snap(self) -> bool {
        matches!(
            self,
            Self::EdgeAndQuarterCorners | Self::EdgeQuarterAndSnapLayouts
        )
    }

    /// Returns `true` when Windows 11 Snap Layouts flyouts are supported.
    pub const fn supports_snap_layouts(self) -> bool {
        matches!(self, Self::EdgeQuarterAndSnapLayouts)
    }
}

/// Target Windows edition controlling animation mode, Aero Snap capability, corner quadrants, and overlay visuals.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsEdition {
    Win1,
    Win2,
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// All supported Windows editions in chronological release order.
    pub const ALL: [WindowsEdition; 15] = [
        Self::Win1,
        Self::Win2,
        Self::Win31,
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win8,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Returns the exact per-edition window animation mode.
    pub const fn anim_mode(self) -> WindowAnimMode {
        WindowAnimMode::from_edition(self)
    }

    /// Returns the exact per-edition Aero Snap capability.
    pub const fn snap_mode(self) -> SnapCapability {
        SnapCapability::from_edition(self)
    }

    /// Returns `true` when edge Aero Snap (Left/Right half and Top maximize) is enabled.
    ///
    /// Windows 1.0 through XP always return `false`.
    pub const fn supports_aero_snap(self) -> bool {
        self.snap_mode().supports_edge_snap()
    }

    /// Corner quadrant snapping (`24x24` corner hitboxes and `Win+Left/Right` + `Win+Up/Down` quarters).
    ///
    /// Enabled on Windows 8.1, Windows 10, and Windows 11.
    pub const fn supports_quadrant_snap(self) -> bool {
        self.snap_mode().supports_quarter_snap()
    }

    /// Windows 11 Snap Layouts flyout support.
    pub const fn supports_snap_layouts(self) -> bool {
        self.snap_mode().supports_snap_layouts()
    }

    /// Returns the corresponding DWM transition timing era.
    pub const fn anim_era(self) -> DwmAnimEra {
        DwmAnimEra::from_edition(self)
    }
}

/// Logical snap / maximize state of a top-level window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SnapState {
    #[default]
    Restored,
    Maximized,
    LeftHalf,
    RightHalf,
    TopLeftQuarter,
    TopRightQuarter,
    BottomLeftQuarter,
    BottomRightQuarter,
}

impl SnapState {
    pub const fn is_maximized(self) -> bool {
        matches!(self, Self::Maximized)
    }

    pub const fn is_snapped(self) -> bool {
        matches!(
            self,
            Self::LeftHalf
                | Self::RightHalf
                | Self::TopLeftQuarter
                | Self::TopRightQuarter
                | Self::BottomLeftQuarter
                | Self::BottomRightQuarter
        )
    }

    pub const fn is_quarter(self) -> bool {
        matches!(
            self,
            Self::TopLeftQuarter
                | Self::TopRightQuarter
                | Self::BottomLeftQuarter
                | Self::BottomRightQuarter
        )
    }

    pub const fn to_zone(self) -> Option<SnapZone> {
        match self {
            Self::Restored => None,
            Self::Maximized => Some(SnapZone::Maximized),
            Self::LeftHalf => Some(SnapZone::LeftHalf),
            Self::RightHalf => Some(SnapZone::RightHalf),
            Self::TopLeftQuarter => Some(SnapZone::TopLeftQuarter),
            Self::TopRightQuarter => Some(SnapZone::TopRightQuarter),
            Self::BottomLeftQuarter => Some(SnapZone::BottomLeftQuarter),
            Self::BottomRightQuarter => Some(SnapZone::BottomRightQuarter),
        }
    }
}

/// Active screen edge or corner zone detected while dragging a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapZone {
    Maximized,
    LeftHalf,
    RightHalf,
    TopLeftQuarter,
    TopRightQuarter,
    BottomLeftQuarter,
    BottomRightQuarter,
}

impl SnapZone {
    pub const fn is_quarter(self) -> bool {
        matches!(
            self,
            Self::TopLeftQuarter
                | Self::TopRightQuarter
                | Self::BottomLeftQuarter
                | Self::BottomRightQuarter
        )
    }

    pub const fn to_snap_state(self) -> SnapState {
        match self {
            Self::Maximized => SnapState::Maximized,
            Self::LeftHalf => SnapState::LeftHalf,
            Self::RightHalf => SnapState::RightHalf,
            Self::TopLeftQuarter => SnapState::TopLeftQuarter,
            Self::TopRightQuarter => SnapState::TopRightQuarter,
            Self::BottomLeftQuarter => SnapState::BottomLeftQuarter,
            Self::BottomRightQuarter => SnapState::BottomRightQuarter,
        }
    }
}

/// Arrow key combined with the Windows logo key (`Win+Arrow`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapArrowKey {
    Up,
    Down,
    Left,
    Right,
}

/// Straight-alpha RGBA8 color for snap preview overlays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }
}

/// Visual rendering style of the expanding Aero Snap preview overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapPreviewStyle {
    /// Windows Vista / 7 translucent blue-white glass frame with inner highlight bevel.
    AeroGlass,
    /// Windows 8 / 8.1 Metro sharp flat outline preview with 0 px square corners.
    MetroFlatOutline,
    /// Windows 10 translucent frosted card with a crisp 1 px white border.
    FluentFrosted,
    /// Windows 11 Mica 8 px rounded translucent Acrylic card inset 6 px from the target rect.
    MicaCard,
}

/// Target window geometry plus era-accurate glass preview overlay parameters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapPreviewOverlay {
    /// Exact rectangle the window will occupy once the drag is released.
    pub target_rect: Rect,
    /// Visual rectangle of the translucent preview overlay (inset 6 px on Win 11 Mica).
    pub visual_rect: Rect,
    pub style: SnapPreviewStyle,
    pub fill: Rgba,
    pub border: Rgba,
    pub inner_highlight: Option<Rgba>,
    pub border_width: u8,
    pub corner_radius: u8,
    pub inset_px: i32,
    pub blur_radius: u8,
}

impl SnapPreviewOverlay {
    /// Builds an expanding transition from the cursor hit point into `visual_rect`.
    pub fn expand_transition(&self, cursor_x: i32, cursor_y: i32, edition: WindowsEdition) -> WindowTransition {
        let origin = Rect::new(cursor_x.saturating_sub(16), cursor_y.saturating_sub(16), 32, 32);
        WindowTransition::new(
            TransitionKind::Snap,
            origin,
            self.visual_rect,
            0,
            self.fill.a,
            edition.anim_era(),
        )
    }
}

/// Result of pressing `Win+Arrow` on a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinArrowOutcome {
    /// No state change (edition lacks Aero Snap or already at the edge limit).
    NoOp,
    /// Window transitions to a new snap state and target rectangle.
    Transition {
        new_state: SnapState,
        target_rect: Rect,
        kind: TransitionKind,
    },
    /// Window should minimize (`Win+Down` from `Restored`).
    Minimize,
}

/// Per-window snap and maximize bookkeeping.
///
/// `pre_max_bounds` and `pre_snap_bounds` are kept strictly separate so clicking
/// Maximize on a half-snapped or quarter-snapped window maximizes cleanly and
/// subsequent Restore preserves the original floating `pre_snap_bounds`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowSnapState {
    pub state: SnapState,
    /// Saved bounds immediately before entering `SnapState::Maximized`.
    pub pre_max_bounds: Option<Rect>,
    /// Saved floating bounds immediately before entering any half/quarter snap state.
    pub pre_snap_bounds: Option<Rect>,
    /// Snap state that was active immediately prior to maximizing.
    pub pre_max_state: SnapState,
}

impl WindowSnapState {
    pub const fn new() -> Self {
        Self {
            state: SnapState::Restored,
            pre_max_bounds: None,
            pre_snap_bounds: None,
            pre_max_state: SnapState::Restored,
        }
    }

    /// Snaps the window into `zone` and returns the target rectangle.
    pub fn apply_snap(&mut self, zone: SnapZone, current_rect: Rect, work_area: Rect) -> Rect {
        if zone == SnapZone::Maximized {
            return self.maximize(current_rect, work_area);
        }

        // Preserve original floating bounds when entering a snap state from Restored,
        // or promote pre_max_bounds when snapping straight from Maximized.
        if self.state == SnapState::Restored {
            self.pre_snap_bounds = Some(current_rect);
        } else if self.state == SnapState::Maximized {
            if self.pre_snap_bounds.is_none() {
                self.pre_snap_bounds = self.pre_max_bounds;
            }
            self.pre_max_bounds = None;
            self.pre_max_state = SnapState::Restored;
        }

        self.state = zone.to_snap_state();
        snap_target_rect(zone, work_area)
    }

    /// Maximizes the window from any non-maximized state without clobbering `pre_snap_bounds`.
    pub fn maximize(&mut self, current_rect: Rect, work_area: Rect) -> Rect {
        if self.state != SnapState::Maximized {
            self.pre_max_bounds = Some(current_rect);
            self.pre_max_state = self.state;
            self.state = SnapState::Maximized;
        }
        work_area
    }

    /// Restores one level: `Maximized -> pre_max_state`, or any snapped state -> `Restored`.
    ///
    /// Returns `None` if the window is already `Restored`.
    pub fn restore(&mut self, work_area: Rect, titlebar_h: i32) -> Option<Rect> {
        if self.state == SnapState::Maximized {
            let target_state = self.pre_max_state;
            let restored = match target_state.to_zone() {
                Some(zone) => self
                    .pre_max_bounds
                    .unwrap_or_else(|| snap_target_rect(zone, work_area)),
                None => self.pre_max_bounds.unwrap_or(work_area),
            };
            self.state = target_state;
            self.pre_max_bounds = None;
            self.pre_max_state = SnapState::Restored;
            return Some(clamp_window_to_work_area(restored, work_area, titlebar_h));
        }

        if self.state.is_snapped() {
            let restored = self.pre_snap_bounds.take().unwrap_or(work_area);
            self.state = SnapState::Restored;
            return Some(clamp_window_to_work_area(restored, work_area, titlebar_h));
        }

        None
    }

    /// Title-bar Maximize/Restore button handler: maximizes any non-maximized window
    /// (including half/quarter-snapped windows) and restores only when `Maximized`.
    pub fn toggle_maximize(
        &mut self,
        current_rect: Rect,
        work_area: Rect,
        titlebar_h: i32,
    ) -> Rect {
        if self.state == SnapState::Maximized {
            self.restore(work_area, titlebar_h).unwrap_or(current_rect)
        } else {
            self.maximize(current_rect, work_area)
        }
    }

    /// Returns the floating bounds to use when tearing off a maximized or snapped window.
    pub fn restored_bounds_for_tear_off(&self, fallback: Rect) -> Rect {
        self.pre_snap_bounds
            .or(self.pre_max_bounds)
            .unwrap_or(fallback)
    }

    /// Tears a maximized or snapped window back to `Restored` anchored proportionally under the cursor.
    pub fn tear_off(
        &mut self,
        cursor_x: i32,
        cursor_y: i32,
        current_rect: Rect,
        titlebar_h: i32,
        work_area: Rect,
    ) -> Rect {
        let restored = self.restored_bounds_for_tear_off(current_rect);
        let rect = tear_off_restore_rect(
            cursor_x,
            cursor_y,
            current_rect,
            restored,
            titlebar_h,
            work_area,
        );
        self.state = SnapState::Restored;
        self.pre_max_bounds = None;
        self.pre_snap_bounds = None;
        self.pre_max_state = SnapState::Restored;
        rect
    }
}

/// Detects the active Aero Snap edge or corner zone for a cursor inside `work_area`.
///
/// - `Win1` through `WinXp`: always returns `None`.
/// - `WinVista` / `Win7` / `Win8`: Left (`x <= left + 1`), Right (`x >= right - 2`), Top (`y <= top + 1`) only.
/// - `Win81` / `Win10` / `Win11`: adds `24x24` corner quadrant hitboxes taking priority over edges.
pub fn detect_snap_zone(
    cursor_x: i32,
    cursor_y: i32,
    work_area: Rect,
    edition: WindowsEdition,
) -> Option<SnapZone> {
    if !edition.supports_aero_snap() || work_area.is_empty() {
        return None;
    }

    let left = work_area.x;
    let top = work_area.y;
    let right = work_area.right();
    let bottom = work_area.bottom();

    if edition.supports_quadrant_snap() {
        let in_left_corner = cursor_x < left.saturating_add(CORNER_SNAP_THRESHOLD);
        let in_right_corner = cursor_x >= right.saturating_sub(CORNER_SNAP_THRESHOLD);
        let in_top_corner = cursor_y < top.saturating_add(CORNER_SNAP_THRESHOLD);
        let in_bottom_corner = cursor_y >= bottom.saturating_sub(CORNER_SNAP_THRESHOLD);

        if in_left_corner && in_top_corner {
            return Some(SnapZone::TopLeftQuarter);
        }
        if in_right_corner && in_top_corner {
            return Some(SnapZone::TopRightQuarter);
        }
        if in_left_corner && in_bottom_corner {
            return Some(SnapZone::BottomLeftQuarter);
        }
        if in_right_corner && in_bottom_corner {
            return Some(SnapZone::BottomRightQuarter);
        }
    }

    if cursor_x <= left.saturating_add(EDGE_SNAP_THRESHOLD) {
        return Some(SnapZone::LeftHalf);
    }
    if cursor_x >= right.saturating_sub(EDGE_SNAP_THRESHOLD + 1) {
        return Some(SnapZone::RightHalf);
    }
    if cursor_y <= top.saturating_add(EDGE_SNAP_THRESHOLD) {
        return Some(SnapZone::Maximized);
    }

    None
}

/// Computes the exact target window rectangle for `zone` inside `work_area`.
pub fn snap_target_rect(zone: SnapZone, work_area: Rect) -> Rect {
    if work_area.is_empty() {
        return Rect::new(work_area.x, work_area.y, 0, 0);
    }
    let half_w = work_area.w / 2;
    let right_w = work_area.w - half_w;
    let half_h = work_area.h / 2;
    let bottom_h = work_area.h - half_h;

    match zone {
        SnapZone::Maximized => work_area,
        SnapZone::LeftHalf => Rect::new(work_area.x, work_area.y, half_w, work_area.h),
        SnapZone::RightHalf => Rect::new(work_area.x + half_w, work_area.y, right_w, work_area.h),
        SnapZone::TopLeftQuarter => Rect::new(work_area.x, work_area.y, half_w, half_h),
        SnapZone::TopRightQuarter => Rect::new(work_area.x + half_w, work_area.y, right_w, half_h),
        SnapZone::BottomLeftQuarter => {
            Rect::new(work_area.x, work_area.y + half_h, half_w, bottom_h)
        }
        SnapZone::BottomRightQuarter => {
            Rect::new(work_area.x + half_w, work_area.y + half_h, right_w, bottom_h)
        }
    }
}

/// Returns the target rect and era-accurate translucent preview overlay for `zone`.
///
/// - `WinVista` / `Win7`: Aero translucent blue-white glass frame with inner highlight.
/// - `Win8`: Metro sharp flat outline snap preview (0 px corners, no blur).
/// - `Win81` / `Win10`: Fluent translucent frosted card with a 1 px white border.
/// - `Win11`: Mica 8 px rounded translucent Acrylic card inset 6 px from the target rect.
pub fn snap_preview_rect(
    zone: SnapZone,
    work_area: Rect,
    edition: WindowsEdition,
) -> SnapPreviewOverlay {
    let target_rect = snap_target_rect(zone, work_area);

    match edition {
        WindowsEdition::Win11 => SnapPreviewOverlay {
            target_rect,
            visual_rect: target_rect.inset(6),
            style: SnapPreviewStyle::MicaCard,
            fill: Rgba::new(243, 243, 243, 128),
            border: Rgba::new(255, 255, 255, 160),
            inner_highlight: None,
            border_width: 1,
            corner_radius: 8,
            inset_px: 6,
            blur_radius: 24,
        },
        WindowsEdition::Win81 | WindowsEdition::Win10 => SnapPreviewOverlay {
            target_rect,
            visual_rect: target_rect,
            style: SnapPreviewStyle::FluentFrosted,
            fill: Rgba::new(255, 255, 255, 76),
            border: Rgba::new(255, 255, 255, 230),
            inner_highlight: None,
            border_width: 1,
            corner_radius: 0,
            inset_px: 0,
            blur_radius: 16,
        },
        WindowsEdition::Win8 => SnapPreviewOverlay {
            target_rect,
            visual_rect: target_rect,
            style: SnapPreviewStyle::MetroFlatOutline,
            fill: Rgba::new(255, 255, 255, 36),
            border: Rgba::new(255, 255, 255, 235),
            inner_highlight: None,
            border_width: 2,
            corner_radius: 0,
            inset_px: 0,
            blur_radius: 0,
        },
        _ => SnapPreviewOverlay {
            target_rect,
            visual_rect: target_rect,
            style: SnapPreviewStyle::AeroGlass,
            fill: Rgba::new(186, 218, 252, 92),
            border: Rgba::new(235, 246, 255, 210),
            inner_highlight: Some(Rgba::new(255, 255, 255, 140)),
            border_width: 2,
            corner_radius: 5,
            inset_px: 0,
            blur_radius: 12,
        },
    }
}

/// Edition-gated snap preview overlay. Returns `None` when `edition` does not support
/// Aero Snap, when `zone` is a quarter zone on an edge-only edition, or when `work_area` is empty.
pub fn snap_preview_for_edition(
    zone: SnapZone,
    work_area: Rect,
    edition: WindowsEdition,
) -> Option<SnapPreviewOverlay> {
    if !edition.supports_aero_snap() || work_area.is_empty() {
        return None;
    }
    if zone.is_quarter() && !edition.supports_quadrant_snap() {
        return None;
    }
    Some(snap_preview_rect(zone, work_area, edition))
}

/// Computes the restored window rectangle when tearing off a maximized or snapped window.
///
/// Uses the exact `udwm.dll` proportional anchor formula:
/// `new_x = cursor_x - (cursor_x - current.x) * restored.w / current.w`, clamped to `work_area`.
pub fn tear_off_restore_rect(
    cursor_x: i32,
    cursor_y: i32,
    current_rect: Rect,
    restored_bounds: Rect,
    titlebar_h: i32,
    work_area: Rect,
) -> Rect {
    let w = restored_bounds.w.max(1);
    let h = restored_bounds.h.max(1);

    let new_x = if current_rect.w > 0 {
        let offset = ((cursor_x as i64 - current_rect.x as i64) * (w as i64))
            / (current_rect.w as i64);
        cursor_x.saturating_sub(offset as i32)
    } else {
        cursor_x.saturating_sub(w / 2)
    };

    let safe_tb = titlebar_h.max(1);
    let grab_y = if cursor_y >= current_rect.y && cursor_y < current_rect.y.saturating_add(safe_tb)
    {
        cursor_y - current_rect.y
    } else {
        safe_tb / 2
    };
    let new_y = cursor_y.saturating_sub(grab_y);

    let mut candidate = Rect::new(new_x, new_y, w, h);

    if !work_area.is_empty() {
        // Keep the torn-off window horizontally inside the work area when it fits.
        if w <= work_area.w {
            let max_x = work_area.right().saturating_sub(w);
            candidate.x = candidate.x.clamp(work_area.x, max_x);
        }
        candidate = clamp_window_to_work_area(candidate, work_area, safe_tb);
    }

    candidate
}

/// Handles `Win+Up`, `Win+Down`, `Win+Left`, and `Win+Right` keyboard snap transitions.
pub fn handle_win_arrow_key(
    state: &mut WindowSnapState,
    arrow: SnapArrowKey,
    current_rect: Rect,
    work_area: Rect,
    edition: WindowsEdition,
) -> WinArrowOutcome {
    if !edition.supports_aero_snap() || work_area.is_empty() {
        return WinArrowOutcome::NoOp;
    }

    let quadrants = edition.supports_quadrant_snap();
    let default_titlebar_h = 30;

    match arrow {
        SnapArrowKey::Left => match state.state {
            SnapState::Restored | SnapState::Maximized => {
                let target_rect = state.apply_snap(SnapZone::LeftHalf, current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Snap,
                }
            }
            SnapState::RightHalf
            | SnapState::TopRightQuarter
            | SnapState::BottomRightQuarter => {
                if let Some(target_rect) = state.restore(work_area, default_titlebar_h) {
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Restore,
                    }
                } else {
                    WinArrowOutcome::NoOp
                }
            }
            SnapState::LeftHalf | SnapState::TopLeftQuarter | SnapState::BottomLeftQuarter => {
                WinArrowOutcome::NoOp
            }
        },

        SnapArrowKey::Right => match state.state {
            SnapState::Restored | SnapState::Maximized => {
                let target_rect = state.apply_snap(SnapZone::RightHalf, current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Snap,
                }
            }
            SnapState::LeftHalf | SnapState::TopLeftQuarter | SnapState::BottomLeftQuarter => {
                if let Some(target_rect) = state.restore(work_area, default_titlebar_h) {
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Restore,
                    }
                } else {
                    WinArrowOutcome::NoOp
                }
            }
            SnapState::RightHalf
            | SnapState::TopRightQuarter
            | SnapState::BottomRightQuarter => WinArrowOutcome::NoOp,
        },

        SnapArrowKey::Up => match state.state {
            SnapState::Maximized => WinArrowOutcome::NoOp,
            SnapState::Restored => {
                let target_rect = state.maximize(current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Maximize,
                }
            }
            SnapState::LeftHalf => {
                if quadrants {
                    let target_rect =
                        state.apply_snap(SnapZone::TopLeftQuarter, current_rect, work_area);
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Snap,
                    }
                } else {
                    let target_rect = state.maximize(current_rect, work_area);
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Maximize,
                    }
                }
            }
            SnapState::RightHalf => {
                if quadrants {
                    let target_rect =
                        state.apply_snap(SnapZone::TopRightQuarter, current_rect, work_area);
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Snap,
                    }
                } else {
                    let target_rect = state.maximize(current_rect, work_area);
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Maximize,
                    }
                }
            }
            SnapState::BottomLeftQuarter => {
                let target_rect = state.apply_snap(SnapZone::LeftHalf, current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Snap,
                }
            }
            SnapState::BottomRightQuarter => {
                let target_rect = state.apply_snap(SnapZone::RightHalf, current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Snap,
                }
            }
            SnapState::TopLeftQuarter | SnapState::TopRightQuarter => {
                let target_rect = state.maximize(current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Maximize,
                }
            }
        },

        SnapArrowKey::Down => match state.state {
            SnapState::Restored => WinArrowOutcome::Minimize,
            SnapState::Maximized => {
                if let Some(target_rect) = state.restore(work_area, default_titlebar_h) {
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Restore,
                    }
                } else {
                    WinArrowOutcome::NoOp
                }
            }
            SnapState::LeftHalf => {
                if quadrants {
                    let target_rect =
                        state.apply_snap(SnapZone::BottomLeftQuarter, current_rect, work_area);
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Snap,
                    }
                } else if let Some(target_rect) = state.restore(work_area, default_titlebar_h) {
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Restore,
                    }
                } else {
                    WinArrowOutcome::NoOp
                }
            }
            SnapState::RightHalf => {
                if quadrants {
                    let target_rect =
                        state.apply_snap(SnapZone::BottomRightQuarter, current_rect, work_area);
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Snap,
                    }
                } else if let Some(target_rect) = state.restore(work_area, default_titlebar_h) {
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Restore,
                    }
                } else {
                    WinArrowOutcome::NoOp
                }
            }
            SnapState::TopLeftQuarter => {
                let target_rect = state.apply_snap(SnapZone::LeftHalf, current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Snap,
                }
            }
            SnapState::TopRightQuarter => {
                let target_rect = state.apply_snap(SnapZone::RightHalf, current_rect, work_area);
                WinArrowOutcome::Transition {
                    new_state: state.state,
                    target_rect,
                    kind: TransitionKind::Snap,
                }
            }
            SnapState::BottomLeftQuarter | SnapState::BottomRightQuarter => {
                if let Some(target_rect) = state.restore(work_area, default_titlebar_h) {
                    WinArrowOutcome::Transition {
                        new_state: state.state,
                        target_rect,
                        kind: TransitionKind::Restore,
                    }
                } else {
                    WinArrowOutcome::NoOp
                }
            }
        },
    }
}

/// Clamps a window rectangle so its title bar stays reachable inside `work_area`
/// and can never get lost offscreen or trapped underneath the taskbar.
pub fn clamp_window_to_work_area(rect: Rect, work_area: Rect, titlebar_h: i32) -> Rect {
    if work_area.is_empty() {
        return rect;
    }

    let safe_w = rect.w.max(1);
    let safe_tb = titlebar_h.max(1).min(work_area.h);
    let min_vis_x = MIN_VISIBLE_TITLEBAR_X.min(safe_w).min(work_area.w).max(1);

    let min_x = work_area.x.saturating_sub(safe_w.saturating_sub(min_vis_x));
    let max_x = work_area.right().saturating_sub(min_vis_x);

    let min_y = work_area.y;
    let max_y = work_area.bottom().saturating_sub(safe_tb);

    let x = if min_x <= max_x {
        rect.x.clamp(min_x, max_x)
    } else {
        work_area.x
    };
    let y = if min_y <= max_y {
        rect.y.clamp(min_y, max_y)
    } else {
        work_area.y
    };

    Rect::new(x, y, rect.w, rect.h)
}
