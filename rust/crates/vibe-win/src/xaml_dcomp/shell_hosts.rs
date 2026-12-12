//! Windows 11 Shell Experience Hosts built on XAML + DirectComposition.
//!
//! - [`StartMenuExperienceHost`]: Pinned apps grid, recommended list, search
//!   box, user profile & power button bar, rendered via XAML + Mica DComp tree.
//! - [`ShellExperienceHost`]: Quick Settings flyout, Calendar / Notification
//!   Center flyout, Volume flyout, and Network flyout with Acrylic backdrop.
//! - [`ApplicationFrameHost`]: UWP / WinUI titlebar chrome, back button, Snap
//!   Layouts zone solver, and hosted `CoreWindow` frame.

use super::dcomp::{DCompDevice, RectF, VisualId};
use super::xaml::{
    ResourceDictionary, ThemeMode, XamlNode, XamlParseError, emit_to_dcomp, parse_xaml,
};

fn escape_xml_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

// ============================================================================
// StartMenuExperienceHost
// ============================================================================

/// Pinned application entry in Windows 11 Start Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PinnedApp {
    pub id: String,
    pub label: String,
    pub icon_color: String,
    pub command: String,
}

/// Recommended recent file or app entry in Windows 11 Start Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecommendedItem {
    pub title: String,
    pub subtitle: String,
}

/// Active view inside [`StartMenuExperienceHost`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum StartMenuPage {
    #[default]
    Home,
    AllApps,
}

/// Windows 11 `StartMenuExperienceHost.exe` model, XAML generator, and DComp emitter.
#[derive(Debug, Clone)]
pub struct StartMenuExperienceHost {
    pub theme: ThemeMode,
    pub is_open: bool,
    pub search_query: String,
    pub pinned_apps: Vec<PinnedApp>,
    pub recommended_items: Vec<RecommendedItem>,
    pub user_name: String,
    pub power_menu_open: bool,
    pub active_page: StartMenuPage,
}

impl Default for StartMenuExperienceHost {
    fn default() -> Self {
        Self::new(ThemeMode::Dark, "User")
    }
}

impl StartMenuExperienceHost {
    pub fn new(theme: ThemeMode, user_name: impl Into<String>) -> Self {
        let pinned_apps = vec![
            PinnedApp {
                id: "edge".into(),
                label: "Edge".into(),
                icon_color: "#0078D4".into(),
                command: "launch:msedge".into(),
            },
            PinnedApp {
                id: "explorer".into(),
                label: "Files".into(),
                icon_color: "#F2C94C".into(),
                command: "launch:explorer".into(),
            },
            PinnedApp {
                id: "settings".into(),
                label: "Settings".into(),
                icon_color: "#6B7280".into(),
                command: "launch:ms-settings".into(),
            },
            PinnedApp {
                id: "terminal".into(),
                label: "Terminal".into(),
                icon_color: "#1F2937".into(),
                command: "launch:wt".into(),
            },
            PinnedApp {
                id: "notepad".into(),
                label: "Notepad".into(),
                icon_color: "#38BDF8".into(),
                command: "launch:notepad".into(),
            },
            PinnedApp {
                id: "store".into(),
                label: "Store".into(),
                icon_color: "#2563EB".into(),
                command: "launch:ms-windows-store".into(),
            },
            PinnedApp {
                id: "calc".into(),
                label: "Calc".into(),
                icon_color: "#10B981".into(),
                command: "launch:calc".into(),
            },
            PinnedApp {
                id: "photos".into(),
                label: "Photos".into(),
                icon_color: "#8B5CF6".into(),
                command: "launch:photos".into(),
            },
        ];

        let recommended_items = vec![
            RecommendedItem {
                title: "Notes.txt".into(),
                subtitle: "10m ago".into(),
            },
            RecommendedItem {
                title: "vibeOS Architecture.md".into(),
                subtitle: "2h ago".into(),
            },
            RecommendedItem {
                title: "Windows Terminal".into(),
                subtitle: "Recently added".into(),
            },
        ];

        Self {
            theme,
            is_open: true,
            search_query: String::new(),
            pinned_apps,
            recommended_items,
            user_name: user_name.into(),
            power_menu_open: false,
            active_page: StartMenuPage::Home,
        }
    }

