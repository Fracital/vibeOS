#![forbid(unsafe_code)]

//! Authentic per-edition Windows Network and Quick Settings tray flyouts across
//! Windows 2000/XP Classic, Windows 7 Aero, Windows 10 Fluent, and Windows 11 Mica.
//!
//! PORT-REF: netshell.dll:tray/netstat.cpp:CNetStatusDialog
//! PORT-REF: pnidui.dll:vanui.cpp:CVanFlyoutWindow::PaintAero
//! PORT-REF: Windows.UI.Shell.dll:NetworkFlyoutViewModel
//! PORT-REF: ShellExperienceHost.exe:QuickSettingsCard

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32,
    CornerRadii, ElevationPreset, Rect as SdfRect, Rgba as SdfRgba,
};
use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};

/// Returns the authentic Windows font smoothing pipeline for `era`.
pub const fn era_font_smoothing_mode(era: NetworkEra) -> WindowsFontSmoothingMode {
    match era {
        NetworkEra::Classic2kXp => WindowsFontSmoothingMode::Aliased1Bit,
        NetworkEra::Win7Aero => WindowsFontSmoothingMode::ClearTypeGdiRgb,
        NetworkEra::Win10Fluent | NetworkEra::Win11Mica => {
            WindowsFontSmoothingMode::DirectWriteClearType
        }
    }
}

/// Windows 11 Mica Quick Settings card outer corner radius in logical pixels.
pub const WIN11_CARD_CORNER_RADIUS: f32 = 8.0;
/// Windows 11 WinUI 3 Quick Settings toggle tile corner radius in logical pixels.
pub const WIN11_TILE_CORNER_RADIUS: f32 = 4.0;
/// Windows 7 Aero View Available Networks outer glass frame corner radius.
pub const WIN7_AERO_CORNER_RADIUS: f32 = 6.0;

/// Windows edition era for the taskbar Network / Quick Settings tray flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NetworkEra {
    /// Windows 2000 / XP classic 3D beveled Local Area Connection Status popup.
    Classic2kXp,
    /// Windows 7 Aero translucent glass View Available Networks (VAN) flyout.
    Win7Aero,
    /// Windows 10 Fluent dark Acrylic network list with bottom toggle tiles.
    Win10Fluent,
    /// Windows 11 WinUI 3 8px SDF rounded Mica Quick Settings card.
    Win11Mica,
}

impl NetworkEra {
    /// All four supported Windows network tray flyout eras in chronological order.
    pub const ALL: [NetworkEra; 4] = [
        Self::Classic2kXp,
        Self::Win7Aero,
        Self::Win10Fluent,
        Self::Win11Mica,
    ];

    /// Authentic default flyout width and height in logical pixels for each era.
    pub const fn default_dimensions(self) -> (i32, i32) {
        match self {
            Self::Classic2kXp => (284, 218),
            Self::Win7Aero => (296, 304),
            Self::Win10Fluent => (360, 420),
            Self::Win11Mica => (360, 396),
        }
    }
}

/// Transport type of a network entry displayed in the tray flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NetworkKind {
    Ethernet,
    Wifi,
}

/// Single network adapter or wireless SSID entry displayed in the flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkEntry {
    pub name: String,
    pub status_line: String,
    pub kind: NetworkKind,
    pub connected: bool,
    pub secured: bool,
    /// Signal strength in `0..=4` bars (4 for wired Ethernet).
    pub signal_bars: u8,
}

impl NetworkEntry {
    /// Constructs a wireless network entry with `signal_bars` clamped to `0..=4`.
    pub fn wifi(
        name: impl Into<String>,
        status_line: impl Into<String>,
        connected: bool,
        secured: bool,
        signal_bars: u8,
    ) -> Self {
        Self {
            name: name.into(),
            status_line: status_line.into(),
            kind: NetworkKind::Wifi,
            connected,
            secured,
            signal_bars: signal_bars.min(4),
        }
    }

    /// Constructs a wired Ethernet network entry.
    pub fn ethernet(
        name: impl Into<String>,
        status_line: impl Into<String>,
        connected: bool,
    ) -> Self {
        Self {
            name: name.into(),
            status_line: status_line.into(),
            kind: NetworkKind::Ethernet,
            connected,
            secured: false,
            signal_bars: if connected { 4 } else { 0 },
        }
    }
}

/// Returns the default network list populated in a fresh [`NetworkFlyoutState`].
pub fn default_networks() -> Vec<NetworkEntry> {
    vec![
        NetworkEntry::wifi("vibeOS-5G", "Connected, secured", true, true, 4),
        NetworkEntry::ethernet("Ethernet", "vibeOS LAN / Internet access", true),
        NetworkEntry::wifi("vibeOS-Guest", "Secured", false, true, 3),
    ]
}

/// Identifier for a quick-action toggle tile in Win 10 Fluent and Win 11 Mica.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum QuickToggleId {
    Wifi,
    Bluetooth,
    AirplaneMode,
    BatterySaver,
    NightLight,
    FocusAssist,
    Accessibility,
    MobileHotspot,
}

impl QuickToggleId {
    /// Authentic Windows caption for this quick-toggle tile.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Wifi => "Wi-Fi",
            Self::Bluetooth => "Bluetooth",
            Self::AirplaneMode => "Airplane mode",
            Self::BatterySaver => "Battery saver",
            Self::NightLight => "Night light",
            Self::FocusAssist => "Focus assist",
            Self::Accessibility => "Accessibility",
            Self::MobileHotspot => "Mobile hotspot",
        }
    }
}

/// Outcome returned by [`handle_click`] when a user clicks inside the flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NetworkFlyoutAction {
    /// A quick-action tile was toggled; carries its new boolean state.
    Toggled(QuickToggleId, bool),
    /// A network entry in the list was selected or connected.
    SelectedNetwork(usize),
    /// The display brightness slider was adjusted (`0..=100`).
    SetBrightness(u8),
    /// The system audio volume slider was adjusted (`0..=100`).
    SetVolume(u8),
    /// Clicked "Open Network and Sharing Center" (Win 7) or "Properties" (Classic).
    OpenNetworkAndSharingCenter,
    /// Clicked "Network & Internet settings" (Win 10) or Settings gear (Win 11).
    OpenNetworkSettings,
    /// Clicked the battery status pill in the Win 11 Quick Settings footer.
    OpenPowerSettings,
    /// Clicked Close / title-bar X in Classic 2k/XP.
    CloseFlyout,
    /// Clicked inside the flyout background outside any interactive control.
    NoOp,
}

/// Interactive state for the Network / Quick Settings tray flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkFlyoutState {
    pub era: NetworkEra,
    pub wifi_enabled: bool,
    pub bluetooth_enabled: bool,
    pub airplane_mode: bool,
    pub night_light: bool,
    pub focus_assist: bool,
    pub battery_saver: bool,
    pub accessibility_enabled: bool,
    pub mobile_hotspot: bool,
    /// Display brightness percentage in `0..=100`.
    pub brightness: u8,
    /// Master audio volume percentage in `0..=100`.
    pub volume: u8,
    /// Battery charge percentage shown in the Win 11 footer (`0..=100`).
    pub battery_percent: u8,
    /// Ordered list of available networks.
    pub networks: Vec<NetworkEntry>,
    /// Index of the currently highlighted network row.
    pub selected_network: usize,
    /// Whether the flyout is currently open and visible.
    pub open: bool,
}

impl Default for NetworkFlyoutState {
    fn default() -> Self {
        Self::new(NetworkEra::Win11Mica)
    }
}

impl NetworkFlyoutState {
    /// Creates a new open flyout state initialized with authentic vibeOS defaults.
    pub fn new(era: NetworkEra) -> Self {
        Self {
            era,
            wifi_enabled: true,
            bluetooth_enabled: true,
            airplane_mode: false,
            night_light: false,
            focus_assist: false,
            battery_saver: false,
            accessibility_enabled: false,
            mobile_hotspot: false,
            brightness: 80,
            volume: 65,
            battery_percent: 86,
            networks: default_networks(),
            selected_network: 0,
            open: true,
        }
    }

    /// Sets brightness clamped to `0..=100`.
    pub fn set_brightness(&mut self, value: u8) {
        self.brightness = value.min(100);
    }

    /// Sets volume clamped to `0..=100`.
    pub fn set_volume(&mut self, value: u8) {
        self.volume = value.min(100);
    }

    /// Returns whether the given quick-toggle tile is currently active.
    pub const fn is_toggle_active(&self, id: QuickToggleId) -> bool {
        match id {
            QuickToggleId::Wifi => self.wifi_enabled,
            QuickToggleId::Bluetooth => self.bluetooth_enabled,
            QuickToggleId::AirplaneMode => self.airplane_mode,
            QuickToggleId::BatterySaver => self.battery_saver,
            QuickToggleId::NightLight => self.night_light,
            QuickToggleId::FocusAssist => self.focus_assist,
            QuickToggleId::Accessibility => self.accessibility_enabled,
            QuickToggleId::MobileHotspot => self.mobile_hotspot,
        }
    }

    /// Toggles `id`, enforcing authentic Windows radio rules for Airplane Mode.
    pub fn toggle(&mut self, id: QuickToggleId) -> bool {
        match id {
            QuickToggleId::Wifi => {
                self.wifi_enabled = !self.wifi_enabled;
                if self.wifi_enabled {
                    self.airplane_mode = false;
                } else {
                    self.mobile_hotspot = false;
                    for net in &mut self.networks {
                        if net.kind == NetworkKind::Wifi && net.connected {
                            net.connected = false;
                            net.status_line = if net.secured {
                                "Secured".to_string()
                            } else {
                                "Open".to_string()
                            };
                        }
                    }
                }
                self.wifi_enabled
            }
            QuickToggleId::Bluetooth => {
                self.bluetooth_enabled = !self.bluetooth_enabled;
                if self.bluetooth_enabled {
                    self.airplane_mode = false;
                }
                self.bluetooth_enabled
            }
            QuickToggleId::AirplaneMode => {
                self.airplane_mode = !self.airplane_mode;
                if self.airplane_mode {
                    self.wifi_enabled = false;
                    self.bluetooth_enabled = false;
                    self.mobile_hotspot = false;
                    for net in &mut self.networks {
                        if net.kind == NetworkKind::Wifi && net.connected {
                            net.connected = false;
                            net.status_line = if net.secured {
                                "Secured".to_string()
                            } else {
                                "Open".to_string()
                            };
                        }
                    }
                }
                self.airplane_mode
            }
            QuickToggleId::BatterySaver => {
                self.battery_saver = !self.battery_saver;
                self.battery_saver
            }
            QuickToggleId::NightLight => {
                self.night_light = !self.night_light;
                self.night_light
            }
            QuickToggleId::FocusAssist => {
                self.focus_assist = !self.focus_assist;
                self.focus_assist
            }
            QuickToggleId::Accessibility => {
                self.accessibility_enabled = !self.accessibility_enabled;
                self.accessibility_enabled
            }
            QuickToggleId::MobileHotspot => {
                if !self.airplane_mode {
                    self.mobile_hotspot = !self.mobile_hotspot;
                } else {
                    self.mobile_hotspot = false;
                }
                self.mobile_hotspot
            }
        }
    }

    /// Selects and connects network `index`, disconnecting competing entries of the same kind.
    pub fn select_network(&mut self, index: usize) -> bool {
        if index >= self.networks.len() {
            return false;
        }
        let kind = self.networks[index].kind;
        if kind == NetworkKind::Wifi {
            self.airplane_mode = false;
            self.wifi_enabled = true;
        }
        self.selected_network = index;
        for (i, net) in self.networks.iter_mut().enumerate() {
            if net.kind == kind {
                if i == index {
                    net.connected = true;
                    if kind == NetworkKind::Ethernet {
                        net.signal_bars = 4;
                    }
                    net.status_line = match kind {
                        NetworkKind::Wifi => {
                            if net.secured {
                                "Connected, secured".to_string()
                            } else {
                                "Connected".to_string()
                            }
                        }
                        NetworkKind::Ethernet => "vibeOS LAN / Internet access".to_string(),
                    };
                } else if net.connected {
                    net.connected = false;
                    if kind == NetworkKind::Ethernet {
                        net.signal_bars = 0;
                    }
                    net.status_line = if net.secured {
                        "Secured".to_string()
                    } else {
                        "Disconnected".to_string()
                    };
                }
            }
        }
        true
    }

    /// Disconnects network `index` if it is currently connected, updating its status text.
    pub fn disconnect_network(&mut self, index: usize) -> bool {
        let Some(net) = self.networks.get_mut(index) else {
            return false;
        };
        if !net.connected {
            return false;
        }
        net.connected = false;
        match net.kind {
            NetworkKind::Wifi => {
                net.status_line = if net.secured {
                    "Secured".to_string()
                } else {
                    "Open".to_string()
                };
            }
            NetworkKind::Ethernet => {
                net.signal_bars = 0;
                net.status_line = "Disconnected".to_string();
            }
        }
        true
    }

    /// Returns the currently connected Wi-Fi entry, if Wi-Fi is enabled and not in Airplane mode.
    pub fn active_wifi(&self) -> Option<&NetworkEntry> {
        if !self.wifi_enabled || self.airplane_mode {
            return None;
        }
        self.networks
            .iter()
            .find(|net| net.kind == NetworkKind::Wifi && net.connected)
    }

    /// Returns the currently connected wired Ethernet entry, if any.
    pub fn active_ethernet(&self) -> Option<&NetworkEntry> {
        self.networks
            .iter()
            .find(|net| net.kind == NetworkKind::Ethernet && net.connected)
    }

    /// Returns the primary active network connection, preferring wired Ethernet over Wi-Fi.
    pub fn primary_connection(&self) -> Option<&NetworkEntry> {
        self.active_ethernet().or_else(|| self.active_wifi())
    }

    /// Dispatches a pointer click at logical coordinates `(x, y)` against `flyout_rect`.
    pub fn handle_click(
        &mut self,
        x: i32,
        y: i32,
        flyout_rect: SdfRect,
    ) -> Option<NetworkFlyoutAction> {
        handle_click(self, x, y, flyout_rect)
    }
}

/// Computed rectangle for a quick-action toggle tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TileLayout {
    pub id: QuickToggleId,
    pub rect: SdfRect,
    pub button_rect: SdfRect,
}

/// Computed rectangle for a clickable network list row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetworkRowLayout {
    pub index: usize,
    pub rect: SdfRect,
}

/// Computed geometry for a horizontal WinUI 3 slider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SliderLayout {
    pub icon_rect: SdfRect,
    pub track_rect: SdfRect,
    pub hit_rect: SdfRect,
}

