//! Zero-dependency Rust `wlanapi.dll` (Wi-Fi) and `bluetoothapis.dll` (Bluetooth Classic + BLE GATT)
//! subsystem for vibeOS.
//!
//! All APIs are deterministic, dependency-free, and compatible with both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::BTreeMap;
use std::fmt;

// ============================================================================
// Common Win32 Error Codes
// ============================================================================

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_NOT_READY: u32 = 21;
pub const ERROR_GEN_FAILURE: u32 = 31;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const ERROR_NOT_FOUND: u32 = 1168;

// ============================================================================
// wlanapi.dll - Native Wi-Fi API
// ============================================================================

pub const WLAN_API_VERSION_1_0: u32 = 1;
pub const WLAN_API_VERSION_2_0: u32 = 2;

pub const WLAN_AVAILABLE_NETWORK_CONNECTED: u32 = 0x0000_0001;
pub const WLAN_AVAILABLE_NETWORK_HAS_PROFILE: u32 = 0x0000_0002;
pub const WLAN_AVAILABLE_NETWORK_CONSOLE_USER_PROFILE: u32 = 0x0000_0004;

pub const WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES: u32 = 0x0000_0001;
pub const WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_MANUAL_HIDDEN_PROFILES: u32 = 0x0000_0002;

pub const WLAN_PROFILE_GROUP_POLICY: u32 = 0x0000_0001;
pub const WLAN_PROFILE_USER: u32 = 0x0000_0002;
pub const WLAN_PROFILE_GET_PLAINTEXT_KEY: u32 = 0x0000_0004;

/// Default GUID for the virtual `vibeOS Wi-Fi 6E` network interface.
pub const VIBEOS_WIFI_6E_GUID: WlanGuid = WlanGuid([
    0x76, 0x69, 0x62, 0x65, 0x00, 0x06, 0x45, 0x11, 0x80, 0x21, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
]);

/// 128-bit GUID identifying a WLAN interface.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WlanGuid(pub [u8; 16]);

impl fmt::Display for WlanGuid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let b = &self.0;
        write!(
            f,
            "{{{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}}}",
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
            b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
        )
    }
}

/// Opaque client handle returned by `WlanOpenHandle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WlanHandle(pub u32);

/// `WLAN_INTERFACE_STATE` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WlanInterfaceState {
    NotReady = 0,
    Connected = 1,
    AdHocNetworkFormed = 2,
    Disconnecting = 3,
    Disconnected = 4,
    Associating = 5,
    Discovering = 6,
    Authenticating = 7,
}

/// `DOT11_BSS_TYPE` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dot11BssType {
    Infrastructure = 1,
    Independent = 2,
    Any = 3,
}

/// `DOT11_PHY_TYPE` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dot11PhyType {
    Unknown = 0,
    Fhss = 1,
    Dsss = 2,
    IrBaseband = 3,
    Ofdm = 4,
    HrDsss = 5,
    Erp = 6,
    Ht = 7,
    Vht = 8,
    Dmg = 9,
    /// 802.11ax (Wi-Fi 6 / Wi-Fi 6E).
    He = 10,
    /// 802.11be (Wi-Fi 7).
    Eht = 11,
}

/// `DOT11_AUTH_ALGORITHM` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dot11AuthAlgorithm {
    Open80211 = 1,
    SharedKey80211 = 2,
    Wpa = 3,
    WpaPsk = 4,
    WpaNone = 5,
    Rsna = 6,
    /// WPA2-Personal (PSK).
    RsnaPsk = 7,
    /// WPA3-Enterprise.
    Wpa3 = 8,
    /// WPA3-Personal (Simultaneous Authentication of Equals).
    Wpa3Sae = 9,
    /// Opportunistic Wireless Encryption.
    Owe = 10,
    /// WPA3-Enterprise 192-bit.
    Wpa3Ent192 = 11,
}

impl Dot11AuthAlgorithm {
    pub fn as_xml_str(self) -> &'static str {
        match self {
            Self::Open80211 => "open",
            Self::SharedKey80211 => "shared",
            Self::Wpa => "WPA",
            Self::WpaPsk => "WPAPSK",
            Self::WpaNone => "WPANone",
            Self::Rsna => "WPA2",
            Self::RsnaPsk => "WPA2PSK",
            Self::Wpa3 => "WPA3",
            Self::Wpa3Sae => "WPA3SAE",
            Self::Owe => "OWE",
            Self::Wpa3Ent192 => "WPA3ENT192",
        }
    }

    pub fn from_xml_str(s: &str) -> Option<Self> {
        match s.trim() {
            "open" | "OPEN" => Some(Self::Open80211),
            "shared" | "SHARED" => Some(Self::SharedKey80211),
            "WPA" => Some(Self::Wpa),
            "WPAPSK" => Some(Self::WpaPsk),
            "WPANone" => Some(Self::WpaNone),
            "WPA2" => Some(Self::Rsna),
            "WPA2PSK" => Some(Self::RsnaPsk),
            "WPA3" => Some(Self::Wpa3),
            "WPA3SAE" => Some(Self::Wpa3Sae),
            "OWE" => Some(Self::Owe),
            "WPA3ENT192" => Some(Self::Wpa3Ent192),
            _ => None,
        }
    }

    pub fn requires_key(self) -> bool {
        !matches!(self, Self::Open80211 | Self::Owe)
    }
}

/// `DOT11_CIPHER_ALGORITHM` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dot11CipherAlgorithm {
    None = 0x00,
    Wep40 = 0x01,
    Tkip = 0x02,
    Ccmp = 0x04,
    Wep104 = 0x05,
    Gcmp = 0x08,
    Gcmp256 = 0x09,
    Wep = 0x101,
}

impl Dot11CipherAlgorithm {
    pub fn as_xml_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Wep40 | Self::Wep104 | Self::Wep => "WEP",
            Self::Tkip => "TKIP",
            Self::Ccmp => "AES",
            Self::Gcmp => "GCMP",
            Self::Gcmp256 => "GCMP256",
        }
    }

    pub fn from_xml_str(s: &str) -> Option<Self> {
        match s.trim() {
            "none" | "NONE" => Some(Self::None),
            "WEP" => Some(Self::Wep),
            "TKIP" => Some(Self::Tkip),
            "AES" | "CCMP" => Some(Self::Ccmp),
            "GCMP" => Some(Self::Gcmp),
            "GCMP256" => Some(Self::Gcmp256),
            _ => None,
        }
    }
}

/// `WLAN_CONNECTION_MODE` enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WlanConnectionMode {
    Profile = 0,
    TemporaryProfile = 1,
    DiscoverySecure = 2,
    DiscoveryUnsecure = 3,
    Auto = 4,
    Invalid = 5,
}

/// Parameters passed to `WlanConnect`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WlanConnectionParameters {
    pub connection_mode: WlanConnectionMode,
    pub profile: Option<String>,
    pub ssid: Option<String>,
    pub bss_type: Dot11BssType,
    pub flags: u32,
}

