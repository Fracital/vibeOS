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
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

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

    // Classic [X] close button in title bar.
    if let Some(close_btn) = layout.title_close_rect {
        fill_rect_rgba32(buf, width, height, close_btn, SdfRgba::rgb(212, 208, 200));
        draw_bevel_3d(buf, width, height, close_btn, true);
        draw_text_rgba32(
            buf,
            stride,
            close_btn.x + 4,
            close_btn.y + 3,
            "x",
            [0, 0, 0, 255],
            TextStyle::bold(10.0),
            close_btn.right(),
        );
    }

    // Inset "Connection" group box.
    let group_rect = SdfRect::new(r.x + 10, r.y + 32, (r.w - 20).max(0), 74);
    draw_group_box(buf, width, height, group_rect, "Connection");

    let connected = state.networks.iter().any(|n| n.connected) && !state.airplane_mode;
    let status_text = if connected {
        "Status: Connected"
    } else {
        "Status: Disconnected"
    };
    let text_x = group_rect.x + 12;
    let max_x = group_rect.right() - 10;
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
        "Network: vibeOS LAN / Internet access",
        [0, 0, 0, 255],
        TextStyle::regular(11.0),
        max_x,
    );
    draw_text_rgba32(
        buf,
        stride,
        text_x,
        group_rect.y + 52,
        "Speed: 1.0 Gbps",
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
            }
            let fg = if selected {
                [255, 255, 255, 255]
            } else {
                [0, 0, 0, 255]
            };
            let line = format!("{} ({})", net.name, net.status_line);
            draw_text_rgba32(
                buf,
                stride,
                row.rect.x + 6,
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

    // DWM Aero elevation shadow and translucent glass outer border.
    draw_elevation_shadow_rgba32(buf, width, height, r, outer_radii, ElevationPreset::Win7AeroWindow);
    fill_rounded_rect_sdf_rgba32(buf, width, height, r, outer_radii, SdfRgba::new(186, 216, 242, 232));
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        outer_radii,
        1.0,
        SdfRgba::new(45, 76, 112, 220),
    );
    let inner_rim = SdfRect::new(r.x + 1, r.y + 1, (r.w - 2).max(0), (r.h - 2).max(0));
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        inner_rim,
        CornerRadii::uniform((WIN7_AERO_CORNER_RADIUS - 1.0).max(0.0)),
        1.0,
        SdfRgba::new(255, 255, 255, 175),
    );

    // Inner white VAN client card.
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
        SdfRgba::rgb(176, 194, 214),
    );

    // Header: "Currently connected to:" + "vibeOS LAN / Internet access".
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

    // Active LAN/Internet summary row.
    draw_ethernet_icon(
        buf,
        width,
        height,
        client.x + 14,
        client.y + 34,
        SdfRgba::rgb(34, 102, 178),
    );
    draw_text_rgba32(
        buf,
        stride,
        client.x + 40,
        client.y + 30,
        "vibeOS LAN",
        [0, 0, 0, 255],
        TextStyle::bold(12.0),
        client.right() - 10,
    );
    draw_text_rgba32(
        buf,
        stride,
        client.x + 40,
        client.y + 46,
        "Internet access",
        [72, 86, 104, 255],
        TextStyle::regular(11.0),
        client.right() - 10,
    );

    // Divider and Wireless Network Connection section header.
    let sep_y = client.y + 72;
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(client.x + 8, sep_y, (client.w - 16).max(0), 1),
        SdfRgba::rgb(218, 228, 240),
    );
    draw_text_rgba32(
        buf,
        stride,
        client.x + 10,
        sep_y + 8,
        "Wireless Network Connection",
        [30, 57, 91, 255],
        TextStyle::bold(11.0),
        client.right() - 10,
    );

    // Selectable network rows with Aero selection highlight and green Wi-Fi signal bars.
    for row in &layout.network_rows {
        if let Some(net) = state.networks.get(row.index) {
            let selected = row.index == state.selected_network;
            if selected {
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    width,
                    height,
                    row.rect,
                    CornerRadii::uniform(3.0),
                    SdfRgba::rgb(217, 236, 255),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    width,
                    height,
                    row.rect,
                    CornerRadii::uniform(3.0),
                    1.0,
                    SdfRgba::rgb(132, 188, 244),
                );
            }

            draw_text_rgba32(
                buf,
                stride,
                row.rect.x + 10,
                row.rect.y + 7,
                &net.name,
                [0, 0, 0, 255],
                TextStyle::bold(11.0),
                row.rect.right() - 46,
            );
            draw_text_rgba32(
                buf,
                stride,
                row.rect.x + 10,
                row.rect.y + 23,
                &net.status_line,
                [76, 88, 102, 255],
                TextStyle::regular(10.0),
                row.rect.right() - 46,
            );

            let bars_x = row.rect.right() - 30;
            let bars_y = row.rect.y + 12;
            let active_bars = if state.wifi_enabled || net.kind == NetworkKind::Ethernet {
                net.signal_bars
            } else {
                0
            };
            draw_wifi_signal_bars(
                buf,
                width,
                height,
                bars_x,
                bars_y,
                active_bars,
                SdfRgba::rgb(46, 168, 56),
                SdfRgba::rgb(196, 204, 214),
            );
        }
    }

    // Bottom Aero footer strip with "Open Network and Sharing Center" link.
    let footer_h = 34;
    let footer_rect = SdfRect::new(
        client.x + 1,
        client.bottom() - footer_h,
        (client.w - 2).max(0),
        footer_h - 1,
    );
    fill_rect_rgba32(buf, width, height, footer_rect, SdfRgba::rgb(241, 245, 251));
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(footer_rect.x, footer_rect.y, footer_rect.w, 1),
        SdfRgba::rgb(214, 223, 236),
    );
    if let Some(link) = layout.link_rect {
        draw_text_rgba32(
            buf,
            stride,
            link.x + 4,
            link.y + 6,
            "Open Network and Sharing Center",
            [0, 102, 204, 255],
            TextStyle::regular(11.0),
            link.right(),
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

    // Sharp 0px dark Acrylic backdrop + Fluent drop shadow + 1px hairline border.
    draw_elevation_shadow_rgba32(
        buf,
        width,
        height,
        r,
        CornerRadii::ZERO,
        ElevationPreset::Win10FluentMenu,
    );
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        CornerRadii::ZERO,
        SdfRgba::new(31, 31, 31, 240),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        CornerRadii::ZERO,
        1.0,
        SdfRgba::new(255, 255, 255, 28),
    );

    // Fluent Acrylic network list rows.
    for row in &layout.network_rows {
        if let Some(net) = state.networks.get(row.index) {
            let selected = row.index == state.selected_network;
            let fill = if selected {
                SdfRgba::new(255, 255, 255, 26)
            } else if net.connected {
                SdfRgba::new(255, 255, 255, 14)
            } else {
                SdfRgba::new(255, 255, 255, 6)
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
                    SdfRgba::new(0, 120, 212, 200),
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
                        icon_x,
                        icon_y,
                        if net.connected {
                            SdfRgba::rgb(96, 205, 255)
                        } else {
                            SdfRgba::rgb(176, 176, 176)
                        },
                    );
                }
                NetworkKind::Wifi => {
                    let bars = if state.wifi_enabled { net.signal_bars } else { 0 };
                    draw_wifi_signal_bars(
                        buf,
                        width,
                        height,
                        icon_x,
                        icon_y,
                        bars,
                        if net.connected {
                            SdfRgba::rgb(0, 120, 212)
                        } else {
                            SdfRgba::rgb(228, 228, 228)
                        },
                        SdfRgba::rgb(88, 88, 88),
                    );
                }
            }

            let text_x = row.rect.x + 48;
            draw_text_rgba32(
                buf,
                stride,
                text_x,
                row.rect.y + 12,
                &net.name,
                [255, 255, 255, 255],
                TextStyle::bold(13.0),
                row.rect.right() - 12,
            );
            draw_text_rgba32(
                buf,
                stride,
                text_x,
                row.rect.y + 32,
                &net.status_line,
                [188, 188, 188, 255],
                TextStyle::regular(11.0),
                row.rect.right() - 12,
            );
        }
    }

    // "Network & Internet settings" accent link.
    if let Some(link) = layout.link_rect {
        fill_rect_rgba32(
            buf,
            width,
            height,
            SdfRect::new(r.x + 12, link.y - 8, (r.w - 24).max(0), 1),
            SdfRgba::new(255, 255, 255, 24),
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
        let bg = if active {
            SdfRgba::rgb(0, 120, 212)
        } else {
            SdfRgba::new(62, 62, 62, 224)
        };
        fill_rounded_rect_sdf_rgba32(buf, width, height, tile.rect, CornerRadii::ZERO, bg);
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            tile.rect,
            CornerRadii::ZERO,
            1.0,
            SdfRgba::new(255, 255, 255, if active { 64 } else { 28 }),
        );

        let glyph_fg = SdfRgba::rgb(255, 255, 255);
        draw_toggle_glyph(
            buf,
            width,
            height,
            tile.id,
            tile.rect.x + 10,
            tile.rect.y + 10,
            glyph_fg,
        );

        draw_text_rgba32(
            buf,
            stride,
            tile.rect.x + 8,
            tile.rect.bottom() - 18,
            tile.id.label(),
            [255, 255, 255, 255],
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

    // DirectComposition elevation shadow + 8px SDF rounded Mica card surface.
    draw_elevation_shadow_rgba32(buf, width, height, r, card_radii, ElevationPreset::Win11MenuFlyout);
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        r,
        card_radii,
        SdfRgba::new(36, 36, 40, 244),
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
        SdfRgba::new(24, 24, 28, 224),
    );
    fill_rect_rgba32(
        buf,
        width,
        height,
        SdfRect::new(r.x + 1, footer_rect.y, (r.w - 2).max(0), 1),
        SdfRgba::new(255, 255, 255, 18),
    );

    // Outer 1px WinUI 3 inside border.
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
        let btn_bg = if active {
            SdfRgba::rgb(96, 205, 255)
        } else {
            SdfRgba::new(255, 255, 255, 18)
        };
        fill_rounded_rect_sdf_rgba32(buf, width, height, tile.button_rect, tile_radii, btn_bg);
        stroke_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            tile.button_rect,
            tile_radii,
            1.0,
            if active {
                SdfRgba::new(255, 255, 255, 48)
            } else {
                SdfRgba::new(255, 255, 255, 22)
            },
        );

        let glyph_color = if active {
            SdfRgba::rgb(12, 18, 24)
        } else {
            SdfRgba::rgb(240, 240, 244)
        };
        let gx = tile.button_rect.x + (tile.button_rect.w - 18) / 2;
        let gy = tile.button_rect.y + (tile.button_rect.h - 14) / 2;
        draw_toggle_glyph(buf, width, height, tile.id, gx, gy, glyph_color);

        // Centered caption under the tile button.
        let label = tile.id.label();
        let style = TextStyle::regular(11.0);
        let tw = measure_text_px(label, style);
        let lx = tile.rect.x + ((tile.rect.w - tw) / 2).max(0);
        let ly = tile.button_rect.bottom() + 5;
        draw_text_rgba32(
            buf,
            stride,
            lx,
            ly,
            label,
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

    // Footer battery indicator.
    if let Some(bat) = layout.battery_rect {
        draw_battery_icon(
            buf,
            width,
            height,
            bat.x + 4,
            bat.y + 8,
            state.battery_percent,
            SdfRgba::rgb(236, 236, 240),
        );
        let bat_text = format!("{}%", state.battery_percent.min(100));
        draw_text_rgba32(
            buf,
            stride,
            bat.x + 28,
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
        SdfRgba::new(255, 255, 255, 64),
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

    // Circular WinUI 3 slider thumb (16x16 outer ring + 10x10 accent core).
    let thumb_cx = track.x + fill_w;
    let thumb_cy = track.y + track.h / 2;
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
        SdfRgba::new(255, 255, 255, 56),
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
    for i in 0..4u8 {
        let bar_h = 4 + (i as i32) * 3;
        let bx = x + (i as i32) * 5;
        let by = y + (13 - bar_h);
        let color = if i < active { active_color } else { inactive_color };
        fill_rect_rgba32(buf, width, height, SdfRect::new(bx, by, 3, bar_h), color);
    }
}

fn draw_ethernet_icon(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    // Monitor bezel + stand + network cable baseline.
    let screen = SdfRect::new(x + 1, y, 14, 10);
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        screen,
        CornerRadii::ZERO,
        1.5,
        color,
    );
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 7, y + 10, 2, 3), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 3, y + 13, 10, 2), color);
}