/// Complete hit-test and render layout for a network tray flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkFlyoutLayout {
    pub era: NetworkEra,
    pub card_rect: SdfRect,
    pub corner_radius_px: i32,
    pub network_rows: Vec<NetworkRowLayout>,
    pub tiles: Vec<TileLayout>,
    pub brightness_slider: Option<SliderLayout>,
    pub volume_slider: Option<SliderLayout>,
    pub link_rect: Option<SdfRect>,
    pub close_rect: Option<SdfRect>,
    pub title_close_rect: Option<SdfRect>,
    pub battery_rect: Option<SdfRect>,
    pub settings_gear_rect: Option<SdfRect>,
}

/// Computes the exact pixel layout for `era` inside `flyout_rect` given `network_count` entries.
pub fn compute_network_flyout_layout(
    era: NetworkEra,
    flyout_rect: SdfRect,
    network_count: usize,
) -> NetworkFlyoutLayout {
    match era {
        NetworkEra::Classic2kXp => layout_classic(flyout_rect, network_count),
        NetworkEra::Win7Aero => layout_win7_aero(flyout_rect, network_count),
        NetworkEra::Win10Fluent => layout_win10_fluent(flyout_rect, network_count),
        NetworkEra::Win11Mica => layout_win11_mica(flyout_rect),
    }
}

fn layout_classic(card_rect: SdfRect, network_count: usize) -> NetworkFlyoutLayout {
    let title_close_rect = SdfRect::new(card_rect.right() - 21, card_rect.y + 6, 15, 13);
    let list_x = card_rect.x + 12;
    let list_y = card_rect.y + 114;
    let list_w = (card_rect.w - 24).max(0);
    let row_h = 22;
    let max_rows = network_count.min(3);
    let mut network_rows = Vec::with_capacity(max_rows);
    for i in 0..max_rows {
        network_rows.push(NetworkRowLayout {
            index: i,
            rect: SdfRect::new(list_x + 2, list_y + 2 + (i as i32) * row_h, (list_w - 4).max(0), row_h),
        });
    }

    let btn_y = card_rect.bottom() - 32;
    let btn_w = 82;
    let btn_h = 22;
    let link_rect = SdfRect::new(card_rect.x + 12, btn_y, btn_w, btn_h);
    let close_rect = SdfRect::new(card_rect.right() - 12 - btn_w, btn_y, btn_w, btn_h);

    NetworkFlyoutLayout {
        era: NetworkEra::Classic2kXp,
        card_rect,
        corner_radius_px: 0,
        network_rows,
        tiles: Vec::new(),
        brightness_slider: None,
        volume_slider: None,
        link_rect: Some(link_rect),
        close_rect: Some(close_rect),
        title_close_rect: Some(title_close_rect),
        battery_rect: None,
        settings_gear_rect: None,
    }
}

fn layout_win7_aero(card_rect: SdfRect, network_count: usize) -> NetworkFlyoutLayout {
    let inner_x = card_rect.x + 8;
    let inner_w = (card_rect.w - 16).max(0);
    let list_top = card_rect.y + 112;
    let row_h = 44;
    let max_rows = network_count.min(3);
    let mut network_rows = Vec::with_capacity(max_rows);
    for i in 0..max_rows {
        network_rows.push(NetworkRowLayout {
            index: i,
            rect: SdfRect::new(
                inner_x + 6,
                list_top + (i as i32) * (row_h + 2),
                (inner_w - 12).max(0),
                row_h,
            ),
        });
    }

    let link_rect = SdfRect::new(inner_x + 8, card_rect.bottom() - 36, (inner_w - 16).max(0), 24);

    NetworkFlyoutLayout {
        era: NetworkEra::Win7Aero,
        card_rect,
        corner_radius_px: WIN7_AERO_CORNER_RADIUS as i32,
        network_rows,
        tiles: Vec::new(),
        brightness_slider: None,
        volume_slider: None,
        link_rect: Some(link_rect),
        close_rect: None,
        title_close_rect: None,
        battery_rect: None,
        settings_gear_rect: None,
    }
}

fn layout_win10_fluent(card_rect: SdfRect, network_count: usize) -> NetworkFlyoutLayout {
    let pad = 12;
    let row_h = 58;
    let row_gap = 4;
    let list_top = card_rect.y + 12;
    let row_w = (card_rect.w - pad * 2).max(0);
    let max_rows = network_count.min(4);
    let mut network_rows = Vec::with_capacity(max_rows);
    for i in 0..max_rows {
        network_rows.push(NetworkRowLayout {
            index: i,
            rect: SdfRect::new(
                card_rect.x + pad,
                list_top + (i as i32) * (row_h + row_gap),
                row_w,
                row_h,
            ),
        });
    }

    let tile_h = 64;
    let tile_y = card_rect.bottom() - pad - tile_h;
    let tile_gap = 6;
    let tile_w = ((card_rect.w - pad * 2 - tile_gap * 2) / 3).max(20);
    let tile_ids = [
        QuickToggleId::Wifi,
        QuickToggleId::AirplaneMode,
        QuickToggleId::MobileHotspot,
    ];
    let mut tiles = Vec::with_capacity(3);
    for (i, &id) in tile_ids.iter().enumerate() {
        let tx = card_rect.x + pad + (i as i32) * (tile_w + tile_gap);
        let rect = SdfRect::new(tx, tile_y, tile_w, tile_h);
        tiles.push(TileLayout {
            id,
            rect,
            button_rect: rect,
        });
    }

    let link_rect = SdfRect::new(card_rect.x + pad, tile_y - 34, row_w, 24);

    NetworkFlyoutLayout {
        era: NetworkEra::Win10Fluent,
        card_rect,
        corner_radius_px: 0,
        network_rows,
        tiles,
        brightness_slider: None,
        volume_slider: None,
        link_rect: Some(link_rect),
        close_rect: None,
        title_close_rect: None,
        battery_rect: None,
        settings_gear_rect: None,
    }
}

fn layout_win11_mica(card_rect: SdfRect) -> NetworkFlyoutLayout {
    let pad = 20;
    let col_gap = 12;
    let row_gap = 14;
    let cols = 3;
    let tile_w = ((card_rect.w - pad * 2 - col_gap * (cols - 1)) / cols).max(32);
    let btn_h = 48;
    let label_h = 18;
    let cell_h = btn_h + label_h;

    let tile_ids = [
        QuickToggleId::Wifi,
        QuickToggleId::Bluetooth,
        QuickToggleId::AirplaneMode,
        QuickToggleId::BatterySaver,
        QuickToggleId::NightLight,
        QuickToggleId::Accessibility,
    ];

    let mut tiles = Vec::with_capacity(6);
    for (idx, &id) in tile_ids.iter().enumerate() {
        let col = (idx % 3) as i32;
        let row = (idx / 3) as i32;
        let tx = card_rect.x + pad + col * (tile_w + col_gap);
        let ty = card_rect.y + pad + row * (cell_h + row_gap);
        tiles.push(TileLayout {
            id,
            rect: SdfRect::new(tx, ty, tile_w, cell_h),
            button_rect: SdfRect::new(tx, ty, tile_w, btn_h),
        });
    }

    let sliders_top = card_rect.y + pad + 2 * cell_h + row_gap + 22;
    let track_x = card_rect.x + pad + 32;
    let track_w = (card_rect.w - pad * 2 - 32 - 38).max(40);

    let brightness_slider = SliderLayout {
        icon_rect: SdfRect::new(card_rect.x + pad, sliders_top, 20, 20),
        track_rect: SdfRect::new(track_x, sliders_top + 8, track_w, 4),
        hit_rect: SdfRect::new(track_x - 8, sliders_top - 4, track_w + 16, 28),
    };

    let vol_y = sliders_top + 48;
    let volume_slider = SliderLayout {
        icon_rect: SdfRect::new(card_rect.x + pad, vol_y, 20, 20),
        track_rect: SdfRect::new(track_x, vol_y + 8, track_w, 4),
        hit_rect: SdfRect::new(track_x - 8, vol_y - 4, track_w + 16, 28),
    };

    let footer_h = 48;
    let footer_y = card_rect.bottom() - footer_h;
    let battery_rect = SdfRect::new(card_rect.x + 14, footer_y + 10, 74, 28);
    let settings_gear_rect = SdfRect::new(card_rect.right() - 44, footer_y + 10, 32, 28);

    NetworkFlyoutLayout {
        era: NetworkEra::Win11Mica,
        card_rect,
        corner_radius_px: WIN11_CARD_CORNER_RADIUS as i32,
        network_rows: Vec::new(),
        tiles,
        brightness_slider: Some(brightness_slider),
        volume_slider: Some(volume_slider),
        link_rect: None,
        close_rect: None,
        title_close_rect: None,
        battery_rect: Some(battery_rect),
        settings_gear_rect: Some(settings_gear_rect),
    }
}

#[inline]
fn rect_contains(rect: SdfRect, x: i32, y: i32) -> bool {
    x >= rect.x && y >= rect.y && x < rect.right() && y < rect.bottom()
}

#[inline]
fn slider_percent_for_x(track: SdfRect, x: i32) -> u8 {
    if track.w <= 1 {
        return 0;
    }
    let rel = (x - track.x).clamp(0, track.w) as f32;
    let pct = ((rel / (track.w as f32)) * 100.0 + 0.5) as i32;
    pct.clamp(0, 100) as u8
}

/// Handles a left mouse click at logical pixel `(x, y)` against the flyout at `flyout_rect`.
///
/// Returns `None` when `state.open` is `false` or `(x, y)` lies outside `flyout_rect`.
pub fn handle_click(
    state: &mut NetworkFlyoutState,
    x: i32,
    y: i32,
    flyout_rect: SdfRect,
) -> Option<NetworkFlyoutAction> {
    if !state.open || !rect_contains(flyout_rect, x, y) {
        return None;
    }

    let _smoothing_guard = install_font_smoothing_mode(era_font_smoothing_mode(state.era));
    let layout = compute_network_flyout_layout(state.era, flyout_rect, state.networks.len());

    if let Some(title_x) = layout.title_close_rect {
        if rect_contains(title_x, x, y) {
            state.open = false;
            return Some(NetworkFlyoutAction::CloseFlyout);
        }
    }

    if let Some(close_r) = layout.close_rect {
        if rect_contains(close_r, x, y) {
            state.open = false;
            return Some(NetworkFlyoutAction::CloseFlyout);
        }
    }

    for tile in &layout.tiles {
        if rect_contains(tile.rect, x, y) {
            let new_val = state.toggle(tile.id);
            return Some(NetworkFlyoutAction::Toggled(tile.id, new_val));
        }
    }

    if let Some(slider) = layout.brightness_slider {
        if rect_contains(slider.hit_rect, x, y) {
            let val = slider_percent_for_x(slider.track_rect, x);
            state.set_brightness(val);
            return Some(NetworkFlyoutAction::SetBrightness(state.brightness));
        }
    }

    if let Some(slider) = layout.volume_slider {
        if rect_contains(slider.hit_rect, x, y) {
            let val = slider_percent_for_x(slider.track_rect, x);
            state.set_volume(val);
            return Some(NetworkFlyoutAction::SetVolume(state.volume));
        }
    }

    for row in &layout.network_rows {
        if rect_contains(row.rect, x, y) {
            state.select_network(row.index);
            return Some(NetworkFlyoutAction::SelectedNetwork(row.index));
        }
    }

    if let Some(link) = layout.link_rect {
        if rect_contains(link, x, y) {
            return Some(match state.era {
                NetworkEra::Classic2kXp | NetworkEra::Win7Aero => {
                    NetworkFlyoutAction::OpenNetworkAndSharingCenter
                }
                NetworkEra::Win10Fluent | NetworkEra::Win11Mica => {
                    NetworkFlyoutAction::OpenNetworkSettings
                }
            });
        }
    }

    if let Some(bat) = layout.battery_rect {
        if rect_contains(bat, x, y) {
            return Some(NetworkFlyoutAction::OpenPowerSettings);
        }
    }

    if let Some(gear) = layout.settings_gear_rect {
        if rect_contains(gear, x, y) {
            return Some(NetworkFlyoutAction::OpenNetworkSettings);
        }
    }

    Some(NetworkFlyoutAction::NoOp)
}