/// `WLAN_INTERFACE_INFO` plus link telemetry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WlanInterfaceInfo {
    pub interface_guid: WlanGuid,
    pub description: String,
    pub state: WlanInterfaceState,
    pub mac_address: [u8; 6],
    pub phy_type: Dot11PhyType,
    pub channel: u32,
    pub rx_rate_kbps: u32,
    pub tx_rate_kbps: u32,
    pub connected_ssid: Option<String>,
    pub connected_profile: Option<String>,
    pub scan_count: u64,
}

/// `WLAN_AVAILABLE_NETWORK` entry returned by `WlanGetAvailableNetworkList`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WlanAvailableNetwork {
    pub profile_name: String,
    pub ssid: String,
    pub bss_type: Dot11BssType,
    pub number_of_bssids: u32,
    pub network_connectable: bool,
    pub not_connectable_reason: u32,
    pub phy_types: Vec<Dot11PhyType>,
    /// Signal quality mapped to 0..=100 per Win32 `WLAN_SIGNAL_QUALITY`.
    pub signal_quality: u32,
    /// Received signal strength indicator in dBm (typically -100 to -30).
    pub rssi_dbm: i32,
    pub security_enabled: bool,
    pub default_auth: Dot11AuthAlgorithm,
    pub default_cipher: Dot11CipherAlgorithm,
    pub flags: u32,
    /// Center frequency in MHz (2412..2484, 5180..5825, 5955..7115).
    pub frequency_mhz: u32,
}

/// Stored Wi-Fi XML profile metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WlanProfile {
    pub name: String,
    pub ssid: String,
    pub auth: Dot11AuthAlgorithm,
    pub cipher: Dot11CipherAlgorithm,
    pub passphrase: Option<String>,
    pub auto_connect: bool,
    pub xml: String,
    pub flags: u32,
}

/// Asynchronous WLAN notification queued for clients.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WlanNotification {
    ScanComplete {
        interface_guid: WlanGuid,
        network_count: usize,
    },
    ConnectionStart {
        interface_guid: WlanGuid,
        ssid: String,
    },
    ConnectionComplete {
        interface_guid: WlanGuid,
        ssid: String,
        profile_name: String,
    },
    Disconnected {
        interface_guid: WlanGuid,
        ssid: String,
    },
    ProfileChange {
        interface_guid: WlanGuid,
        profile_name: String,
    },
}

/// Error type for `WlanApi` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WlanError {
    InvalidHandle,
    InvalidParameter(String),
    InterfaceNotFound,
    NetworkNotFound(String),
    ProfileNotFound(String),
    ProfileAlreadyExists(String),
    InvalidProfileXml(String),
    AuthenticationFailed(String),
    NotConnected,
}

impl WlanError {
    pub fn win32_code(&self) -> u32 {
        match self {
            Self::InvalidHandle => ERROR_INVALID_HANDLE,
            Self::InvalidParameter(_) | Self::InvalidProfileXml(_) => ERROR_INVALID_PARAMETER,
            Self::InterfaceNotFound
            | Self::NetworkNotFound(_)
            | Self::ProfileNotFound(_) => ERROR_NOT_FOUND,
            Self::ProfileAlreadyExists(_) => ERROR_ALREADY_EXISTS,
            Self::AuthenticationFailed(_) => ERROR_ACCESS_DENIED,
            Self::NotConnected => ERROR_NOT_READY,
        }
    }
}

/// Convert RSSI in dBm to Win32 `WLAN_SIGNAL_QUALITY` (0..=100).
///
/// Windows maps -100 dBm to 0 and -50 dBm (or stronger) to 100 linearly.
pub fn rssi_to_signal_quality(rssi_dbm: i32) -> u32 {
    if rssi_dbm <= -100 {
        0
    } else if rssi_dbm >= -50 {
        100
    } else {
        ((rssi_dbm + 100) * 2) as u32
    }
}

/// Build a Windows `<WLANProfile>` XML document.
pub fn build_wlan_profile_xml(
    name: &str,
    ssid: &str,
    auth: Dot11AuthAlgorithm,
    cipher: Dot11CipherAlgorithm,
    key: Option<&str>,
    auto_connect: bool,
) -> String {
    let conn_mode = if auto_connect { "auto" } else { "manual" };
    let key_block = match key {
        Some(k) if auth.requires_key() => format!(
            "\n            <sharedKey>\n                <keyType>passPhrase</keyType>\n                <protected>false</protected>\n                <keyMaterial>{}</keyMaterial>\n            </sharedKey>",
            escape_xml(k)
        ),
        _ => String::new(),
    };
    format!(
        "<?xml version=\"1.0\"?>\n<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\n    <name>{}</name>\n    <SSIDConfig>\n        <SSID>\n            <name>{}</name>\n        </SSID>\n    </SSIDConfig>\n    <connectionType>ESS</connectionType>\n    <connectionMode>{}</connectionMode>\n    <MSM>\n        <security>\n            <authEncryption>\n                <authentication>{}</authentication>\n                <encryption>{}</encryption>\n                <useOneX>false</useOneX>\n            </authEncryption>{}\n        </security>\n    </MSM>\n</WLANProfile>",
        escape_xml(name),
        escape_xml(ssid),
        conn_mode,
        auth.as_xml_str(),
        cipher.as_xml_str(),
        key_block,
    )
}

fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn unescape_xml(input: &str) -> String {
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(unescape_xml(xml[start..end].trim()))
}

fn mask_key_material_xml(xml: &str) -> String {
    let open = "<keyMaterial>";
    let close = "</keyMaterial>";
    if let Some(start) = xml.find(open) {
        let content_start = start + open.len();
        if let Some(rel_end) = xml[content_start..].find(close) {
            let end = content_start + rel_end;
            let mut masked = String::with_capacity(xml.len() + 16);
            masked.push_str(&xml[..content_start]);
            masked.push_str("01000000D08C9DDF0115D1118C7A00C04FC297EB");
            masked.push_str(&xml[end..]);
            return masked.replace("<protected>false</protected>", "<protected>true</protected>");
        }
    }
    xml.to_string()
}

fn parse_wlan_profile_xml(xml: &str, flags: u32) -> Result<WlanProfile, WlanError> {
    if !xml.contains("<WLANProfile") || !xml.contains("</WLANProfile>") {
        return Err(WlanError::InvalidProfileXml(
            "missing WLANProfile root element".to_string(),
        ));
    }
    let name = extract_xml_tag(xml, "name")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| WlanError::InvalidProfileXml("missing profile <name>".to_string()))?;

    let ssid = if let Some(ssid_pos) = xml.find("<SSID>") {
        extract_xml_tag(&xml[ssid_pos..], "name").unwrap_or_else(|| name.clone())
    } else {
        name.clone()
    };

    let auth_str = extract_xml_tag(xml, "authentication").unwrap_or_else(|| "open".to_string());
    let auth = Dot11AuthAlgorithm::from_xml_str(&auth_str).ok_or_else(|| {
        WlanError::InvalidProfileXml(format!("unsupported authentication '{}'", auth_str))
    })?;

    let cipher_str = extract_xml_tag(xml, "encryption").unwrap_or_else(|| "none".to_string());
    let cipher = Dot11CipherAlgorithm::from_xml_str(&cipher_str).ok_or_else(|| {
        WlanError::InvalidProfileXml(format!("unsupported encryption '{}'", cipher_str))
    })?;

    let passphrase = extract_xml_tag(xml, "keyMaterial");
    let auto_connect = extract_xml_tag(xml, "connectionMode")
        .map(|m| m.eq_ignore_ascii_case("auto"))
        .unwrap_or(true);

    Ok(WlanProfile {
        name,
        ssid,
        auth,
        cipher,
        passphrase,
        auto_connect,
        xml: xml.to_string(),
        flags,
    })
}