    pub fn toggle(&mut self) {
        self.is_open = !self.is_open;
        if !self.is_open {
            self.power_menu_open = false;
        }
    }

    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
    }

    pub fn filtered_pinned_apps(&self) -> Vec<&PinnedApp> {
        let q = self.search_query.trim().to_ascii_lowercase();
        if q.is_empty() {
            self.pinned_apps.iter().collect()
        } else {
            self.pinned_apps
                .iter()
                .filter(|app| {
                    app.label.to_ascii_lowercase().contains(&q)
                        || app.id.to_ascii_lowercase().contains(&q)
                })
                .collect()
        }
    }

    pub fn pin_app(&mut self, app: PinnedApp) {
        if !self.pinned_apps.iter().any(|a| a.id == app.id) {
            self.pinned_apps.push(app);
        }
    }

    pub fn unpin_app(&mut self, id: &str) -> bool {
        let before = self.pinned_apps.len();
        self.pinned_apps.retain(|a| a.id != id);
        self.pinned_apps.len() != before
    }

    pub fn toggle_power_menu(&mut self) {
        self.power_menu_open = !self.power_menu_open;
    }

    /// Generate Windows 11 Start Menu XAML markup.
    pub fn to_xaml(&self) -> String {
        let search_placeholder = if self.search_query.is_empty() {
            "Search for apps, settings, and documents".to_string()
        } else {
            escape_xml_attr(&self.search_query)
        };

        let apps = self.filtered_pinned_apps();
        let cols = 4usize;
        let rows = apps.len().div_ceil(cols).max(1);

        let mut pinned_tiles = String::new();
        for (i, app) in apps.iter().enumerate() {
            let r = i / cols;
            let c = i % cols;
            pinned_tiles.push_str(&format!(
                r#"<Button x:Name="Pin_{id}" Grid.Row="{r}" Grid.Column="{c}" Content="{label}" Command="{cmd}" Background="{bg}" CornerRadius="6" />"#,
                id = escape_xml_attr(&app.id),
                label = escape_xml_attr(&app.label),
                cmd = escape_xml_attr(&app.command),
                bg = escape_xml_attr(&app.icon_color),
            ));
        }

        let mut row_defs = String::new();
        for _ in 0..rows {
            row_defs.push_str(r#"<RowDefinition Height="44" />"#);
        }

        let mut rec_items = String::new();
        for item in &self.recommended_items {
            rec_items.push_str(&format!(
                r#"<ListViewItem Content="{title} ({sub})" />"#,
                title = escape_xml_attr(&item.title),
                sub = escape_xml_attr(&item.subtitle),
            ));
        }

        let power_btn_label = if self.power_menu_open {
            "Sleep / Restart / Shut down"
        } else {
            "Power"
        };

        format!(
            r#"<Border x:Name="StartMenuRoot" Backdrop="Mica" BorderBrush="{{ThemeResource SurfaceStrokeColorFlyout}}" BorderThickness="1" CornerRadius="10" Padding="16">
  <Grid x:Name="StartMenuGrid" RowSpacing="12">
    <Grid.RowDefinitions>
      <RowDefinition Height="36" />
      <RowDefinition Height="Auto" />
      <RowDefinition Height="*" />
      <RowDefinition Height="40" />
    </Grid.RowDefinitions>
    <Border x:Name="SearchBox" Grid.Row="0" Background="{{ThemeResource ControlFillColorDefault}}" BorderBrush="{{ThemeResource ControlStrokeColorDefault}}" BorderThickness="1" CornerRadius="16" Padding="12,8">
      <TextBlock x:Name="SearchText" Text="{search}" FontSize="13" Foreground="{{ThemeResource TextFillColorSecondary}}" />
    </Border>
    <StackPanel x:Name="PinnedSection" Grid.Row="1" Orientation="Vertical" Spacing="8">
      <TextBlock Text="Pinned" FontSize="14" FontWeight="SemiBold" />
      <Grid x:Name="PinnedGrid" RowSpacing="8" ColumnSpacing="8">
        <Grid.RowDefinitions>{row_defs}</Grid.RowDefinitions>
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*" />
          <ColumnDefinition Width="*" />
          <ColumnDefinition Width="*" />
          <ColumnDefinition Width="*" />
        </Grid.ColumnDefinitions>
        {pinned_tiles}
      </Grid>
    </StackPanel>
    <StackPanel x:Name="RecommendedSection" Grid.Row="2" Orientation="Vertical" Spacing="6">
      <TextBlock Text="Recommended" FontSize="14" FontWeight="SemiBold" />
      <ListView x:Name="RecommendedList" ItemHeight="32">
        {rec_items}
      </ListView>
    </StackPanel>
    <Border x:Name="StartFooter" Grid.Row="3" Background="{{ThemeResource LayerFillColorDefault}}" CornerRadius="6" Padding="10,4">
      <Grid ColumnSpacing="8">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*" />
          <ColumnDefinition Width="Auto" />
        </Grid.ColumnDefinitions>
        <TextBlock x:Name="UserLabel" Grid.Column="0" Text="{user}" VerticalAlignment="Center" />
        <Button x:Name="PowerButton" Grid.Column="1" Content="{power}" Command="shell:power" />
      </Grid>
    </Border>
  </Grid>
</Border>"#,
            search = search_placeholder,
            row_defs = row_defs,
            pinned_tiles = pinned_tiles,
            rec_items = rec_items,
            user = escape_xml_attr(&self.user_name),
            power = power_btn_label,
        )
    }

    /// Parse, lay out, and emit the Start Menu visual tree into `device`.
    pub fn render_to_dcomp(
        &self,
        device: &mut DCompDevice,
        width: f32,
        height: f32,
    ) -> Result<(VisualId, XamlNode), XamlParseError> {
        let resources = ResourceDictionary::fluent_win11(self.theme);
        let mut tree = parse_xaml(&self.to_xaml(), &resources)?;
        tree.layout(width, height);
        let root_vid = emit_to_dcomp(&tree, device, &resources);
        Ok((root_vid, tree))
    }
}