/// Renders the active edition's Network / Quick Settings tray flyout into a
/// straight-alpha RGBA32 framebuffer (`width * height * 4` bytes).
pub fn render_network_flyout_rgba32(
    buf: &mut [u8],
    width: u32,
    height: u32,
    flyout_rect: SdfRect,
    state: &NetworkFlyoutState,
) {
    if !state.open || width == 0 || height == 0 || flyout_rect.is_empty() {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if buf.len() < expected {
        return;
    }

    let _smoothing_guard = install_font_smoothing_mode(era_font_smoothing_mode(state.era));
    let layout = compute_network_flyout_layout(state.era, flyout_rect, state.networks.len());
    match state.era {
        NetworkEra::Classic2kXp => render_classic_2k_xp(buf, width, height, &layout, state),
        NetworkEra::Win7Aero => render_win7_aero(buf, width, height, &layout, state),
        NetworkEra::Win10Fluent => render_win10_fluent(buf, width, height, &layout, state),
        NetworkEra::Win11Mica => render_win11_mica(buf, width, height, &layout, state),
    }
}

// ============================================================================
// Era 1: Windows 2000 / XP Classic Local Area Connection Status
// ============================================================================

fn render_classic_2k_xp(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &NetworkFlyoutLayout,
    state: &NetworkFlyoutState,
) {
    let r = layout.card_rect;
    let stride = width as usize;

    // Classic dialog face + 3D raised outer bevel.
    fill_rect_rgba32(buf, width, height, r, SdfRgba::rgb(212, 208, 200));
    draw_bevel_3d(buf, width, height, r, true);

    // Classic horizontal blue gradient title bar (#0A246A -> #A6CAF0).
    let title_rect = SdfRect::new(r.x + 3, r.y + 3, (r.w - 6).max(0), 20);
    fill_horizontal_gradient(
        buf,
        width,
        height,
        title_rect,
        SdfRgba::rgb(10, 36, 106),
        SdfRgba::rgb(166, 202, 240),
    );
    draw_text_rgba32(
        buf,
        stride,
        title_rect.x + 6,
        title_rect.y + 6,
        "Local Area Connection Status",
        [255, 255, 255, 255],
        TextStyle::bold(11.0),
        title_rect.right() - 22,
    );

    // Classic [X] close button in title bar with crisp pixel-exact Marlett X glyph.
    if let Some(close_btn) = layout.title_close_rect {
        fill_rect_rgba32(buf, width, height, close_btn, SdfRgba::rgb(212, 208, 200));
        draw_bevel_3d(buf, width, height, close_btn, true);
        let cx = close_btn.x + 4;
        let cy = close_btn.y + 3;
        draw_classic_close_glyph(buf, width, height, cx, cy, SdfRgba::rgb(0, 0, 0));
    }

    // Inset etched "Connection" group box.
    let group_rect = SdfRect::new(r.x + 10, r.y + 32, (r.w - 20).max(0), 74);
    draw_group_box(buf, width, height, group_rect, "Connection");

    let primary = state.primary_connection();
    let (status_text, net_label, speed_text) = match primary {
        Some(net) if net.kind == NetworkKind::Ethernet => (
            "Status: Connected",
            format!("Network: {}", net.name),
            "Speed: 1.0 Gbps",
        ),
        Some(net) => (
            "Status: Connected",
            format!("Network: {}", net.name),
            "Speed: 54.0 Mbps",
        ),
        None if state.airplane_mode => (
            "Status: Airplane mode",
            "Network: Wireless radios off".to_string(),
            "Speed: 0.0 Mbps",
        ),
        None => (
            "Status: Disconnected",
            "Network: No active adapter".to_string(),
            "Speed: 0.0 Mbps",
        ),
    };

    // Classic mini dual-monitor LAN icon on the right side of the Connection group box.
    draw_ethernet_icon(
        buf,
        width,
        height,
        group_rect.right() - 28,
        group_rect.y + 20,
        if primary.is_some() {
            SdfRgba::rgb(10, 36, 106)
        } else {
            SdfRgba::rgb(128, 128, 128)
        },
        primary.is_some(),
    );

    let text_x = group_rect.x + 12;
    let max_x = group_rect.right() - 34;
    draw_text_rgba32(
        buf,
        stride,
        text_x,
        group_rect.y + 16,
        status_text,
        [0, 0, 0, 255],
        TextStyle::regular(11.0),
        max_x,
    );
    draw_text_rgba32(
        buf,
        stride,
        text_x,
        group_rect.y + 34,
        &net_label,
        [0, 0, 0, 255],
        TextStyle::regular(11.0),
        max_x,
    );
    draw_text_rgba32(
        buf,
        stride,
        text_x,
        group_rect.y + 52,
        speed_text,
        [0, 0, 0, 255],
        TextStyle::regular(11.0),
        max_x,
    );

    // Classic sunken network adapter list box.
    let list_rect = SdfRect::new(r.x + 12, r.y + 114, (r.w - 24).max(0), 66);
    fill_rect_rgba32(buf, width, height, list_rect, SdfRgba::rgb(255, 255, 255));
    draw_bevel_3d(buf, width, height, list_rect, false);

    for row in &layout.network_rows {
        if let Some(net) = state.networks.get(row.index) {
            let selected = row.index == state.selected_network;
            if selected {
                fill_rect_rgba32(buf, width, height, row.rect, SdfRgba::rgb(10, 36, 106));
                draw_dotted_focus_rect(buf, width, height, row.rect, SdfRgba::rgb(255, 255, 192));
            }
            let fg = if selected {
                [255, 255, 255, 255]
            } else {
                [0, 0, 0, 255]
            };
            let icon_fg = if selected {
                SdfRgba::rgb(255, 255, 255)
            } else if net.connected {
                SdfRgba::rgb(10, 36, 106)
            } else {
                SdfRgba::rgb(128, 128, 128)
            };
            match net.kind {
                NetworkKind::Ethernet => {
                    draw_ethernet_icon(
                        buf,
                        width,
                        height,
                        row.rect.x + 4,
                        row.rect.y + 3,
                        icon_fg,
                        net.connected,
                    );
                }
                NetworkKind::Wifi => {
                    let bars = if state.wifi_enabled && !state.airplane_mode {
                        net.signal_bars
                    } else {
                        0
                    };
                    draw_wifi_signal_bars(
                        buf,
                        width,
                        height,
                        row.rect.x + 4,
                        row.rect.y + 4,
                        bars,
                        if selected {
                            SdfRgba::rgb(144, 238, 144)
                        } else {
                            SdfRgba::rgb(34, 139, 34)
                        },
                        SdfRgba::rgb(168, 168, 168),
                    );
                }
            }
            let line = format!("{} ({})", net.name, net.status_line);
            draw_text_rgba32(
                buf,
                stride,
                row.rect.x + 26,
                row.rect.y + 6,
                &line,
                fg,
                TextStyle::regular(11.0),
                row.rect.right() - 4,
            );
        }
    }

    // Bottom classic 3D buttons: Properties and Close.
    if let Some(props_btn) = layout.link_rect {
        draw_classic_button(buf, width, height, props_btn, "Properties");
    }
    if let Some(close_btn) = layout.close_rect {
        draw_classic_button(buf, width, height, close_btn, "Close");
    }
}

// ============================================================================
// Era 2: Windows 7 Aero View Available Networks (VAN) Flyout
// ============================================================================

fn render_win7_aero(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &NetworkFlyoutLayout,
    state: &NetworkFlyoutState,
) {
    let r = layout.card_rect;
    let stride = width as usize;
    let outer_radii = CornerRadii::uniform(WIN7_AERO_CORNER_RADIUS);

    // DWM Aero elevation shadow + luminous vertical glass gradient outer border.
    draw_elevation_shadow_rgba32(buf, width, height, r, outer_radii, ElevationPreset::Win7AeroWindow);
    fill_rounded_rect_gradient_v(
        buf,
        width,
        height,
        r,
        outer_radii,
        SdfRgba::new(204, 228, 248, 236),
        SdfRgba::new(164, 200, 232, 232),
    );
    // Subtle Aero diagonal glass sheen highlight across top border region.
    draw_aero_glass_sheen(buf, width, height, r, outer_radii);
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        outer_radii,
        1.0,
        SdfRgba::new(45, 76, 112, 228),
    );
    let inner_rim = SdfRect::new(r.x + 1, r.y + 1, (r.w - 2).max(0), (r.h - 2).max(0));
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        inner_rim,
        CornerRadii::uniform((WIN7_AERO_CORNER_RADIUS - 1.0).max(0.0)),
        1.0,
        SdfRgba::new(255, 255, 255, 195),
    );

    // Inner white VAN client card with crisp 1px Aero inner frame.
    let client = SdfRect::new(r.x + 8, r.y + 8, (r.w - 16).max(0), (r.h - 16).max(0));
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        client,
        CornerRadii::uniform(3.0),
        SdfRgba::rgb(255, 255, 255),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        client,
        CornerRadii::uniform(3.0),
        1.0,
        SdfRgba::rgb(148, 174, 202),
    );

    // Header: "Currently connected to:" + dynamic active Ethernet or Wi-Fi summary.
    draw_text_rgba32(
        buf,
        stride,
        client.x + 10,
        client.y + 10,
        "Currently connected to:",
        [30, 57, 91, 255],
        TextStyle::bold(11.0),
        client.right() - 10,
    );

    let primary = state.primary_connection();
    match primary {
        Some(net) if net.kind == NetworkKind::Ethernet => {
            draw_ethernet_icon(
                buf,
                width,
                height,
                client.x + 14,
                client.y + 33,
                SdfRgba::rgb(34, 102, 178),
                true,
            );
            draw_text_rgba32(
                buf,
                stride,
                client.x + 40,
                client.y + 29,
                &net.name,
                [0, 0, 0, 255],
                TextStyle::bold(12.0),
                client.right() - 10,
            );
            draw_text_rgba32(
                buf,
                stride,
                client.x + 40,
                client.y + 45,
                "Internet access",
                [72, 86, 104, 255],
                TextStyle::regular(11.0),
                client.right() - 10,
            );
        }
        Some(net) => {
            draw_wifi_signal_bars(
                buf,
                width,
                height,
                client.x + 12,
                client.y + 34,
                net.signal_bars,
                SdfRgba::rgb(46, 168, 56),
                SdfRgba::rgb(196, 204, 214),
            );
            draw_text_rgba32(
                buf,
                stride,
                client.x + 40,
                client.y + 29,
                &net.name,
                [0, 0, 0, 255],
                TextStyle::bold(12.0),
                client.right() - 10,
            );
            draw_text_rgba32(
                buf,
                stride,
                client.x + 40,
                client.y + 45,
                "Internet access",
                [72, 86, 104, 255],
                TextStyle::regular(11.0),
                client.right() - 10,
            );
        }
        None => {
            draw_ethernet_icon(
                buf,
                width,
                height,
                client.x + 14,
                client.y + 33,
                SdfRgba::rgb(132, 142, 154),
                false,
            );
            let title = if state.airplane_mode {
                "Airplane mode"
            } else {
                "Not connected"
            };
            let sub = if state.airplane_mode {
                "Wireless radios are turned off"
            } else {
                "No connections are available"
            };
            draw_text_rgba32(
                buf,
                stride,
                client.x + 40,
                client.y + 29,
                title,
                [48, 54, 62, 255],
                TextStyle::bold(12.0),
                client.right() - 10,
            );
            draw_text_rgba32(
                buf,
                stride,
                client.x + 40,
                client.y + 45,
                sub,
                [108, 118, 130, 255],
                TextStyle::regular(10.0),
                client.right() - 10,
            );
        }
    }

    // Divider and Wireless Network Connection section header with Aero refresh button.
    let sep_y = client.y + 70;
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(client.x + 8, sep_y, (client.w - 16).max(0), 1),
        SdfRgba::rgb(214, 224, 236),
    );
    fill_vertical_gradient(
        buf,
        width,
        height,
        SdfRect::new(client.x + 1, sep_y + 2, (client.w - 2).max(0), 22),
        SdfRgba::rgb(245, 249, 254),
        SdfRgba::rgb(235, 243, 252),
    );
    draw_text_rgba32(
        buf,
        stride,
        client.x + 10,
        sep_y + 8,
        "Wireless Network Connection",
        [30, 57, 91, 255],
        TextStyle::bold(11.0),
        client.right() - 32,
    );
    draw_refresh_icon(
        buf,
        width,
        height,
        client.right() - 22,
        sep_y + 7,
        SdfRgba::rgb(46, 102, 168),
    );

    // Selectable network rows with glossy Aero selection highlight and per-kind icons.
    for row in &layout.network_rows {
        if let Some(net) = state.networks.get(row.index) {
            let selected = row.index == state.selected_network;
            if selected {
                let row_radii = CornerRadii::uniform(3.0);
                fill_rounded_rect_gradient_v(
                    buf,
                    width,
                    height,
                    row.rect,
                    row_radii,
                    SdfRgba::rgb(240, 248, 255),
                    SdfRgba::rgb(206, 230, 254),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    width,
                    height,
                    row.rect,
                    row_radii,
                    1.0,
                    SdfRgba::rgb(125, 162, 206),
                );
                let inner_sel = SdfRect::new(
                    row.rect.x + 1,
                    row.rect.y + 1,
                    (row.rect.w - 2).max(0),
                    (row.rect.h - 2).max(0),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    width,
                    height,
                    inner_sel,
                    CornerRadii::uniform(2.0),
                    1.0,
                    SdfRgba::new(255, 255, 255, 180),
                );
            }

            let right_reserve = if selected { 108 } else { 46 };
            let text_max = (row.rect.right() - right_reserve).max(row.rect.x + 24);
            let name_color = if net.kind == NetworkKind::Wifi
                && (!state.wifi_enabled || state.airplane_mode)
            {
                [112, 120, 130, 255]
            } else {
                [0, 0, 0, 255]
            };
            draw_text_rgba32(
                buf,
                stride,
                row.rect.x + 10,
                row.rect.y + 7,
                &net.name,
                name_color,
                TextStyle::bold(11.0),
                text_max,
            );

            let effective_status: String = if net.kind == NetworkKind::Wifi && state.airplane_mode {
                "Airplane mode".to_string()
            } else if net.kind == NetworkKind::Wifi && !state.wifi_enabled {
                "Wi-Fi disabled".to_string()
            } else {
                net.status_line.clone()
            };
            draw_text_rgba32(
                buf,
                stride,
                row.rect.x + 10,
                row.rect.y + 23,
                &effective_status,
                [76, 88, 102, 255],
                TextStyle::regular(10.0),
                text_max,
            );

            // Compact Aero glossy Connect / Disconnect button pill on selected row.
            if selected {
                let btn_label = if net.connected { "Disconnect" } else { "Connect" };
                let btn_w = if net.connected { 60 } else { 52 };
                let btn_rect = SdfRect::new(row.rect.right() - 36 - btn_w, row.rect.y + 12, btn_w, 20);
                draw_aero_pill_button(buf, width, height, btn_rect, btn_label);
            }

            let icon_x = row.rect.right() - 30;
            let icon_y = row.rect.y + 14;
            match net.kind {
                NetworkKind::Ethernet => {
                    draw_ethernet_icon(
                        buf,
                        width,
                        height,
                        icon_x + 2,
                        icon_y,
                        if net.connected {
                            SdfRgba::rgb(34, 102, 178)
                        } else {
                            SdfRgba::rgb(142, 150, 160)
                        },
                        net.connected,
                    );
                }
                NetworkKind::Wifi => {
                    let active_bars = if state.wifi_enabled && !state.airplane_mode {
                        net.signal_bars
                    } else {
                        0
                    };
                    draw_wifi_signal_bars(
                        buf,
                        width,
                        height,
                        icon_x,
                        icon_y,
                        active_bars,
                        SdfRgba::rgb(46, 168, 56),
                        SdfRgba::rgb(196, 204, 214),
                    );
                    if net.secured {
                        draw_padlock_badge(
                            buf,
                            width,
                            height,
                            icon_x - 8,
                            icon_y + 5,
                            SdfRgba::rgb(96, 108, 122),
                        );
                    }
                }
            }
        }
    }

    // Bottom Aero footer strip with subtle gradient + etched divider + underlined link.
    let footer_h = 34;
    let footer_rect = SdfRect::new(
        client.x + 1,
        client.bottom() - footer_h,
        (client.w - 2).max(0),
        footer_h - 1,
    );
    fill_vertical_gradient(
        buf,
        width,
        height,
        footer_rect,
        SdfRgba::rgb(242, 246, 252),
        SdfRgba::rgb(228, 237, 248),
    );
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(footer_rect.x, footer_rect.y, footer_rect.w, 1),
        SdfRgba::rgb(204, 216, 232),
    );
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(footer_rect.x, footer_rect.y + 1, footer_rect.w, 1),
        SdfRgba::rgb(255, 255, 255),
    );
    if let Some(link) = layout.link_rect {
        let link_text = "Open Network and Sharing Center";
        let link_style = TextStyle::regular(11.0);
        let lx = link.x + 4;
        let ly = link.y + 6;
        draw_text_rgba32(
            buf,
            stride,
            lx,
            ly,
            link_text,
            [0, 102, 204, 255],
            link_style,
            link.right(),
        );
        let underline_w = measure_text_px(link_text, link_style).min(link.w - 4).max(0);
        fill_rect_rgba32(
            buf,
            width,
            height,
            SdfRect::new(lx, ly + 12, underline_w, 1),
            SdfRgba::new(0, 102, 204, 150),
        );
    }
}

