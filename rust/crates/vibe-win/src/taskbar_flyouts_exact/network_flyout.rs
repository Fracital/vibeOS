//! Network / Wi-Fi Flyout (`NetworkFlyout`).

use super::{Rect, WindowsEdition};

/// Wi-Fi security protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WifiSecurity {
    Open,
    Wep,
    Wpa2Personal,
    Wpa3Personal,
    Wpa2Enterprise,
}

impl WifiSecurity {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::Wep => "WEP",
            Self::Wpa2Personal => "WPA2-Personal",
            Self::Wpa3Personal => "WPA3-Personal",
            Self::Wpa2Enterprise => "WPA2-Enterprise",
        }
    }

    pub const fn is_secured(self) -> bool {
        !matches!(self, Self::Open)
    }
}

/// Connection state of a Wi-Fi network.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WifiConnectionState {
    #[default]
    Available,
    Connecting,
    Connected,
    Failed,
}

/// Wired Ethernet adapter state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EthernetAdapter {
    pub name: String,
    pub connected: bool,
    pub speed_mbps: u32,
    pub ipv4: String,
}

impl Default for EthernetAdapter {
    fn default() -> Self {
        Self {
            name: "Ethernet (vibeDOS Virtual NIC)".to_string(),
            connected: true,
            speed_mbps: 1000,
            ipv4: "10.0.2.15".to_string(),
        }
    }
}

/// Single Wi-Fi network entry shown in the Network flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WifiNetwork {
    pub ssid: String,
    /// Signal strength `0..=4` bars.
    pub signal_bars: u8,
    pub security: WifiSecurity,
    pub state: WifiConnectionState,
    pub auto_connect: bool,
    pub band_label: String,
}

impl WifiNetwork {
    pub fn new(
        ssid: impl Into<String>,
        signal_bars: u8,
        security: WifiSecurity,
        band_label: impl Into<String>,
    ) -> Self {
        Self {
            ssid: ssid.into(),
            signal_bars: signal_bars.min(4),
            security,
            state: WifiConnectionState::Available,
            auto_connect: true,
            band_label: band_label.into(),
        }
    }
}

/// Tray network icon derived from active connection and airplane mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkTrayIcon {
    Airplane,
    Ethernet,
    WifiBars(u8),
    Disconnected,
}

/// Network / Wi-Fi system tray flyout controller.
#[derive(Debug, Clone)]
pub struct NetworkFlyout {
    pub edition: WindowsEdition,
    pub is_open: bool,
    pub ethernet: EthernetAdapter,
    pub wifi_enabled: bool,
    wifi_before_airplane: bool,
    pub airplane_mode: bool,
    pub mobile_hotspot: bool,
    pub networks: Vec<WifiNetwork>,
}

impl NetworkFlyout {
    pub fn new(edition: WindowsEdition) -> Self {
        let mut home = WifiNetwork::new("vibeOS-5G", 4, WifiSecurity::Wpa3Personal, "5 GHz");
        home.state = WifiConnectionState::Connected;

        Self {
            edition,
            is_open: false,
            ethernet: EthernetAdapter::default(),
            wifi_enabled: true,
            wifi_before_airplane: true,
            airplane_mode: false,
            mobile_hotspot: false,
            networks: vec![
                home,
                WifiNetwork::new("WASM-Lab-WiFi", 3, WifiSecurity::Wpa2Personal, "5 GHz"),
                WifiNetwork::new("CoffeeShop_Guest", 2, WifiSecurity::Open, "2.4 GHz"),
                WifiNetwork::new("NeighborNet", 1, WifiSecurity::Wpa2Personal, "2.4 GHz"),
            ],
        }
    }

    pub fn open(&mut self) {
        self.is_open = true;
    }

    pub fn close(&mut self) {
        self.is_open = false;
    }

    pub fn toggle(&mut self) {
        self.is_open = !self.is_open;
    }

    pub fn set_ethernet_connected(&mut self, connected: bool) {
        self.ethernet.connected = connected;
    }

    pub fn connected_wifi(&self) -> Option<&WifiNetwork> {
        self.networks
            .iter()
            .find(|n| n.state == WifiConnectionState::Connected)
    }

    /// Initiates connection to a Wi-Fi SSID (fails if Airplane mode is on or Wi-Fi is disabled).
    pub fn connect_wifi(&mut self, ssid: &str) -> bool {
        if self.airplane_mode || !self.wifi_enabled {
            return false;
        }
        if !self.networks.iter().any(|n| n.ssid == ssid) {
            return false;
        }
        for net in &mut self.networks {
            if net.ssid == ssid {
                net.state = WifiConnectionState::Connected;
            } else if matches!(
                net.state,
                WifiConnectionState::Connected | WifiConnectionState::Connecting
            ) {
                net.state = WifiConnectionState::Available;
            }
        }
        true
    }

    /// Disconnects any active Wi-Fi network.
    pub fn disconnect_wifi(&mut self) {
        for net in &mut self.networks {
            if matches!(
                net.state,
                WifiConnectionState::Connected | WifiConnectionState::Connecting
            ) {
                net.state = WifiConnectionState::Available;
            }
        }
    }

    /// Toggles Wi-Fi radio. Cannot enable while Airplane mode is active unless airplane mode is cleared.
    pub fn toggle_wifi(&mut self) -> bool {
        if self.airplane_mode {
            return false;
        }
        self.wifi_enabled = !self.wifi_enabled;
        if !self.wifi_enabled {
            self.disconnect_wifi();
            self.mobile_hotspot = false;
        }
        self.wifi_enabled
    }

    /// Toggles Airplane mode. Turning on disables Wi-Fi & Mobile Hotspot; turning off restores previous Wi-Fi state.
    pub fn toggle_airplane_mode(&mut self) -> bool {
        self.airplane_mode = !self.airplane_mode;
        if self.airplane_mode {
            self.wifi_before_airplane = self.wifi_enabled;
            self.wifi_enabled = false;
            self.mobile_hotspot = false;
            self.disconnect_wifi();
        } else {
            self.wifi_enabled = self.wifi_before_airplane;
        }
        self.airplane_mode
    }

    /// Toggles Mobile hotspot (blocked while Airplane mode is on or Wi-Fi is off).
    pub fn toggle_mobile_hotspot(&mut self) -> bool {
        if self.airplane_mode || !self.wifi_enabled {
            self.mobile_hotspot = false;
            return false;
        }
        self.mobile_hotspot = !self.mobile_hotspot;
        self.mobile_hotspot
    }

    /// Computes the active tray icon state.
    pub fn tray_icon(&self) -> NetworkTrayIcon {
        if self.airplane_mode {
            return NetworkTrayIcon::Airplane;
        }
        if self.ethernet.connected {
            return NetworkTrayIcon::Ethernet;
        }
        if self.wifi_enabled {
            if let Some(net) = self.connected_wifi() {
                return NetworkTrayIcon::WifiBars(net.signal_bars);
            }
        }
        NetworkTrayIcon::Disconnected
    }

    /// Computes anchored flyout bounding rect.
    pub fn popup_rect(&self, monitor: Rect, taskbar_rect: Rect) -> Rect {
        let width = 360;
        let height = 420;
        let x = (monitor.right() - width - 12).max(monitor.x + 4);
        let y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
            (taskbar_rect.y - height - 12).max(monitor.y + 4)
        } else {
            (taskbar_rect.bottom() + 12).min(monitor.bottom() - height - 4)
        };
        Rect::new(x, y, width, height)
    }
}