fn draw_toggle_glyph(
    buf: &mut [u8],
    width: u32,
    height: u32,
    id: QuickToggleId,
    x: i32,
    y: i32,
    color: SdfRgba,
) {
    match id {
        QuickToggleId::Wifi => {
            draw_wifi_signal_bars(buf, width, height, x, y, 4, color, color);
        }
        QuickToggleId::Bluetooth => {
            // Vertical spine + two diagonal chevrons forming the Bluetooth rune.
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 8, y, 2, 14), color);
            for d in 0..4 {
                fill_rect_rgba32(buf, width, height, SdfRect::new(x + 10 + d, y + 1 + d, 2, 2), color);
                fill_rect_rgba32(buf, width, height, SdfRect::new(x + 13 - d, y + 4 + d, 2, 2), color);
                fill_rect_rgba32(buf, width, height, SdfRect::new(x + 10 + d, y + 7 + d, 2, 2), color);
                fill_rect_rgba32(buf, width, height, SdfRect::new(x + 13 - d, y + 10 + d, 2, 2), color);
            }
        }
        QuickToggleId::AirplaneMode => {
            // Fuselage + swept wings + tail stabilizer.
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 2, y + 6, 14, 2), color);
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 7, y + 1, 3, 12), color);
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 2, y + 3, 2, 8), color);
        }
        QuickToggleId::BatterySaver => {
            draw_battery_icon(buf, width, height, x, y + 2, 75, color);
        }
        QuickToggleId::NightLight => {
            // Crescent moon silhouette.
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 2, y + 1, 12, 12),
                CornerRadii::uniform(6.0),
                color,
            );
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 7, y + 1, 9, 10),
                CornerRadii::uniform(4.5),
                SdfRgba::new(36, 36, 40, 210),
            );
        }
        QuickToggleId::Accessibility => {
            // Head + outstretched arms + legs.
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 7, y, 4, 4),
                CornerRadii::uniform(2.0),
                color,
            );
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 3, y + 5, 12, 2), color);
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 8, y + 5, 2, 5), color);
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 6, y + 10, 2, 4), color);
            fill_rect_rgba32(buf, width, height, SdfRect::new(x + 10, y + 10, 2, 4), color);
        }
        QuickToggleId::MobileHotspot => {
            // Central dot + two concentric signal brackets.
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 7, y + 5, 4, 4),
                CornerRadii::uniform(2.0),
                color,
            );
            stroke_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                SdfRect::new(x + 3, y + 1, 12, 12),
                CornerRadii::uniform(6.0),
                1.5,
                color,
            );
        }
    }
}