// ============================================================================
// ShellExperienceHost
// ============================================================================

/// Active taskbar flyout managed by [`ShellExperienceHost`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ActiveFlyout {
    #[default]
    None,
    QuickSettings,
    CalendarNotifications,
    Volume,
    Network,
}

/// Quick setting toggle tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickSettingToggle {
    pub id: String,
    pub label: String,
    pub enabled: bool,
}

/// Toast notification in Notification Center.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellNotification {
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: String,
}

/// Available Wi-Fi access point in the Network flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal_bars: u8,
    pub secured: bool,
    pub connected: bool,
}

/// Windows 11 `ShellExperienceHost.exe` managing Quick Settings, Calendar /
/// Notification Center, Volume, and Network flyouts.
#[derive(Debug, Clone)]
pub struct ShellExperienceHost {
    pub theme: ThemeMode,
    pub active_flyout: ActiveFlyout,
    pub quick_settings: Vec<QuickSettingToggle>,
    pub brightness: u8,
    pub volume: u8,
    pub muted: bool,
    pub output_device: String,
    pub battery_percent: u8,
    pub do_not_disturb: bool,
    pub calendar_date_label: String,
    pub notifications: Vec<ShellNotification>,
    pub wifi_networks: Vec<WifiNetwork>,
}

impl Default for ShellExperienceHost {
    fn default() -> Self {
        Self::new(ThemeMode::Dark)
    }
}

