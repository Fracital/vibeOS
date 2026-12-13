//! Action Center (Windows 10) and Quick Settings (Windows 11) (`ActionCenterQuickSettings`).

use super::{Rect, WindowsEdition};

/// Quick Action / Quick Settings tile identifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum QuickTileId {
    Wifi,
    Bluetooth,
    NightLight,
    FocusAssist,
    Location,
    AirplaneMode,
    BatterySaver,
    Accessibility,
    AllSettings,
}

/// Focus Assist mode cycled by the Focus Assist tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FocusAssistMode {
    #[default]
    Off,
    PriorityOnly,
    AlarmsOnly,
}

impl FocusAssistMode {
    pub const fn next(self) -> Self {
        match self {
            Self::Off => Self::PriorityOnly,
            Self::PriorityOnly => Self::AlarmsOnly,
            Self::AlarmsOnly => Self::Off,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::PriorityOnly => "Priority only",
            Self::AlarmsOnly => "Alarms only",
        }
    }
}

/// Single toggle tile inside Action Center or Win 11 Quick Settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickTile {
    pub id: QuickTileId,
    pub label: String,
    pub active: bool,
    pub available: bool,
    pub status_text: String,
    /// Displayed in the 6-tile Win 11 Quick Settings grid.
    pub in_win11_grid: bool,
}

impl QuickTile {
    pub fn new(
        id: QuickTileId,
        label: impl Into<String>,
        active: bool,
        in_win11_grid: bool,
    ) -> Self {
        Self {
            id,
            label: label.into(),
            active,
            available: true,
            status_text: String::new(),
            in_win11_grid,
        }
    }
}

/// Toast notification stored in Action Center / Win 11 Notification Center.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotificationItem {
    pub id: u64,
    pub app_id: String,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: String,
    pub unread: bool,
}

/// Notifications grouped by application (`app_id`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotificationGroup {
    pub app_id: String,
    pub app_name: String,
    pub items: Vec<NotificationItem>,
}

/// Battery telemetry displayed in Win 11 Quick Settings footer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatteryStatus {
    pub percent: u8,
    pub charging: bool,
    pub present: bool,
}

impl Default for BatteryStatus {
    fn default() -> Self {
        Self {
            percent: 88,
            charging: true,
            present: true,
        }
    }
}

/// Visual presentation mode derived from edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionCenterStyle {
    /// Win 10 full-height slide-in right drawer with notifications + collapsible Quick Actions.
    Win10SlideInDrawer,
    /// Win 11 rounded floating Quick Settings flyout (6 tiles + Brightness/Volume sliders + Battery/Settings footer).
    Win11QuickSettingsFlyout,
    /// Earlier editions (Win95..Win8.1) do not show Action Center / Quick Settings.
    Unsupported,
}

/// Action returned when clicking a Quick Action tile that opens another surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickActionEvent {
    Toggled(QuickTileId, bool),
    FocusAssistChanged(FocusAssistMode),
    OpenAllSettings,
    OpenEditQuickSettings,
}

/// Unified Windows 10 Action Center and Windows 11 Quick Settings controller.
#[derive(Debug, Clone)]
pub struct ActionCenterQuickSettings {
    pub edition: WindowsEdition,
    pub is_open: bool,
    /// Drawer slide animation progress `0.0` (closed) to `1.0` (fully open).
    pub slide_progress: f32,
    /// Win 10 Quick Actions expanded (`true`) vs collapsed to 1 row (`false`).
    pub quick_actions_expanded: bool,
    pub focus_assist: FocusAssistMode,
    /// Win 11 Quick Settings brightness slider `0..=100`.
    pub brightness: u8,
    /// Win 11 Quick Settings volume slider `0..=100`.
    pub volume: u8,
    pub battery: BatteryStatus,
    pub tiles: Vec<QuickTile>,
    pub notifications: Vec<NotificationItem>,
    next_notification_id: u64,
}

