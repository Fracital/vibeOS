#![forbid(unsafe_code)]

//! Authentic per-edition Windows Action Center and Notification tray flyouts.
//!
//! Renders and handles interaction for all four Windows shell eras:
//! - `ActionCenterEra::Classic2kXp`: Windows 2000 / XP classic 3D beveled notification
//!   balloon popup with cream `#FFFFE1` surface and dismiss button.
//! - `ActionCenterEra::Win7Aero`: Windows 7 Aero Glass Action Center flyout with
//!   rounded 6px translucent glass frame, alerts list, and "Open Action Center" link.
//! - `ActionCenterEra::Win10Fluent`: Windows 10 Fluent Acrylic Action Center drawer
//!   with notification cards, Clear all button, collapsible Quick Actions, and live
//!   toggle tiles (Wi-Fi, Bluetooth, Night light, Focus assist, Airplane mode, Battery saver).
//! - `ActionCenterEra::Win11Mica`: Windows 11 WinUI 3 8px SDF rounded Mica Notification
//!   and Quick Actions card supporting both dark and light themes.
//!
//! PORT-REF: ActionCenter.dll:CActionCenterFlyout:Paint
//! PORT-REF: ShellExperienceHost.exe:ActionCenterView
//! PORT-REF: Windows.UI.Shell.dll:NotificationCenterFlyout

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32,
    CornerRadii, ElevationPreset, Rect, Rgba,
};
use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};

/// Windows shell visual era for the Action Center / Notification tray flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ActionCenterEra {
    /// Windows 2000 / XP classic notification balloon popup.
    Classic2kXp,
    /// Windows 7 Aero Glass Action Center flag flyout.
    Win7Aero,
    /// Windows 10 Fluent Acrylic slide-in Action Center drawer.
    Win10Fluent,
    /// Windows 11 WinUI 3 8px SDF rounded Mica Notification & Quick Actions card.
    Win11Mica,
}

impl ActionCenterEra {
    /// All four supported Windows Action Center eras in chronological order.
    pub const ALL: [Self; 4] = [
        Self::Classic2kXp,
        Self::Win7Aero,
        Self::Win10Fluent,
        Self::Win11Mica,
    ];

    /// Authentic default `(width, height)` in logical pixels for this era.
    pub const fn default_size(self) -> (u32, u32) {
        match self {
            Self::Classic2kXp => (284, 152),
            Self::Win7Aero => (316, 260),
            Self::Win10Fluent => (360, 480),
            Self::Win11Mica => (356, 448),
        }
    }
}

/// Returns the authentic Windows font smoothing pipeline for `era`.
pub const fn era_font_smoothing_mode(era: ActionCenterEra) -> WindowsFontSmoothingMode {
    match era {
        ActionCenterEra::Classic2kXp => WindowsFontSmoothingMode::Aliased1Bit,
        ActionCenterEra::Win7Aero => WindowsFontSmoothingMode::ClearTypeGdiRgb,
        ActionCenterEra::Win10Fluent | ActionCenterEra::Win11Mica => {
            WindowsFontSmoothingMode::DirectWriteClearType
        }
    }
}

/// Focus Assist mode cycled by clicking the Focus Assist quick action tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum FocusAssistLevel {
    #[default]
    Off,
    PriorityOnly,
    AlarmsOnly,
}

impl FocusAssistLevel {
    /// Advances to the next Focus Assist level in Windows cycle order.
    pub const fn next(self) -> Self {
        match self {
            Self::Off => Self::PriorityOnly,
            Self::PriorityOnly => Self::AlarmsOnly,
            Self::AlarmsOnly => Self::Off,
        }
    }

    /// Returns `true` when Focus Assist is suppressing notifications.
    pub const fn is_active(self) -> bool {
        !matches!(self, Self::Off)
    }

    /// Short caption displayed on the tile.
    pub const fn status_label(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::PriorityOnly => "Priority",
            Self::AlarmsOnly => "Alarms",
        }
    }
}

/// Quick Action toggle tile identifier in Action Center.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum QuickActionId {
    Wifi,
    Bluetooth,
    NightLight,
    FocusAssist,
    AirplaneMode,
    BatterySaver,
}

impl QuickActionId {
    /// Default 6-tile Quick Actions grid ordering.
    pub const DEFAULT_GRID: [Self; 6] = [
        Self::Wifi,
        Self::Bluetooth,
        Self::NightLight,
        Self::FocusAssist,
        Self::AirplaneMode,
        Self::BatterySaver,
    ];

    /// Authentic Windows caption for this Quick Action tile.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Wifi => "Wi-Fi",
            Self::Bluetooth => "Bluetooth",
            Self::NightLight => "Night light",
            Self::FocusAssist => "Focus assist",
            Self::AirplaneMode => "Airplane mode",
            Self::BatterySaver => "Battery saver",
        }
    }
}

/// Single toast notification card displayed in Action Center.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionNotification {
    pub id: u64,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: String,
}

impl ActionNotification {
    /// Creates a new notification entry.
    pub fn new(
        id: u64,
        app_name: impl Into<String>,
        title: impl Into<String>,
        body: impl Into<String>,
        timestamp: impl Into<String>,
    ) -> Self {
        Self {
            id,
            app_name: app_name.into(),
            title: title.into(),
            body: body.into(),
            timestamp: timestamp.into(),
        }
    }
}

/// Outcome returned when handling a pointer click inside the Action Center flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ActionCenterClick {
    /// Quick Action tile was clicked and flipped live state.
    Toggled(QuickActionId, bool),
    /// Focus Assist tile cycled to a new level.
    FocusAssistChanged(FocusAssistLevel),
    /// Individual notification card was dismissed.
    DismissedNotification(u64),
    /// "Clear all" cleared the notification list.
    ClearedAll,
    /// "Expand" / "Collapse" toggled the Quick Actions drawer.
    ToggledQuickActions(bool),
    /// "Open Action Center" or "All settings" link was clicked.
    OpenActionCenterSettings,
    /// Close button clicked (Classic balloon).
    CloseFlyout,
    /// Click landed inside the card background outside interactive controls.
    NoOp,
}