// ============================================================================
// Era 3: Windows 10 Fluent Acrylic Network Flyout
// ============================================================================

fn render_win10_fluent(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &NetworkFlyoutLayout,
    state: &NetworkFlyoutState,
) {
    let r = layout.card_rect;
    let stride = width as usize;

    // Sharp 0px dark Acrylic backdrop + Fluent drop shadow + 1px Reveal hairline border.
    draw_elevation_shadow_rgba32(
        buf,
        width,
        height,
        r,
        CornerRadii::ZERO,
        ElevationPreset::Win10FluentMenu,
    );
    fill_vertical_gradient(
        buf,
        width,
        height,
        r,
        SdfRgba::new(34, 34, 38, 242),
        SdfRgba::new(26, 26, 29, 244),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        CornerRadii::ZERO,
        1.0,
        SdfRgba::new(255, 255, 255, 36),
    );

    // Fluent Acrylic network list rows.
    for row in &layout.network_rows {
        if let Some(net) = state.networks.get(row.index) {
            let selected = row.index == state.selected_network;
            let wifi_blocked = net.kind == NetworkKind::Wifi
                && (!state.wifi_enabled || state.airplane_mode);
            let fill = if selected {
                SdfRgba::new(255, 255, 255, 28)
            } else if net.connected && !wifi_blocked {
                SdfRgba::new(255, 255, 255, 16)
            } else {
                SdfRgba::new(255, 255, 255, 7)
            };
            fill_rounded_rect_sdf_rgba32(buf, width, height, row.rect, CornerRadii::ZERO, fill);
            if selected {
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    width,
                    height,
                    row.rect,
                    CornerRadii::ZERO,
                    1.0,
                    SdfRgba::new(0, 120, 215, 210),
                );
            }
            // Authentic Fluent 3px left accent strip on connected network rows.
            if net.connected && !wifi_blocked {
                fill_rect_rgba32(
                    buf,
                    width,
                    height,
                    SdfRect::new(row.rect.x, row.rect.y + 8, 3, (row.rect.h - 16).max(0)),
                    SdfRgba::rgb(0, 120, 215),
                );
            }

            let icon_x = row.rect.x + 14;
            let icon_y = row.rect.y + 18;
            match net.kind {
                NetworkKind::Ethernet => {
                    draw_ethernet_icon(
                        buf,
                        width,
                        height,
                        icon_x + 2,
                        icon_y + 2,
                        if net.connected {
                            SdfRgba::rgb(96, 205, 255)
                        } else {
                            SdfRgba::rgb(156, 156, 162)
                        },
                        net.connected,
                    );
                }
                NetworkKind::Wifi => {
                    let bars = if wifi_blocked { 0 } else { net.signal_bars };
                    let active_col = if net.connected && !wifi_blocked {
                        SdfRgba::rgb(96, 205, 255)
                    } else if wifi_blocked {
                        SdfRgba::rgb(112, 112, 118)
                    } else {
                        SdfRgba::rgb(236, 236, 240)
                    };
                    draw_wifi_arcs(
                        buf,
                        width,
                        height,
                        icon_x + 10,
                        icon_y + 15,
                        bars,
                        active_col,
                        SdfRgba::rgb(86, 86, 92),
                        net.secured,
                    );
                }
            }

            let btn_reserve = if selected { 86 } else { 12 };
            let text_x = row.rect.x + 48;
            let text_max = (row.rect.right() - btn_reserve).max(text_x + 24);
            let name_fg = if wifi_blocked {
                [152, 152, 158, 255]
            } else {
                [255, 255, 255, 255]
            };
            draw_text_rgba32(
                buf,
                stride,
                text_x,
                row.rect.y + 12,
                &net.name,
                name_fg,
                TextStyle::bold(13.0),
                text_max,
            );

            let status_text: String = if net.kind == NetworkKind::Wifi && state.airplane_mode {
                "Airplane mode is on".to_string()
            } else if net.kind == NetworkKind::Wifi && !state.wifi_enabled {
                "Wi-Fi is turned off".to_string()
            } else {
                net.status_line.clone()
            };
            let status_fg = if net.connected && !wifi_blocked {
                [154, 214, 255, 255]
            } else {
                [182, 182, 188, 255]
            };
            draw_text_rgba32(
                buf,
                stride,
                text_x,
                row.rect.y + 32,
                &status_text,
                status_fg,
                TextStyle::regular(11.0),
                text_max,
            );

            // Authentic Fluent Connect / Disconnect action button on selected row.
            if selected {
                let btn_label = if net.connected && !wifi_blocked {
                    "Disconnect"
                } else {
                    "Connect"
                };
                let btn_w = 72;
                let btn_h = 24;
                let btn_rect = SdfRect::new(
                    row.rect.right() - btn_w - 8,
                    row.rect.y + (row.rect.h - btn_h) / 2,
                    btn_w,
                    btn_h,
                );
                let btn_bg = if net.connected && !wifi_blocked {
                    SdfRgba::rgb(64, 64, 68)
                } else {
                    SdfRgba::rgb(0, 120, 215)
                };
                fill_rect_rgba32(buf, width, height, btn_rect, btn_bg);
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    width,
                    height,
                    btn_rect,
                    CornerRadii::ZERO,
                    1.0,
                    SdfRgba::new(255, 255, 255, 64),
                );
                let btn_style = TextStyle::regular(11.0);
                let tw = measure_text_px(btn_label, btn_style);
                let bx = btn_rect.x + ((btn_rect.w - tw) / 2).max(2);
                draw_text_rgba32(
                    buf,
                    stride,
                    bx,
                    btn_rect.y + 7,
                    btn_label,
                    [255, 255, 255, 255],
                    btn_style,
                    btn_rect.right() - 2,
                );
            }
        }
    }

    // "Network & Internet settings" accent link + crisp 1px divider.
    if let Some(link) = layout.link_rect {
        fill_rect_rgba32(
            buf,
            width,
            height,
            SdfRect::new(r.x + 12, link.y - 8, (r.w - 24).max(0), 1),
            SdfRgba::new(255, 255, 255, 26),
        );
        draw_text_rgba32(
            buf,
            stride,
            link.x + 2,
            link.y + 4,
            "Network & Internet settings",
            [96, 205, 255, 255],
            TextStyle::regular(12.0),
            link.right(),
        );
    }

    // Bottom 3 Fluent quick-toggle tiles (Wi-Fi, Airplane mode, Mobile hotspot).
    for tile in &layout.tiles {
        let active = state.is_toggle_active(tile.id);
        let disabled = tile.id == QuickToggleId::MobileHotspot && state.airplane_mode;
        let bg = if active {
            SdfRgba::rgb(0, 120, 215)
        } else if disabled {
            SdfRgba::new(46, 46, 50, 210)
        } else {
            SdfRgba::new(58, 58, 62, 232)
        };
        fill_rounded_rect_sdf_rgba32(buf, width, height, tile.rect, CornerRadii::ZERO, bg);
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            tile.rect,
            CornerRadii::ZERO,
            1.0,
            SdfRgba::new(255, 255, 255, if active { 76 } else { 32 }),
        );
        if active {
            fill_rect_rgba32(
                buf,
                width,
                height,
                SdfRect::new(tile.rect.x + 1, tile.rect.y + 1, (tile.rect.w - 2).max(0), 1),
                SdfRgba::new(255, 255, 255, 64),
            );
        }

        let glyph_fg = if disabled {
            SdfRgba::rgb(132, 132, 138)
        } else {
            SdfRgba::rgb(255, 255, 255)
        };
        draw_toggle_glyph(
            buf,
            width,
            height,
            tile.id,
            tile.rect.x + 10,
            tile.rect.y + 10,
            glyph_fg,
            true,
        );

        // Subtle state indicator ("On" / "Off") in top-right of tile.
        let state_tag = if disabled {
            "Off"
        } else if active {
            "On"
        } else {
            "Off"
        };
        let tag_color = if active {
            [224, 242, 255, 255]
        } else {
            [146, 146, 152, 255]
        };
        let tag_style = TextStyle::regular(9.0);
        let tag_w = measure_text_px(state_tag, tag_style);
        draw_text_rgba32(
            buf,
            stride,
            tile.rect.right() - tag_w - 8,
            tile.rect.y + 10,
            state_tag,
            tag_color,
            tag_style,
            tile.rect.right() - 4,
        );

        let label_fg = if disabled {
            [142, 142, 148, 255]
        } else {
            [255, 255, 255, 255]
        };
        draw_text_rgba32(
            buf,
            stride,
            tile.rect.x + 8,
            tile.rect.bottom() - 18,
            tile.id.label(),
            label_fg,
            TextStyle::regular(11.0),
            tile.rect.right() - 4,
        );
    }
}

// ============================================================================
// Era 4: Windows 11 WinUI 3 8px SDF Rounded Mica Quick Settings Card
// ============================================================================

