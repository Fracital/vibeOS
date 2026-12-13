#![forbid(unsafe_code)]
//! Authentic Windows Taskbar Components, Live Thumbnails, Jump Lists,
//! Auto-Hide / 4-Edge Docking, and System Tray Flyouts across all editions (`Win95` through `Win11`).

pub mod action_center;
pub mod clock_calendar;
pub mod jump_list;
pub mod network_flyout;
pub mod thumbnails;
pub mod tray_dock;
pub mod volume_mixer;

pub use action_center::{
    ActionCenterQuickSettings, ActionCenterStyle, BatteryStatus, FocusAssistMode,
    NotificationGroup, NotificationItem, QuickActionEvent, QuickTile, QuickTileId,
};
pub use clock_calendar::{
    day_of_week, days_in_month, is_leap_year, month_name, AgendaEvent, CalendarCell, CalendarDate,
    ClockCalendarFlyout, ClockTime, FocusPreset, FocusSessionStatus, FocusSessionTimer,
};
pub use jump_list::{
    AppJumpList, JumpListCategory, JumpListCategoryKind, JumpListFooterAction, JumpListItem,
    JumpListMenu, JumpListOutcome,
};
pub use network_flyout::{
    EthernetAdapter, NetworkFlyout, NetworkTrayIcon, WifiConnectionState, WifiNetwork, WifiSecurity,
};
pub use thumbnails::{
    OverlayIconBadge, TaskbarAppGroup, TaskbarProgressState, TaskbarThumbnailPopup,
    ThumbButtonKind, ThumbToolbarButton, ThumbnailAction, ThumbnailCardLayout, ThumbnailHoverState,
    ThumbnailStripLayout, ThumbnailWindow, MAX_THUMB_TOOLBAR_BUTTONS, THUMBNAIL_HOVER_DELAY_MS,
};
pub use tray_dock::{
    AutoHideState, TaskbarDockController, TaskbarEdge, TrayIconEntry, TrayIconPlacement,
    TrayOverflowCell, TrayOverflowLayout, TrayOverflowPopup, AUTO_HIDE_ANIM_MS,
    AUTO_HIDE_LEAVE_DELAY_MS, AUTO_HIDE_TRIGGER_PX,
};
pub use volume_mixer::{
    AudioDeviceKind, AudioOutputDevice, MixerChannel, VolumeIconLevel, VolumeMixerFlyout,
};

/// 2D integer screen coordinate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// 2D integer screen rectangle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    pub const fn contains(self, pt: Point) -> bool {
        pt.x >= self.x && pt.x < self.right() && pt.y >= self.y && pt.y < self.bottom()
    }
}