/// Complete interactive state for the Action Center / Notification tray flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionCenterFlyoutState {
    pub era: ActionCenterEra,
    pub open: bool,
    pub dark_mode: bool,
    pub quick_actions_expanded: bool,
    pub wifi_enabled: bool,
    pub bluetooth_enabled: bool,
    pub night_light: bool,
    pub focus_assist: FocusAssistLevel,
    pub airplane_mode: bool,
    pub battery_saver: bool,
    pub notifications: Vec<ActionNotification>,
    next_id: u64,
}

impl Default for ActionCenterFlyoutState {
    fn default() -> Self {
        Self::new(ActionCenterEra::Win11Mica)
    }
}

impl ActionCenterFlyoutState {
    /// Creates a new open Action Center flyout populated with realistic default alerts.
    pub fn new(era: ActionCenterEra) -> Self {
        let dark_mode = matches!(era, ActionCenterEra::Win10Fluent);
        let notifications = vec![
            ActionNotification::new(
                1,
                "Windows Security",
                "No action needed",
                "Virus & threat protection is up to date.",
                "1:42 PM",
            ),
            ActionNotification::new(
                2,
                "System",
                "Display settings",
                "Night light schedule is ready for sunset.",
                "1:30 PM",
            ),
        ];
        Self {
            era,
            open: true,
            dark_mode,
            quick_actions_expanded: true,
            wifi_enabled: true,
            bluetooth_enabled: true,
            night_light: false,
            focus_assist: FocusAssistLevel::Off,
            airplane_mode: false,
            battery_saver: false,
            notifications,
            next_id: 3,
        }
    }

    /// Appends a new notification and returns its assigned id.
    pub fn push_notification(
        &mut self,
        app_name: impl Into<String>,
        title: impl Into<String>,
        body: impl Into<String>,
        timestamp: impl Into<String>,
    ) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.notifications
            .push(ActionNotification::new(id, app_name, title, body, timestamp));
        id
    }

    /// Removes a notification by `id`, returning `true` if found.
    pub fn dismiss_notification(&mut self, id: u64) -> bool {
        let before = self.notifications.len();
        self.notifications.retain(|n| n.id != id);
        self.notifications.len() != before
    }

    /// Clears all notifications.
    pub fn clear_all(&mut self) {
        self.notifications.clear();
    }

    /// Returns whether the specified Quick Action tile is currently active.
    pub const fn is_action_active(&self, id: QuickActionId) -> bool {
        match id {
            QuickActionId::Wifi => self.wifi_enabled,
            QuickActionId::Bluetooth => self.bluetooth_enabled,
            QuickActionId::NightLight => self.night_light,
            QuickActionId::FocusAssist => self.focus_assist.is_active(),
            QuickActionId::AirplaneMode => self.airplane_mode,
            QuickActionId::BatterySaver => self.battery_saver,
        }
    }

    /// Flips the live state of `id`, enforcing authentic Airplane Mode radio coupling.
    pub fn toggle_action(&mut self, id: QuickActionId) -> ActionCenterClick {
        match id {
            QuickActionId::Wifi => {
                self.wifi_enabled = !self.wifi_enabled;
                if self.wifi_enabled {
                    self.airplane_mode = false;
                }
                ActionCenterClick::Toggled(id, self.wifi_enabled)
            }
            QuickActionId::Bluetooth => {
                self.bluetooth_enabled = !self.bluetooth_enabled;
                if self.bluetooth_enabled {
                    self.airplane_mode = false;
                }
                ActionCenterClick::Toggled(id, self.bluetooth_enabled)
            }
            QuickActionId::NightLight => {
                self.night_light = !self.night_light;
                ActionCenterClick::Toggled(id, self.night_light)
            }
            QuickActionId::FocusAssist => {
                self.focus_assist = self.focus_assist.next();
                ActionCenterClick::FocusAssistChanged(self.focus_assist)
            }
            QuickActionId::AirplaneMode => {
                self.airplane_mode = !self.airplane_mode;
                if self.airplane_mode {
                    self.wifi_enabled = false;
                    self.bluetooth_enabled = false;
                }
                ActionCenterClick::Toggled(id, self.airplane_mode)
            }
            QuickActionId::BatterySaver => {
                self.battery_saver = !self.battery_saver;
                ActionCenterClick::Toggled(id, self.battery_saver)
            }
        }
    }
}

/// Computed hit-test and render rectangle for a notification card.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotificationCardLayout {
    pub id: u64,
    pub card_rect: Rect,
    pub dismiss_rect: Rect,
}

/// Computed hit-test and render rectangle for a Quick Action tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuickActionTileLayout {
    pub id: QuickActionId,
    pub rect: Rect,
}

/// Complete shared geometry for rendering and pointer hit-testing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionCenterLayout {
    pub card: Rect,
    pub close_btn: Option<Rect>,
    pub clear_all_btn: Option<Rect>,
    pub expand_btn: Option<Rect>,
    pub settings_link: Option<Rect>,
    pub notification_cards: Vec<NotificationCardLayout>,
    pub tiles: Vec<QuickActionTileLayout>,
}

