//! Taskbar hover live thumbnail previews and `ITaskbarList3` progress/overlay badges.

use super::{Point, Rect, WindowsEdition};

/// Authentic Windows taskbar hover delay before opening the thumbnail strip (300 ms).
pub const THUMBNAIL_HOVER_DELAY_MS: u32 = 300;

/// Maximum number of thumbnail toolbar buttons per window (`THB_MAX` in Win32).
pub const MAX_THUMB_TOOLBAR_BUTTONS: usize = 7;

/// Standard thumbnail card dimensions.
pub const THUMB_CARD_WIDTH: i32 = 200;
pub const THUMB_CARD_HEIGHT: i32 = 148;
pub const THUMB_CARD_PADDING: i32 = 8;
pub const THUMB_STRIP_PADDING: i32 = 8;
pub const THUMB_HEADER_HEIGHT: i32 = 24;
pub const THUMB_TOOLBAR_HEIGHT: i32 = 26;
pub const THUMB_CLOSE_SIZE: i32 = 18;

/// `ITaskbarList3::SetProgressState` flags (`TBPFLAG`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TaskbarProgressState {
    #[default]
    NoProgress,
    Indeterminate,
    Normal,
    Paused,
    Error,
}

impl TaskbarProgressState {
    /// Returns the RGB color associated with this progress bar state.
    pub const fn bar_color_rgb(self) -> Option<(u8, u8, u8)> {
        match self {
            Self::NoProgress => None,
            Self::Indeterminate | Self::Normal => Some((0x28, 0xA7, 0x45)),
            Self::Paused => Some((0xE0, 0xB8, 0x00)),
            Self::Error => Some((0xD9, 0x30, 0x25)),
        }
    }

    pub const fn is_active(self) -> bool {
        !matches!(self, Self::NoProgress)
    }
}

/// 16x16 overlay badge set via `ITaskbarList3::SetOverlayIcon`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverlayIconBadge {
    pub icon_id: u32,
    pub description: String,
    pub badge_count: Option<u32>,
    pub accent_rgb: (u8, u8, u8),
}

impl OverlayIconBadge {
    pub const SIZE_PX: u32 = 16;

    pub fn new(icon_id: u32, description: impl Into<String>, accent_rgb: (u8, u8, u8)) -> Self {
        Self {
            icon_id,
            description: description.into(),
            badge_count: None,
            accent_rgb,
        }
    }

    pub fn with_count(mut self, count: u32) -> Self {
        self.badge_count = Some(count);
        self
    }
}

/// Standard media/action button kinds for thumbnail toolbars.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbButtonKind {
    Previous,
    PlayPause,
    Next,
    Stop,
    Mute,
    Custom(u32),
}

/// Thumbnail toolbar button (`THUMBBUTTON` in `ITaskbarList3`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbToolbarButton {
    pub id: u32,
    pub kind: ThumbButtonKind,
    pub tooltip: String,
    pub enabled: bool,
    pub hidden: bool,
    pub dismiss_on_click: bool,
    pub active_toggle: bool,
}

impl ThumbToolbarButton {
    pub fn new(id: u32, kind: ThumbButtonKind, tooltip: impl Into<String>) -> Self {
        Self {
            id,
            kind,
            tooltip: tooltip.into(),
            enabled: true,
            hidden: false,
            dismiss_on_click: false,
            active_toggle: false,
        }
    }

    /// Standard Prev / Play-Pause / Next media control trio.
    pub fn media_controls() -> Vec<Self> {
        vec![
            Self::new(1, ThumbButtonKind::Previous, "Previous"),
            Self::new(2, ThumbButtonKind::PlayPause, "Play/Pause"),
            Self::new(3, ThumbButtonKind::Next, "Next"),
        ]
    }
}

/// Single window entry inside a taskbar app group thumbnail strip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbnailWindow {
    pub hwnd: u64,
    pub title: String,
    pub icon_id: u32,
    pub preview_width: u32,
    pub preview_height: u32,
    pub is_minimized: bool,
    pub is_active: bool,
    pub flashing: bool,
    pub progress_state: TaskbarProgressState,
    /// Normalized progress `0..=100`.
    pub progress_percent: u8,
    pub overlay_badge: Option<OverlayIconBadge>,
    pub toolbar_buttons: Vec<ThumbToolbarButton>,
}

impl ThumbnailWindow {
    pub fn new(hwnd: u64, title: impl Into<String>, icon_id: u32) -> Self {
        Self {
            hwnd,
            title: title.into(),
            icon_id,
            preview_width: 184,
            preview_height: 108,
            is_minimized: false,
            is_active: false,
            flashing: false,
            progress_state: TaskbarProgressState::NoProgress,
            progress_percent: 0,
            overlay_badge: None,
            toolbar_buttons: Vec::new(),
        }
    }