/// Windows editions supported by the taskbar and flyout engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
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
    pub const ALL: [Self; 11] = [
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::Win2000,
        Self::WinXp,
        Self::WinVista,
        Self::Win7,
        Self::Win8,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Authentic default horizontal taskbar height in logical pixels.
    pub const fn default_taskbar_height(self) -> i32 {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::Win2000 => 28,
            Self::WinXp | Self::WinVista => 30,
            Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 => 40,
            Self::Win11 => 48,
        }
    }

    /// Hover live taskbar thumbnails were introduced in Vista DWM and carried through Win 11.
    pub const fn supports_thumbnails(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Aero Peek on thumbnail hover was introduced in Windows 7.
    pub const fn supports_aero_peek(self) -> bool {
        matches!(self, Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    /// Taskbar Jump Lists were introduced in Windows 7.
    pub const fn supports_jump_lists(self) -> bool {
        matches!(self, Self::Win7 | Self::Win8 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    /// Slide-in Action Center drawer (Win 10).
    pub const fn supports_action_center(self) -> bool {
        matches!(self, Self::Win10)
    }

    /// Rounded Quick Settings flyout (Win 11).
    pub const fn supports_quick_settings(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Focus Session timer in Clock & Calendar flyout (Win 11).
    pub const fn supports_focus_sessions(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Flyout corner radius in pixels.
    pub const fn flyout_corner_radius(self) -> u8 {
        match self {
            Self::Win11 => 12,
            Self::WinVista | Self::Win7 => 6,
            _ => 0,
        }
    }
}

/// Active tray/taskbar flyout identifier for mutual-exclusion management.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveFlyout {
    None,
    Thumbnails,
    JumpList,
    ClockCalendar,
    VolumeMixer,
    Network,
    ActionCenter,
    TrayOverflow,
}

/// Unified taskbar flyout & docking coordinator across all Windows editions.
#[derive(Debug, Clone)]
pub struct TaskbarFlyoutManager {
    pub edition: WindowsEdition,
    pub start_menu_open: bool,
    pub thumbnails: TaskbarThumbnailPopup,
    pub jump_list: JumpListMenu,
    pub clock_calendar: ClockCalendarFlyout,
    pub volume_mixer: VolumeMixerFlyout,
    pub network: NetworkFlyout,
    pub action_center: ActionCenterQuickSettings,
    pub tray_overflow: TrayOverflowPopup,
    pub dock: TaskbarDockController,
}

impl TaskbarFlyoutManager {
    pub fn new(edition: WindowsEdition, today: CalendarDate, clock: ClockTime) -> Self {
        Self {
            edition,
            start_menu_open: false,
            thumbnails: TaskbarThumbnailPopup::new(edition),
            jump_list: JumpListMenu::new(edition),
            clock_calendar: ClockCalendarFlyout::new(edition, today, clock),
            volume_mixer: VolumeMixerFlyout::new(edition),
            network: NetworkFlyout::new(edition),
            action_center: ActionCenterQuickSettings::new(edition),
            tray_overflow: TrayOverflowPopup::new(edition),
            dock: TaskbarDockController::new(edition),
        }
    }

    /// Closes every open taskbar flyout (does not close Start menu).
    pub fn close_all_flyouts(&mut self) {
        let _ = self.thumbnails.dismiss();
        self.jump_list.close();
        self.clock_calendar.close();
        self.volume_mixer.close();
        self.network.close();
        self.action_center.close();
        self.tray_overflow.close();
    }

    /// Returns `true` if any taskbar flyout or the Start menu is currently open.
    pub fn has_open_flyout_or_start(&self) -> bool {
        self.start_menu_open
            || self.thumbnails.is_open()
            || self.jump_list.is_open()
            || self.clock_calendar.is_open
            || self.volume_mixer.is_open
            || self.network.is_open
            || self.action_center.is_open
            || self.tray_overflow.is_open
    }

    /// Returns which flyout is currently open (if any).
    pub fn active_flyout(&self) -> ActiveFlyout {
        if self.jump_list.is_open() {
            ActiveFlyout::JumpList
        } else if self.clock_calendar.is_open {
            ActiveFlyout::ClockCalendar
        } else if self.volume_mixer.is_open {
            ActiveFlyout::VolumeMixer
        } else if self.network.is_open {
            ActiveFlyout::Network
        } else if self.action_center.is_open {
            ActiveFlyout::ActionCenter
        } else if self.tray_overflow.is_open {
            ActiveFlyout::TrayOverflow
        } else if self.thumbnails.is_open() {
            ActiveFlyout::Thumbnails
        } else {
            ActiveFlyout::None
        }
    }

    pub fn open_clock_calendar(&mut self) {
        let was_open = self.clock_calendar.is_open;
        self.close_all_flyouts();
        if !was_open {
            self.clock_calendar.open();
        }
    }

    pub fn open_volume_mixer(&mut self) {
        let was_open = self.volume_mixer.is_open;
        self.close_all_flyouts();
        if !was_open {
            self.volume_mixer.open();
        }
    }

    pub fn open_network(&mut self) {
        let was_open = self.network.is_open;
        self.close_all_flyouts();
        if !was_open {
            self.network.open();
        }
    }

    pub fn open_action_center(&mut self) -> bool {
        let was_open = self.action_center.is_open;
        self.close_all_flyouts();
        if !was_open {
            self.action_center.open()
        } else {
            false
        }
    }

    pub fn open_tray_overflow(&mut self) {
        let was_open = self.tray_overflow.is_open;
        self.close_all_flyouts();
        if !was_open {
            self.tray_overflow.open();
        }
    }

    pub fn open_jump_list(&mut self, app_id: &str, button_rect: Rect) -> bool {
        self.close_all_flyouts();
        self.jump_list.open_for_app(app_id, button_rect)
    }

    /// Advances all animations, hover timers, and auto-hide logic by `dt_ms`.
    pub fn tick_ms(&mut self, dt_ms: u32) {
        let _ = self.thumbnails.tick(dt_ms);
        self.action_center.tick(dt_ms);
        let pinned_open = self.has_open_flyout_or_start();
        self.dock.tick(dt_ms, pinned_open);
    }

    pub fn on_pointer_move(&mut self, point: Point, monitor: Rect) {
        let pinned_open = self.has_open_flyout_or_start();
        self.dock.on_pointer_move(point, monitor, pinned_open);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MONITOR_1080P: Rect = Rect::new(0, 0, 1920, 1080);

    #[test]
    fn test_edition_capabilities_matrix_win95_to_win11() {
        assert_eq!(WindowsEdition::ALL.len(), 11);
        assert_eq!(WindowsEdition::Win95.default_taskbar_height(), 28);
        assert_eq!(WindowsEdition::WinXp.default_taskbar_height(), 30);
        assert_eq!(WindowsEdition::Win7.default_taskbar_height(), 40);
        assert_eq!(WindowsEdition::Win11.default_taskbar_height(), 48);

        assert!(!WindowsEdition::WinXp.supports_thumbnails());
        assert!(WindowsEdition::WinVista.supports_thumbnails());
        assert!(!WindowsEdition::WinVista.supports_jump_lists());
        assert!(WindowsEdition::Win7.supports_jump_lists());
        assert!(WindowsEdition::Win10.supports_action_center());
        assert!(!WindowsEdition::Win10.supports_quick_settings());
        assert!(WindowsEdition::Win11.supports_quick_settings());
        assert!(WindowsEdition::Win11.supports_focus_sessions());
        assert_eq!(WindowsEdition::Win11.flyout_corner_radius(), 12);
    }

    #[test]
    fn test_thumbnail_hover_300ms_delay_and_instant_adjacent_switch() {
        let mut popup = TaskbarThumbnailPopup::new(WindowsEdition::Win10);
        let mut g1 = TaskbarAppGroup::new("explorer", "File Explorer", 1, Rect::new(60, 1040, 48, 40));
        g1.windows.push(ThumbnailWindow::new(1001, "Documents", 1));
        let mut g2 = TaskbarAppGroup::new("edge", "Web Browser", 2, Rect::new(112, 1040, 48, 40));
        g2.windows.push(ThumbnailWindow::new(2001, "vibeOS", 2));
        popup.upsert_group(g1);
        popup.upsert_group(g2);

        popup.on_hover_group("explorer");
        assert!(!popup.is_open());
        assert!(!popup.tick(299));
        assert!(!popup.is_open());
        assert!(popup.tick(1));
        assert_eq!(popup.open_group_id(), Some("explorer"));

        // Instant switch to adjacent group with 0ms delay when already open.
        popup.on_hover_group("edge");
        assert!(popup.is_open());
        assert_eq!(popup.open_group_id(), Some("edge"));
    }

    #[test]
    fn test_thumbnail_itaskbarlist3_progress_overlay_and_toolbar() {
        let mut popup = TaskbarThumbnailPopup::new(WindowsEdition::Win11);
        let mut g = TaskbarAppGroup::new("player", "Media Player", 5, Rect::new(400, 1032, 48, 48));
        let mut w1 = ThumbnailWindow::new(501, "Track 01", 5);
        w1.is_active = true;
        w1.set_toolbar_buttons(ThumbToolbarButton::media_controls());
        let mut w2 = ThumbnailWindow::new(502, "Download", 5);
        w2.set_progress_state(TaskbarProgressState::Normal);
        w2.set_progress_value(50, 100);
        g.windows.push(w1);
        g.windows.push(w2);
        popup.upsert_group(g);

        assert!(popup.set_window_progress(501, TaskbarProgressState::Paused, 80, 100));
        assert!(popup.set_window_overlay(
            501,
            Some(OverlayIconBadge::new(900, "Playing", (0x20, 0xA0, 0xFF)).with_count(3)),
        ));

        let group = popup.group("player").unwrap();
        // Paused has higher priority than Normal; average progress is (80 + 50) / 2 = 65.
        assert_eq!(group.aggregate_progress(), (TaskbarProgressState::Paused, 65));
        assert_eq!(TaskbarProgressState::Normal.bar_color_rgb(), Some((0x28, 0xA7, 0x45)));
        assert_eq!(TaskbarProgressState::Paused.bar_color_rgb(), Some((0xE0, 0xB8, 0x00)));
        assert_eq!(TaskbarProgressState::Error.bar_color_rgb(), Some((0xD9, 0x30, 0x25)));
        assert_eq!(group.active_overlay_badge().unwrap().badge_count, Some(3));

        // Open popup and click Play/Pause toolbar button and Close X button.
        popup.on_hover_group("player");
        popup.tick(300);
        let taskbar = Rect::new(0, 1032, 1920, 48);
        let layout = popup.compute_layout(MONITOR_1080P, taskbar).unwrap();
        assert!(!layout.list_mode);
        assert_eq!(layout.cards.len(), 2);
        assert_eq!(layout.cards[0].toolbar_rects.len(), 3);

        let play_rect = layout.cards[0].toolbar_rects[1].1;
        let cmd = popup.on_click(Point::new(play_rect.x + 2, play_rect.y + 2), MONITOR_1080P, taskbar);
        assert_eq!(cmd, Some(ThumbnailAction::ToolbarCommand { hwnd: 501, button_id: 2 }));

        let close_rect = layout.cards[1].close_rect;
        let closed = popup.on_click(Point::new(close_rect.x + 2, close_rect.y + 2), MONITOR_1080P, taskbar);
        assert_eq!(closed, Some(ThumbnailAction::CloseWindow(502)));
        assert_eq!(popup.group("player").unwrap().windows.len(), 1);
    }

    #[test]
    fn test_jump_list_categories_pinning_elevation_and_close_all() {
        let mut menu = JumpListMenu::new(WindowsEdition::Win10);
        assert!(menu.open_for_app("cmd.exe", Rect::new(100, 1040, 48, 40)));
        assert_eq!(menu.visible_categories().len(), 2);

        // Pin Recent item into Pinned category.
        assert!(menu.get_mut("cmd.exe").unwrap().pin_item("rec_src"));
        assert_eq!(menu.visible_categories()[0].kind, JumpListCategoryKind::Pinned);

        // Invoke elevated "Open Command Prompt as Administrator" task.
        let outcome = menu.invoke_item("task_admin_cmd").unwrap();
        assert_eq!(
            outcome,
            JumpListOutcome::ExecuteItem {
                app_id: "cmd.exe".to_string(),
                item_id: "task_admin_cmd".to_string(),
                command: "cmd.exe".to_string(),
                arguments: String::new(),
                requires_elevation: true,
            }
        );
        assert!(!menu.is_open());

        // Browser has 2 windows -> footer shows Unpin from taskbar & Close all windows.
        assert!(menu.open_for_app("msedge.exe", Rect::new(160, 1040, 48, 40)));
        let footer = menu.visible_footer_actions();
        assert!(footer.contains(&JumpListFooterAction::UnpinFromTaskbar));
        assert!(footer.contains(&JumpListFooterAction::CloseAllWindows));

        let unpin = menu.invoke_footer(JumpListFooterAction::UnpinFromTaskbar);
        assert_eq!(
            unpin,
            Some(JumpListOutcome::ToggleTaskbarPin {
                app_id: "msedge.exe".to_string(),
                pinned: false,
            })
        );
        assert!(!menu.get("msedge.exe").unwrap().pinned_to_taskbar);
    }

    #[test]
    fn test_jump_list_classic_winxp_fallback() {
        let mut menu = JumpListMenu::new(WindowsEdition::WinXp);
        assert!(menu.open_for_app("explorer.exe", Rect::new(80, 1050, 120, 30)));
        assert!(menu.visible_categories().is_empty());
        let footer = menu.visible_footer_actions();
        assert_eq!(
            footer,
            vec![
                JumpListFooterAction::Restore,
                JumpListFooterAction::Minimize,
                JumpListFooterAction::Maximize,
                JumpListFooterAction::CloseWindow,
            ]
        );
    }

    #[test]
    fn test_gregorian_calendar_leap_years_and_weekdays() {
        assert!(!is_leap_year(1900));
        assert!(is_leap_year(2000));
        assert!(is_leap_year(2024));
        assert!(!is_leap_year(2025));
        assert!(!is_leap_year(2026));

        assert_eq!(days_in_month(2024, 2), 29);
        assert_eq!(days_in_month(2026, 2), 28);
        assert_eq!(days_in_month(2000, 2), 29);
        assert_eq!(days_in_month(1900, 2), 28);

        // Known Gregorian dates:
        // 2000-01-01 = Saturday (6)
        assert_eq!(day_of_week(2000, 1, 1), 6);
        // 2024-02-29 = Thursday (4)
        assert_eq!(day_of_week(2024, 2, 29), 4);
        // 2026-12-13 = Sunday (0)
        assert_eq!(day_of_week(2026, 12, 13), 0);
    }

    #[test]
    fn test_clock_calendar_month_grid_navigation_agenda_and_focus_session() {
        let today = CalendarDate::new(2024, 2, 29);
        let clock = ClockTime::new(23, 59, 50, true);
        let mut cal = ClockCalendarFlyout::new(WindowsEdition::Win11, today, clock);

        cal.add_event(today, 14, 30, 45, "Kernel Standup", "Mainframe");
        let grid = cal.build_month_grid();
        assert_eq!(grid.len(), 42);
        // Feb 1, 2024 is Thursday (4), so 4 leading days from January (Jan 28..31).
        assert_eq!(grid[0].date, CalendarDate::new(2024, 1, 28));
        assert!(!grid[0].in_current_month);
        assert_eq!(grid[4].date, CalendarDate::new(2024, 2, 1));
        assert!(grid[4].in_current_month);
        // Feb 29, 2024 is at index 4 + 28 = 32, marked today, selected, and has_events.
        assert_eq!(grid[32].date, today);
        assert!(grid[32].is_today);
        assert!(grid[32].is_selected);
        assert!(grid[32].has_events);

        // Month & year navigation
        cal.next_month();
        assert_eq!((cal.view_year, cal.view_month), (2024, 3));
        cal.prev_year();
        assert_eq!((cal.view_year, cal.view_month), (2023, 3));
        cal.go_to_today();
        assert_eq!((cal.view_year, cal.view_month), (2024, 2));

        // Win 11 Focus Session 15m countdown + midnight rollover
        cal.focus_timer.select_preset(FocusPreset::Minutes15);
        assert_eq!(cal.focus_timer.format_remaining(), "15:00");
        cal.focus_timer.start();
        assert!(cal.focus_timer.is_dnd_active());
        assert!(!cal.tick_seconds(15));
        assert_eq!(cal.today, CalendarDate::new(2024, 3, 1));
        assert_eq!(cal.clock.format_hms(), "00:00:05");
        assert_eq!(cal.focus_timer.format_remaining(), "14:45");
        assert!(cal.tick_seconds(14 * 60 + 45));
        assert_eq!(cal.focus_timer.status, FocusSessionStatus::Completed);
        assert!(!cal.focus_timer.is_dnd_active());
    }

    #[test]
    fn test_clock_analog_angles_and_12h_format() {
        let clock = ClockTime::new(15, 30, 0, false);
        assert_eq!(clock.format_hms(), "3:30:00 PM");
        let (h, m, s) = clock.analog_angles_deg();
        assert!((h - 105.0).abs() < 0.01);
        assert!((m - 180.0).abs() < 0.01);
        assert!((s - 0.0).abs() < 0.01);
    }

    #[test]
    fn test_volume_mixer_devices_sliders_and_effective_gain() {
        let mut vol = VolumeMixerFlyout::new(WindowsEdition::Win10);
        assert_eq!(
            vol.active_device().unwrap().name,
            "Speakers (vibeDOS High Definition Audio)"
        );
        assert!(vol.select_output_device("dev_headphones"));
        assert_eq!(vol.active_device().unwrap().name, "Headphones");

        vol.set_master_volume(80);
        assert_eq!(vol.icon_level(), VolumeIconLevel::High);
        vol.add_or_update_channel(MixerChannel::new("browser.exe", "Web Browser", 204, 50));
        assert_eq!(vol.effective_channel_volume("browser.exe"), Some(40));
        assert_eq!(vol.effective_channel_volume("cmd.exe"), Some(80));

        // Muting a single channel zeroes only that channel.
        assert_eq!(vol.toggle_channel_mute("browser.exe"), Some(true));
        assert_eq!(vol.effective_channel_volume("browser.exe"), Some(0));
        assert_eq!(vol.effective_channel_volume("cmd.exe"), Some(80));

        // Muting master zeroes all channels; stepping volume up unmutes master.
        assert!(vol.toggle_master_mute());
        assert_eq!(vol.icon_level(), VolumeIconLevel::Muted);
        assert_eq!(vol.effective_channel_volume("cmd.exe"), Some(0));
        vol.step_master_volume(5);
        assert!(!vol.master_muted);
        assert_eq!(vol.master_volume, 85);
    }

    #[test]
    fn test_network_flyout_wifi_ethernet_airplane_and_hotspot() {
        let mut net = NetworkFlyout::new(WindowsEdition::Win11);
        assert_eq!(net.tray_icon(), NetworkTrayIcon::Ethernet);

        // Unplug Ethernet -> tray icon falls back to connected 4-bar Wi-Fi.
        net.set_ethernet_connected(false);
        assert_eq!(net.tray_icon(), NetworkTrayIcon::WifiBars(4));

        // Switch Wi-Fi network.
        assert!(net.connect_wifi("WASM-Lab-WiFi"));
        assert_eq!(net.connected_wifi().unwrap().ssid, "WASM-Lab-WiFi");
        assert_eq!(net.tray_icon(), NetworkTrayIcon::WifiBars(3));

        // Enable Mobile Hotspot.
        assert!(net.toggle_mobile_hotspot());
        assert!(net.mobile_hotspot);

        // Airplane mode disconnects Wi-Fi, disables hotspot, and shows Airplane icon.
        assert!(net.toggle_airplane_mode());
        assert_eq!(net.tray_icon(), NetworkTrayIcon::Airplane);
        assert!(!net.wifi_enabled);
        assert!(!net.mobile_hotspot);
        assert!(net.connected_wifi().is_none());
        assert!(!net.connect_wifi("vibeOS-5G"));

        // Turning Airplane mode off restores Wi-Fi radio.
        assert!(!net.toggle_airplane_mode());
        assert!(net.wifi_enabled);
    }

    #[test]
    fn test_action_center_win10_drawer_notifications_and_tiles() {
        let mut ac = ActionCenterQuickSettings::new(WindowsEdition::Win10);
        assert_eq!(ac.style(), ActionCenterStyle::Win10SlideInDrawer);

        ac.push_notification("mail", "Mail", "New message", "Hello master", "10:01 AM");
        ac.push_notification("security", "Windows Security", "Scan complete", "0 threats", "10:05 AM");
        ac.push_notification("mail", "Mail", "Build ready", "vibeOS green", "10:09 AM");
        assert_eq!(ac.unread_count(), 3);

        let groups = ac.grouped_notifications();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].app_id, "mail");
        assert_eq!(groups[0].items.len(), 2);

        // Open drawer and animate slide-in.
        assert!(ac.open());
        assert_eq!(ac.unread_count(), 0);
        ac.tick(180);
        assert!((ac.slide_progress - 1.0).abs() < 0.001);
        let rect = ac.panel_rect(MONITOR_1080P, Rect::new(0, 1040, 1920, 40)).unwrap();
        assert_eq!(rect.right(), 1920);
        assert_eq!(rect.height, 1040);

        // Collapse quick actions from 8 to 4 tiles.
        assert_eq!(ac.visible_tiles().len(), 8);
        ac.set_quick_actions_expanded(false);
        assert_eq!(ac.visible_tiles().len(), 4);

        // Cycle Focus Assist and clear all notifications.
        assert_eq!(
            ac.click_tile(QuickTileId::FocusAssist),
            Some(QuickActionEvent::FocusAssistChanged(FocusAssistMode::PriorityOnly))
        );
        assert_eq!(
            ac.click_tile(QuickTileId::FocusAssist),
            Some(QuickActionEvent::FocusAssistChanged(FocusAssistMode::AlarmsOnly))
        );
        ac.clear_all_notifications();
        assert!(ac.notifications.is_empty());
    }

    #[test]
    fn test_quick_settings_win11_6_tiles_sliders_and_battery() {
        let mut qs = ActionCenterQuickSettings::new(WindowsEdition::Win11);
        assert_eq!(qs.style(), ActionCenterStyle::Win11QuickSettingsFlyout);
        assert_eq!(qs.visible_tiles().len(), 6);

        qs.set_brightness(45);
        qs.set_volume(72);
        qs.set_battery(64, false);
        assert_eq!(qs.brightness, 45);
        assert_eq!(qs.volume, 72);
        assert_eq!(qs.battery.percent, 64);
        assert!(!qs.battery.charging);

        // Turning on Airplane mode disables Wi-Fi and Bluetooth tiles.
        assert_eq!(
            qs.click_tile(QuickTileId::AirplaneMode),
            Some(QuickActionEvent::Toggled(QuickTileId::AirplaneMode, true))
        );
        assert!(!qs.tile(QuickTileId::Wifi).unwrap().active);
        assert!(!qs.tile(QuickTileId::Bluetooth).unwrap().active);

        let rect = qs.panel_rect(MONITOR_1080P, Rect::new(0, 1032, 1920, 48)).unwrap();
        assert!(rect.bottom() < 1032);
        assert!(rect.right() < 1920);
    }

    #[test]
    fn test_tray_overflow_chevron_promote_demote_and_grid_layout() {
        let mut tray = TrayOverflowPopup::new(WindowsEdition::Win11);
        assert!(tray.show_chevron());
        assert_eq!(tray.overflow_icons().len(), 4);
        assert_eq!(tray.taskbar_icons().len(), 2);

        tray.open();
        assert!(tray.is_open);
        let chevron = Rect::new(1720, 1032, 24, 48);
        let taskbar = Rect::new(0, 1032, 1920, 48);
        let layout = tray.compute_layout(chevron, MONITOR_1080P, taskbar).unwrap();
        assert_eq!(layout.columns, 4);
        assert_eq!(layout.rows, 1);
        assert_eq!(layout.cells.len(), 4);

        // Promote defender from Overflow -> AlwaysShow, demote volume from AlwaysShow -> Overflow.
        assert!(tray.promote_to_taskbar("defender"));
        assert_eq!(tray.overflow_icons().len(), 3);
        assert_eq!(tray.taskbar_icons().len(), 3);
        assert!(tray.demote_to_overflow("volume"));
        assert_eq!(tray.overflow_icons().len(), 4);
        assert_eq!(tray.taskbar_icons().len(), 2);
    }

    #[test]
    fn test_taskbar_auto_hide_state_machine_and_flyout_hold() {
        let mut dock = TaskbarDockController::new(WindowsEdition::Win10);
        dock.set_auto_hide(true);
        assert_eq!(dock.state, AutoHideState::Hidden);
        assert_eq!(dock.trigger_strip_rect(MONITOR_1080P), Rect::new(0, 1078, 1920, 2));

        // Moving pointer to 2px bottom edge triggers Revealing -> Visible.
        dock.on_pointer_move(Point::new(500, 1079), MONITOR_1080P, false);
        assert_eq!(dock.state, AutoHideState::Revealing);
        dock.tick(180, false);
        assert_eq!(dock.state, AutoHideState::Visible);
        assert!((dock.reveal_progress - 1.0).abs() < 0.001);

        // Pointer leaves taskbar while a flyout is open -> MUST stay Visible!
        dock.on_pointer_move(Point::new(500, 200), MONITOR_1080P, true);
        dock.tick(1000, true);
        assert_eq!(dock.state, AutoHideState::Visible);

        // Once flyout closes, hide delay (400ms) -> Hiding -> Hidden (180ms).
        dock.tick(400, false);
        assert_eq!(dock.state, AutoHideState::Hiding);
        dock.tick(180, false);
        assert_eq!(dock.state, AutoHideState::Hidden);
        assert!((dock.reveal_progress - 0.0).abs() < 0.001);
    }

    #[test]
    fn test_taskbar_4_edge_docking_and_spi_getworkarea() {
        let mut dock = TaskbarDockController::new(WindowsEdition::Win10);

        // Bottom (40px)
        dock.set_edge(TaskbarEdge::Bottom);
        assert_eq!(dock.spi_get_work_area(MONITOR_1080P), Rect::new(0, 0, 1920, 1040));

        // Top (40px)
        dock.set_edge(TaskbarEdge::Top);
        assert_eq!(dock.spi_get_work_area(MONITOR_1080P), Rect::new(0, 40, 1920, 1040));

        // Left (62px)
        dock.set_edge(TaskbarEdge::Left);
        assert_eq!(dock.spi_get_work_area(MONITOR_1080P), Rect::new(62, 0, 1858, 1080));

        // Right (62px)
        dock.set_edge(TaskbarEdge::Right);
        assert_eq!(dock.spi_get_work_area(MONITOR_1080P), Rect::new(0, 0, 1858, 1080));

        // Auto-hide restores full monitor work area.
        dock.set_auto_hide(true);
        assert_eq!(dock.spi_get_work_area(MONITOR_1080P), MONITOR_1080P);
    }

    #[test]
    fn test_manager_mutual_exclusion_and_auto_hide_coordination() {
        let mut mgr = TaskbarFlyoutManager::new(
            WindowsEdition::Win11,
            CalendarDate::new(2026, 12, 13),
            ClockTime::new(12, 0, 0, true),
        );
        mgr.dock.set_auto_hide(true);

        mgr.open_clock_calendar();
        assert_eq!(mgr.active_flyout(), ActiveFlyout::ClockCalendar);
        assert!(mgr.has_open_flyout_or_start());

        // Opening Volume closes Clock & Calendar.
        mgr.open_volume_mixer();
        assert_eq!(mgr.active_flyout(), ActiveFlyout::VolumeMixer);
        assert!(!mgr.clock_calendar.is_open);

        // Opening Action Center / Quick Settings closes Volume.
        assert!(mgr.open_action_center());
        assert_eq!(mgr.active_flyout(), ActiveFlyout::ActionCenter);
        assert!(!mgr.volume_mixer.is_open);

        // Ticking manager reveals auto-hidden taskbar while flyout is open.
        mgr.tick_ms(200);
        assert_eq!(mgr.dock.state, AutoHideState::Visible);

        // Closing all flyouts lets auto-hide hide again.
        mgr.close_all_flyouts();
        assert_eq!(mgr.active_flyout(), ActiveFlyout::None);
        mgr.tick_ms(400);
        assert_eq!(mgr.dock.state, AutoHideState::Hiding);
        mgr.tick_ms(200);
        assert_eq!(mgr.dock.state, AutoHideState::Hidden);
    }
}