impl ActionCenterQuickSettings {
    pub fn new(edition: WindowsEdition) -> Self {
        let mut focus_tile = QuickTile::new(QuickTileId::FocusAssist, "Focus assist", false, true);
        focus_tile.status_text = FocusAssistMode::Off.label().to_string();

        Self {
            edition,
            is_open: false,
            slide_progress: 0.0,
            quick_actions_expanded: true,
            focus_assist: FocusAssistMode::Off,
            brightness: 80,
            volume: 65,
            battery: BatteryStatus::default(),
            tiles: vec![
                QuickTile::new(QuickTileId::Wifi, "Wi-Fi", true, true),
                QuickTile::new(QuickTileId::Bluetooth, "Bluetooth", true, true),
                QuickTile::new(QuickTileId::AirplaneMode, "Airplane mode", false, true),
                QuickTile::new(QuickTileId::NightLight, "Night light", false, true),
                focus_tile,
                QuickTile::new(QuickTileId::BatterySaver, "Battery saver", false, true),
                QuickTile::new(QuickTileId::Location, "Location", true, false),
                QuickTile::new(QuickTileId::AllSettings, "All settings", false, false),
            ],
            notifications: Vec::new(),
            next_notification_id: 1,
        }
    }

    pub const fn style(&self) -> ActionCenterStyle {
        match self.edition {
            WindowsEdition::Win10 => ActionCenterStyle::Win10SlideInDrawer,
            WindowsEdition::Win11 => ActionCenterStyle::Win11QuickSettingsFlyout,
            _ => ActionCenterStyle::Unsupported,
        }
    }

    pub fn open(&mut self) -> bool {
        if self.style() == ActionCenterStyle::Unsupported {
            return false;
        }
        self.is_open = true;
        for n in &mut self.notifications {
            n.unread = false;
        }
        true
    }

    pub fn close(&mut self) {
        self.is_open = false;
    }

    pub fn toggle(&mut self) -> bool {
        if self.is_open {
            self.close();
            false
        } else {
            self.open()
        }
    }

    /// Advances the slide-in drawer animation (`180 ms` open/close).
    pub fn tick(&mut self, dt_ms: u32) {
        let step = (dt_ms as f32) / 180.0;
        if self.is_open {
            self.slide_progress = (self.slide_progress + step).min(1.0);
        } else {
            self.slide_progress = (self.slide_progress - step).max(0.0);
        }
    }

    pub fn push_notification(
        &mut self,
        app_id: impl Into<String>,
        app_name: impl Into<String>,
        title: impl Into<String>,
        body: impl Into<String>,
        timestamp: impl Into<String>,
    ) -> u64 {
        let id = self.next_notification_id;
        self.next_notification_id += 1;
        self.notifications.push(NotificationItem {
            id,
            app_id: app_id.into(),
            app_name: app_name.into(),
            title: title.into(),
            body: body.into(),
            timestamp: timestamp.into(),
            unread: !self.is_open,
        });
        id
    }

    pub fn unread_count(&self) -> usize {
        self.notifications.iter().filter(|n| n.unread).count()
    }

    /// Groups notifications by `app_id`, preserving newest-first group order.
    pub fn grouped_notifications(&self) -> Vec<NotificationGroup> {
        let mut groups: Vec<NotificationGroup> = Vec::new();
        for item in self.notifications.iter().rev() {
            if let Some(group) = groups.iter_mut().find(|g| g.app_id == item.app_id) {
                group.items.push(item.clone());
            } else {
                groups.push(NotificationGroup {
                    app_id: item.app_id.clone(),
                    app_name: item.app_name.clone(),
                    items: vec![item.clone()],
                });
            }
        }
        groups
    }

    pub fn dismiss_notification(&mut self, notification_id: u64) -> bool {
        let before = self.notifications.len();
        self.notifications.retain(|n| n.id != notification_id);
        self.notifications.len() != before
    }

    pub fn dismiss_app_group(&mut self, app_id: &str) -> usize {
        let before = self.notifications.len();
        self.notifications.retain(|n| n.app_id != app_id);
        before - self.notifications.len()
    }