#[derive(Debug, Clone)]
struct VirtualAccessPoint {
    ssid: String,
    bss_type: Dot11BssType,
    rssi_dbm: i32,
    auth: Dot11AuthAlgorithm,
    cipher: Dot11CipherAlgorithm,
    phy_types: Vec<Dot11PhyType>,
    frequency_mhz: u32,
    channel: u32,
    expected_passphrase: Option<String>,
    number_of_bssids: u32,
}

/// Complete virtual `wlanapi.dll` service managing the `vibeOS Wi-Fi 6E` adapter,
/// scan results, connections, and XML profiles.
#[derive(Debug, Clone)]
pub struct WlanApi {
    next_handle: u32,
    open_handles: BTreeMap<WlanHandle, u32>,
    interfaces: BTreeMap<WlanGuid, WlanInterfaceInfo>,
    virtual_aps: Vec<VirtualAccessPoint>,
    profiles: BTreeMap<WlanGuid, BTreeMap<String, WlanProfile>>,
    notifications: Vec<WlanNotification>,
}

impl Default for WlanApi {
    fn default() -> Self {
        Self::new()
    }
}

impl WlanApi {
    /// Create a new `WlanApi` instance with the default virtual `vibeOS Wi-Fi 6E` adapter
    /// and three nearby virtual access points (WPA3-SAE 6 GHz, WPA2-PSK 5 GHz, and Open 2.4 GHz).
    pub fn new() -> Self {
        let mut interfaces = BTreeMap::new();
        interfaces.insert(
            VIBEOS_WIFI_6E_GUID,
            WlanInterfaceInfo {
                interface_guid: VIBEOS_WIFI_6E_GUID,
                description: "vibeOS Wi-Fi 6E".to_string(),
                state: WlanInterfaceState::Disconnected,
                mac_address: [0x02, 0x56, 0x49, 0x42, 0x45, 0x6E],
                phy_type: Dot11PhyType::He,
                channel: 37,
                rx_rate_kbps: 2_402_000,
                tx_rate_kbps: 2_402_000,
                connected_ssid: None,
                connected_profile: None,
                scan_count: 0,
            },
        );

        let virtual_aps = vec![
            VirtualAccessPoint {
                ssid: "vibeOS-6E-Host".to_string(),
                bss_type: Dot11BssType::Infrastructure,
                rssi_dbm: -42,
                auth: Dot11AuthAlgorithm::Wpa3Sae,
                cipher: Dot11CipherAlgorithm::Ccmp,
                phy_types: vec![Dot11PhyType::He, Dot11PhyType::Vht],
                frequency_mhz: 6135,
                channel: 37,
                expected_passphrase: Some("vibeos-wpa3-pass".to_string()),
                number_of_bssids: 2,
            },
            VirtualAccessPoint {
                ssid: "vibeNet-5G".to_string(),
                bss_type: Dot11BssType::Infrastructure,
                rssi_dbm: -58,
                auth: Dot11AuthAlgorithm::RsnaPsk,
                cipher: Dot11CipherAlgorithm::Ccmp,
                phy_types: vec![Dot11PhyType::Vht, Dot11PhyType::Ht],
                frequency_mhz: 5180,
                channel: 36,
                expected_passphrase: Some("vibenet-wpa2-key".to_string()),
                number_of_bssids: 1,
            },
            VirtualAccessPoint {
                ssid: "vibeOS-Guest".to_string(),
                bss_type: Dot11BssType::Infrastructure,
                rssi_dbm: -72,
                auth: Dot11AuthAlgorithm::Open80211,
                cipher: Dot11CipherAlgorithm::None,
                phy_types: vec![Dot11PhyType::Ht, Dot11PhyType::Erp],
                frequency_mhz: 2437,
                channel: 6,
                expected_passphrase: None,
                number_of_bssids: 1,
            },
        ];

        let mut profiles = BTreeMap::new();
        profiles.insert(VIBEOS_WIFI_6E_GUID, BTreeMap::new());

        Self {
            next_handle: 1,
            open_handles: BTreeMap::new(),
            interfaces,
            virtual_aps,
            profiles,
            notifications: Vec::new(),
        }
    }

    fn validate_handle(&self, handle: WlanHandle) -> Result<(), WlanError> {
        if self.open_handles.contains_key(&handle) {
            Ok(())
        } else {
            Err(WlanError::InvalidHandle)
        }
    }

    /// `WlanOpenHandle`: opens a connection to the WLAN AutoConfig server.
    pub fn wlan_open_handle(&mut self, client_version: u32) -> Result<(WlanHandle, u32), WlanError> {
        if client_version == 0 {
            return Err(WlanError::InvalidParameter(
                "client_version must be >= 1".to_string(),
            ));
        }
        let negotiated = if client_version >= WLAN_API_VERSION_2_0 {
            WLAN_API_VERSION_2_0
        } else {
            WLAN_API_VERSION_1_0
        };
        let handle = WlanHandle(self.next_handle);
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.open_handles.insert(handle, negotiated);
        Ok((handle, negotiated))
    }

    /// `WlanCloseHandle`: closes an open WLAN client handle.
    pub fn wlan_close_handle(&mut self, handle: WlanHandle) -> Result<(), WlanError> {
        self.open_handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(WlanError::InvalidHandle)
    }

    /// `WlanEnumInterfaces`: enumerates all enabled wireless LAN interfaces.
    pub fn wlan_enum_interfaces(
        &self,
        handle: WlanHandle,
    ) -> Result<Vec<WlanInterfaceInfo>, WlanError> {
        self.validate_handle(handle)?;
        Ok(self.interfaces.values().cloned().collect())
    }

    /// Add or update a virtual access point visible to scans.
    pub fn add_virtual_network(
        &mut self,
        ssid: &str,
        rssi_dbm: i32,
        auth: Dot11AuthAlgorithm,
        cipher: Dot11CipherAlgorithm,
        frequency_mhz: u32,
        channel: u32,
        expected_passphrase: Option<String>,
    ) {
        if let Some(existing) = self.virtual_aps.iter_mut().find(|ap| ap.ssid == ssid) {
            existing.rssi_dbm = rssi_dbm;
            existing.auth = auth;
            existing.cipher = cipher;
            existing.frequency_mhz = frequency_mhz;
            existing.channel = channel;
            existing.expected_passphrase = expected_passphrase;
            return;
        }
        self.virtual_aps.push(VirtualAccessPoint {
            ssid: ssid.to_string(),
            bss_type: Dot11BssType::Infrastructure,
            rssi_dbm,
            auth,
            cipher,
            phy_types: vec![Dot11PhyType::He],
            frequency_mhz,
            channel,
            expected_passphrase,
            number_of_bssids: 1,
        });
    }