fn render_win11_mica(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &NetworkFlyoutLayout,
    state: &NetworkFlyoutState,
) {
    let r = layout.card_rect;
    let stride = width as usize;
    let card_radii = CornerRadii::uniform(WIN11_CARD_CORNER_RADIUS);
    let tile_radii = CornerRadii::uniform(WIN11_TILE_CORNER_RADIUS);

    // DirectComposition elevation shadow + 8px SDF rounded Dark Mica card surface.
    draw_elevation_shadow_rgba32(buf, width, height, r, card_radii, ElevationPreset::Win11MenuFlyout);
    fill_rounded_rect_gradient_v(
        buf,
        width,
        height,
        r,
        card_radii,
        SdfRgba::new(40, 42, 48, 246),
        SdfRgba::new(32, 33, 38, 246),
    );

    // Subtle Mica footer strip along the bottom 48px.
    let footer_h = 48;
    let footer_rect = SdfRect::new(r.x + 1, r.bottom() - footer_h, (r.w - 2).max(0), footer_h - 1);
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        footer_rect,
        CornerRadii::new(0.0, 0.0, WIN11_CARD_CORNER_RADIUS - 1.0, WIN11_CARD_CORNER_RADIUS - 1.0),
        SdfRgba::new(24, 24, 28, 228),
    );
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(r.x + 1, footer_rect.y, (r.w - 2).max(0), 1),
        SdfRgba::new(255, 255, 255, 20),
    );

    // Outer 1px WinUI 3 inside border + subtle top specular edge.
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        card_radii,
        1.0,
        SdfRgba::new(255, 255, 255, 28),
    );

    // 3x2 grid of 4px SDF rounded WinUI 3 toggle tiles.
    for tile in &layout.tiles {
        let active = state.is_toggle_active(tile.id);
        let is_split = matches!(tile.id, QuickToggleId::Wifi | QuickToggleId::Bluetooth);
        if active {
            fill_rounded_rect_gradient_v(
                buf,
                width,
                height,
                tile.button_rect,
                tile_radii,
                SdfRgba::rgb(106, 212, 255),
                SdfRgba::rgb(82, 194, 248),
            );
        } else {
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                tile.button_rect,
                tile_radii,
                SdfRgba::new(255, 255, 255, 16),
            );
        }
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            tile.button_rect,
            tile_radii,
            1.0,
            if active {
                SdfRgba::new(255, 255, 255, 58)
            } else {
                SdfRgba::new(255, 255, 255, 24)
            },
        );

        let glyph_color = if active {
            SdfRgba::rgb(0, 28, 43)
        } else {
            SdfRgba::rgb(242, 242, 246)
        };

        if is_split {
            // Authentic Win 11 split-button pill: icon left, 1px hairline divider, chevron right.
            let split_x = tile.button_rect.x + (tile.button_rect.w * 58) / 100;
            let div_color = if active {
                SdfRgba::new(0, 28, 43, 52)
            } else {
                SdfRgba::new(255, 255, 255, 28)
            };
            fill_rect_rgba32(
                buf,
                width,
                height,
                SdfRect::new(split_x, tile.button_rect.y + 1, 1, (tile.button_rect.h - 2).max(0)),
                div_color,
            );
            let left_w = split_x - tile.button_rect.x;
            let gx = tile.button_rect.x + (left_w - 18) / 2;
            let gy = tile.button_rect.y + (tile.button_rect.h - 14) / 2;
            draw_toggle_glyph(buf, width, height, tile.id, gx, gy, glyph_color, true);

            let right_w = tile.button_rect.right() - split_x;
            let chev_x = split_x + (right_w - 5) / 2;
            let chev_y = tile.button_rect.y + (tile.button_rect.h - 8) / 2;
            draw_chevron_right(buf, width, height, chev_x, chev_y, glyph_color);
        } else {
            let gx = tile.button_rect.x + (tile.button_rect.w - 18) / 2;
            let gy = tile.button_rect.y + (tile.button_rect.h - 14) / 2;
            draw_toggle_glyph(buf, width, height, tile.id, gx, gy, glyph_color, true);
        }

        // Centered caption under the tile button (Wi-Fi shows active SSID when connected).
        let label_owned: String = if tile.id == QuickToggleId::Wifi {
            if let Some(wifi) = state.active_wifi() {
                wifi.name.clone()
            } else if state.wifi_enabled && !state.airplane_mode {
                "Available".to_string()
            } else {
                tile.id.label().to_string()
            }
        } else {
            tile.id.label().to_string()
        };
        let style = TextStyle::regular(11.0);
        let tw = measure_text_px(&label_owned, style);
        let lx = tile.rect.x + ((tile.rect.w - tw) / 2).max(0);
        let ly = tile.button_rect.bottom() + 5;
        draw_text_rgba32(
            buf,
            stride,
            lx,
            ly,
            &label_owned,
            [236, 236, 240, 255],
            style,
            tile.rect.right(),
        );
    }

    // Brightness slider.
    if let Some(slider) = layout.brightness_slider {
        draw_sun_icon(
            buf,
            width,
            height,
            slider.icon_rect.x + 2,
            slider.icon_rect.y + 2,
            SdfRgba::rgb(236, 236, 240),
        );
        draw_win11_slider(buf, width, height, slider.track_rect, state.brightness);
        let pct = format!("{}%", state.brightness);
        draw_text_rgba32(
            buf,
            stride,
            slider.track_rect.right() + 10,
            slider.track_rect.y - 3,
            &pct,
            [212, 212, 218, 255],
            TextStyle::regular(11.0),
            r.right() - 8,
        );
    }

    // Volume slider.
    if let Some(slider) = layout.volume_slider {
        draw_speaker_icon(
            buf,
            width,
            height,
            slider.icon_rect.x + 2,
            slider.icon_rect.y + 2,
            state.volume > 0,
            SdfRgba::rgb(236, 236, 240),
        );
        draw_win11_slider(buf, width, height, slider.track_rect, state.volume);
        let pct = format!("{}%", state.volume);
        draw_text_rgba32(
            buf,
            stride,
            slider.track_rect.right() + 10,
            slider.track_rect.y - 3,
            &pct,
            [212, 212, 218, 255],
            TextStyle::regular(11.0),
            r.right() - 8,
        );
    }

    // Active Network / Ethernet & Airplane status strip between sliders and footer.
    let status_card = SdfRect::new(r.x + 20, r.bottom() - footer_h - 62, (r.w - 40).max(0), 48);
    if status_card.w > 80 && status_card.y > r.y + 250 {
        let card_r = CornerRadii::uniform(4.0);
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            status_card,
            card_r,
            SdfRgba::new(255, 255, 255, 10),
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            status_card,
            card_r,
            1.0,
            SdfRgba::new(255, 255, 255, 20),
        );

        let icon_x = status_card.x + 12;
        let icon_y = status_card.y + 16;
        let active_wifi = state.active_wifi();
        let active_eth = state.active_ethernet();

        let (title, subtitle) = if state.airplane_mode && active_eth.is_none() {
            draw_airplane_icon(
                buf,
                width,
                height,
                icon_x,
                icon_y,
                SdfRgba::rgb(96, 205, 255),
            );
            ("Airplane mode".to_string(), "All wireless radios are off".to_string())
        } else if let Some(wifi) = active_wifi {
            draw_wifi_arcs(
                buf,
                width,
                height,
                icon_x + 9,
                icon_y + 13,
                wifi.signal_bars,
                SdfRgba::rgb(96, 205, 255),
                SdfRgba::rgb(92, 92, 98),
                wifi.secured,
            );
            (wifi.name.clone(), wifi.status_line.clone())
        } else if let Some(eth) = active_eth {
            draw_ethernet_icon(
                buf,
                width,
                height,
                icon_x + 1,
                icon_y,
                SdfRgba::rgb(96, 205, 255),
                true,
            );
            (eth.name.clone(), eth.status_line.clone())
        } else {
            draw_wifi_arcs(
                buf,
                width,
                height,
                icon_x + 9,
                icon_y + 13,
                0,
                SdfRgba::rgb(138, 138, 144),
                SdfRgba::rgb(92, 92, 98),
                false,
            );
            ("Not connected".to_string(), "No internet access".to_string())
        };

        // Right-aligned Ethernet status badge pill.
        let eth_pill_w = 72;
        let eth_pill = SdfRect::new(
            status_card.right() - eth_pill_w - 10,
            status_card.y + 13,
            eth_pill_w,
            22,
        );
        let eth_connected = active_eth.is_some();
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            eth_pill,
            CornerRadii::uniform(11.0),
            if eth_connected {
                SdfRgba::new(96, 205, 255, 28)
            } else {
                SdfRgba::new(255, 255, 255, 10)
            },
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            eth_pill,
            CornerRadii::uniform(11.0),
            1.0,
            if eth_connected {
                SdfRgba::new(96, 205, 255, 88)
            } else {
                SdfRgba::new(255, 255, 255, 22)
            },
        );
        draw_aa_disc(
            buf,
            width,
            height,
            (eth_pill.x + 10) as f32,
            (eth_pill.y + 11) as f32,
            3.0,
            if eth_connected {
                SdfRgba::rgb(108, 232, 132)
            } else {
                SdfRgba::rgb(142, 142, 148)
            },
        );
        draw_text_rgba32(
            buf,
            stride,
            eth_pill.x + 18,
            eth_pill.y + 6,
            if eth_connected { "Ethernet" } else { "No LAN" },
            if eth_connected {
                [220, 244, 255, 255]
            } else {
                [168, 168, 174, 255]
            },
            TextStyle::regular(10.0),
            eth_pill.right() - 4,
        );

        let text_max = eth_pill.x - 8;
        draw_text_rgba32(
            buf,
            stride,
            status_card.x + 40,
            status_card.y + 10,
            &title,
            [244, 244, 248, 255],
            TextStyle::bold(11.5),
            text_max,
        );
        draw_text_rgba32(
            buf,
            stride,
            status_card.x + 40,
            status_card.y + 26,
            &subtitle,
            [178, 178, 186, 255],
            TextStyle::regular(10.0),
            text_max,
        );
    }

    // Footer battery indicator pill.
    if let Some(bat) = layout.battery_rect {
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            bat,
            CornerRadii::uniform(4.0),
            SdfRgba::new(255, 255, 255, 10),
        );
        let bat_color = if state.battery_percent <= 20 {
            SdfRgba::rgb(255, 185, 64)
        } else if state.battery_saver {
            SdfRgba::rgb(108, 232, 132)
        } else {
            SdfRgba::rgb(236, 236, 240)
        };
        draw_battery_icon(
            buf,
            width,
            height,
            bat.x + 6,
            bat.y + 9,
            state.battery_percent,
            bat_color,
        );
        let bat_text = format!("{}%", state.battery_percent.min(100));
        draw_text_rgba32(
            buf,
            stride,
            bat.x + 30,
            bat.y + 9,
            &bat_text,
            [236, 236, 240, 255],
            TextStyle::regular(11.0),
            bat.right(),
        );
    }

    // Footer Settings gear icon button.
    if let Some(gear) = layout.settings_gear_rect {
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            gear,
            CornerRadii::uniform(4.0),
            SdfRgba::new(255, 255, 255, 14),
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            gear,
            CornerRadii::uniform(4.0),
            1.0,
            SdfRgba::new(255, 255, 255, 22),
        );
        draw_gear_icon(
            buf,
            width,
            height,
            gear.x + 9,
            gear.y + 7,
            SdfRgba::rgb(236, 236, 240),
        );
    }
}

// ============================================================================
// Low-level RGBA32 drawing helpers and crisp vector icons
// ============================================================================

fn draw_win11_slider(buf: &mut [u8], width: u32, height: u32, track: SdfRect, value: u8) {
    let pill_radii = CornerRadii::uniform(2.0);
    // Unfilled track background.
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        track,
        pill_radii,
        SdfRgba::new(255, 255, 255, 62),
    );

    let clamped = value.min(100) as i32;
    let fill_w = ((track.w * clamped) / 100).clamp(0, track.w);
    if fill_w > 0 {
        let filled = SdfRect::new(track.x, track.y, fill_w, track.h);
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            filled,
            pill_radii,
            SdfRgba::rgb(96, 205, 255),
        );
    }

    // Circular WinUI 3 slider thumb (subtle shadow + 16x16 outer ring + 10x10 accent core).
    let thumb_cx = track.x + fill_w;
    let thumb_cy = track.y + track.h / 2;
    draw_aa_disc(
        buf,
        width,
        height,
        thumb_cx as f32,
        (thumb_cy + 1) as f32,
        8.6,
        SdfRgba::new(0, 0, 0, 72),
    );
    let outer = SdfRect::new(thumb_cx - 8, thumb_cy - 8, 16, 16);
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        outer,
        CornerRadii::uniform(8.0),
        SdfRgba::rgb(68, 68, 72),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        outer,
        CornerRadii::uniform(8.0),
        1.0,
        SdfRgba::new(255, 255, 255, 64),
    );
    let inner = SdfRect::new(thumb_cx - 5, thumb_cy - 5, 10, 10);
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        inner,
        CornerRadii::uniform(5.0),
        SdfRgba::rgb(96, 205, 255),
    );
}

fn draw_wifi_signal_bars(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    bars: u8,
    active_color: SdfRgba,
    inactive_color: SdfRgba,
) {
    let active = bars.min(4);
    let active_hi = SdfRgba::new(
        active_color.r.saturating_add(42),
        active_color.g.saturating_add(42),
        active_color.b.saturating_add(24),
        active_color.a,
    );
    for i in 0..4u8 {
        let bar_h = 4 + (i as i32) * 3;
        let bx = x + (i as i32) * 5;
        let by = y + (13 - bar_h);
        let rect = SdfRect::new(bx, by, 3, bar_h);
        if i < active {
            fill_vertical_gradient(buf, width, height, rect, active_hi, active_color);
        } else {
            fill_rect_rgba32(buf, width, height, rect, inactive_color);
        }
    }
}

/// Renders authentic Windows 10/11 concentric Wi-Fi radial fan arcs (dot + 3 arcs)
/// with optional mini padlock badge for secured networks.
#[allow(clippy::too_many_arguments)]
fn draw_wifi_arcs(
    buf: &mut [u8],
    width: u32,
    height: u32,
    cx: i32,
    bottom_y: i32,
    bars: u8,
    active_color: SdfRgba,
    inactive_color: SdfRgba,
    secured: bool,
) {
    let active = bars.min(4);
    let fcx = cx as f32;
    let fcy = bottom_y as f32 - 1.5;

    // Level 1: bottom signal dot.
    let dot_col = if active >= 1 { active_color } else { inactive_color };
    draw_aa_disc(buf, width, height, fcx, fcy, 1.65, dot_col);

    // Levels 2..=4: three concentric 90-degree upward fan arcs.
    let radii = [4.8f32, 8.2f32, 11.6f32];
    let half_stroke = 0.88f32;
    let x0 = (cx - 13).max(0);
    let x1 = (cx + 13).min(width as i32 - 1);
    let y0 = (bottom_y - 15).max(0);
    let y1 = bottom_y.min(height as i32 - 1);

    for py in y0..=y1 {
        let dy = py as f32 - fcy;
        if dy >= 0.0 {
            continue;
        }
        for px in x0..=x1 {
            let dx = px as f32 - fcx;
            // 90-degree upward fan: |dx| <= -dy * 0.96.
            let cone_dist = dx.abs() - (-dy * 0.96);
            if cone_dist > 1.0 {
                continue;
            }
            let cone_cov = (0.5 - cone_dist * 0.707).clamp(0.0, 1.0);
            if cone_cov <= 0.0 {
                continue;
            }
            let dist = (dx * dx + dy * dy).sqrt();
            for (idx, &rad) in radii.iter().enumerate() {
                let ring_dist = (dist - rad).abs() - half_stroke;
                if ring_dist < 1.0 {
                    let ring_cov = (0.5 - ring_dist).clamp(0.0, 1.0) * cone_cov;
                    if ring_cov > 0.01 {
                        let level = (idx as u8) + 2;
                        let base = if active >= level {
                            active_color
                        } else {
                            inactive_color
                        };
                        let a = ((base.a as f32) * ring_cov + 0.5) as u8;
                        blend_pixel(
                            buf,
                            width,
                            px as u32,
                            py as u32,
                            SdfRgba::new(base.r, base.g, base.b, a),
                        );
                    }
                }
            }
        }
    }

    if secured {
        draw_padlock_badge(buf, width, height, cx + 4, bottom_y - 7, active_color);
    }
}

fn draw_padlock_badge(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    // Mini 7x8 padlock: top shackle arch + solid lock body.
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 2, y, 3, 1), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 1, y + 1, 1, 2), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 5, y + 1, 1, 2), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x, y + 3, 7, 5), color);
}

fn draw_ethernet_icon(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    color: SdfRgba,
    connected: bool,
) {
    // Monitor bezel with subtle tinted screen fill + stand + LAN cable & RJ-45 connector.
    let screen = SdfRect::new(x + 1, y, 14, 10);
    if connected {
        fill_rect_rgba32(
            buf,
            width,
            height,
            SdfRect::new(x + 2, y + 1, 12, 8),
            SdfRgba::new(color.r, color.g, color.b, 48),
        );
    }
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        screen,
        CornerRadii::uniform(1.0),
        1.2,
        color,
    );
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 7, y + 10, 2, 3), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 2, y + 13, 12, 1), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 6, y + 12, 4, 3), color);

    // Status indicator dot: emerald green when linked, crimson X when disconnected.
    if connected {
        draw_aa_disc(
            buf,
            width,
            height,
            (x + 12) as f32,
            (y + 7) as f32,
            1.6,
            SdfRgba::rgb(68, 208, 96),
        );
    } else {
        draw_aa_line(
            buf,
            width,
            height,
            (x + 10) as f32,
            (y + 5) as f32,
            (x + 14) as f32,
            (y + 9) as f32,
            1.2,
            SdfRgba::rgb(220, 68, 68),
        );
        draw_aa_line(
            buf,
            width,
            height,
            (x + 14) as f32,
            (y + 5) as f32,
            (x + 10) as f32,
            (y + 9) as f32,
            1.2,
            SdfRgba::rgb(220, 68, 68),
        );
    }
}