impl ShellExperienceHost {
    pub fn new(theme: ThemeMode) -> Self {
        Self {
            theme,
            active_flyout: ActiveFlyout::QuickSettings,
            quick_settings: vec![
                QuickSettingToggle { id: "wifi".into(), label: "Wi-Fi".into(), enabled: true },
                QuickSettingToggle { id: "bt".into(), label: "Bluetooth".into(), enabled: true },
                QuickSettingToggle { id: "airplane".into(), label: "Airplane".into(), enabled: false },
                QuickSettingToggle { id: "battery".into(), label: "Saver".into(), enabled: false },
                QuickSettingToggle { id: "nightlight".into(), label: "Night Light".into(), enabled: false },
                QuickSettingToggle { id: "access".into(), label: "Access".into(), enabled: false },
            ],
            brightness: 80,
            volume: 65,
            muted: false,
            output_device: "Speakers (vibeAudio)".into(),
            battery_percent: 94,
            do_not_disturb: false,
            calendar_date_label: "Saturday, December 12, 2026".into(),
            notifications: vec![
                ShellNotification {
                    app_name: "Windows Security".into(),
                    title: "No actions needed".into(),
                    body: "Quick scan found 0 threats.".into(),
                    timestamp: "21:10".into(),
                },
                ShellNotification {
                    app_name: "System".into(),
                    title: "Display ready".into(),
                    body: "DirectComposition compositor active.".into(),
                    timestamp: "21:15".into(),
                },
            ],
            wifi_networks: vec![
                WifiNetwork { ssid: "vibeNet-5G".into(), signal_bars: 4, secured: true, connected: true },
                WifiNetwork { ssid: "Guest-WiFi".into(), signal_bars: 3, secured: false, connected: false },
                WifiNetwork { ssid: "Lab-AP".into(), signal_bars: 2, secured: true, connected: false },
            ],
        }
    }

    pub fn open_flyout(&mut self, flyout: ActiveFlyout) {
        self.active_flyout = flyout;
    }

    pub fn close_flyout(&mut self) {
        self.active_flyout = ActiveFlyout::None;
    }

    pub fn toggle_quick_setting(&mut self, id: &str) -> Option<bool> {
        let item = self.quick_settings.iter_mut().find(|q| q.id == id)?;
        item.enabled = !item.enabled;
        Some(item.enabled)
    }

    pub fn set_volume(&mut self, level: u8) {
        self.volume = level.min(100);
        if self.volume > 0 {
            self.muted = false;
        }
    }

    pub fn set_brightness(&mut self, level: u8) {
        self.brightness = level.min(100);
    }

    pub fn push_notification(&mut self, notification: ShellNotification) {
        self.notifications.insert(0, notification);
    }

    pub fn clear_notifications(&mut self) {
        self.notifications.clear();
    }

    pub fn connect_wifi(&mut self, ssid: &str) -> bool {
        let mut found = false;
        for net in &mut self.wifi_networks {
            if net.ssid == ssid {
                net.connected = true;
                found = true;
            } else {
                net.connected = false;
            }
        }
        found
    }

    /// Generate XAML markup for the currently active flyout.
    pub fn to_xaml(&self) -> String {
        match self.active_flyout {
            ActiveFlyout::None => {
                r#"<Border x:Name="EmptyFlyout" Visibility="Collapsed" />"#.to_string()
            }
            ActiveFlyout::QuickSettings => self.quick_settings_xaml(),
            ActiveFlyout::CalendarNotifications => self.calendar_notifications_xaml(),
            ActiveFlyout::Volume => self.volume_flyout_xaml(),
            ActiveFlyout::Network => self.network_flyout_xaml(),
        }
    }