    /// `WlanScan`: requests a scan for available networks on the given interface.
    pub fn wlan_scan(
        &mut self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
        ssid_filter: Option<&str>,
    ) -> Result<(), WlanError> {
        self.validate_handle(handle)?;
        let iface = self
            .interfaces
            .get_mut(&interface_guid)
            .ok_or(WlanError::InterfaceNotFound)?;
        iface.scan_count += 1;

        let network_count = match ssid_filter {
            Some(filter) => self
                .virtual_aps
                .iter()
                .filter(|ap| ap.ssid == filter)
                .count(),
            None => self.virtual_aps.len(),
        };
        self.notifications.push(WlanNotification::ScanComplete {
            interface_guid,
            network_count,
        });
        Ok(())
    }

    /// `WlanGetAvailableNetworkList`: retrieves the list of available networks on an interface.
    pub fn wlan_get_available_network_list(
        &self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
        _flags: u32,
    ) -> Result<Vec<WlanAvailableNetwork>, WlanError> {
        self.validate_handle(handle)?;
        let iface = self
            .interfaces
            .get(&interface_guid)
            .ok_or(WlanError::InterfaceNotFound)?;
        let iface_profiles = self.profiles.get(&interface_guid);

        let mut list = Vec::with_capacity(self.virtual_aps.len());
        for ap in &self.virtual_aps {
            let matching_profile = iface_profiles
                .and_then(|map| map.values().find(|p| p.ssid == ap.ssid))
                .map(|p| p.name.clone());

            let mut net_flags = 0u32;
            if iface.connected_ssid.as_deref() == Some(ap.ssid.as_str()) {
                net_flags |= WLAN_AVAILABLE_NETWORK_CONNECTED;
            }
            if matching_profile.is_some() {
                net_flags |= WLAN_AVAILABLE_NETWORK_HAS_PROFILE;
            }

            list.push(WlanAvailableNetwork {
                profile_name: matching_profile.unwrap_or_default(),
                ssid: ap.ssid.clone(),
                bss_type: ap.bss_type,
                number_of_bssids: ap.number_of_bssids,
                network_connectable: true,
                not_connectable_reason: 0,
                phy_types: ap.phy_types.clone(),
                signal_quality: rssi_to_signal_quality(ap.rssi_dbm),
                rssi_dbm: ap.rssi_dbm,
                security_enabled: ap.auth.requires_key(),
                default_auth: ap.auth,
                default_cipher: ap.cipher,
                flags: net_flags,
                frequency_mhz: ap.frequency_mhz,
            });
        }
        Ok(list)
    }

    /// `WlanSetProfile`: stores a Wi-Fi XML profile for an interface.
    pub fn wlan_set_profile(
        &mut self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
        flags: u32,
        profile_xml: &str,
        overwrite: bool,
    ) -> Result<String, WlanError> {
        self.validate_handle(handle)?;
        if !self.interfaces.contains_key(&interface_guid) {
            return Err(WlanError::InterfaceNotFound);
        }
        let profile = parse_wlan_profile_xml(profile_xml, flags)?;
        let profile_name = profile.name.clone();
        let store = self.profiles.entry(interface_guid).or_default();
        if !overwrite && store.contains_key(&profile_name) {
            return Err(WlanError::ProfileAlreadyExists(profile_name));
        }
        store.insert(profile_name.clone(), profile);
        self.notifications.push(WlanNotification::ProfileChange {
            interface_guid,
            profile_name: profile_name.clone(),
        });
        Ok(profile_name)
    }

    /// `WlanGetProfile`: retrieves a stored Wi-Fi XML profile.
    ///
    /// Pass `WLAN_PROFILE_GET_PLAINTEXT_KEY` in `flags` to retrieve the plaintext `<keyMaterial>`;
    /// otherwise the key material is masked as a DPAPI blob placeholder.
    pub fn wlan_get_profile(
        &self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
        profile_name: &str,
        flags: u32,
    ) -> Result<String, WlanError> {
        self.validate_handle(handle)?;
        if !self.interfaces.contains_key(&interface_guid) {
            return Err(WlanError::InterfaceNotFound);
        }
        let profile = self
            .profiles
            .get(&interface_guid)
            .and_then(|map| map.get(profile_name))
            .ok_or_else(|| WlanError::ProfileNotFound(profile_name.to_string()))?;

        if (flags & WLAN_PROFILE_GET_PLAINTEXT_KEY) != 0 {
            Ok(profile.xml.clone())
        } else {
            Ok(mask_key_material_xml(&profile.xml))
        }
    }

    /// `WlanGetProfileList`: lists profile names configured on an interface.
    pub fn wlan_get_profile_list(
        &self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
    ) -> Result<Vec<String>, WlanError> {
        self.validate_handle(handle)?;
        if !self.interfaces.contains_key(&interface_guid) {
            return Err(WlanError::InterfaceNotFound);
        }
        Ok(self
            .profiles
            .get(&interface_guid)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default())
    }

    /// `WlanDeleteProfile`: removes a stored profile from an interface.
    pub fn wlan_delete_profile(
        &mut self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
        profile_name: &str,
    ) -> Result<(), WlanError> {
        self.validate_handle(handle)?;
        if !self.interfaces.contains_key(&interface_guid) {
            return Err(WlanError::InterfaceNotFound);
        }
        let removed = self
            .profiles
            .get_mut(&interface_guid)
            .and_then(|m| m.remove(profile_name));
        if removed.is_none() {
            return Err(WlanError::ProfileNotFound(profile_name.to_string()));
        }
        self.notifications.push(WlanNotification::ProfileChange {
            interface_guid,
            profile_name: profile_name.to_string(),
        });
        Ok(())
    }