fn draw_airplane_icon(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    // Crisp swept-wing jetliner silhouette pointing right inside 18x14 bounds.
    let fy = (y + 7) as f32;
    // Fuselage.
    draw_aa_line(buf, width, height, (x + 2) as f32, fy, (x + 16) as f32, fy, 2.0, color);
    // Swept upper and lower main wings.
    draw_aa_line(
        buf,
        width,
        height,
        (x + 11) as f32,
        fy,
        (x + 6) as f32,
        (y + 1) as f32,
        2.1,
        color,
    );
    draw_aa_line(
        buf,
        width,
        height,
        (x + 11) as f32,
        fy,
        (x + 6) as f32,
        (y + 13) as f32,
        2.1,
        color,
    );
    // Swept tail stabilizers.
    draw_aa_line(
        buf,
        width,
        height,
        (x + 4) as f32,
        fy,
        (x + 1) as f32,
        (y + 3) as f32,
        1.6,
        color,
    );
    draw_aa_line(
        buf,
        width,
        height,
        (x + 4) as f32,
        fy,
        (x + 1) as f32,
        (y + 11) as f32,
        1.6,
        color,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_toggle_glyph(
    buf: &mut [u8],
    width: u32,
    height: u32,
    id: QuickToggleId,
    x: i32,
    y: i32,
    color: SdfRgba,
    use_modern_wifi_arcs: bool,
) {
    match id {
        QuickToggleId::Wifi => {
            if use_modern_wifi_arcs {
                draw_wifi_arcs(buf, width, height, x + 9, y + 13, 4, color, color, false);
            } else {
                draw_wifi_signal_bars(buf, width, height, x, y, 4, color, color);
            }
        }
        QuickToggleId::Bluetooth => {
            // Crisp anti-aliased Bluetooth rune: vertical spine + two diamond triangles.
            let sx = (x + 9) as f32;
            draw_aa_line(buf, width, height, sx, (y + 1) as f32, sx, (y + 13) as f32, 1.4, color);
            draw_aa_line(buf, width, height, sx, (y + 1) as f32, (x + 13) as f32, (y + 4) as f32, 1.3, color);
            draw_aa_line(buf, width, height, (x + 13) as f32, (y + 4) as f32, (x + 5) as f32, (y + 10) as f32, 1.3, color);
            draw_aa_line(buf, width, height, (x + 5) as f32, (y + 4) as f32, (x + 13) as f32, (y + 10) as f32, 1.3, color);
            draw_aa_line(buf, width, height, (x + 13) as f32, (y + 10) as f32, sx, (y + 13) as f32, 1.3, color);
        }
        QuickToggleId::AirplaneMode => {
            draw_airplane_icon(buf, width, height, x, y, color);
        }
        QuickToggleId::BatterySaver => {
            draw_battery_icon(buf, width, height, x, y + 2, 75, color);
        }
        QuickToggleId::NightLight => {
            // Geometric SDF crescent moon (no background-color cutout artifact on active tiles).
            draw_crescent_moon_icon(buf, width, height, x, y, color);
        }
        QuickToggleId::FocusAssist => {
            // Crescent + quiet bell indicator for Focus Assist.
            draw_crescent_moon_icon(buf, width, height, x - 1, y, color);
            draw_aa_disc(buf, width, height, (x + 14) as f32, (y + 3) as f32, 1.8, color);
        }
        QuickToggleId::Accessibility => {
            // Head + outstretched arms + legs.
            draw_aa_disc(buf, width, height, (x + 9) as f32, (y + 2) as f32, 2.0, color);
            draw_aa_line(buf, width, height, (x + 3) as f32, (y + 6) as f32, (x + 15) as f32, (y + 6) as f32, 1.6, color);
            draw_aa_line(buf, width, height, (x + 9) as f32, (y + 6) as f32, (x + 9) as f32, (y + 10) as f32, 1.7, color);
            draw_aa_line(buf, width, height, (x + 9) as f32, (y + 10) as f32, (x + 6) as f32, (y + 14) as f32, 1.5, color);
            draw_aa_line(buf, width, height, (x + 9) as f32, (y + 10) as f32, (x + 12) as f32, (y + 14) as f32, 1.5, color);
        }
        QuickToggleId::MobileHotspot => {
            // Central beacon dot + two concentric broadcasting rings.
            draw_aa_disc(buf, width, height, (x + 9) as f32, (y + 7) as f32, 2.1, color);
            stroke_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 4, y + 2, 10, 10),
                CornerRadii::uniform(5.0),
                1.2,
                color,
            );
            stroke_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 1, y - 1, 16, 16),
                CornerRadii::uniform(8.0),
                1.1,
                SdfRgba::new(color.r, color.g, color.b, (color.a as u32 * 3 / 4) as u8),
            );
        }
    }
}

fn draw_crescent_moon_icon(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    color: SdfRgba,
) {
    let ocx = x as f32 + 8.5;
    let ocy = y as f32 + 7.0;
    let orad = 6.0f32;
    let icx = x as f32 + 11.4;
    let icy = y as f32 + 5.2;
    let irad = 5.2f32;

    let x0 = (x + 1).max(0);
    let x1 = (x + 16).min(width as i32 - 1);
    let y0 = y.max(0);
    let y1 = (y + 14).min(height as i32 - 1);
    for py in y0..=y1 {
        for px in x0..=x1 {
            let odx = px as f32 - ocx;
            let ody = py as f32 - ocy;
            let outer_cov = (orad + 0.5 - (odx * odx + ody * ody).sqrt()).clamp(0.0, 1.0);
            if outer_cov <= 0.01 {
                continue;
            }
            let idx = px as f32 - icx;
            let idy = py as f32 - icy;
            let inner_cov = (irad + 0.5 - (idx * idx + idy * idy).sqrt()).clamp(0.0, 1.0);
            let cov = outer_cov * (1.0 - inner_cov);
            if cov > 0.01 {
                let a = ((color.a as f32) * cov + 0.5) as u8;
                blend_pixel(
                    buf,
                    width,
                    px as u32,
                    py as u32,
                    SdfRgba::new(color.r, color.g, color.b, a),
                );
            }
        }
    }
}

fn draw_chevron_right(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    draw_aa_line(
        buf,
        width,
        height,
        x as f32,
        y as f32,
        (x + 4) as f32,
        (y + 4) as f32,
        1.2,
        color,
    );
    draw_aa_line(
        buf,
        width,
        height,
        (x + 4) as f32,
        (y + 4) as f32,
        x as f32,
        (y + 8) as f32,
        1.2,
        color,
    );
}

fn draw_refresh_icon(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        SdfRect::new(x, y, 10, 10),
        CornerRadii::uniform(5.0),
        1.3,
        color,
    );
    // Arrowhead notch at top-right.
    draw_aa_line(
        buf,
        width,
        height,
        (x + 8) as f32,
        (y + 1) as f32,
        (x + 11) as f32,
        (y + 3) as f32,
        1.2,
        color,
    );
    draw_aa_line(
        buf,
        width,
        height,
        (x + 10) as f32,
        y as f32,
        (x + 11) as f32,
        (y + 3) as f32,
        1.2,
        color,
    );
}

fn draw_sun_icon(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    let cx = x as f32 + 7.5;
    let cy = y as f32 + 7.5;
    draw_aa_disc(buf, width, height, cx, cy, 3.3, color);
    // 8 radial rays (cardinal + 45-degree diagonals).
    let dirs: [(f32, f32); 8] = [
        (1.0, 0.0),
        (-1.0, 0.0),
        (0.0, 1.0),
        (0.0, -1.0),
        (0.707, 0.707),
        (-0.707, 0.707),
        (0.707, -0.707),
        (-0.707, -0.707),
    ];
    for (dx, dy) in dirs {
        draw_aa_line(
            buf,
            width,
            height,
            cx + dx * 5.0,
            cy + dy * 5.0,
            cx + dx * 7.2,
            cy + dy * 7.2,
            1.2,
            color,
        );
    }
}

fn draw_speaker_icon(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    active: bool,
    color: SdfRgba,
) {
    // Speaker body and cone.
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 1, y + 5, 4, 6), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 5, y + 3, 2, 10), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 7, y + 2, 2, 12), color);
    if active {
        // Two curved anti-aliased acoustic wave arcs.
        let cx = x as f32 + 9.0;
        let cy = y as f32 + 7.5;
        for (rad, spread) in [(3.4f32, 0.65f32), (6.0f32, 0.78f32)] {
            let x0 = (x + 10).max(0);
            let x1 = (x + 16).min(width as i32 - 1);
            let y0 = (y + 1).max(0);
            let y1 = (y + 14).min(height as i32 - 1);
            for py in y0..=y1 {
                for px in x0..=x1 {
                    let dx = px as f32 - cx;
                    let dy = py as f32 - cy;
                    if dx <= 0.5 || dy.abs() > dx * spread + 1.0 {
                        continue;
                    }
                    let dist = (dx * dx + dy * dy).sqrt();
                    let cov = (0.5 - ((dist - rad).abs() - 0.65)).clamp(0.0, 1.0);
                    if cov > 0.01 {
                        let a = ((color.a as f32) * cov + 0.5) as u8;
                        blend_pixel(
                            buf,
                            width,
                            px as u32,
                            py as u32,
                            SdfRgba::new(color.r, color.g, color.b, a),
                        );
                    }
                }
            }
        }
    } else {
        // Crisp mute X cross.
        draw_aa_line(
            buf,
            width,
            height,
            (x + 11) as f32,
            (y + 5) as f32,
            (x + 15) as f32,
            (y + 10) as f32,
            1.3,
            color,
        );
        draw_aa_line(
            buf,
            width,
            height,
            (x + 15) as f32,
            (y + 5) as f32,
            (x + 11) as f32,
            (y + 10) as f32,
            1.3,
            color,
        );
    }
}

fn draw_battery_icon(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    percent: u8,
    color: SdfRgba,
) {
    let body = SdfRect::new(x, y, 18, 10);
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        body,
        CornerRadii::uniform(1.5),
        1.0,
        color,
    );
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 18, y + 3, 2, 4), color);
    let inner_w = ((14 * (percent.min(100) as i32)) / 100).clamp(0, 14);
    if inner_w > 0 {
        fill_rect_rgba32(buf, width, height, SdfRect::new(x + 2, y + 2, inner_w, 6), color);
    }
}

fn draw_gear_icon(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    let cx = x as f32 + 6.5;
    let cy = y as f32 + 6.5;
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        SdfRect::new(x + 2, y + 2, 10, 10),
        CornerRadii::uniform(5.0),
        1.8,
        color,
    );
    let dirs: [(f32, f32); 8] = [
        (1.0, 0.0),
        (-1.0, 0.0),
        (0.0, 1.0),
        (0.0, -1.0),
        (0.707, 0.707),
        (-0.707, 0.707),
        (0.707, -0.707),
        (-0.707, -0.707),
    ];
    for (dx, dy) in dirs {
        draw_aa_line(
            buf,
            width,
            height,
            cx + dx * 4.5,
            cy + dy * 4.5,
            cx + dx * 6.4,
            cy + dy * 6.4,
            1.6,
            color,
        );
    }
}

fn draw_aero_pill_button(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: SdfRect,
    label: &str,
) {
    let radii = CornerRadii::uniform(2.5);
    fill_rounded_rect_gradient_v(
        buf,
        width,
        height,
        rect,
        radii,
        SdfRgba::rgb(248, 251, 255),
        SdfRgba::rgb(218, 232, 248),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        rect,
        radii,
        1.0,
        SdfRgba::rgb(112, 148, 192),
    );
    let style = TextStyle::regular(10.0);
    let tw = measure_text_px(label, style);
    let tx = rect.x + ((rect.w - tw) / 2).max(2);
    draw_text_rgba32(
        buf,
        width as usize,
        tx,
        rect.y + 5,
        label,
        [24, 48, 78, 255],
        style,
        rect.right() - 2,
    );
}

fn draw_aero_glass_sheen(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: SdfRect,
    radii: CornerRadii,
) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = (rect.y + (rect.h / 2).max(16)).min(height as i32);
    for y in y0..y1 {
        let ny = (y - rect.y) as f32 / (rect.h.max(1) as f32);
        let fade = (1.0 - ny * 2.2).clamp(0.0, 1.0);
        if fade <= 0.0 {
            continue;
        }
        for x in x0..x1 {
            let d = rounded_rect_sdf(rect, radii, x as f32 + 0.5, y as f32 + 0.5);
            if d > 0.5 {
                continue;
            }
            let cov = (0.5 - d).clamp(0.0, 1.0);
            // Diagonal Aero specular band across top-left glass edge.
            let diag = (x - rect.x) + (y - rect.y) * 2;
            let band = if (40..115).contains(&diag) || (145..185).contains(&diag) {
                34.0
            } else {
                12.0
            };
            let a = (band * fade * cov) as u8;
            if a > 0 {
                blend_pixel(buf, width, x as u32, y as u32, SdfRgba::new(255, 255, 255, a));
            }
        }
    }
}

fn draw_classic_close_glyph(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    color: SdfRgba,
) {
    // Crisp 7x7 classic 2px-wide Marlett X glyph.
    for i in 0..7 {
        fill_rect_rgba32(buf, width, height, SdfRect::new(x + i, y + i, 2, 1), color);
        fill_rect_rgba32(buf, width, height, SdfRect::new(x + 6 - i, y + i, 2, 1), color);
    }
}

fn draw_dotted_focus_rect(
    buf: &mut [u8],
    width: u32,
    height: u32,
    r: SdfRect,
    color: SdfRgba,
) {
    if r.w < 3 || r.h < 3 {
        return;
    }
    let x0 = r.x;
    let x1 = r.right() - 1;
    let y0 = r.y;
    let y1 = r.bottom() - 1;
    for x in (x0..=x1).step_by(2) {
        if x >= 0 && x < width as i32 {
            if y0 >= 0 && y0 < height as i32 {
                blend_pixel(buf, width, x as u32, y0 as u32, color);
            }
            if y1 >= 0 && y1 < height as i32 {
                blend_pixel(buf, width, x as u32, y1 as u32, color);
            }
        }
    }
    for y in (y0..=y1).step_by(2) {
        if y >= 0 && y < height as i32 {
            if x0 >= 0 && x0 < width as i32 {
                blend_pixel(buf, width, x0 as u32, y as u32, color);
            }
            if x1 >= 0 && x1 < width as i32 {
                blend_pixel(buf, width, x1 as u32, y as u32, color);
            }
        }
    }
}

fn draw_classic_button(buf: &mut [u8], width: u32, height: u32, rect: SdfRect, label: &str) {
    fill_rect_rgba32(buf, width, height, rect, SdfRgba::rgb(212, 208, 200));
    draw_bevel_3d(buf, width, height, rect, true);
    let style = TextStyle::regular(11.0);
    let tw = measure_text_px(label, style);
    let tx = rect.x + ((rect.w - tw) / 2).max(4);
    let ty = rect.y + 6;
    draw_text_rgba32(
        buf,
        width as usize,
        tx,
        ty,
        label,
        [0, 0, 0, 255],
        style,
        rect.right() - 2,
    );
}

fn draw_group_box(buf: &mut [u8], width: u32, height: u32, rect: SdfRect, title: &str) {
    // Authentic Win2k/XP 2px etched group box (#808080 shadow + #FFFFFF highlight).
    let outer = SdfRect::new(rect.x, rect.y + 5, rect.w, (rect.h - 5).max(0));
    let inner = SdfRect::new(rect.x + 1, rect.y + 6, (rect.w - 2).max(0), (rect.h - 7).max(0));
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        inner,
        CornerRadii::ZERO,
        1.0,
        SdfRgba::rgb(255, 255, 255),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        outer,
        CornerRadii::ZERO,
        1.0,
        SdfRgba::rgb(128, 128, 128),
    );
    let title_w = measure_text_px(title, TextStyle::regular(11.0)) + 6;
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(rect.x + 8, rect.y, title_w, 12),
        SdfRgba::rgb(212, 208, 200),
    );
    draw_text_rgba32(
        buf,
        width as usize,
        rect.x + 11,
        rect.y + 1,
        title,
        [0, 0, 0, 255],
        TextStyle::regular(11.0),
        rect.right() - 6,
    );
}