/// Computes exact hit-test and render geometry for `state` within `(width, height)`.
pub fn compute_layout(
    state: &ActionCenterFlyoutState,
    width: u32,
    height: u32,
) -> ActionCenterLayout {
    let w = width as i32;
    let h = height as i32;
    match state.era {
        ActionCenterEra::Classic2kXp => {
            let card = Rect::new(4, 4, (w - 8).max(0), (h - 8).max(0));
            let close_btn = Rect::new(card.right() - 22, card.y + 8, 14, 14);
            let mut notification_cards = Vec::new();
            if let Some(first) = state.notifications.first() {
                let nr = Rect::new(card.x + 10, card.y + 32, (card.w - 20).max(0), 72);
                notification_cards.push(NotificationCardLayout {
                    id: first.id,
                    card_rect: nr,
                    dismiss_rect: close_btn,
                });
            }
            let clear_all_btn = Some(Rect::new(card.right() - 78, card.bottom() - 28, 68, 20));
            ActionCenterLayout {
                card,
                close_btn: Some(close_btn),
                clear_all_btn,
                expand_btn: None,
                settings_link: None,
                notification_cards,
                tiles: Vec::new(),
            }
        }
        ActionCenterEra::Win7Aero => {
            let card = Rect::new(6, 6, (w - 12).max(0), (h - 12).max(0));
            let inner_x = card.x + 10;
            let inner_w = (card.w - 20).max(0);
            let mut notification_cards = Vec::new();
            for (idx, notif) in state.notifications.iter().take(2).enumerate() {
                let ny = card.y + 44 + (idx as i32) * 74;
                let nr = Rect::new(inner_x, ny, inner_w, 66);
                let dismiss = Rect::new(nr.right() - 20, nr.y + 6, 14, 14);
                notification_cards.push(NotificationCardLayout {
                    id: notif.id,
                    card_rect: nr,
                    dismiss_rect: dismiss,
                });
            }
            let settings_link = Some(Rect::new(inner_x, card.bottom() - 34, inner_w - 80, 22));
            let clear_all_btn = Some(Rect::new(card.right() - 76, card.bottom() - 34, 66, 22));
            ActionCenterLayout {
                card,
                close_btn: None,
                clear_all_btn,
                expand_btn: None,
                settings_link,
                notification_cards,
                tiles: Vec::new(),
            }
        }
        ActionCenterEra::Win10Fluent => {
            let card = Rect::new(4, 4, (w - 8).max(0), (h - 8).max(0));
            let pad = 12;
            let inner_w = (card.w - pad * 2).max(0);
            let clear_all_btn = Some(Rect::new(card.right() - pad - 68, card.y + 10, 68, 22));

            let tile_rows = if state.quick_actions_expanded { 2 } else { 1 };
            let tile_h = 56;
            let tile_gap = 6;
            let grid_h = tile_rows * tile_h + (tile_rows - 1) * tile_gap;
            let tiles_top = card.bottom() - pad - grid_h;
            let expand_btn = Some(Rect::new(card.x + pad, tiles_top - 26, 84, 20));
            let settings_link = Some(Rect::new(card.right() - pad - 80, tiles_top - 26, 80, 20));

            let tile_w = ((inner_w - tile_gap * 2) / 3).max(24);
            let visible_tiles = if state.quick_actions_expanded { 6 } else { 3 };
            let mut tiles = Vec::with_capacity(visible_tiles);
            for (idx, &id) in QuickActionId::DEFAULT_GRID
                .iter()
                .take(visible_tiles)
                .enumerate()
            {
                let col = (idx % 3) as i32;
                let row = (idx / 3) as i32;
                let tx = card.x + pad + col * (tile_w + tile_gap);
                let ty = tiles_top + row * (tile_h + tile_gap);
                tiles.push(QuickActionTileLayout {
                    id,
                    rect: Rect::new(tx, ty, tile_w, tile_h),
                });
            }

            let avail_notif_h = (tiles_top - 34 - (card.y + 40)).max(0);
            let max_notifs = (avail_notif_h / 74).clamp(0, 3) as usize;
            let mut notification_cards = Vec::new();
            for (idx, notif) in state.notifications.iter().take(max_notifs).enumerate() {
                let ny = card.y + 42 + (idx as i32) * 74;
                let nr = Rect::new(card.x + pad, ny, inner_w, 66);
                let dismiss = Rect::new(nr.right() - 22, nr.y + 6, 16, 16);
                notification_cards.push(NotificationCardLayout {
                    id: notif.id,
                    card_rect: nr,
                    dismiss_rect: dismiss,
                });
            }

            ActionCenterLayout {
                card,
                close_btn: None,
                clear_all_btn,
                expand_btn,
                settings_link,
                notification_cards,
                tiles,
            }
        }
        ActionCenterEra::Win11Mica => {
            let card = Rect::new(8, 8, (w - 16).max(0), (h - 16).max(0));
            let pad = 16;
            let inner_w = (card.w - pad * 2).max(0);
            let clear_all_btn = Some(Rect::new(card.right() - pad - 68, card.y + 12, 68, 24));

            let tile_h = 52;
            let tile_gap = 8;
            let grid_h = tile_h * 2 + tile_gap;
            let tiles_top = card.bottom() - pad - grid_h;
            let tile_w = ((inner_w - tile_gap * 2) / 3).max(24);
            let mut tiles = Vec::with_capacity(6);
            for (idx, &id) in QuickActionId::DEFAULT_GRID.iter().enumerate() {
                let col = (idx % 3) as i32;
                let row = (idx / 3) as i32;
                let tx = card.x + pad + col * (tile_w + tile_gap);
                let ty = tiles_top + row * (tile_h + tile_gap);
                tiles.push(QuickActionTileLayout {
                    id,
                    rect: Rect::new(tx, ty, tile_w, tile_h),
                });
            }

            let avail_notif_h = (tiles_top - 18 - (card.y + 46)).max(0);
            let max_notifs = (avail_notif_h / 74).clamp(0, 3) as usize;
            let mut notification_cards = Vec::new();
            for (idx, notif) in state.notifications.iter().take(max_notifs).enumerate() {
                let ny = card.y + 48 + (idx as i32) * 74;
                let nr = Rect::new(card.x + pad, ny, inner_w, 66);
                let dismiss = Rect::new(nr.right() - 22, nr.y + 6, 16, 16);
                notification_cards.push(NotificationCardLayout {
                    id: notif.id,
                    card_rect: nr,
                    dismiss_rect: dismiss,
                });
            }

            ActionCenterLayout {
                card,
                close_btn: None,
                clear_all_btn,
                expand_btn: None,
                settings_link: None,
                notification_cards,
                tiles,
            }
        }
    }
}

#[inline]
const fn rect_contains(r: Rect, x: i32, y: i32) -> bool {
    x >= r.x && y >= r.y && x < r.right() && y < r.bottom()
}