    /// `WlanConnect`: connects the interface to a network using a stored profile, temporary XML
    /// profile, or open discovery SSID.
    pub fn wlan_connect(
        &mut self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
        params: &WlanConnectionParameters,
    ) -> Result<(), WlanError> {
        self.validate_handle(handle)?;
        if !self.interfaces.contains_key(&interface_guid) {
            return Err(WlanError::InterfaceNotFound);
        }

        let (target_ssid, profile_name, supplied_key, supplied_auth) = match params.connection_mode {
            WlanConnectionMode::Profile => {
                let pname = params.profile.as_deref().ok_or_else(|| {
                    WlanError::InvalidParameter("profile name required".to_string())
                })?;
                let prof = self
                    .profiles
                    .get(&interface_guid)
                    .and_then(|m| m.get(pname))
                    .ok_or_else(|| WlanError::ProfileNotFound(pname.to_string()))?;
                (
                    prof.ssid.clone(),
                    prof.name.clone(),
                    prof.passphrase.clone(),
                    Some(prof.auth),
                )
            }
            WlanConnectionMode::TemporaryProfile => {
                let xml = params.profile.as_deref().ok_or_else(|| {
                    WlanError::InvalidParameter("temporary profile XML required".to_string())
                })?;
                let prof = parse_wlan_profile_xml(xml, 0)?;
                (
                    prof.ssid,
                    prof.name,
                    prof.passphrase,
                    Some(prof.auth),
                )
            }
            WlanConnectionMode::DiscoveryUnsecure | WlanConnectionMode::DiscoverySecure => {
                let ssid = params.ssid.clone().ok_or_else(|| {
                    WlanError::InvalidParameter("SSID required for discovery connect".to_string())
                })?;
                (ssid, String::new(), None, None)
            }
            WlanConnectionMode::Auto => {
                let auto_prof = self
                    .profiles
                    .get(&interface_guid)
                    .and_then(|m| m.values().find(|p| p.auto_connect))
                    .cloned()
                    .ok_or_else(|| {
                        WlanError::ProfileNotFound("no auto-connect profile".to_string())
                    })?;
                (
                    auto_prof.ssid,
                    auto_prof.name,
                    auto_prof.passphrase,
                    Some(auto_prof.auth),
                )
            }
            WlanConnectionMode::Invalid => {
                return Err(WlanError::InvalidParameter(
                    "invalid connection mode".to_string(),
                ));
            }
        };

        let ap = self
            .virtual_aps
            .iter()
            .find(|ap| ap.ssid == target_ssid)
            .cloned()
            .ok_or_else(|| WlanError::NetworkNotFound(target_ssid.clone()))?;

        if ap.auth.requires_key() {
            if let Some(auth) = supplied_auth
                && auth != ap.auth
            {
                return Err(WlanError::AuthenticationFailed(format!(
                    "auth mismatch: profile {:?} vs AP {:?}",
                    auth, ap.auth
                )));
            }
            if ap.expected_passphrase.as_deref() != supplied_key.as_deref() {
                return Err(WlanError::AuthenticationFailed(
                    "incorrect WPA2/WPA3 passphrase".to_string(),
                ));
            }
        }

        self.notifications.push(WlanNotification::ConnectionStart {
            interface_guid,
            ssid: ap.ssid.clone(),
        });

        let iface = self
            .interfaces
            .get_mut(&interface_guid)
            .ok_or(WlanError::InterfaceNotFound)?;
        iface.state = WlanInterfaceState::Connected;
        iface.channel = ap.channel;
        iface.phy_type = ap.phy_types.first().copied().unwrap_or(Dot11PhyType::He);
        iface.connected_ssid = Some(ap.ssid.clone());
        iface.connected_profile = if profile_name.is_empty() {
            None
        } else {
            Some(profile_name.clone())
        };

        self.notifications.push(WlanNotification::ConnectionComplete {
            interface_guid,
            ssid: ap.ssid,
            profile_name,
        });
        Ok(())
    }

    /// `WlanDisconnect`: disconnects the interface from its current network.
    pub fn wlan_disconnect(
        &mut self,
        handle: WlanHandle,
        interface_guid: WlanGuid,
    ) -> Result<(), WlanError> {
        self.validate_handle(handle)?;
        let iface = self
            .interfaces
            .get_mut(&interface_guid)
            .ok_or(WlanError::InterfaceNotFound)?;
        let prev_ssid = iface.connected_ssid.take().ok_or(WlanError::NotConnected)?;
        iface.connected_profile = None;
        iface.state = WlanInterfaceState::Disconnected;
        self.notifications.push(WlanNotification::Disconnected {
            interface_guid,
            ssid: prev_ssid,
        });
        Ok(())
    }

    /// Drain queued WLAN notifications.
    pub fn drain_notifications(&mut self) -> Vec<WlanNotification> {
        std::mem::take(&mut self.notifications)
    }
}

// ============================================================================
// bluetoothapis.dll - Bluetooth Classic + BLE GATT
// ============================================================================

/// 48-bit Bluetooth Device Address (`BLUETOOTH_ADDRESS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BluetoothAddress(pub u64);

impl BluetoothAddress {
    pub const fn from_bytes(bytes: [u8; 6]) -> Self {
        let raw = ((bytes[0] as u64) << 40)
            | ((bytes[1] as u64) << 32)
            | ((bytes[2] as u64) << 24)
            | ((bytes[3] as u64) << 16)
            | ((bytes[4] as u64) << 8)
            | (bytes[5] as u64);
        Self(raw)
    }

    pub const fn to_bytes(self) -> [u8; 6] {
        [
            ((self.0 >> 40) & 0xFF) as u8,
            ((self.0 >> 32) & 0xFF) as u8,
            ((self.0 >> 24) & 0xFF) as u8,
            ((self.0 >> 16) & 0xFF) as u8,
            ((self.0 >> 8) & 0xFF) as u8,
            (self.0 & 0xFF) as u8,
        ]
    }
}

impl fmt::Display for BluetoothAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let b = self.to_bytes();
        write!(
            f,
            "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
            b[0], b[1], b[2], b[3], b[4], b[5]
        )
    }
}

/// Bluetooth 16-bit or 128-bit UUID.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BtUuid {
    Uuid16(u16),
    Uuid128([u8; 16]),
}

impl BtUuid {
    /// Expand a 16-bit SIG UUID into its canonical 128-bit Bluetooth Base UUID.
    pub const fn to_128(self) -> [u8; 16] {
        match self {
            Self::Uuid128(bytes) => bytes,
            Self::Uuid16(u) => [
                0x00,
                0x00,
                (u >> 8) as u8,
                (u & 0xFF) as u8,
                0x00,
                0x00,
                0x10,
                0x00,
                0x80,
                0x00,
                0x00,
                0x80,
                0x5F,
                0x9B,
                0x34,
                0xFB,
            ],
        }
    }
}

impl fmt::Display for BtUuid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let b = self.to_128();
        write!(
            f,
            "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
            b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
        )
    }
}

// Standard RFCOMM / Classic Bluetooth Service UUIDs
pub const BT_UUID_SPP: BtUuid = BtUuid::Uuid16(0x1101);
pub const BT_UUID_OBEX_OBJECT_PUSH: BtUuid = BtUuid::Uuid16(0x1105);
pub const BT_UUID_A2DP_SINK: BtUuid = BtUuid::Uuid16(0x110B);
pub const BT_UUID_AVRCP: BtUuid = BtUuid::Uuid16(0x110E);
pub const BT_UUID_HFP: BtUuid = BtUuid::Uuid16(0x111E);
pub const BT_UUID_HID: BtUuid = BtUuid::Uuid16(0x1124);

// Standard BLE GATT Service, Characteristic, and Descriptor UUIDs
pub const GATT_UUID_GENERIC_ACCESS: BtUuid = BtUuid::Uuid16(0x1800);
pub const GATT_UUID_DEVICE_INFO: BtUuid = BtUuid::Uuid16(0x180A);
pub const GATT_UUID_HEART_RATE: BtUuid = BtUuid::Uuid16(0x180D);
pub const GATT_UUID_BATTERY_SERVICE: BtUuid = BtUuid::Uuid16(0x180F);
pub const GATT_CHAR_DEVICE_NAME: BtUuid = BtUuid::Uuid16(0x2A00);
pub const GATT_CHAR_BATTERY_LEVEL: BtUuid = BtUuid::Uuid16(0x2A19);
pub const GATT_DESC_CCCD: BtUuid = BtUuid::Uuid16(0x2902);