    /// Sets `ITaskbarList3` progress state and value (`completed / total`).
    pub fn set_progress_value(&mut self, completed: u64, total: u64) {
        if total == 0 {
            self.progress_percent = 0;
        } else {
            let clamped = completed.min(total);
            self.progress_percent = ((clamped.saturating_mul(100)) / total) as u8;
        }
        if matches!(self.progress_state, TaskbarProgressState::NoProgress) {
            self.progress_state = TaskbarProgressState::Normal;
        }
    }

    pub fn set_progress_state(&mut self, state: TaskbarProgressState) {
        self.progress_state = state;
        if matches!(state, TaskbarProgressState::NoProgress) {
            self.progress_percent = 0;
        }
    }

    pub fn set_overlay_badge(&mut self, badge: Option<OverlayIconBadge>) {
        self.overlay_badge = badge;
    }

    /// Installs up to `MAX_THUMB_TOOLBAR_BUTTONS` (7) buttons.
    pub fn set_toolbar_buttons(&mut self, buttons: Vec<ThumbToolbarButton>) {
        self.toolbar_buttons = buttons.into_iter().take(MAX_THUMB_TOOLBAR_BUTTONS).collect();
    }
}

/// Taskbar app group (one or more windows grouped under one taskbar button).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarAppGroup {
    pub group_id: String,
    pub app_name: String,
    pub icon_id: u32,
    pub anchor_rect: Rect,
    pub windows: Vec<ThumbnailWindow>,
}

impl TaskbarAppGroup {
    pub fn new(
        group_id: impl Into<String>,
        app_name: impl Into<String>,
        icon_id: u32,
        anchor_rect: Rect,
    ) -> Self {
        Self {
            group_id: group_id.into(),
            app_name: app_name.into(),
            icon_id,
            anchor_rect,
            windows: Vec::new(),
        }
    }

    /// Aggregate progress state for the taskbar button (Error > Paused > Normal > Indeterminate > NoProgress).
    pub fn aggregate_progress(&self) -> (TaskbarProgressState, u8) {
        let mut best_state = TaskbarProgressState::NoProgress;
        let mut sum: u32 = 0;
        let mut count: u32 = 0;

        for win in &self.windows {
            let rank = state_priority(win.progress_state);
            if rank > state_priority(best_state) {
                best_state = win.progress_state;
            }
            if win.progress_state.is_active() {
                sum += u32::from(win.progress_percent);
                count += 1;
            }
        }

        let avg = if count > 0 { (sum / count) as u8 } else { 0 };
        (best_state, avg)
    }

    /// Returns the overlay badge of the active window, or the first window that has one.
    pub fn active_overlay_badge(&self) -> Option<&OverlayIconBadge> {
        self.windows
            .iter()
            .find(|w| w.is_active && w.overlay_badge.is_some())
            .or_else(|| self.windows.iter().find(|w| w.overlay_badge.is_some()))
            .and_then(|w| w.overlay_badge.as_ref())
    }
}

const fn state_priority(state: TaskbarProgressState) -> u8 {
    match state {
        TaskbarProgressState::NoProgress => 0,
        TaskbarProgressState::Indeterminate => 1,
        TaskbarProgressState::Normal => 2,
        TaskbarProgressState::Paused => 3,
        TaskbarProgressState::Error => 4,
    }
}

/// Hover state machine for the taskbar thumbnail popup.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum ThumbnailHoverState {
    #[default]
    Closed,
    Pending {
        group_id: String,
        elapsed_ms: u32,
    },
    Open {
        group_id: String,
        hovered_hwnd: Option<u64>,
        aero_peek_active: bool,
    },
}

/// Computed layout for one thumbnail card inside the popup strip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbnailCardLayout {
    pub hwnd: u64,
    pub card_rect: Rect,
    pub preview_rect: Rect,
    pub close_rect: Rect,
    pub toolbar_rects: Vec<(u32, Rect)>,
}

/// Computed layout for the entire thumbnail popup strip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbnailStripLayout {
    pub popup_rect: Rect,
    pub list_mode: bool,
    pub cards: Vec<ThumbnailCardLayout>,
}

/// Action emitted when the user interacts with a thumbnail preview.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThumbnailAction {
    ActivateWindow(u64),
    CloseWindow(u64),
    ToolbarCommand { hwnd: u64, button_id: u32 },
    AeroPeekStart(u64),
    AeroPeekEnd,
}