    pub fn clear_all_notifications(&mut self) {
        self.notifications.clear();
    }

    pub fn set_quick_actions_expanded(&mut self, expanded: bool) {
        self.quick_actions_expanded = expanded;
    }

    /// Returns visible tiles for the current edition and collapse state.
    pub fn visible_tiles(&self) -> Vec<&QuickTile> {
        match self.style() {
            ActionCenterStyle::Win11QuickSettingsFlyout => {
                self.tiles.iter().filter(|t| t.in_win11_grid).take(6).collect()
            }
            ActionCenterStyle::Win10SlideInDrawer => {
                if self.quick_actions_expanded {
                    self.tiles.iter().collect()
                } else {
                    self.tiles.iter().take(4).collect()
                }
            }
            ActionCenterStyle::Unsupported => Vec::new(),
        }
    }

    pub fn tile(&self, id: QuickTileId) -> Option<&QuickTile> {
        self.tiles.iter().find(|t| t.id == id)
    }

    /// Clicks a Quick Action / Quick Settings tile.
    pub fn click_tile(&mut self, id: QuickTileId) -> Option<QuickActionEvent> {
        if id == QuickTileId::AllSettings {
            self.close();
            return Some(QuickActionEvent::OpenAllSettings);
        }

        if id == QuickTileId::FocusAssist {
            self.focus_assist = self.focus_assist.next();
            let active = self.focus_assist != FocusAssistMode::Off;
            if let Some(tile) = self.tiles.iter_mut().find(|t| t.id == QuickTileId::FocusAssist) {
                tile.active = active;
                tile.status_text = self.focus_assist.label().to_string();
            }
            return Some(QuickActionEvent::FocusAssistChanged(self.focus_assist));
        }

        let new_state = {
            let tile = self.tiles.iter_mut().find(|t| t.id == id)?;
            if !tile.available {
                return None;
            }
            tile.active = !tile.active;
            tile.active
        };

        // Turning on Airplane mode turns off Wi-Fi and Bluetooth tiles.
        if id == QuickTileId::AirplaneMode && new_state {
            for radio in [QuickTileId::Wifi, QuickTileId::Bluetooth] {
                if let Some(t) = self.tiles.iter_mut().find(|t| t.id == radio) {
                    t.active = false;
                }
            }
        }

        Some(QuickActionEvent::Toggled(id, new_state))
    }

    pub fn set_brightness(&mut self, value: u8) {
        self.brightness = value.min(100);
    }

    pub fn set_volume(&mut self, value: u8) {
        self.volume = value.min(100);
    }

    pub fn set_battery(&mut self, percent: u8, charging: bool) {
        self.battery.percent = percent.min(100);
        self.battery.charging = charging;
    }

    /// Computes exact drawer or floating flyout rect for Win 10 vs Win 11.
    pub fn panel_rect(&self, monitor: Rect, taskbar_rect: Rect) -> Option<Rect> {
        match self.style() {
            ActionCenterStyle::Win10SlideInDrawer => {
                let width = 396;
                let height = if taskbar_rect.y > monitor.y + monitor.height / 2 {
                    (taskbar_rect.y - monitor.y).max(200)
                } else {
                    monitor.height
                };
                let target_x = monitor.right() - width;
                let hidden_x = monitor.right();
                let x = hidden_x - ((width as f32) * self.slide_progress) as i32;
                let clamped_x = x.clamp(target_x, hidden_x);
                Some(Rect::new(clamped_x, monitor.y, width, height))
            }
            ActionCenterStyle::Win11QuickSettingsFlyout => {
                let width = 360;
                let height = 392;
                let x = (monitor.right() - width - 12).max(monitor.x + 4);
                let y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
                    (taskbar_rect.y - height - 12).max(monitor.y + 4)
                } else {
                    (taskbar_rect.bottom() + 12).min(monitor.bottom() - height - 4)
                };
                Some(Rect::new(x, y, width, height))
            }
            ActionCenterStyle::Unsupported => None,
        }
    }
}