    fn quick_settings_xaml(&self) -> String {
        let mut tiles = String::new();
        for (i, qs) in self.quick_settings.iter().enumerate() {
            let r = i / 3;
            let c = i % 3;
            let style = if qs.enabled { r#" Style="Accent""# } else { "" };
            tiles.push_str(&format!(
                r#"<Button x:Name="QS_{id}" Grid.Row="{r}" Grid.Column="{c}" Content="{label}"{style} CornerRadius="6" />"#,
                id = escape_xml_attr(&qs.id),
                label = escape_xml_attr(&qs.label),
            ));
        }

        format!(
            r#"<Border x:Name="QuickSettingsFlyout" Backdrop="Acrylic" BorderBrush="{{ThemeResource SurfaceStrokeColorFlyout}}" BorderThickness="1" CornerRadius="10" Padding="14">
  <StackPanel Orientation="Vertical" Spacing="10">
    <Grid x:Name="QuickTogglesGrid" RowSpacing="8" ColumnSpacing="8">
      <Grid.RowDefinitions>
        <RowDefinition Height="44" />
        <RowDefinition Height="44" />
      </Grid.RowDefinitions>
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*" />
        <ColumnDefinition Width="*" />
        <ColumnDefinition Width="*" />
      </Grid.ColumnDefinitions>
      {tiles}
    </Grid>
    <TextBlock x:Name="BrightnessLabel" Text="Brightness: {bright}%" FontSize="13" />
    <TextBlock x:Name="VolumeLabel" Text="Volume: {vol}%" FontSize="13" />
    <Border Background="{{ThemeResource LayerFillColorDefault}}" CornerRadius="6" Padding="8,4">
      <TextBlock x:Name="BatteryLabel" Text="Battery: {bat}%" FontSize="12" />
    </Border>
  </StackPanel>
</Border>"#,
            tiles = tiles,
            bright = self.brightness,
            vol = if self.muted { 0 } else { self.volume },
            bat = self.battery_percent,
        )
    }

    fn calendar_notifications_xaml(&self) -> String {
        let mut items = String::new();
        for n in &self.notifications {
            items.push_str(&format!(
                r#"<ListViewItem Content="{app}: {title} ({ts})" />"#,
                app = escape_xml_attr(&n.app_name),
                title = escape_xml_attr(&n.title),
                ts = escape_xml_attr(&n.timestamp),
            ));
        }
        format!(
            r#"<Border x:Name="CalendarNotificationFlyout" Backdrop="Acrylic" BorderBrush="{{ThemeResource SurfaceStrokeColorFlyout}}" BorderThickness="1" CornerRadius="10" Padding="14">
  <StackPanel Orientation="Vertical" Spacing="10">
    <TextBlock x:Name="CalendarDateHeader" Text="{date}" FontSize="15" FontWeight="SemiBold" />
    <ToggleSwitch x:Name="DndToggle" Header="Do not disturb" IsOn="{dnd}" />
    <ListView x:Name="NotificationList" ItemHeight="34">
      {items}
    </ListView>
    <Button x:Name="ClearNotificationsBtn" Content="Clear all" Command="shell:clear_notifications" />
  </StackPanel>
</Border>"#,
            date = escape_xml_attr(&self.calendar_date_label),
            dnd = self.do_not_disturb,
            items = items,
        )
    }

    fn volume_flyout_xaml(&self) -> String {
        let mute_text = if self.muted { "Unmute" } else { "Mute" };
        format!(
            r#"<Border x:Name="VolumeFlyout" Backdrop="Acrylic" BorderBrush="{{ThemeResource SurfaceStrokeColorFlyout}}" BorderThickness="1" CornerRadius="10" Padding="14">
  <StackPanel Orientation="Vertical" Spacing="10">
    <TextBlock x:Name="OutputDeviceLabel" Text="{dev}" FontSize="14" FontWeight="SemiBold" />
    <TextBlock x:Name="MasterVolumeLabel" Text="Master Volume: {vol}%" FontSize="13" />
    <Button x:Name="MuteButton" Content="{mute}" Style="Accent" />
  </StackPanel>
</Border>"#,
            dev = escape_xml_attr(&self.output_device),
            vol = if self.muted { 0 } else { self.volume },
            mute = mute_text,
        )
    }

    fn network_flyout_xaml(&self) -> String {
        let mut items = String::new();
        let mut selected_idx = None;
        for (i, net) in self.wifi_networks.iter().enumerate() {
            if net.connected {
                selected_idx = Some(i);
            }
            let status = if net.connected { "Connected" } else { "Available" };
            items.push_str(&format!(
                r#"<ListViewItem Content="{ssid} [{bars}/4] - {status}" />"#,
                ssid = escape_xml_attr(&net.ssid),
                bars = net.signal_bars,
                status = status,
            ));
        }
        let sel_attr = selected_idx
            .map(|i| format!(r#" SelectedIndex="{i}""#))
            .unwrap_or_default();
        format!(
            r#"<Border x:Name="NetworkFlyout" Backdrop="Acrylic" BorderBrush="{{ThemeResource SurfaceStrokeColorFlyout}}" BorderThickness="1" CornerRadius="10" Padding="14">
  <StackPanel Orientation="Vertical" Spacing="8">
    <TextBlock Text="Wi-Fi Networks" FontSize="15" FontWeight="SemiBold" />
    <ListView x:Name="WifiList"{sel_attr} ItemHeight="34">
      {items}
    </ListView>
  </StackPanel>
</Border>"#,
            sel_attr = sel_attr,
            items = items,
        )
    }

    pub fn render_to_dcomp(
        &self,
        device: &mut DCompDevice,
        width: f32,
        height: f32,
    ) -> Result<(VisualId, XamlNode), XamlParseError> {
        let resources = ResourceDictionary::fluent_win11(self.theme);
        let mut tree = parse_xaml(&self.to_xaml(), &resources)?;
        tree.layout(width, height);
        let root_vid = emit_to_dcomp(&tree, device, &resources);
        Ok((root_vid, tree))
    }
}

// ============================================================================
// ApplicationFrameHost
// ============================================================================

/// Windows 11 Snap Layout zones available from the Maximize button flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SnapLayoutZone {
    #[default]
    None,
    LeftHalf,
    RightHalf,
    TopLeftQuarter,
    TopRightQuarter,
    BottomLeftQuarter,
    BottomRightQuarter,
    LeftTwoThirds,
    RightOneThird,
    Maximized,
}

/// Hit-test result on an [`ApplicationFrameHost`] titlebar or client area.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TitlebarHit {
    None,
    BackButton,
    DragCaption,
    MinimizeButton,
    MaximizeButton,
    CloseButton,
    ClientArea,
}

/// Hosted UWP `CoreWindow` payload inside [`ApplicationFrameHost`].
#[derive(Debug, Clone)]
pub struct CoreWindowFrame {
    pub app_id: String,
    pub title: String,
    pub content_xaml: String,
    pub back_stack: Vec<(String, String)>,
    pub focused: bool,
}

/// Windows 11 `ApplicationFrameHost.exe` window chrome hosting a UWP `CoreWindow`.
#[derive(Debug, Clone)]
pub struct ApplicationFrameHost {
    pub theme: ThemeMode,
    pub bounds: RectF,
    pub titlebar_height: f32,
    pub snap_zone: SnapLayoutZone,
    pub snap_flyout_open: bool,
    pub core_window: CoreWindowFrame,
}

impl ApplicationFrameHost {
    pub fn new(
        theme: ThemeMode,
        app_id: impl Into<String>,
        title: impl Into<String>,
        bounds: RectF,
        content_xaml: impl Into<String>,
    ) -> Self {
        Self {
            theme,
            bounds,
            titlebar_height: 32.0,
            snap_zone: SnapLayoutZone::None,
            snap_flyout_open: false,
            core_window: CoreWindowFrame {
                app_id: app_id.into(),
                title: title.into(),
                content_xaml: content_xaml.into(),
                back_stack: Vec::new(),
                focused: true,
            },
        }
    }