#[inline]
fn rounded_rect_sdf(rect: SdfRect, radii: CornerRadii, px: f32, py: f32) -> f32 {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;
    let dx = px - cx;
    let dy = py - cy;
    let r = if dx < 0.0 {
        if dy < 0.0 { radii.tl } else { radii.bl }
    } else if dy < 0.0 {
        radii.tr
    } else {
        radii.br
    };
    let qx = dx.abs() - hx + r;
    let qy = dy.abs() - hy + r;
    let out = (qx.max(0.0) * qx.max(0.0) + qy.max(0.0) * qy.max(0.0)).sqrt();
    let inside = qx.max(qy).min(0.0);
    out + inside - r
}

fn fill_rounded_rect_gradient_v(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: SdfRect,
    radii: CornerRadii,
    top: SdfRgba,
    bottom: SdfRgba,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    let span = (rect.h - 1).max(1) as f32;
    for y in y0..y1 {
        let t = ((y - rect.y) as f32 / span).clamp(0.0, 1.0);
        let cr = (top.r as f32 + (bottom.r as f32 - top.r as f32) * t) as u8;
        let cg = (top.g as f32 + (bottom.g as f32 - top.g as f32) * t) as u8;
        let cb = (top.b as f32 + (bottom.b as f32 - top.b as f32) * t) as u8;
        let ca = top.a as f32 + (bottom.a as f32 - top.a as f32) * t;
        for x in x0..x1 {
            let d = rounded_rect_sdf(rect, radii, x as f32 + 0.5, y as f32 + 0.5);
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.004 {
                let a = (ca * cov + 0.5) as u8;
                blend_pixel(buf, width, x as u32, y as u32, SdfRgba::new(cr, cg, cb, a));
            }
        }
    }
}

fn fill_vertical_gradient(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: SdfRect,
    top: SdfRgba,
    bottom: SdfRgba,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    let span = (rect.h - 1).max(1) as f32;
    for y in y0..y1 {
        let t = ((y - rect.y) as f32 / span).clamp(0.0, 1.0);
        let r = (top.r as f32 + (bottom.r as f32 - top.r as f32) * t) as u8;
        let g = (top.g as f32 + (bottom.g as f32 - top.g as f32) * t) as u8;
        let b = (top.b as f32 + (bottom.b as f32 - top.b as f32) * t) as u8;
        let a = (top.a as f32 + (bottom.a as f32 - top.a as f32) * t) as u8;
        let c = SdfRgba::new(r, g, b, a);
        for x in x0..x1 {
            blend_pixel(buf, width, x as u32, y as u32, c);
        }
    }
}