/// Dispatches a pointer click at `(x, y)` inside `(width, height)`.
///
/// Returns `None` when `state.open` is `false` or `(x, y)` is outside the flyout card.
pub fn handle_click(
    state: &mut ActionCenterFlyoutState,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Option<ActionCenterClick> {
    if !state.open || width == 0 || height == 0 {
        return None;
    }
    let layout = compute_layout(state, width, height);
    if !rect_contains(layout.card, x, y) {
        return None;
    }

    if let Some(close_r) = layout.close_btn {
        if rect_contains(close_r, x, y) {
            state.open = false;
            return Some(ActionCenterClick::CloseFlyout);
        }
    }

    if let Some(clear_r) = layout.clear_all_btn {
        if rect_contains(clear_r, x, y) {
            state.clear_all();
            return Some(ActionCenterClick::ClearedAll);
        }
    }

    if let Some(exp_r) = layout.expand_btn {
        if rect_contains(exp_r, x, y) {
            state.quick_actions_expanded = !state.quick_actions_expanded;
            return Some(ActionCenterClick::ToggledQuickActions(
                state.quick_actions_expanded,
            ));
        }
    }

    if let Some(link_r) = layout.settings_link {
        if rect_contains(link_r, x, y) {
            return Some(ActionCenterClick::OpenActionCenterSettings);
        }
    }

    for tile in &layout.tiles {
        if rect_contains(tile.rect, x, y) {
            return Some(state.toggle_action(tile.id));
        }
    }

    for card in &layout.notification_cards {
        if rect_contains(card.dismiss_rect, x, y) {
            state.dismiss_notification(card.id);
            return Some(ActionCenterClick::DismissedNotification(card.id));
        }
    }

    Some(ActionCenterClick::NoOp)
}

/// Renders the Action Center flyout into a newly allocated straight-alpha RGBA32 buffer.
pub fn render_action_center_flyout_rgba32(
    state: &ActionCenterFlyoutState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    if !state.open || width == 0 || height == 0 {
        return Vec::new();
    }
    let mut buf = vec![0u8; (width as usize).saturating_mul(height as usize).saturating_mul(4)];
    render_action_center_into_rgba32(state, &mut buf, width, height);
    buf
}

/// Renders the Action Center flyout into an existing straight-alpha RGBA32 buffer.
pub fn render_action_center_into_rgba32(
    state: &ActionCenterFlyoutState,
    buf: &mut [u8],
    width: u32,
    height: u32,
) {
    if !state.open || width == 0 || height == 0 {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if buf.len() < expected {
        return;
    }

    let _smoothing_guard = install_font_smoothing_mode(era_font_smoothing_mode(state.era));
    let layout = compute_layout(state, width, height);

    match state.era {
        ActionCenterEra::Classic2kXp => render_classic(state, &layout, buf, width, height),
        ActionCenterEra::Win7Aero => render_win7_aero(state, &layout, buf, width, height),
        ActionCenterEra::Win10Fluent => render_win10_fluent(state, &layout, buf, width, height),
        ActionCenterEra::Win11Mica => render_win11_mica(state, &layout, buf, width, height),
    }
}

fn render_classic(
    state: &ActionCenterFlyoutState,
    layout: &ActionCenterLayout,
    buf: &mut [u8],
    w: u32,
    h: u32,
) {
    let r = layout.card;
    let stride = w as usize;
    // Classic Windows 2000/XP cream balloon surface + 1px dark frame + subtle bevel.
    fill_rect(buf, w, h, r, Rgba::from_hex(0xFFFFE1));
    stroke_rect_1px(buf, w, h, r, Rgba::from_hex(0x000000));
    fill_rect(
        buf,
        w,
        h,
        Rect::new(r.x + 1, r.y + 1, (r.w - 2).max(0), 24),
        Rgba::from_hex(0x0A246A),
    );
    draw_text_rgba32(
        buf,
        stride,
        r.x + 8,
        r.y + 7,
        "Windows Notifications",
        [255, 255, 255, 255],
        TextStyle::bold(11.0),
        r.right() - 28,
    );

    if let Some(cb) = layout.close_btn {
        fill_rect(buf, w, h, cb, Rgba::from_hex(0xD4D0C8));
        draw_bevel_3d(buf, w, h, cb, true);
        draw_close_x(buf, w, h, cb, Rgba::from_hex(0x000000));
    }

    if let Some(first) = state.notifications.first() {
        draw_text_rgba32(
            buf,
            stride,
            r.x + 12,
            r.y + 36,
            &first.title,
            [0, 0, 0, 255],
            TextStyle::bold(11.5),
            r.right() - 12,
        );
        draw_text_rgba32(
            buf,
            stride,
            r.x + 12,
            r.y + 56,
            &first.body,
            [32, 32, 32, 255],
            TextStyle::regular(11.0),
            r.right() - 12,
        );
        let meta = format!("{} - {}", first.app_name, first.timestamp);
        draw_text_rgba32(
            buf,
            stride,
            r.x + 12,
            r.y + 78,
            &meta,
            [96, 96, 96, 255],
            TextStyle::regular(10.0),
            r.right() - 12,
        );
    } else {
        draw_text_rgba32(
            buf,
            stride,
            r.x + 12,
            r.y + 46,
            "No new system notifications.",
            [64, 64, 64, 255],
            TextStyle::regular(11.0),
            r.right() - 12,
        );
    }

    if let Some(clr) = layout.clear_all_btn {
        fill_rect(buf, w, h, clr, Rgba::from_hex(0xD4D0C8));
        draw_bevel_3d(buf, w, h, clr, true);
        draw_text_centered(buf, stride, clr, "Clear all", [0, 0, 0, 255], TextStyle::regular(10.5));
    }
}

fn render_win7_aero(
    state: &ActionCenterFlyoutState,
    layout: &ActionCenterLayout,
    buf: &mut [u8],
    w: u32,
    h: u32,
) {
    let r = layout.card;
    let stride = w as usize;
    let radii = CornerRadii::uniform(6.0);

    draw_elevation_shadow_rgba32(buf, w, h, r, radii, ElevationPreset::Win7AeroWindow);
    fill_rounded_rect_vgrad(
        buf,
        w,
        h,
        r,
        radii,
        Rgba::new(192, 222, 248, 232),
        Rgba::new(146, 188, 228, 236),
    );
    stroke_rounded_rect_sdf_rgba32(buf, w, h, r, radii, 1.0, Rgba::new(38, 76, 118, 230));

    let client = Rect::new(r.x + 7, r.y + 7, (r.w - 14).max(0), (r.h - 14).max(0));
    fill_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        client,
        CornerRadii::uniform(3.0),
        Rgba::from_hex(0xFFFFFF),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        client,
        CornerRadii::uniform(3.0),
        1.0,
        Rgba::from_hex(0x89A8C9),
    );

    draw_text_rgba32(
        buf,
        stride,
        client.x + 10,
        client.y + 10,
        "Action Center",
        [0, 51, 153, 255],
        TextStyle::bold(12.5),
        client.right() - 10,
    );
    fill_rect(
        buf,
        w,
        h,
        Rect::new(client.x + 8, client.y + 30, (client.w - 16).max(0), 1),
        Rgba::from_hex(0xD8E4F2),
    );

    if state.notifications.is_empty() {
        draw_text_rgba32(
            buf,
            stride,
            client.x + 12,
            client.y + 52,
            "No current issues detected",
            [64, 78, 94, 255],
            TextStyle::regular(11.5),
            client.right() - 12,
        );
    } else {
        for card in &layout.notification_cards {
            if let Some(notif) = state.notifications.iter().find(|n| n.id == card.id) {
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    card.card_rect,
                    CornerRadii::uniform(3.0),
                    Rgba::from_hex(0xF4F8FD),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    card.card_rect,
                    CornerRadii::uniform(3.0),
                    1.0,
                    Rgba::from_hex(0xC6D8EC),
                );
                fill_rect(
                    buf,
                    w,
                    h,
                    Rect::new(card.card_rect.x, card.card_rect.y + 4, 3, card.card_rect.h - 8),
                    Rgba::from_hex(0x3399FF),
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 8,
                    &notif.title,
                    [20, 42, 74, 255],
                    TextStyle::bold(11.0),
                    card.dismiss_rect.x - 4,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 26,
                    &notif.body,
                    [62, 74, 88, 255],
                    TextStyle::regular(10.5),
                    card.card_rect.right() - 8,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 44,
                    &notif.app_name,
                    [102, 118, 136, 255],
                    TextStyle::regular(9.5),
                    card.card_rect.right() - 8,
                );
                draw_close_x(buf, w, h, card.dismiss_rect, Rgba::from_hex(0x647890));
            }
        }
    }

    if let Some(link) = layout.settings_link {
        draw_text_rgba32(
            buf,
            stride,
            link.x + 2,
            link.y + 4,
            "Open Action Center",
            [0, 102, 204, 255],
            TextStyle::regular(11.0),
            link.right(),
        );
    }
    if let Some(clr) = layout.clear_all_btn {
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            clr,
            CornerRadii::uniform(3.0),
            Rgba::from_hex(0xEAF2FB),
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            clr,
            CornerRadii::uniform(3.0),
            1.0,
            Rgba::from_hex(0x9CB8D8),
        );
        draw_text_centered(
            buf,
            stride,
            clr,
            "Clear all",
            [24, 52, 92, 255],
            TextStyle::regular(10.0),
        );
    }
}