fn draw_sun_icon(buf: &mut [u8], width: u32, height: u32, x: i32, y: i32, color: SdfRgba) {
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        SdfRect::new(x + 4, y + 4, 8, 8),
        CornerRadii::uniform(4.0),
        color,
    );
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 7, y, 2, 3), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 7, y + 13, 2, 3), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x, y + 7, 3, 2), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 13, y + 7, 3, 2), color);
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
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 1, y + 5, 4, 6), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 5, y + 3, 3, 10), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 8, y + 2, 2, 12), color);
    if active {
        fill_rect_rgba32(buf, width, height, SdfRect::new(x + 12, y + 5, 1, 6), color);
        fill_rect_rgba32(buf, width, height, SdfRect::new(x + 14, y + 3, 1, 10), color);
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
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        SdfRect::new(x + 2, y + 2, 10, 10),
        CornerRadii::uniform(5.0),
        2.0,
        color,
    );
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 6, y, 2, 3), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 6, y + 11, 2, 3), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x, y + 6, 3, 2), color);
    fill_rect_rgba32(buf, width, height, SdfRect::new(x + 11, y + 6, 3, 2), color);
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
    let border = SdfRect::new(rect.x, rect.y + 5, rect.w, (rect.h - 5).max(0));
    stroke_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        border,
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
}