fn draw_aa_disc(
    buf: &mut [u8],
    width: u32,
    height: u32,
    cx: f32,
    cy: f32,
    radius: f32,
    color: SdfRgba,
) {
    let x0 = ((cx - radius - 1.0).floor() as i32).max(0);
    let x1 = ((cx + radius + 1.0).ceil() as i32).min(width as i32 - 1);
    let y0 = ((cy - radius - 1.0).floor() as i32).max(0);
    let y1 = ((cy + radius + 1.0).ceil() as i32).min(height as i32 - 1);
    for py in y0..=y1 {
        for px in x0..=x1 {
            let dx = px as f32 - cx;
            let dy = py as f32 - cy;
            let cov = (radius + 0.5 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
            if cov > 0.01 {
                let a = ((color.a as f32) * cov + 0.5) as u8;
                blend_pixel(
                    buf,
                    width,
                    px as u32,
                    py as u32,
                    SdfRgba::new(color.r, color.g, color.b, a),
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_line(
    buf: &mut [u8],
    width: u32,
    height: u32,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    thickness: f32,
    color: SdfRgba,
) {
    let half = (thickness * 0.5).max(0.45);
    let pad = half + 1.2;
    let min_x = (x0.min(x1) - pad).floor().max(0.0) as i32;
    let max_x = (x0.max(x1) + pad).ceil().min(width as f32 - 1.0) as i32;
    let min_y = (y0.min(y1) - pad).floor().max(0.0) as i32;
    let max_y = (y0.max(y1) + pad).ceil().min(height as f32 - 1.0) as i32;
    let vx = x1 - x0;
    let vy = y1 - y0;
    let len_sq = (vx * vx + vy * vy).max(1e-6);

    for py in min_y..=max_y {
        for px in min_x..=max_x {
            let wx = px as f32 - x0;
            let wy = py as f32 - y0;
            let t = ((wx * vx + wy * vy) / len_sq).clamp(0.0, 1.0);
            let dx = wx - vx * t;
            let dy = wy - vy * t;
            let dist = (dx * dx + dy * dy).sqrt();
            let cov = (half + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.01 {
                let a = ((color.a as f32) * cov + 0.5) as u8;
                blend_pixel(
                    buf,
                    width,
                    px as u32,
                    py as u32,
                    SdfRgba::new(color.r, color.g, color.b, a),
                );
            }
        }
    }
}

fn draw_bevel_3d(buf: &mut [u8], width: u32, height: u32, r: SdfRect, raised: bool) {
    let (hi_outer, hi_inner, lo_inner, lo_outer) = if raised {
        (
            SdfRgba::rgb(255, 255, 255),
            SdfRgba::rgb(223, 223, 223),
            SdfRgba::rgb(128, 128, 128),
            SdfRgba::rgb(64, 64, 64),
        )
    } else {
        (
            SdfRgba::rgb(128, 128, 128),
            SdfRgba::rgb(64, 64, 64),
            SdfRgba::rgb(223, 223, 223),
            SdfRgba::rgb(255, 255, 255),
        )
    };
    // Outer top & left.
    fill_rect_rgba32(buf, width, height, SdfRect::new(r.x, r.y, r.w, 1), hi_outer);
    fill_rect_rgba32(buf, width, height, SdfRect::new(r.x, r.y, 1, r.h), hi_outer);
    // Outer bottom & right.
    fill_rect_rgba32(buf, width, height, SdfRect::new(r.x, r.bottom() - 1, r.w, 1), lo_outer);
    fill_rect_rgba32(buf, width, height, SdfRect::new(r.right() - 1, r.y, 1, r.h), lo_outer);
    // Inner bevel.
    if r.w > 3 && r.h > 3 {
        fill_rect_rgba32(buf, width, height, SdfRect::new(r.x + 1, r.y + 1, r.w - 2, 1), hi_inner);
        fill_rect_rgba32(buf, width, height, SdfRect::new(r.x + 1, r.y + 1, 1, r.h - 2), hi_inner);
        fill_rect_rgba32(
            buf,
            width,
            height,
            SdfRect::new(r.x + 1, r.bottom() - 2, r.w - 2, 1),
            lo_inner,
        );
        fill_rect_rgba32(
            buf,
            width,
            height,
            SdfRect::new(r.right() - 2, r.y + 1, 1, r.h - 2),
            lo_inner,
        );
    }
}

fn fill_horizontal_gradient(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: SdfRect,
    left: SdfRgba,
    right: SdfRgba,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    let span = (rect.w - 1).max(1) as f32;
    for y in y0..y1 {
        for x in x0..x1 {
            let t = ((x - rect.x) as f32 / span).clamp(0.0, 1.0);
            let r = (left.r as f32 + (right.r as f32 - left.r as f32) * t) as u8;
            let g = (left.g as f32 + (right.g as f32 - left.g as f32) * t) as u8;
            let b = (left.b as f32 + (right.b as f32 - left.b as f32) * t) as u8;
            blend_pixel(buf, width, x as u32, y as u32, SdfRgba::rgb(r, g, b));
        }
    }
}

fn fill_rect_rgba32(buf: &mut [u8], width: u32, height: u32, rect: SdfRect, color: SdfRgba) {
    if rect.is_empty() || color.a == 0 {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(width as i32);
    let y1 = rect.bottom().min(height as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            blend_pixel(buf, width, x as u32, y as u32, color);
        }
    }
}

#[inline]
fn blend_pixel(buf: &mut [u8], width: u32, x: u32, y: u32, src: SdfRgba) {
    let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if src.a == 255 {
        buf[idx] = src.r;
        buf[idx + 1] = src.g;
        buf[idx + 2] = src.b;
        buf[idx + 3] = 255;
        return;
    }
    let sa = src.a as u32;
    let inv = 255 - sa;
    let dst_r = buf[idx] as u32;
    let dst_g = buf[idx + 1] as u32;
    let dst_b = buf[idx + 2] as u32;
    let dst_a = buf[idx + 3] as u32;
    buf[idx] = ((src.r as u32 * sa + dst_r * inv + 127) / 255) as u8;
    buf[idx + 1] = ((src.g as u32 * sa + dst_g * inv + 127) / 255) as u8;
    buf[idx + 2] = ((src.b as u32 * sa + dst_b * inv + 127) / 255) as u8;
    buf[idx + 3] = (sa + (dst_a * inv + 127) / 255).min(255) as u8;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel_at(buf: &[u8], width: u32, x: i32, y: i32) -> [u8; 4] {
        let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    fn count_non_zero_pixels(buf: &[u8]) -> usize {
        buf.chunks_exact(4).filter(|px| px[3] > 0).count()
    }

    #[test]
    fn state_defaults_and_clamping() {
        let mut state = NetworkFlyoutState::default();
        assert_eq!(state.era, NetworkEra::Win11Mica);
        assert!(state.wifi_enabled);
        assert!(state.bluetooth_enabled);
        assert!(!state.airplane_mode);
        assert!(!state.night_light);
        assert_eq!(state.brightness, 80);
        assert_eq!(state.volume, 65);
        assert!(state.networks.len() >= 2);
        assert_eq!(state.networks[0].name, "vibeOS-5G");
        assert_eq!(state.networks[0].status_line, "Connected, secured");
        assert_eq!(state.networks[1].name, "Ethernet");

        state.set_brightness(250);
        state.set_volume(199);
        assert_eq!(state.brightness, 100);
        assert_eq!(state.volume, 100);

        let clipped = NetworkEntry::wifi("Test", "Open", false, false, 99);
        assert_eq!(clipped.signal_bars, 4);
    }

    #[test]
    fn classic_2k_xp_renders_and_handles_clicks() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Classic2kXp);
        let (w, h) = NetworkEra::Classic2kXp.default_dimensions();
        let rect = SdfRect::new(16, 16, w, h);
        let canvas_w = (w + 32) as u32;
        let canvas_h = (h + 32) as u32;
        let mut buf = vec![0u8; (canvas_w * canvas_h * 4) as usize];

        render_network_flyout_rgba32(&mut buf, canvas_w, canvas_h, rect, &state);
        assert!(count_non_zero_pixels(&buf) > (w * h / 2) as usize);

        // Classic sharp corners: pixel right at top-left corner of card is opaque white bevel.
        assert_eq!(pixel_at(&buf, canvas_w, rect.x, rect.y), [255, 255, 255, 255]);
        // Title bar left side is dark navy blue (#0A246A).
        let title_px = pixel_at(&buf, canvas_w, rect.x + 4, rect.y + 4);
        assert!(title_px[2] > title_px[0], "expected classic blue title bar: {title_px:?}");

        let layout = compute_network_flyout_layout(state.era, rect, state.networks.len());
        let row1 = layout.network_rows[1].rect;
        assert_eq!(
            state.handle_click(row1.x + 8, row1.y + 8, rect),
            Some(NetworkFlyoutAction::SelectedNetwork(1))
        );
        assert_eq!(state.selected_network, 1);

        let props = layout.link_rect.expect("classic properties button");
        assert_eq!(
            state.handle_click(props.x + 8, props.y + 8, rect),
            Some(NetworkFlyoutAction::OpenNetworkAndSharingCenter)
        );

        let close = layout.close_rect.expect("classic close button");
        assert_eq!(
            state.handle_click(close.x + 8, close.y + 8, rect),
            Some(NetworkFlyoutAction::CloseFlyout)
        );
        assert!(!state.open);
    }

    #[test]
    fn win7_aero_renders_glass_bars_and_sharing_center_link() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Win7Aero);
        let (w, h) = NetworkEra::Win7Aero.default_dimensions();
        let rect = SdfRect::new(20, 20, w, h);
        let canvas_w = (w + 40) as u32;
        let canvas_h = (h + 40) as u32;
        let mut buf = vec![0u8; (canvas_w * canvas_h * 4) as usize];

        render_network_flyout_rgba32(&mut buf, canvas_w, canvas_h, rect, &state);
        assert!(count_non_zero_pixels(&buf) > (w * h / 2) as usize);

        // Aero glass outer border has blue tint.
        let glass_px = pixel_at(&buf, canvas_w, rect.x + 4, rect.y + 40);
        assert!(
            glass_px[2] > glass_px[0] && glass_px[3] > 180,
            "expected blue-tinted Aero glass rim: {glass_px:?}"
        );

        let layout = compute_network_flyout_layout(state.era, rect, state.networks.len());
        // Clicking the third network selects and connects it.
        let row2 = layout.network_rows[2].rect;
        assert_eq!(
            handle_click(&mut state, row2.x + 12, row2.y + 12, rect),
            Some(NetworkFlyoutAction::SelectedNetwork(2))
        );
        assert!(state.networks[2].connected);
        assert!(!state.networks[0].connected);

        // Clicking "Open Network and Sharing Center" link returns the right action.
        let link = layout.link_rect.expect("Win 7 sharing center link");
        assert_eq!(
            handle_click(&mut state, link.x + 10, link.y + 10, rect),
            Some(NetworkFlyoutAction::OpenNetworkAndSharingCenter)
        );
    }

    #[test]
    fn win10_fluent_acrylic_list_and_bottom_tiles() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Win10Fluent);
        let (w, h) = NetworkEra::Win10Fluent.default_dimensions();
        let rect = SdfRect::new(16, 16, w, h);
        let canvas_w = (w + 32) as u32;
        let canvas_h = (h + 32) as u32;
        let mut buf = vec![0u8; (canvas_w * canvas_h * 4) as usize];

        render_network_flyout_rgba32(&mut buf, canvas_w, canvas_h, rect, &state);
        assert!(count_non_zero_pixels(&buf) > (w * h / 2) as usize);

        let layout = compute_network_flyout_layout(state.era, rect, state.networks.len());
        assert_eq!(layout.tiles.len(), 3);
        assert_eq!(layout.tiles[0].id, QuickToggleId::Wifi);
        assert_eq!(layout.tiles[1].id, QuickToggleId::AirplaneMode);
        assert_eq!(layout.tiles[2].id, QuickToggleId::MobileHotspot);

        // Toggle Mobile Hotspot ON.
        let hotspot = layout.tiles[2].rect;
        assert_eq!(
            handle_click(&mut state, hotspot.x + 10, hotspot.y + 10, rect),
            Some(NetworkFlyoutAction::Toggled(QuickToggleId::MobileHotspot, true))
        );
        assert!(state.mobile_hotspot);

        // Enabling Airplane mode turns off Wi-Fi and Mobile hotspot.
        let airplane = layout.tiles[1].rect;
        assert_eq!(
            handle_click(&mut state, airplane.x + 10, airplane.y + 10, rect),
            Some(NetworkFlyoutAction::Toggled(QuickToggleId::AirplaneMode, true))
        );
        assert!(state.airplane_mode);
        assert!(!state.wifi_enabled);
        assert!(!state.mobile_hotspot);

        // Re-enabling Wi-Fi clears Airplane mode.
        let wifi = layout.tiles[0].rect;
        assert_eq!(
            handle_click(&mut state, wifi.x + 10, wifi.y + 10, rect),
            Some(NetworkFlyoutAction::Toggled(QuickToggleId::Wifi, true))
        );
        assert!(state.wifi_enabled);
        assert!(!state.airplane_mode);

        // Clicking "Network & Internet settings" link.
        let link = layout.link_rect.expect("Win 10 settings link");
        assert_eq!(
            handle_click(&mut state, link.x + 10, link.y + 10, rect),
            Some(NetworkFlyoutAction::OpenNetworkSettings)
        );
    }

    #[test]
    fn win11_mica_rounded_card_3x2_tiles_sliders_and_footer() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Win11Mica);
        let (w, h) = NetworkEra::Win11Mica.default_dimensions();
        let rect = SdfRect::new(24, 24, w, h);
        let canvas_w = (w + 48) as u32;
        let canvas_h = (h + 48) as u32;
        let mut buf = vec![0u8; (canvas_w * canvas_h * 4) as usize];

        render_network_flyout_rgba32(&mut buf, canvas_w, canvas_h, rect, &state);
        assert!(count_non_zero_pixels(&buf) > (w * h / 2) as usize);

        // 8px SDF rounded corner: exact corner pixel has much lower alpha than card interior.
        let corner_alpha = pixel_at(&buf, canvas_w, rect.x, rect.y)[3];
        let interior_alpha = pixel_at(&buf, canvas_w, rect.x + 20, rect.y + 20)[3];
        assert!(
            corner_alpha < interior_alpha,
            "expected rounded Win 11 corner (corner_a={corner_alpha}, interior_a={interior_alpha})"
        );

        let layout = compute_network_flyout_layout(state.era, rect, state.networks.len());
        assert_eq!(layout.tiles.len(), 6);
        let expected_ids = [
            QuickToggleId::Wifi,
            QuickToggleId::Bluetooth,
            QuickToggleId::AirplaneMode,
            QuickToggleId::BatterySaver,
            QuickToggleId::NightLight,
            QuickToggleId::Accessibility,
        ];
        for (tile, expected) in layout.tiles.iter().zip(expected_ids.iter()) {
            assert_eq!(tile.id, *expected);
        }

        // Toggle Night Light, Battery Saver, and Accessibility via clicks.
        let night_tile = layout.tiles[4].button_rect;
        assert_eq!(
            handle_click(&mut state, night_tile.x + 10, night_tile.y + 10, rect),
            Some(NetworkFlyoutAction::Toggled(QuickToggleId::NightLight, true))
        );
        assert!(state.night_light);

        let saver_tile = layout.tiles[3].button_rect;
        assert_eq!(
            handle_click(&mut state, saver_tile.x + 10, saver_tile.y + 10, rect),
            Some(NetworkFlyoutAction::Toggled(QuickToggleId::BatterySaver, true))
        );
        assert!(state.battery_saver);

        let a11y_tile = layout.tiles[5].button_rect;
        assert_eq!(
            handle_click(&mut state, a11y_tile.x + 10, a11y_tile.y + 10, rect),
            Some(NetworkFlyoutAction::Toggled(QuickToggleId::Accessibility, true))
        );
        assert!(state.accessibility_enabled);

        // Brightness slider clicks at 0%, ~50%, and 100%.
        let b_slider = layout.brightness_slider.expect("Win 11 brightness slider");
        assert_eq!(
            handle_click(&mut state, b_slider.track_rect.x, b_slider.track_rect.y, rect),
            Some(NetworkFlyoutAction::SetBrightness(0))
        );
        assert_eq!(state.brightness, 0);

        let mid_x = b_slider.track_rect.x + b_slider.track_rect.w / 2;
        assert_eq!(
            handle_click(&mut state, mid_x, b_slider.track_rect.y, rect),
            Some(NetworkFlyoutAction::SetBrightness(50))
        );
        assert_eq!(state.brightness, 50);

        assert_eq!(
            handle_click(
                &mut state,
                b_slider.track_rect.right(),
                b_slider.track_rect.y,
                rect
            ),
            Some(NetworkFlyoutAction::SetBrightness(100))
        );
        assert_eq!(state.brightness, 100);

        // Volume slider click.
        let v_slider = layout.volume_slider.expect("Win 11 volume slider");
        let quarter_x = v_slider.track_rect.x + v_slider.track_rect.w / 4;
        let vol_action = handle_click(&mut state, quarter_x, v_slider.track_rect.y, rect);
        assert!(matches!(vol_action, Some(NetworkFlyoutAction::SetVolume(24..=26))));

        // Battery and Settings gear footer clicks.
        let bat = layout.battery_rect.expect("Win 11 battery pill");
        assert_eq!(
            handle_click(&mut state, bat.x + 8, bat.y + 8, rect),
            Some(NetworkFlyoutAction::OpenPowerSettings)
        );
        let gear = layout.settings_gear_rect.expect("Win 11 settings gear");
        assert_eq!(
            handle_click(&mut state, gear.x + 8, gear.y + 8, rect),
            Some(NetworkFlyoutAction::OpenNetworkSettings)
        );
    }

    #[test]
    fn closed_outside_and_undersized_buffers_are_safe() {
        for era in NetworkEra::ALL {
            let mut state = NetworkFlyoutState::new(era);
            let (w, h) = era.default_dimensions();
            let rect = SdfRect::new(10, 10, w, h);

            // Outside click returns None.
            assert_eq!(handle_click(&mut state, 0, 0, rect), None);

            // Undersized buffer does not panic.
            let mut tiny = vec![0u8; 16];
            render_network_flyout_rgba32(&mut tiny, 64, 64, rect, &state);
            assert_eq!(tiny, vec![0u8; 16]);

            // Closed state skips rendering and clicks.
            state.open = false;
            assert_eq!(handle_click(&mut state, rect.x + 10, rect.y + 10, rect), None);
            let mut buf = vec![0u8; (400 * 440 * 4) as usize];
            render_network_flyout_rgba32(&mut buf, 400, 440, rect, &state);
            assert_eq!(count_non_zero_pixels(&buf), 0);
        }
    }

    fn count_diff_pixels(a: &[u8], b: &[u8]) -> usize {
        a.chunks_exact(4)
            .zip(b.chunks_exact(4))
            .filter(|(pa, pb)| pa != pb)
            .count()
    }

    #[test]
    fn wifi_connect_disconnect_and_ethernet_status_transitions() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Win10Fluent);
        // Default state has both Ethernet (index 1) and Wi-Fi (index 0) connected.
        assert_eq!(state.active_wifi().map(|n| n.name.as_str()), Some("vibeOS-5G"));
        assert_eq!(state.active_ethernet().map(|n| n.name.as_str()), Some("Ethernet"));
        // Primary connection prefers wired Ethernet over Wi-Fi.
        assert_eq!(state.primary_connection().map(|n| n.name.as_str()), Some("Ethernet"));

        // Disconnect Wi-Fi index 0 -> status returns to "Secured", Ethernet remains connected.
        assert!(state.disconnect_network(0));
        assert!(!state.networks[0].connected);
        assert_eq!(state.networks[0].status_line, "Secured");
        assert!(state.active_wifi().is_none());
        assert!(state.active_ethernet().is_some());
        // Disconnecting already-disconnected network returns false.
        assert!(!state.disconnect_network(0));

        // Connect Wi-Fi index 2 ("vibeOS-Guest") -> active_wifi updates cleanly.
        assert!(state.select_network(2));
        assert_eq!(state.active_wifi().map(|n| n.name.as_str()), Some("vibeOS-Guest"));
        assert_eq!(state.networks[2].status_line, "Connected, secured");

        // Disconnect Ethernet -> primary_connection falls back to active Wi-Fi.
        assert!(state.disconnect_network(1));
        assert!(!state.networks[1].connected);
        assert_eq!(state.networks[1].signal_bars, 0);
        assert_eq!(state.networks[1].status_line, "Disconnected");
        assert!(state.active_ethernet().is_none());
        assert_eq!(state.primary_connection().map(|n| n.name.as_str()), Some("vibeOS-Guest"));

        // Reconnect Ethernet -> restores signal_bars to 4 and primary status.
        assert!(state.select_network(1));
        assert!(state.networks[1].connected);
        assert_eq!(state.networks[1].signal_bars, 4);
        assert_eq!(state.primary_connection().map(|n| n.name.as_str()), Some("Ethernet"));
    }

    #[test]
    fn airplane_mode_toggle_updates_radios_and_renders_distinct_chrome_across_eras() {
        for era in [
            NetworkEra::Win7Aero,
            NetworkEra::Win10Fluent,
            NetworkEra::Win11Mica,
        ] {
            let mut state = NetworkFlyoutState::new(era);
            let (w, h) = era.default_dimensions();
            let rect = SdfRect::new(20, 20, w, h);
            let cw = (w + 40) as u32;
            let ch = (h + 40) as u32;
            let mut buf_normal = vec![0u8; (cw * ch * 4) as usize];
            let mut buf_airplane = vec![0u8; (cw * ch * 4) as usize];

            render_network_flyout_rgba32(&mut buf_normal, cw, ch, rect, &state);

            // Toggle Airplane mode ON: turns off Wi-Fi, Bluetooth, Hotspot, and disconnects Wi-Fi
            // while preserving wired Ethernet.
            assert!(state.toggle(QuickToggleId::AirplaneMode));
            assert!(state.airplane_mode);
            assert!(!state.wifi_enabled);
            assert!(!state.bluetooth_enabled);
            assert!(!state.mobile_hotspot);
            assert!(state.active_wifi().is_none());
            assert!(state.active_ethernet().is_some());

            render_network_flyout_rgba32(&mut buf_airplane, cw, ch, rect, &state);
            let diff = count_diff_pixels(&buf_normal, &buf_airplane);
            assert!(
                diff > 200,
                "expected significant visual change when toggling Airplane mode in {era:?} (diff={diff})"
            );
        }
    }

    #[test]
    fn win7_aero_header_and_rows_reflect_ethernet_and_disconnect_state() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Win7Aero);
        let (w, h) = NetworkEra::Win7Aero.default_dimensions();
        let rect = SdfRect::new(16, 16, w, h);
        let cw = (w + 32) as u32;
        let ch = (h + 32) as u32;
        let mut buf_connected = vec![0u8; (cw * ch * 4) as usize];
        let mut buf_disconnected = vec![0u8; (cw * ch * 4) as usize];

        render_network_flyout_rgba32(&mut buf_connected, cw, ch, rect, &state);

        // Disconnect both Wi-Fi and Ethernet so Win 7 VAN header switches to "Not connected".
        assert!(state.disconnect_network(0));
        assert!(state.disconnect_network(1));
        assert!(state.primary_connection().is_none());

        render_network_flyout_rgba32(&mut buf_disconnected, cw, ch, rect, &state);
        assert!(
            count_diff_pixels(&buf_connected, &buf_disconnected) > 150,
            "expected Win 7 Aero header and row chrome to visually update on disconnect"
        );
    }

    #[test]
    fn win11_active_night_light_crescent_and_ethernet_status_card_render_cleanly() {
        let mut state = NetworkFlyoutState::new(NetworkEra::Win11Mica);
        state.toggle(QuickToggleId::NightLight);
        assert!(state.night_light);

        let (w, h) = NetworkEra::Win11Mica.default_dimensions();
        let rect = SdfRect::new(20, 20, w, h);
        let cw = (w + 40) as u32;
        let ch = (h + 40) as u32;
        let mut buf_eth_on = vec![0u8; (cw * ch * 4) as usize];
        render_network_flyout_rgba32(&mut buf_eth_on, cw, ch, rect, &state);

        // Verify the active Night Light tile uses accent blue fill without any dark gray smudge
        // in the moon cutout region (just right of the crescent).
        let layout = compute_network_flyout_layout(state.era, rect, state.networks.len());
        let nl_btn = layout.tiles[4].button_rect;
        let cutout_px = pixel_at(
            &buf_eth_on,
            cw,
            nl_btn.x + (nl_btn.w / 2) + 3,
            nl_btn.y + (nl_btn.h / 2) - 2,
        );
        assert!(
            cutout_px[2] > 200,
            "expected Win 11 accent blue inside active Night Light crescent cutout, got {cutout_px:?}"
        );

        // Disconnecting Ethernet should visually update the Win 11 status strip Ethernet badge.
        assert!(state.disconnect_network(1));
        let mut buf_eth_off = vec![0u8; (cw * ch * 4) as usize];
        render_network_flyout_rgba32(&mut buf_eth_off, cw, ch, rect, &state);
        assert!(
            count_diff_pixels(&buf_eth_on, &buf_eth_off) > 80,
            "expected Win 11 Ethernet status pill to update when Ethernet disconnects"
        );
    }

    #[test]
    fn focus_assist_toggle_and_pairwise_era_rgba32_diffs_with_font_smoothing_raii() {
        use crate::ported::text_render::current_font_smoothing_mode;

        let mut st = NetworkFlyoutState::new(NetworkEra::Win11Mica);
        assert!(!st.focus_assist);
        assert!(st.toggle(QuickToggleId::FocusAssist));
        assert!(st.is_toggle_active(QuickToggleId::FocusAssist));
        assert!(!st.toggle(QuickToggleId::FocusAssist));
        assert!(!st.is_toggle_active(QuickToggleId::FocusAssist));

        let rect = SdfRect::new(16, 16, 320, 320);
        let (cw, ch) = (352u32, 352u32);
        let before_mode = current_font_smoothing_mode();
        let mut frames = Vec::new();
        for era in NetworkEra::ALL {
            let state = NetworkFlyoutState::new(era);
            let mut buf = vec![0u8; (cw * ch * 4) as usize];
            render_network_flyout_rgba32(&mut buf, cw, ch, rect, &state);
            assert_eq!(
                current_font_smoothing_mode(),
                before_mode,
                "font smoothing mode must be restored after rendering {era:?}"
            );
            frames.push((era, buf));
        }

        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                let diff = count_diff_pixels(&frames[i].1, &frames[j].1);
                assert!(
                    diff > 1000,
                    "expected distinct RGBA32 frames between {:?} and {:?}, diff={diff}",
                    frames[i].0,
                    frames[j].0
                );
            }
        }
    }
}