    pub fn can_go_back(&self) -> bool {
        !self.core_window.back_stack.is_empty()
    }

    pub fn navigate(&mut self, new_title: impl Into<String>, new_xaml: impl Into<String>) {
        let prev_title = std::mem::replace(&mut self.core_window.title, new_title.into());
        let prev_xaml = std::mem::replace(&mut self.core_window.content_xaml, new_xaml.into());
        self.core_window.back_stack.push((prev_title, prev_xaml));
    }

    pub fn go_back(&mut self) -> bool {
        if let Some((prev_title, prev_xaml)) = self.core_window.back_stack.pop() {
            self.core_window.title = prev_title;
            self.core_window.content_xaml = prev_xaml;
            true
        } else {
            false
        }
    }

    pub fn toggle_snap_flyout(&mut self) {
        self.snap_flyout_open = !self.snap_flyout_open;
    }

    /// Compute and apply a Windows 11 Snap Layout zone within `work_area`.
    pub fn apply_snap_layout(&mut self, zone: SnapLayoutZone, work_area: RectF) -> RectF {
        self.snap_zone = zone;
        self.snap_flyout_open = false;
        let half_w = work_area.width * 0.5;
        let half_h = work_area.height * 0.5;
        let two_thirds_w = (work_area.width * (2.0 / 3.0)).round();
        let one_third_w = work_area.width - two_thirds_w;

        let new_bounds = match zone {
            SnapLayoutZone::None => self.bounds,
            SnapLayoutZone::Maximized => work_area,
            SnapLayoutZone::LeftHalf => RectF::new(work_area.x, work_area.y, half_w, work_area.height),
            SnapLayoutZone::RightHalf => {
                RectF::new(work_area.x + half_w, work_area.y, half_w, work_area.height)
            }
            SnapLayoutZone::TopLeftQuarter => RectF::new(work_area.x, work_area.y, half_w, half_h),
            SnapLayoutZone::TopRightQuarter => {
                RectF::new(work_area.x + half_w, work_area.y, half_w, half_h)
            }
            SnapLayoutZone::BottomLeftQuarter => {
                RectF::new(work_area.x, work_area.y + half_h, half_w, half_h)
            }
            SnapLayoutZone::BottomRightQuarter => {
                RectF::new(work_area.x + half_w, work_area.y + half_h, half_w, half_h)
            }
            SnapLayoutZone::LeftTwoThirds => {
                RectF::new(work_area.x, work_area.y, two_thirds_w, work_area.height)
            }
            SnapLayoutZone::RightOneThird => {
                RectF::new(work_area.x + two_thirds_w, work_area.y, one_third_w, work_area.height)
            }
        };
        self.bounds = new_bounds;
        new_bounds
    }