// BLE GATT Characteristic Property Flags
pub const GATT_PROP_BROADCAST: u8 = 0x01;
pub const GATT_PROP_READ: u8 = 0x02;
pub const GATT_PROP_WRITE_WITHOUT_RESPONSE: u8 = 0x04;
pub const GATT_PROP_WRITE: u8 = 0x08;
pub const GATT_PROP_NOTIFY: u8 = 0x10;
pub const GATT_PROP_INDICATE: u8 = 0x20;
pub const GATT_PROP_AUTHENTICATED_SIGNED_WRITES: u8 = 0x40;

/// Local Bluetooth radio information (`BLUETOOTH_RADIO_INFO`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BluetoothRadioInfo {
    pub handle: u32,
    pub address: BluetoothAddress,
    pub name: String,
    pub class_of_device: u32,
    pub lmp_subversion: u16,
    pub manufacturer: u16,
    pub discoverable: bool,
    pub connectable: bool,
}

/// Handle returned by `BluetoothFindFirstRadio`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BluetoothRadioFindHandle(pub u32);

/// RFCOMM / SDP service entry on a Classic Bluetooth device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RfcommServiceRecord {
    pub uuid: BtUuid,
    pub name: String,
    pub channel: u8,
}

/// BLE GATT descriptor entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleGattDescriptor {
    pub handle: u16,
    pub uuid: BtUuid,
    pub value: Vec<u8>,
}

/// BLE GATT characteristic entry with value, descriptors, and notification queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleGattCharacteristic {
    pub handle: u16,
    pub uuid: BtUuid,
    pub properties: u8,
    pub value: Vec<u8>,
    pub descriptors: Vec<BleGattDescriptor>,
    pub notify_enabled: bool,
    pub indicate_enabled: bool,
    pub pending_notifications: Vec<Vec<u8>>,
}

/// BLE GATT service containing characteristics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleGattService {
    pub start_handle: u16,
    pub end_handle: u16,
    pub uuid: BtUuid,
    pub is_primary: bool,
    pub characteristics: Vec<BleGattCharacteristic>,
}

/// Remote Bluetooth device record (`BLUETOOTH_DEVICE_INFO` + RFCOMM + BLE GATT).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BluetoothDeviceInfo {
    pub address: BluetoothAddress,
    pub class_of_device: u32,
    pub name: String,
    pub connected: bool,
    pub remembered: bool,
    pub authenticated: bool,
    pub is_le: bool,
    pub rssi_dbm: i8,
    pub expected_passkey: Option<String>,
    pub rfcomm_services: Vec<RfcommServiceRecord>,
    pub gatt_services: Vec<BleGattService>,
}

/// Filter parameters for `BluetoothFindFirstDevice` / device discovery.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BluetoothDeviceSearchParams {
    pub return_authenticated: bool,
    pub return_remembered: bool,
    pub return_unknown: bool,
    pub return_connected: bool,
    pub issue_inquiry: bool,
    pub timeout_multiplier: u8,
}

impl Default for BluetoothDeviceSearchParams {
    fn default() -> Self {
        Self {
            return_authenticated: true,
            return_remembered: true,
            return_unknown: true,
            return_connected: true,
            issue_inquiry: true,
            timeout_multiplier: 2,
        }
    }
}

/// Error type for `BluetoothApi` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BluetoothError {
    InvalidHandle,
    NoMoreItems,
    RadioNotFound,
    DeviceNotFound(BluetoothAddress),
    ServiceNotFound(BtUuid),
    CharacteristicNotFound(BtUuid),
    DescriptorNotFound(BtUuid),
    AccessDenied(String),
    AuthenticationFailed,
    InvalidParameter(String),
}

impl BluetoothError {
    pub fn win32_code(&self) -> u32 {
        match self {
            Self::InvalidHandle => ERROR_INVALID_HANDLE,
            Self::NoMoreItems => ERROR_NO_MORE_ITEMS,
            Self::RadioNotFound
            | Self::DeviceNotFound(_)
            | Self::ServiceNotFound(_)
            | Self::CharacteristicNotFound(_)
            | Self::DescriptorNotFound(_) => ERROR_NOT_FOUND,
            Self::AccessDenied(_) | Self::AuthenticationFailed => ERROR_ACCESS_DENIED,
            Self::InvalidParameter(_) => ERROR_INVALID_PARAMETER,
        }
    }
}

#[derive(Debug, Clone)]
struct RadioFindState {
    next_index: usize,
}

/// Complete virtual `bluetoothapis.dll` manager supporting local radio enumeration,
/// device discovery/pairing, RFCOMM service records, and BLE GATT read/write/notify tables.
#[derive(Debug, Clone)]
pub struct BluetoothApi {
    radios: Vec<BluetoothRadioInfo>,
    next_find_handle: u32,
    radio_finds: BTreeMap<BluetoothRadioFindHandle, RadioFindState>,
    devices: BTreeMap<BluetoothAddress, BluetoothDeviceInfo>,
}

impl Default for BluetoothApi {
    fn default() -> Self {
        Self::new()
    }
}