fn render_win10_fluent(
    state: &ActionCenterFlyoutState,
    layout: &ActionCenterLayout,
    buf: &mut [u8],
    w: u32,
    h: u32,
) {
    let r = layout.card;
    let stride = w as usize;
    let (bg_top, bg_bot, border, card_bg, tile_off, fg, fg_muted, accent, accent_text) =
        if state.dark_mode {
            (
                Rgba::new(32, 32, 36, 242),
                Rgba::new(24, 24, 28, 246),
                Rgba::new(255, 255, 255, 34),
                Rgba::new(46, 46, 52, 236),
                Rgba::new(58, 58, 64, 234),
                [255, 255, 255, 255],
                [172, 172, 180, 255],
                Rgba::from_hex(0x0078D7),
                [96, 205, 255, 255],
            )
        } else {
            (
                Rgba::new(244, 244, 246, 244),
                Rgba::new(234, 234, 238, 248),
                Rgba::new(0, 0, 0, 36),
                Rgba::new(255, 255, 255, 236),
                Rgba::new(224, 224, 228, 240),
                [20, 20, 22, 255],
                [96, 96, 104, 255],
                Rgba::from_hex(0x0078D7),
                [0, 103, 192, 255],
            )
        };

    draw_elevation_shadow_rgba32(buf, w, h, r, CornerRadii::ZERO, ElevationPreset::Win10FluentMenu);
    fill_rect_vgrad(buf, w, h, r, bg_top, bg_bot);
    stroke_rect_1px(buf, w, h, r, border);

    draw_text_rgba32(
        buf,
        stride,
        r.x + 12,
        r.y + 13,
        "Action Center",
        fg,
        TextStyle::bold(13.0),
        r.right() - 88,
    );
    if let Some(clr) = layout.clear_all_btn {
        draw_text_centered(buf, stride, clr, "Clear all", accent_text, TextStyle::regular(11.0));
    }

    if state.notifications.is_empty() {
        draw_text_rgba32(
            buf,
            stride,
            r.x + 14,
            r.y + 64,
            "No new notifications",
            fg_muted,
            TextStyle::regular(12.0),
            r.right() - 14,
        );
    } else {
        for card in &layout.notification_cards {
            if let Some(notif) = state.notifications.iter().find(|n| n.id == card.id) {
                fill_rect(buf, w, h, card.card_rect, card_bg);
                stroke_rect_1px(buf, w, h, card.card_rect, border);
                fill_rect(
                    buf,
                    w,
                    h,
                    Rect::new(card.card_rect.x, card.card_rect.y, 3, card.card_rect.h),
                    accent,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 8,
                    &notif.app_name,
                    fg_muted,
                    TextStyle::regular(10.0),
                    card.dismiss_rect.x - 4,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 24,
                    &notif.title,
                    fg,
                    TextStyle::bold(11.5),
                    card.card_rect.right() - 8,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 42,
                    &notif.body,
                    fg_muted,
                    TextStyle::regular(10.5),
                    card.card_rect.right() - 8,
                );
                draw_close_x(
                    buf,
                    w,
                    h,
                    card.dismiss_rect,
                    Rgba::new(fg_muted[0], fg_muted[1], fg_muted[2], 255),
                );
            }
        }
    }

    if let Some(exp) = layout.expand_btn {
        let label = if state.quick_actions_expanded {
            "Collapse"
        } else {
            "Expand"
        };
        draw_text_rgba32(
            buf,
            stride,
            exp.x,
            exp.y + 4,
            label,
            accent_text,
            TextStyle::regular(11.0),
            exp.right(),
        );
    }
    if let Some(link) = layout.settings_link {
        draw_text_rgba32(
            buf,
            stride,
            link.x + 8,
            link.y + 4,
            "All settings",
            accent_text,
            TextStyle::regular(11.0),
            link.right(),
        );
    }

    for tile in &layout.tiles {
        let active = state.is_action_active(tile.id);
        let fill = if active { accent } else { tile_off };
        let text_col = if active { [255, 255, 255, 255] } else { fg };
        let sub_col = if active {
            [220, 240, 255, 255]
        } else {
            fg_muted
        };
        fill_rect(buf, w, h, tile.rect, fill);
        stroke_rect_1px(buf, w, h, tile.rect, border);
        let tag = match tile.id {
            QuickActionId::FocusAssist => state.focus_assist.status_label(),
            _ if active => "On",
            _ => "Off",
        };
        draw_text_rgba32(
            buf,
            stride,
            tile.rect.x + 8,
            tile.rect.y + 8,
            tag,
            sub_col,
            TextStyle::regular(9.5),
            tile.rect.right() - 6,
        );
        draw_text_rgba32(
            buf,
            stride,
            tile.rect.x + 8,
            tile.rect.bottom() - 18,
            tile.id.label(),
            text_col,
            TextStyle::regular(10.5),
            tile.rect.right() - 6,
        );
    }
}