/// Controller for taskbar hover live thumbnail previews and `ITaskbarList3` progress/badges.
#[derive(Debug, Clone)]
pub struct TaskbarThumbnailPopup {
    pub edition: WindowsEdition,
    pub hover_delay_ms: u32,
    pub state: ThumbnailHoverState,
    pub groups: Vec<TaskbarAppGroup>,
}

impl TaskbarThumbnailPopup {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            hover_delay_ms: THUMBNAIL_HOVER_DELAY_MS,
            state: ThumbnailHoverState::Closed,
            groups: Vec::new(),
        }
    }

    pub fn upsert_group(&mut self, group: TaskbarAppGroup) {
        if let Some(existing) = self.groups.iter_mut().find(|g| g.group_id == group.group_id) {
            *existing = group;
        } else {
            self.groups.push(group);
        }
    }

    pub fn group(&self, group_id: &str) -> Option<&TaskbarAppGroup> {
        self.groups.iter().find(|g| g.group_id == group_id)
    }

    pub fn group_mut(&mut self, group_id: &str) -> Option<&mut TaskbarAppGroup> {
        self.groups.iter_mut().find(|g| g.group_id == group_id)
    }

    /// Updates `ITaskbarList3` progress state and percent for a specific window.
    pub fn set_window_progress(
        &mut self,
        hwnd: u64,
        state: TaskbarProgressState,
        completed: u64,
        total: u64,
    ) -> bool {
        for group in &mut self.groups {
            if let Some(win) = group.windows.iter_mut().find(|w| w.hwnd == hwnd) {
                win.set_progress_state(state);
                if state.is_active() && total > 0 {
                    win.set_progress_value(completed, total);
                }
                return true;
            }
        }
        false
    }

    /// Updates `ITaskbarList3` 16x16 overlay badge for a specific window.
    pub fn set_window_overlay(&mut self, hwnd: u64, badge: Option<OverlayIconBadge>) -> bool {
        for group in &mut self.groups {
            if let Some(win) = group.windows.iter_mut().find(|w| w.hwnd == hwnd) {
                win.set_overlay_badge(badge);
                return true;
            }
        }
        false
    }

    /// Pointer enters a taskbar group button.
    /// If another group's popup is already open, switches immediately with 0 ms delay.
    pub fn on_hover_group(&mut self, group_id: &str) {
        if !self.edition.supports_thumbnails() {
            self.state = ThumbnailHoverState::Closed;
            return;
        }
        let has_windows = self
            .group(group_id)
            .map(|g| !g.windows.is_empty())
            .unwrap_or(false);
        if !has_windows {
            self.state = ThumbnailHoverState::Closed;
            return;
        }

        match &self.state {
            ThumbnailHoverState::Open {
                group_id: current, ..
            } => {
                if current != group_id {
                    self.state = ThumbnailHoverState::Open {
                        group_id: group_id.to_string(),
                        hovered_hwnd: None,
                        aero_peek_active: false,
                    };
                }
            }
            ThumbnailHoverState::Pending {
                group_id: current, ..
            } => {
                if current != group_id {
                    self.state = ThumbnailHoverState::Pending {
                        group_id: group_id.to_string(),
                        elapsed_ms: 0,
                    };
                }
            }
            ThumbnailHoverState::Closed => {
                self.state = ThumbnailHoverState::Pending {
                    group_id: group_id.to_string(),
                    elapsed_ms: 0,
                };
            }
        }
    }

    /// Advances the hover timer by `dt_ms`. Returns `true` if the popup transitioned to `Open`.
    pub fn tick(&mut self, dt_ms: u32) -> bool {
        if let ThumbnailHoverState::Pending {
            group_id,
            elapsed_ms,
        } = &mut self.state
        {
            *elapsed_ms = elapsed_ms.saturating_add(dt_ms);
            if *elapsed_ms >= self.hover_delay_ms {
                let id = group_id.clone();
                self.state = ThumbnailHoverState::Open {
                    group_id: id,
                    hovered_hwnd: None,
                    aero_peek_active: false,
                };
                return true;
            }
        }
        false
    }

    /// Dismisses the thumbnail popup and ends any active Aero Peek.
    pub fn dismiss(&mut self) -> Option<ThumbnailAction> {
        let was_peeking = matches!(
            self.state,
            ThumbnailHoverState::Open {
                aero_peek_active: true,
                ..
            }
        );
        self.state = ThumbnailHoverState::Closed;
        if was_peeking {
            Some(ThumbnailAction::AeroPeekEnd)
        } else {
            None
        }
    }

    pub fn is_open(&self) -> bool {
        matches!(self.state, ThumbnailHoverState::Open { .. })
    }

    pub fn open_group_id(&self) -> Option<&str> {
        match &self.state {
            ThumbnailHoverState::Open { group_id, .. } => Some(group_id.as_str()),
            _ => None,
        }
    }

    /// Hovers a specific window thumbnail card (activates Aero Peek on Vista/7/10/11).
    pub fn on_hover_thumbnail(&mut self, hwnd: Option<u64>) -> Option<ThumbnailAction> {
        let supports_peek = self.edition.supports_aero_peek();
        if let ThumbnailHoverState::Open {
            hovered_hwnd,
            aero_peek_active,
            ..
        } = &mut self.state
        {
            if *hovered_hwnd == hwnd {
                return None;
            }
            *hovered_hwnd = hwnd;
            match (supports_peek, hwnd) {
                (true, Some(target)) => {
                    *aero_peek_active = true;
                    return Some(ThumbnailAction::AeroPeekStart(target));
                }
                (_, None) if *aero_peek_active => {
                    *aero_peek_active = false;
                    return Some(ThumbnailAction::AeroPeekEnd);
                }
                _ => {}
            }
        }
        None
    }

    /// Computes the anchored popup layout for the currently open group.
    pub fn compute_layout(&self, monitor: Rect, taskbar_rect: Rect) -> Option<ThumbnailStripLayout> {
        let group_id = self.open_group_id()?;
        let group = self.group(group_id)?;
        if group.windows.is_empty() {
            return None;
        }

        let count = group.windows.len() as i32;
        let strip_w = THUMB_STRIP_PADDING * 2
            + count * THUMB_CARD_WIDTH
            + (count - 1).max(0) * THUMB_CARD_PADDING;

        let list_mode = strip_w > monitor.width - 16;
        let (popup_w, popup_h) = if list_mode {
            let row_h = 28;
            (260, THUMB_STRIP_PADDING * 2 + count * row_h)
        } else {
            let has_any_toolbar = group
                .windows
                .iter()
                .any(|w| w.toolbar_buttons.iter().any(|b| !b.hidden));
            let card_h = THUMB_CARD_HEIGHT + if has_any_toolbar { THUMB_TOOLBAR_HEIGHT } else { 0 };
            (strip_w, THUMB_STRIP_PADDING * 2 + card_h)
        };

        // Anchor centered over the group's taskbar button, clamped to monitor bounds.
        let anchor_cx = group.anchor_rect.x + group.anchor_rect.width / 2;
        let mut popup_x = anchor_cx - popup_w / 2;
        let max_x = monitor.right() - popup_w - 4;
        popup_x = popup_x.clamp(monitor.x + 4, max_x.max(monitor.x + 4));

        // Position above bottom taskbar, or below top taskbar, or beside left/right taskbar.
        let popup_y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
            (taskbar_rect.y - popup_h - 6).max(monitor.y + 4)
        } else if taskbar_rect.bottom() < monitor.y + monitor.height / 2 {
            (taskbar_rect.bottom() + 6).min(monitor.bottom() - popup_h - 4)
        } else {
            // Vertical taskbar (Left or Right)
            let anchor_cy = group.anchor_rect.y + group.anchor_rect.height / 2;
            (anchor_cy - popup_h / 2).clamp(monitor.y + 4, (monitor.bottom() - popup_h - 4).max(monitor.y + 4))
        };

        let popup_x = if taskbar_rect.width < taskbar_rect.height {
            if taskbar_rect.x <= monitor.x + monitor.width / 2 {
                (taskbar_rect.right() + 6).min(monitor.right() - popup_w - 4)
            } else {
                (taskbar_rect.x - popup_w - 6).max(monitor.x + 4)
            }
        } else {
            popup_x
        };

        let popup_rect = Rect::new(popup_x, popup_y, popup_w, popup_h);
        let mut cards = Vec::with_capacity(group.windows.len());

        for (idx, win) in group.windows.iter().enumerate() {
            if list_mode {
                let row_h = 28;
                let cy = popup_rect.y + THUMB_STRIP_PADDING + (idx as i32) * row_h;
                let card_rect = Rect::new(
                    popup_rect.x + THUMB_STRIP_PADDING,
                    cy,
                    popup_w - THUMB_STRIP_PADDING * 2,
                    row_h,
                );
                let close_rect = Rect::new(
                    card_rect.right() - THUMB_CLOSE_SIZE - 4,
                    card_rect.y + (row_h - THUMB_CLOSE_SIZE) / 2,
                    THUMB_CLOSE_SIZE,
                    THUMB_CLOSE_SIZE,
                );
                cards.push(ThumbnailCardLayout {
                    hwnd: win.hwnd,
                    card_rect,
                    preview_rect: card_rect,
                    close_rect,
                    toolbar_rects: Vec::new(),
                });
            } else {
                let cx = popup_rect.x
                    + THUMB_STRIP_PADDING
                    + (idx as i32) * (THUMB_CARD_WIDTH + THUMB_CARD_PADDING);
                let card_h = popup_h - THUMB_STRIP_PADDING * 2;
                let card_rect = Rect::new(cx, popup_rect.y + THUMB_STRIP_PADDING, THUMB_CARD_WIDTH, card_h);
                let close_rect = Rect::new(
                    card_rect.right() - THUMB_CLOSE_SIZE - 4,
                    card_rect.y + 3,
                    THUMB_CLOSE_SIZE,
                    THUMB_CLOSE_SIZE,
                );
                let preview_h = THUMB_CARD_HEIGHT - THUMB_HEADER_HEIGHT - 8;
                let preview_rect = Rect::new(
                    card_rect.x + 8,
                    card_rect.y + THUMB_HEADER_HEIGHT,
                    THUMB_CARD_WIDTH - 16,
                    preview_h,
                );

                let visible_btns: Vec<&ThumbToolbarButton> =
                    win.toolbar_buttons.iter().filter(|b| !b.hidden).collect();
                let mut toolbar_rects = Vec::with_capacity(visible_btns.len());
                if !visible_btns.is_empty() {
                    let btn_w = 24;
                    let btn_gap = 6;
                    let total_w = (visible_btns.len() as i32) * btn_w
                        + ((visible_btns.len() as i32) - 1).max(0) * btn_gap;
                    let start_x = card_rect.x + (card_rect.width - total_w) / 2;
                    let btn_y = preview_rect.bottom() + 4;
                    for (b_idx, btn) in visible_btns.iter().enumerate() {
                        let bx = start_x + (b_idx as i32) * (btn_w + btn_gap);
                        toolbar_rects.push((btn.id, Rect::new(bx, btn_y, btn_w, 22)));
                    }
                }

                cards.push(ThumbnailCardLayout {
                    hwnd: win.hwnd,
                    card_rect,
                    preview_rect,
                    close_rect,
                    toolbar_rects,
                });
            }
        }

        Some(ThumbnailStripLayout {
            popup_rect,
            list_mode,
            cards,
        })
    }

    /// Handles a click inside the open thumbnail strip layout.
    pub fn on_click(&mut self, point: Point, monitor: Rect, taskbar_rect: Rect) -> Option<ThumbnailAction> {
        let layout = self.compute_layout(monitor, taskbar_rect)?;
        let group_id = self.open_group_id()?.to_string();

        for card in &layout.cards {
            if card.close_rect.contains(point) {
                if let Some(group) = self.group_mut(&group_id) {
                    group.windows.retain(|w| w.hwnd != card.hwnd);
                    if group.windows.is_empty() {
                        self.state = ThumbnailHoverState::Closed;
                    }
                }
                return Some(ThumbnailAction::CloseWindow(card.hwnd));
            }
            for &(btn_id, btn_rect) in &card.toolbar_rects {
                if btn_rect.contains(point) {
                    let mut should_dismiss = false;
                    let mut enabled = false;
                    if let Some(group) = self.group_mut(&group_id) {
                        if let Some(win) = group.windows.iter_mut().find(|w| w.hwnd == card.hwnd) {
                            if let Some(btn) = win.toolbar_buttons.iter_mut().find(|b| b.id == btn_id) {
                                enabled = btn.enabled;
                                if enabled {
                                    if matches!(btn.kind, ThumbButtonKind::PlayPause | ThumbButtonKind::Mute) {
                                        btn.active_toggle = !btn.active_toggle;
                                    }
                                    should_dismiss = btn.dismiss_on_click;
                                }
                            }
                        }
                    }
                    if !enabled {
                        return None;
                    }
                    if should_dismiss {
                        self.state = ThumbnailHoverState::Closed;
                    }
                    return Some(ThumbnailAction::ToolbarCommand {
                        hwnd: card.hwnd,
                        button_id: btn_id,
                    });
                }
            }
            if card.card_rect.contains(point) {
                self.state = ThumbnailHoverState::Closed;
                return Some(ThumbnailAction::ActivateWindow(card.hwnd));
            }
        }

        None
    }
}