impl BluetoothApi {
    /// Create a `BluetoothApi` with the local `vibeOS Bluetooth 5.3 Radio` and two sample
    /// virtual devices: a Classic audio/SPP headset and a BLE battery peripheral.
    pub fn new() -> Self {
        let local_radio = BluetoothRadioInfo {
            handle: 1,
            address: BluetoothAddress::from_bytes([0x02, 0x56, 0x42, 0x54, 0x53, 0x01]),
            name: "vibeOS Bluetooth 5.3 Radio".to_string(),
            class_of_device: 0x000C_010C,
            lmp_subversion: 0x000C,
            manufacturer: 0x0002,
            discoverable: true,
            connectable: true,
        };

        let mut devices = BTreeMap::new();

        let headset_addr = BluetoothAddress::from_bytes([0xAA, 0xBB, 0xCC, 0x11, 0x22, 0x33]);
        devices.insert(
            headset_addr,
            BluetoothDeviceInfo {
                address: headset_addr,
                class_of_device: 0x0024_0404,
                name: "vibeAudio Studio Headset".to_string(),
                connected: false,
                remembered: false,
                authenticated: false,
                is_le: false,
                rssi_dbm: -48,
                expected_passkey: Some("0000".to_string()),
                rfcomm_services: vec![
                    RfcommServiceRecord {
                        uuid: BT_UUID_A2DP_SINK,
                        name: "Advanced Audio Sink".to_string(),
                        channel: 1,
                    },
                    RfcommServiceRecord {
                        uuid: BT_UUID_HFP,
                        name: "Hands-Free Profile".to_string(),
                        channel: 2,
                    },
                    RfcommServiceRecord {
                        uuid: BT_UUID_SPP,
                        name: "Serial Port".to_string(),
                        channel: 4,
                    },
                ],
                gatt_services: Vec::new(),
            },
        );

        let ble_addr = BluetoothAddress::from_bytes([0xDE, 0xAD, 0xBE, 0xEF, 0x53, 0x01]);
        devices.insert(
            ble_addr,
            BluetoothDeviceInfo {
                address: ble_addr,
                class_of_device: 0x0000_0540,
                name: "vibeSense BLE Tag".to_string(),
                connected: false,
                remembered: false,
                authenticated: false,
                is_le: true,
                rssi_dbm: -55,
                expected_passkey: None,
                rfcomm_services: Vec::new(),
                gatt_services: vec![
                    BleGattService {
                        start_handle: 0x0001,
                        end_handle: 0x0005,
                        uuid: GATT_UUID_GENERIC_ACCESS,
                        is_primary: true,
                        characteristics: vec![BleGattCharacteristic {
                            handle: 0x0003,
                            uuid: GATT_CHAR_DEVICE_NAME,
                            properties: GATT_PROP_READ | GATT_PROP_WRITE,
                            value: b"vibeSense BLE Tag".to_vec(),
                            descriptors: Vec::new(),
                            notify_enabled: false,
                            indicate_enabled: false,
                            pending_notifications: Vec::new(),
                        }],
                    },
                    BleGattService {
                        start_handle: 0x0010,
                        end_handle: 0x0015,
                        uuid: GATT_UUID_BATTERY_SERVICE,
                        is_primary: true,
                        characteristics: vec![BleGattCharacteristic {
                            handle: 0x0012,
                            uuid: GATT_CHAR_BATTERY_LEVEL,
                            properties: GATT_PROP_READ | GATT_PROP_NOTIFY,
                            value: vec![92],
                            descriptors: vec![BleGattDescriptor {
                                handle: 0x0013,
                                uuid: GATT_DESC_CCCD,
                                value: vec![0x00, 0x00],
                            }],
                            notify_enabled: false,
                            indicate_enabled: false,
                            pending_notifications: Vec::new(),
                        }],
                    },
                ],
            },
        );

        Self {
            radios: vec![local_radio],
            next_find_handle: 1,
            radio_finds: BTreeMap::new(),
            devices,
        }
    }

    /// `BluetoothFindFirstRadio`: begins enumerating local Bluetooth radios.
    pub fn bluetooth_find_first_radio(
        &mut self,
    ) -> Result<(BluetoothRadioFindHandle, u32), BluetoothError> {
        let first = self.radios.first().ok_or(BluetoothError::NoMoreItems)?;
        let find_handle = BluetoothRadioFindHandle(self.next_find_handle);
        self.next_find_handle = self.next_find_handle.wrapping_add(1).max(1);
        self.radio_finds
            .insert(find_handle, RadioFindState { next_index: 1 });
        Ok((find_handle, first.handle))
    }

    /// `BluetoothFindNextRadio`: advances a radio enumeration handle.
    pub fn bluetooth_find_next_radio(
        &mut self,
        find_handle: BluetoothRadioFindHandle,
    ) -> Result<u32, BluetoothError> {
        let state = self
            .radio_finds
            .get_mut(&find_handle)
            .ok_or(BluetoothError::InvalidHandle)?;
        let radio = self
            .radios
            .get(state.next_index)
            .ok_or(BluetoothError::NoMoreItems)?;
        state.next_index += 1;
        Ok(radio.handle)
    }

    /// `BluetoothFindRadioClose`: closes a radio enumeration handle.
    pub fn bluetooth_find_radio_close(
        &mut self,
        find_handle: BluetoothRadioFindHandle,
    ) -> Result<(), BluetoothError> {
        self.radio_finds
            .remove(&find_handle)
            .map(|_| ())
            .ok_or(BluetoothError::InvalidHandle)
    }

    /// `BluetoothGetRadioInfo`: retrieves information about a local radio.
    pub fn bluetooth_get_radio_info(
        &self,
        radio_handle: u32,
    ) -> Result<BluetoothRadioInfo, BluetoothError> {
        self.radios
            .iter()
            .find(|r| r.handle == radio_handle)
            .cloned()
            .ok_or(BluetoothError::RadioNotFound)
    }

    /// `BluetoothEnableDiscovery`: toggles local radio discoverability.
    pub fn bluetooth_enable_discovery(
        &mut self,
        radio_handle: u32,
        enabled: bool,
    ) -> Result<(), BluetoothError> {
        let radio = self
            .radios
            .iter_mut()
            .find(|r| r.handle == radio_handle)
            .ok_or(BluetoothError::RadioNotFound)?;
        radio.discoverable = enabled;
        Ok(())
    }

    /// `BluetoothEnableIncomingConnections`: toggles local radio connectability.
    pub fn bluetooth_enable_incoming_connections(
        &mut self,
        radio_handle: u32,
        enabled: bool,
    ) -> Result<(), BluetoothError> {
        let radio = self
            .radios
            .iter_mut()
            .find(|r| r.handle == radio_handle)
            .ok_or(BluetoothError::RadioNotFound)?;
        radio.connectable = enabled;
        Ok(())
    }

    /// Add or replace a virtual remote Bluetooth device.
    pub fn register_device(&mut self, device: BluetoothDeviceInfo) {
        self.devices.insert(device.address, device);
    }

    /// Discover remote Bluetooth devices matching `BluetoothDeviceSearchParams`.
    pub fn bluetooth_discover_devices(
        &self,
        params: &BluetoothDeviceSearchParams,
    ) -> Vec<BluetoothDeviceInfo> {
        self.devices
            .values()
            .filter(|dev| {
                let is_unknown = !dev.authenticated && !dev.remembered && !dev.connected;
                (params.return_authenticated && dev.authenticated)
                    || (params.return_remembered && dev.remembered)
                    || (params.return_connected && dev.connected)
                    || (params.return_unknown && is_unknown)
            })
            .cloned()
            .collect()
    }

    /// `BluetoothGetDeviceInfo`: fetches a single remote device by address.
    pub fn bluetooth_get_device_info(
        &self,
        address: BluetoothAddress,
    ) -> Result<BluetoothDeviceInfo, BluetoothError> {
        self.devices
            .get(&address)
            .cloned()
            .ok_or(BluetoothError::DeviceNotFound(address))
    }