fn render_win11_mica(
    state: &ActionCenterFlyoutState,
    layout: &ActionCenterLayout,
    buf: &mut [u8],
    w: u32,
    h: u32,
) {
    let r = layout.card;
    let stride = w as usize;
    let card_r = CornerRadii::uniform(8.0);
    let tile_r = CornerRadii::uniform(4.0);

    let (bg_top, bg_bot, border, card_bg, tile_off, fg, fg_muted, accent, on_accent) =
        if state.dark_mode {
            (
                Rgba::new(43, 44, 48, 246),
                Rgba::new(34, 35, 39, 248),
                Rgba::new(255, 255, 255, 26),
                Rgba::new(54, 55, 60, 232),
                Rgba::new(255, 255, 255, 18),
                [255, 255, 255, 255],
                [168, 170, 178, 255],
                Rgba::from_hex(0x60CDFF),
                [0, 24, 38, 255],
            )
        } else {
            (
                Rgba::new(246, 248, 252, 248),
                Rgba::new(238, 241, 247, 248),
                Rgba::new(0, 0, 0, 26),
                Rgba::new(255, 255, 255, 236),
                Rgba::new(255, 255, 255, 208),
                [24, 24, 28, 255],
                [108, 110, 118, 255],
                Rgba::from_hex(0x0067C0),
                [255, 255, 255, 255],
            )
        };

    draw_elevation_shadow_rgba32(buf, w, h, r, card_r, ElevationPreset::Win11MenuFlyout);
    fill_rounded_rect_vgrad(buf, w, h, r, card_r, bg_top, bg_bot);
    stroke_rounded_rect_sdf_rgba32(buf, w, h, r, card_r, 1.0, border);

    draw_text_rgba32(
        buf,
        stride,
        r.x + 16,
        r.y + 16,
        "Notifications",
        fg,
        TextStyle::bold(13.5),
        r.right() - 92,
    );
    if let Some(clr) = layout.clear_all_btn {
        fill_rounded_rect_sdf_rgba32(buf, w, h, clr, tile_r, tile_off);
        stroke_rounded_rect_sdf_rgba32(buf, w, h, clr, tile_r, 1.0, border);
        draw_text_centered(buf, stride, clr, "Clear all", fg, TextStyle::regular(10.5));
    }

    if state.notifications.is_empty() {
        draw_text_rgba32(
            buf,
            stride,
            r.x + 16,
            r.y + 68,
            "No new notifications",
            fg_muted,
            TextStyle::regular(12.0),
            r.right() - 16,
        );
    } else {
        for card in &layout.notification_cards {
            if let Some(notif) = state.notifications.iter().find(|n| n.id == card.id) {
                fill_rounded_rect_sdf_rgba32(buf, w, h, card.card_rect, tile_r, card_bg);
                stroke_rounded_rect_sdf_rgba32(buf, w, h, card.card_rect, tile_r, 1.0, border);
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 8,
                    &notif.app_name,
                    fg_muted,
                    TextStyle::regular(10.0),
                    card.dismiss_rect.x - 4,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 24,
                    &notif.title,
                    fg,
                    TextStyle::bold(11.5),
                    card.card_rect.right() - 8,
                );
                draw_text_rgba32(
                    buf,
                    stride,
                    card.card_rect.x + 10,
                    card.card_rect.y + 42,
                    &notif.body,
                    fg_muted,
                    TextStyle::regular(10.5),
                    card.card_rect.right() - 8,
                );
                draw_close_x(
                    buf,
                    w,
                    h,
                    card.dismiss_rect,
                    Rgba::new(fg_muted[0], fg_muted[1], fg_muted[2], 255),
                );
            }
        }
    }

    for tile in &layout.tiles {
        let active = state.is_action_active(tile.id);
        let fill = if active { accent } else { tile_off };
        let text_col = if active { on_accent } else { fg };
        fill_rounded_rect_sdf_rgba32(buf, w, h, tile.rect, tile_r, fill);
        stroke_rounded_rect_sdf_rgba32(buf, w, h, tile.rect, tile_r, 1.0, border);

        let tag = match tile.id {
            QuickActionId::FocusAssist => state.focus_assist.status_label(),
            _ if active => "On",
            _ => "Off",
        };
        draw_text_rgba32(
            buf,
            stride,
            tile.rect.x + 8,
            tile.rect.y + 8,
            tag,
            text_col,
            TextStyle::bold(9.5),
            tile.rect.right() - 6,
        );
        draw_text_rgba32(
            buf,
            stride,
            tile.rect.x + 8,
            tile.rect.bottom() - 18,
            tile.id.label(),
            text_col,
            TextStyle::regular(10.5),
            tile.rect.right() - 6,
        );
    }
}