    /// Hit-test a window-local coordinate `(lx, ly)` against titlebar chrome and client area.
    pub fn hit_test_titlebar(&self, lx: f32, ly: f32) -> TitlebarHit {
        if lx < 0.0 || ly < 0.0 || lx >= self.bounds.width || ly >= self.bounds.height {
            return TitlebarHit::None;
        }
        if ly >= self.titlebar_height {
            return TitlebarHit::ClientArea;
        }
        let btn_w = 46.0;
        if lx >= self.bounds.width - btn_w {
            return TitlebarHit::CloseButton;
        }
        if lx >= self.bounds.width - btn_w * 2.0 {
            return TitlebarHit::MaximizeButton;
        }
        if lx >= self.bounds.width - btn_w * 3.0 {
            return TitlebarHit::MinimizeButton;
        }
        if self.can_go_back() && lx < 40.0 {
            return TitlebarHit::BackButton;
        }
        TitlebarHit::DragCaption
    }

    /// Generate XAML markup wrapping the hosted `CoreWindow` inside Win 11 chrome.
    pub fn to_xaml(&self) -> String {
        let back_btn = if self.can_go_back() {
            r#"<Button x:Name="BackButton" Grid.Column="0" Content="&lt;" Width="36" Height="26" Command="uwp:back" />"#
        } else {
            r#"<Border x:Name="BackPlaceholder" Grid.Column="0" Width="8" />"#
        };
        let corner_radius = if self.snap_zone == SnapLayoutZone::Maximized {
            "0"
        } else {
            "8"
        };
        format!(
            r#"<Border x:Name="AppFrameRoot" Backdrop="Mica" BorderBrush="{{ThemeResource ControlStrokeColorDefault}}" BorderThickness="1" CornerRadius="{cr}">
  <Grid x:Name="AppFrameGrid">
    <Grid.RowDefinitions>
      <RowDefinition Height="{tbh}" />
      <RowDefinition Height="*" />
    </Grid.RowDefinitions>
    <Grid x:Name="TitleBar" Grid.Row="0" ColumnSpacing="4">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto" />
        <ColumnDefinition Width="*" />
        <ColumnDefinition Width="46" />
        <ColumnDefinition Width="46" />
        <ColumnDefinition Width="46" />
      </Grid.ColumnDefinitions>
      {back_btn}
      <TextBlock x:Name="WindowTitle" Grid.Column="1" Text="{title}" FontSize="13" VerticalAlignment="Center" Margin="6,0,0,0" />
      <Button x:Name="MinimizeButton" Grid.Column="2" Content="-" CornerRadius="0" Command="uwp:minimize" />
      <Button x:Name="MaximizeButton" Grid.Column="3" Content="O" CornerRadius="0" Command="uwp:maximize" />
      <Button x:Name="CloseButton" Grid.Column="4" Content="X" CornerRadius="0" Command="uwp:close" />
    </Grid>
    <Border x:Name="CoreWindowHost" Grid.Row="1" Background="{{ThemeResource LayerFillColorDefault}}" Padding="12">
      {content}
    </Border>
  </Grid>
</Border>"#,
            cr = corner_radius,
            tbh = self.titlebar_height,
            back_btn = back_btn,
            title = escape_xml_attr(&self.core_window.title),
            content = self.core_window.content_xaml,
        )
    }