    /// `BluetoothAuthenticateDeviceEx`: pairs with a remote Bluetooth device.
    pub fn bluetooth_authenticate_device(
        &mut self,
        address: BluetoothAddress,
        passkey: Option<&str>,
    ) -> Result<(), BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        if let Some(expected) = dev.expected_passkey.as_deref()
            && passkey != Some(expected)
        {
            return Err(BluetoothError::AuthenticationFailed);
        }
        dev.authenticated = true;
        dev.remembered = true;
        Ok(())
    }

    /// Connect or disconnect a remote Bluetooth device.
    pub fn bluetooth_set_connected(
        &mut self,
        address: BluetoothAddress,
        connected: bool,
    ) -> Result<(), BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        dev.connected = connected;
        Ok(())
    }

    /// `BluetoothRemoveDevice`: unpairs and forgets a remote device.
    pub fn bluetooth_remove_device(
        &mut self,
        address: BluetoothAddress,
    ) -> Result<(), BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        dev.authenticated = false;
        dev.remembered = false;
        dev.connected = false;
        Ok(())
    }

    /// `BluetoothEnumerateInstalledServices`: returns RFCOMM / SDP service UUIDs for a device.
    pub fn bluetooth_enumerate_installed_services(
        &self,
        address: BluetoothAddress,
    ) -> Result<Vec<RfcommServiceRecord>, BluetoothError> {
        let dev = self
            .devices
            .get(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        Ok(dev.rfcomm_services.clone())
    }

    /// Register an additional RFCOMM service record on a virtual device.
    pub fn bluetooth_register_rfcomm_service(
        &mut self,
        address: BluetoothAddress,
        record: RfcommServiceRecord,
    ) -> Result<(), BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        dev.rfcomm_services.push(record);
        Ok(())
    }

    /// `BluetoothGATTGetServices`: lists BLE GATT services on a device.
    pub fn gatt_get_services(
        &self,
        address: BluetoothAddress,
    ) -> Result<Vec<BleGattService>, BluetoothError> {
        let dev = self
            .devices
            .get(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        Ok(dev.gatt_services.clone())
    }

    /// `BluetoothGATTGetCharacteristics`: lists characteristics in a GATT service.
    pub fn gatt_get_characteristics(
        &self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
    ) -> Result<Vec<BleGattCharacteristic>, BluetoothError> {
        let dev = self
            .devices
            .get(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        Ok(svc.characteristics.clone())
    }

    /// `BluetoothGATTGetCharacteristicValue`: reads a GATT characteristic value.
    pub fn gatt_read_characteristic(
        &self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
        char_uuid: BtUuid,
    ) -> Result<Vec<u8>, BluetoothError> {
        let dev = self
            .devices
            .get(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        let ch = svc
            .characteristics
            .iter()
            .find(|c| c.uuid == char_uuid)
            .ok_or(BluetoothError::CharacteristicNotFound(char_uuid))?;
        if (ch.properties & GATT_PROP_READ) == 0 {
            return Err(BluetoothError::AccessDenied(
                "characteristic is not readable".to_string(),
            ));
        }
        Ok(ch.value.clone())
    }

    /// `BluetoothGATTSetCharacteristicValue`: writes a GATT characteristic value.
    pub fn gatt_write_characteristic(
        &mut self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
        char_uuid: BtUuid,
        value: &[u8],
        with_response: bool,
    ) -> Result<(), BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter_mut()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        let ch = svc
            .characteristics
            .iter_mut()
            .find(|c| c.uuid == char_uuid)
            .ok_or(BluetoothError::CharacteristicNotFound(char_uuid))?;

        let allowed = if with_response {
            (ch.properties & GATT_PROP_WRITE) != 0
        } else {
            (ch.properties & (GATT_PROP_WRITE | GATT_PROP_WRITE_WITHOUT_RESPONSE)) != 0
        };
        if !allowed {
            return Err(BluetoothError::AccessDenied(
                "characteristic is not writable".to_string(),
            ));
        }
        ch.value = value.to_vec();
        Ok(())
    }

    /// `BluetoothGATTGetDescriptorValue`: reads a GATT descriptor value.
    pub fn gatt_read_descriptor(
        &self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
        char_uuid: BtUuid,
        desc_uuid: BtUuid,
    ) -> Result<Vec<u8>, BluetoothError> {
        let dev = self
            .devices
            .get(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        let ch = svc
            .characteristics
            .iter()
            .find(|c| c.uuid == char_uuid)
            .ok_or(BluetoothError::CharacteristicNotFound(char_uuid))?;
        let desc = ch
            .descriptors
            .iter()
            .find(|d| d.uuid == desc_uuid)
            .ok_or(BluetoothError::DescriptorNotFound(desc_uuid))?;
        Ok(desc.value.clone())
    }

    /// `BluetoothGATTSetDescriptorValue`: writes a GATT descriptor value.
    ///
    /// Writing to the Client Characteristic Configuration Descriptor (`0x2902`) automatically
    /// updates `notify_enabled` (bit 0) and `indicate_enabled` (bit 1).
    pub fn gatt_write_descriptor(
        &mut self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
        char_uuid: BtUuid,
        desc_uuid: BtUuid,
        value: &[u8],
    ) -> Result<(), BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter_mut()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        let ch = svc
            .characteristics
            .iter_mut()
            .find(|c| c.uuid == char_uuid)
            .ok_or(BluetoothError::CharacteristicNotFound(char_uuid))?;

        if desc_uuid == GATT_DESC_CCCD {
            if value.len() < 2 {
                return Err(BluetoothError::InvalidParameter(
                    "CCCD value must be 2 bytes".to_string(),
                ));
            }
            let bits = u16::from_le_bytes([value[0], value[1]]);
            let want_notify = (bits & 0x0001) != 0;
            let want_indicate = (bits & 0x0002) != 0;
            if want_notify && (ch.properties & GATT_PROP_NOTIFY) == 0 {
                return Err(BluetoothError::AccessDenied(
                    "characteristic does not support notifications".to_string(),
                ));
            }
            if want_indicate && (ch.properties & GATT_PROP_INDICATE) == 0 {
                return Err(BluetoothError::AccessDenied(
                    "characteristic does not support indications".to_string(),
                ));
            }
            ch.notify_enabled = want_notify;
            ch.indicate_enabled = want_indicate;
        }

        let desc = ch
            .descriptors
            .iter_mut()
            .find(|d| d.uuid == desc_uuid)
            .ok_or(BluetoothError::DescriptorNotFound(desc_uuid))?;
        desc.value = value.to_vec();
        Ok(())
    }

    /// Emit a BLE GATT notification/indication from the peripheral.
    ///
    /// Updates the characteristic value and queues the payload if notifications or indications
    /// are enabled via CCCD. Returns `true` if the notification was queued.
    pub fn gatt_emit_notification(
        &mut self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
        char_uuid: BtUuid,
        payload: Vec<u8>,
    ) -> Result<bool, BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter_mut()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        let ch = svc
            .characteristics
            .iter_mut()
            .find(|c| c.uuid == char_uuid)
            .ok_or(BluetoothError::CharacteristicNotFound(char_uuid))?;
        ch.value = payload.clone();
        if ch.notify_enabled || ch.indicate_enabled {
            ch.pending_notifications.push(payload);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    /// Drain pending BLE GATT notifications for a characteristic.
    pub fn gatt_poll_notifications(
        &mut self,
        address: BluetoothAddress,
        service_uuid: BtUuid,
        char_uuid: BtUuid,
    ) -> Result<Vec<Vec<u8>>, BluetoothError> {
        let dev = self
            .devices
            .get_mut(&address)
            .ok_or(BluetoothError::DeviceNotFound(address))?;
        let svc = dev
            .gatt_services
            .iter_mut()
            .find(|s| s.uuid == service_uuid)
            .ok_or(BluetoothError::ServiceNotFound(service_uuid))?;
        let ch = svc
            .characteristics
            .iter_mut()
            .find(|c| c.uuid == char_uuid)
            .ok_or(BluetoothError::CharacteristicNotFound(char_uuid))?;
        Ok(std::mem::take(&mut ch.pending_notifications))
    }
}