// ============================================================================
// Software RGBA32 helpers
// ============================================================================

fn draw_text_centered(
    buf: &mut [u8],
    stride: usize,
    r: Rect,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
) {
    let tw = measure_text_px(text, style);
    let tx = r.x + ((r.w - tw) / 2).max(2);
    let ty = r.y + ((r.h - style.size_px as i32) / 2).max(1);
    draw_text_rgba32(buf, stride, tx, ty, text, rgba, style, r.right() - 2);
}

fn blend_px(buf: &mut [u8], w: u32, h: u32, x: i32, y: i32, c: Rgba) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 || c.a == 0 {
        return;
    }
    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
    if c.a == 255 {
        buf[idx] = c.r;
        buf[idx + 1] = c.g;
        buf[idx + 2] = c.b;
        buf[idx + 3] = 255;
        return;
    }
    let sa = c.a as u32;
    let inv = 255 - sa;
    let da = buf[idx + 3] as u32;
    let out_a = sa + (da * inv + 127) / 255;
    if out_a == 0 {
        return;
    }
    buf[idx] = ((c.r as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((c.g as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((c.b as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = out_a.min(255) as u8;
}

fn fill_rect(buf: &mut [u8], w: u32, h: u32, r: Rect, c: Rgba) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(w as i32);
    let y1 = r.bottom().min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            blend_px(buf, w, h, x, y, c);
        }
    }
}

fn fill_rect_vgrad(buf: &mut [u8], w: u32, h: u32, r: Rect, top: Rgba, bot: Rgba) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.h - 1).max(1) as f32;
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(w as i32);
    let y1 = r.bottom().min(h as i32);
    for y in y0..y1 {
        let t = ((y - r.y) as f32 / denom).clamp(0.0, 1.0);
        let c = Rgba::new(
            (top.r as f32 + (bot.r as f32 - top.r as f32) * t) as u8,
            (top.g as f32 + (bot.g as f32 - top.g as f32) * t) as u8,
            (top.b as f32 + (bot.b as f32 - top.b as f32) * t) as u8,
            (top.a as f32 + (bot.a as f32 - top.a as f32) * t) as u8,
        );
        for x in x0..x1 {
            blend_px(buf, w, h, x, y, c);
        }
    }
}

fn fill_rounded_rect_vgrad(
    buf: &mut [u8],
    w: u32,
    h: u32,
    r: Rect,
    radii: CornerRadii,
    top: Rgba,
    bot: Rgba,
) {
    let mid = Rgba::new(
        ((top.r as u16 + bot.r as u16) / 2) as u8,
        ((top.g as u16 + bot.g as u16) / 2) as u8,
        ((top.b as u16 + bot.b as u16) / 2) as u8,
        ((top.a as u16 + bot.a as u16) / 2) as u8,
    );
    fill_rounded_rect_sdf_rgba32(buf, w, h, r, radii, mid);
    // Subtle top sheen band inside rounded card.
    let sheen = Rect::new(r.x + 2, r.y + 1, (r.w - 4).max(0), (r.h / 3).max(1));
    fill_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        sheen,
        CornerRadii::top_only((radii.tl - 1.0).max(0.0)),
        Rgba::new(top.r, top.g, top.b, 48),
    );
}

fn stroke_rect_1px(buf: &mut [u8], w: u32, h: u32, r: Rect, c: Rgba) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, Rect::new(r.x, r.y, r.w, 1), c);
    fill_rect(buf, w, h, Rect::new(r.x, r.bottom() - 1, r.w, 1), c);
    fill_rect(buf, w, h, Rect::new(r.x, r.y, 1, r.h), c);
    fill_rect(buf, w, h, Rect::new(r.right() - 1, r.y, 1, r.h), c);
}

fn draw_bevel_3d(buf: &mut [u8], w: u32, h: u32, r: Rect, raised: bool) {
    let (hi, sh) = if raised {
        (Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0x808080))
    } else {
        (Rgba::from_hex(0x808080), Rgba::from_hex(0xFFFFFF))
    };
    fill_rect(buf, w, h, Rect::new(r.x, r.y, r.w, 1), hi);
    fill_rect(buf, w, h, Rect::new(r.x, r.y, 1, r.h), hi);
    fill_rect(buf, w, h, Rect::new(r.x, r.bottom() - 1, r.w, 1), sh);
    fill_rect(buf, w, h, Rect::new(r.right() - 1, r.y, 1, r.h), sh);
}