    pub fn render_to_dcomp(
        &self,
        device: &mut DCompDevice,
    ) -> Result<(VisualId, XamlNode), XamlParseError> {
        let resources = ResourceDictionary::fluent_win11(self.theme);
        let mut tree = parse_xaml(&self.to_xaml(), &resources)?;
        tree.layout(self.bounds.width, self.bounds.height);
        let root_vid = emit_to_dcomp(&tree, device, &resources);
        if let Some(v) = device.visual_mut(root_vid) {
            v.offset_x = self.bounds.x;
            v.offset_y = self.bounds.y;
        }
        Ok((root_vid, tree))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_menu_search_filter_and_pin_unpin() {
        let mut start = StartMenuExperienceHost::new(ThemeMode::Dark, "Vida");
        assert!(start.filtered_pinned_apps().len() >= 8);

        start.set_search_query("term");
        let filtered = start.filtered_pinned_apps();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, "terminal");

        start.set_search_query("");
        assert!(start.unpin_app("calc"));
        assert!(!start.unpin_app("nonexistent"));
    }

    #[test]
    fn shell_experience_host_flyout_switching() {
        let mut host = ShellExperienceHost::new(ThemeMode::Dark);
        assert_eq!(host.toggle_quick_setting("wifi"), Some(false));
        assert!(host.connect_wifi("Lab-AP"));
        assert!(host.wifi_networks.iter().any(|n| n.ssid == "Lab-AP" && n.connected));

        for flyout in [
            ActiveFlyout::QuickSettings,
            ActiveFlyout::CalendarNotifications,
            ActiveFlyout::Volume,
            ActiveFlyout::Network,
        ] {
            host.open_flyout(flyout);
            let mut dev = DCompDevice::new();
            let (vid, node) = host.render_to_dcomp(&mut dev, 320.0, 360.0).unwrap();
            assert!(dev.visual(vid).is_some());
            assert!(node.arranged_rect.width > 0.0);
        }
    }

    #[test]
    fn app_frame_host_navigation_snap_and_hit_test() {
        let work_area = RectF::new(0.0, 0.0, 1200.0, 720.0);
        let mut frame = ApplicationFrameHost::new(
            ThemeMode::Light,
            "Microsoft.Windows.Settings",
            "Settings",
            RectF::new(100.0, 80.0, 600.0, 420.0),
            r#"<TextBlock Text="System Settings" />"#,
        );
        assert!(!frame.can_go_back());
        frame.navigate("Display", r#"<TextBlock Text="Display Resolution" />"#);
        assert!(frame.can_go_back());
        assert_eq!(frame.hit_test_titlebar(16.0, 16.0), TitlebarHit::BackButton);
        assert_eq!(frame.hit_test_titlebar(580.0, 16.0), TitlebarHit::CloseButton);
        assert_eq!(frame.hit_test_titlebar(530.0, 16.0), TitlebarHit::MaximizeButton);
        assert_eq!(frame.hit_test_titlebar(200.0, 100.0), TitlebarHit::ClientArea);

        let snapped = frame.apply_snap_layout(SnapLayoutZone::LeftTwoThirds, work_area);
        assert_eq!(snapped, RectF::new(0.0, 0.0, 800.0, 720.0));
        assert!(frame.go_back());
        assert_eq!(frame.core_window.title, "Settings");
    }
}