fn draw_close_x(buf: &mut [u8], w: u32, h: u32, r: Rect, c: Rgba) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    for d in -3..=3 {
        blend_px(buf, w, h, cx + d, cy + d, c);
        blend_px(buf, w, h, cx + d, cy - d, c);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn diff_pixels(a: &[u8], b: &[u8]) -> usize {
        a.chunks_exact(4)
            .zip(b.chunks_exact(4))
            .filter(|(p, q)| p != q)
            .count()
    }

    #[test]
    fn quick_action_toggles_flip_live_state_and_render_distinct_frames() {
        for era in [ActionCenterEra::Win10Fluent, ActionCenterEra::Win11Mica] {
            let mut state = ActionCenterFlyoutState::new(era);
            let (w, h) = era.default_size();
            let layout = compute_layout(&state, w, h);
            assert_eq!(layout.tiles.len(), 6);

            let before = render_action_center_flyout_rgba32(&state, w, h);

            // Click Night light -> ON
            let nl = layout
                .tiles
                .iter()
                .find(|t| t.id == QuickActionId::NightLight)
                .expect("NightLight tile");
            assert_eq!(
                handle_click(&mut state, nl.rect.x + 8, nl.rect.y + 8, w, h),
                Some(ActionCenterClick::Toggled(QuickActionId::NightLight, true))
            );
            assert!(state.night_light);
            let after_nl = render_action_center_flyout_rgba32(&state, w, h);
            assert!(diff_pixels(&before, &after_nl) > 200);

            // Click Focus assist -> PriorityOnly -> AlarmsOnly -> Off
            let fa = layout
                .tiles
                .iter()
                .find(|t| t.id == QuickActionId::FocusAssist)
                .expect("FocusAssist tile");
            assert_eq!(
                handle_click(&mut state, fa.rect.x + 8, fa.rect.y + 8, w, h),
                Some(ActionCenterClick::FocusAssistChanged(
                    FocusAssistLevel::PriorityOnly
                ))
            );
            assert_eq!(state.focus_assist, FocusAssistLevel::PriorityOnly);
            assert!(state.is_action_active(QuickActionId::FocusAssist));

            // Click Airplane mode -> ON (disables Wi-Fi and Bluetooth)
            let ap = layout
                .tiles
                .iter()
                .find(|t| t.id == QuickActionId::AirplaneMode)
                .expect("AirplaneMode tile");
            assert_eq!(
                handle_click(&mut state, ap.rect.x + 8, ap.rect.y + 8, w, h),
                Some(ActionCenterClick::Toggled(QuickActionId::AirplaneMode, true))
            );
            assert!(state.airplane_mode);
            assert!(!state.wifi_enabled);
            assert!(!state.bluetooth_enabled);

            // Click Wi-Fi -> ON (clears Airplane mode)
            let wifi = layout
                .tiles
                .iter()
                .find(|t| t.id == QuickActionId::Wifi)
                .expect("Wifi tile");
            assert_eq!(
                handle_click(&mut state, wifi.rect.x + 8, wifi.rect.y + 8, w, h),
                Some(ActionCenterClick::Toggled(QuickActionId::Wifi, true))
            );
            assert!(state.wifi_enabled);
            assert!(!state.airplane_mode);

            // Click Bluetooth -> ON
            let bt = layout
                .tiles
                .iter()
                .find(|t| t.id == QuickActionId::Bluetooth)
                .expect("Bluetooth tile");
            assert_eq!(
                handle_click(&mut state, bt.rect.x + 8, bt.rect.y + 8, w, h),
                Some(ActionCenterClick::Toggled(QuickActionId::Bluetooth, true))
            );
            assert!(state.bluetooth_enabled);
        }
    }

    #[test]
    fn notifications_dismiss_clear_all_and_expand_collapse() {
        let mut state = ActionCenterFlyoutState::new(ActionCenterEra::Win10Fluent);
        let (w, h) = ActionCenterEra::Win10Fluent.default_size();
        assert_eq!(state.notifications.len(), 2);

        let layout = compute_layout(&state, w, h);
        let first_dismiss = layout.notification_cards[0].dismiss_rect;
        assert_eq!(
            handle_click(&mut state, first_dismiss.x + 4, first_dismiss.y + 4, w, h),
            Some(ActionCenterClick::DismissedNotification(1))
        );
        assert_eq!(state.notifications.len(), 1);

        let exp = layout.expand_btn.expect("Win10 expand/collapse link");
        assert_eq!(
            handle_click(&mut state, exp.x + 4, exp.y + 4, w, h),
            Some(ActionCenterClick::ToggledQuickActions(false))
        );
        assert!(!state.quick_actions_expanded);
        assert_eq!(compute_layout(&state, w, h).tiles.len(), 3);

        let clr = layout.clear_all_btn.expect("Clear all button");
        assert_eq!(
            handle_click(&mut state, clr.x + 4, clr.y + 4, w, h),
            Some(ActionCenterClick::ClearedAll)
        );
        assert!(state.notifications.is_empty());
    }

    #[test]
    fn distinct_rgba32_frames_across_all_eras_dark_light_and_font_smoothing_raii() {
        use crate::ported::text_render::current_font_smoothing_mode;

        let (w, h) = (360u32, 360u32);
        let before_mode = current_font_smoothing_mode();
        let mut frames = Vec::new();
        for era in ActionCenterEra::ALL {
            let state = ActionCenterFlyoutState::new(era);
            let buf = render_action_center_flyout_rgba32(&state, w, h);
            assert_eq!(buf.len(), (w * h * 4) as usize);
            assert_eq!(
                current_font_smoothing_mode(),
                before_mode,
                "font smoothing mode must be restored after rendering {era:?}"
            );
            frames.push((era, buf));
        }

        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                let diff = diff_pixels(&frames[i].1, &frames[j].1);
                assert!(
                    diff > 1000,
                    "expected distinct RGBA32 frames between {:?} and {:?}, diff={diff}",
                    frames[i].0,
                    frames[j].0
                );
            }
        }

        // Win11 dark vs light mode produces distinct cards.
        let mut light = ActionCenterFlyoutState::new(ActionCenterEra::Win11Mica);
        light.dark_mode = false;
        let mut dark = light.clone();
        dark.dark_mode = true;
        let light_buf = render_action_center_flyout_rgba32(&light, w, h);
        let dark_buf = render_action_center_flyout_rgba32(&dark, w, h);
        assert!(diff_pixels(&light_buf, &dark_buf) > 5000);
    }

    #[test]
    fn closed_zero_and_undersized_buffers_are_safe() {
        let mut state = ActionCenterFlyoutState::new(ActionCenterEra::Win11Mica);
        assert!(render_action_center_flyout_rgba32(&state, 0, 0).is_empty());
        let mut tiny = vec![0u8; 8];
        render_action_center_into_rgba32(&state, &mut tiny, 200, 200);
        state.open = false;
        assert!(render_action_center_flyout_rgba32(&state, 200, 200).is_empty());
        assert_eq!(handle_click(&mut state, 50, 50, 200, 200), None);
    }
}
