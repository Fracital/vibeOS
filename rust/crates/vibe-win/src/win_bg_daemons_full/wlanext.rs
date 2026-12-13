//! `wlanext.exe` - Windows Wireless LAN 802.11 Extensibility Framework.
//!
//! Models IHV wireless profile management and the 802.11 EAP/WPA2/WPA3
//! authentication and 4-way handshake state machine.

use std::collections::BTreeMap;

/// 802.11 authentication and key management suite.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WlanAuthSuite {
    Open,
    Wpa2Psk,
    Wpa2EnterpriseEap,
    Wpa3Sae,
    Wpa3Enterprise,
}

/// Extensible Authentication Protocol (EAP) method for enterprise profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EapMethod {
    None,
    EapTls,
    PeapMschapV2,
    EapTtls,
}

/// 802.11 association and handshake state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WlanHandshakeState {
    Disconnected,
    Scanning,
    Authenticating,
    EapExchange,
    SaeCommitConfirm,
    FourWayMsg1,
    FourWayMsg2,
    FourWayMsg3,
    FourWayMsg4,
    Connected,
    Failed,
}

/// IHV-managed wireless LAN profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IhvWlanProfile {
    pub profile_name: String,
    pub ssid: String,
    pub auth_suite: WlanAuthSuite,
    pub eap_method: EapMethod,
    pub ihv_oui: [u8; 3],
    pub auto_connect: bool,
    pub pmk_cached: bool,
}

/// Error returned by `wlanext.exe` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WlanextError {
    ProfileAlreadyExists(String),
    ProfileNotFound(String),
    EapMethodRequired,
    NotConnecting,
}

/// Windows Wireless LAN 802.11 Extensibility Framework (`wlanext.exe`).
#[derive(Debug, Clone)]
pub struct WlanextDaemon {
    pub profiles: BTreeMap<String, IhvWlanProfile>,
    pub active_profile: Option<String>,
    pub active_bssid: Option<String>,
    pub state: WlanHandshakeState,
    pub signal_quality_pct: u8,
    pub pairwise_key_installed: bool,
    pub last_failure_reason: Option<String>,
}

impl Default for WlanextDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl WlanextDaemon {
    pub fn new() -> Self {
        Self {
            profiles: BTreeMap::new(),
            active_profile: None,
            active_bssid: None,
            state: WlanHandshakeState::Disconnected,
            signal_quality_pct: 0,
            pairwise_key_installed: false,
            last_failure_reason: None,
        }
    }

    pub fn add_profile(&mut self, profile: IhvWlanProfile) -> Result<(), WlanextError> {
        if matches!(
            profile.auth_suite,
            WlanAuthSuite::Wpa2EnterpriseEap | WlanAuthSuite::Wpa3Enterprise
        ) && profile.eap_method == EapMethod::None
        {
            return Err(WlanextError::EapMethodRequired);
        }
        if self.profiles.contains_key(&profile.profile_name) {
            return Err(WlanextError::ProfileAlreadyExists(profile.profile_name));
        }
        self.profiles.insert(profile.profile_name.clone(), profile);
        Ok(())
    }

    pub fn remove_profile(&mut self, profile_name: &str) -> bool {
        if self.active_profile.as_deref() == Some(profile_name) {
            self.disconnect();
        }
        self.profiles.remove(profile_name).is_some()
    }

    /// Initiates association and handshake for a stored IHV profile.
    pub fn begin_connect(
        &mut self,
        profile_name: &str,
        bssid: impl Into<String>,
        signal_quality_pct: u8,
    ) -> Result<WlanHandshakeState, WlanextError> {
        if !self.profiles.contains_key(profile_name) {
            return Err(WlanextError::ProfileNotFound(profile_name.to_string()));
        }
        self.active_profile = Some(profile_name.to_string());
        self.active_bssid = Some(bssid.into());
        self.signal_quality_pct = signal_quality_pct.min(100);
        self.pairwise_key_installed = false;
        self.last_failure_reason = None;
        self.state = WlanHandshakeState::Scanning;
        Ok(self.state)
    }

    /// Advances the 802.11 EAP / SAE / 4-way handshake by one protocol step.
    pub fn advance_handshake(&mut self) -> Result<WlanHandshakeState, WlanextError> {
        let profile_name = self
            .active_profile
            .clone()
            .ok_or(WlanextError::NotConnecting)?;
        let auth_suite = self
            .profiles
            .get(&profile_name)
            .ok_or(WlanextError::ProfileNotFound(profile_name.clone()))?
            .auth_suite;

        let next = match self.state {
            WlanHandshakeState::Scanning => WlanHandshakeState::Authenticating,
            WlanHandshakeState::Authenticating => match auth_suite {
                WlanAuthSuite::Open => WlanHandshakeState::Connected,
                WlanAuthSuite::Wpa2Psk => WlanHandshakeState::FourWayMsg1,
                WlanAuthSuite::Wpa2EnterpriseEap | WlanAuthSuite::Wpa3Enterprise => {
                    WlanHandshakeState::EapExchange
                }
                WlanAuthSuite::Wpa3Sae => WlanHandshakeState::SaeCommitConfirm,
            },
            WlanHandshakeState::EapExchange | WlanHandshakeState::SaeCommitConfirm => {
                if let Some(p) = self.profiles.get_mut(&profile_name) {
                    p.pmk_cached = true;
                }
                WlanHandshakeState::FourWayMsg1
            }
            WlanHandshakeState::FourWayMsg1 => WlanHandshakeState::FourWayMsg2,
            WlanHandshakeState::FourWayMsg2 => WlanHandshakeState::FourWayMsg3,
            WlanHandshakeState::FourWayMsg3 => WlanHandshakeState::FourWayMsg4,
            WlanHandshakeState::FourWayMsg4 => {
                self.pairwise_key_installed = true;
                WlanHandshakeState::Connected
            }
            WlanHandshakeState::Connected => WlanHandshakeState::Connected,
            WlanHandshakeState::Disconnected | WlanHandshakeState::Failed => {
                return Err(WlanextError::NotConnecting);
            }
        };

        self.state = next;
        Ok(next)
    }

    pub fn fail_handshake(&mut self, reason: impl Into<String>) {
        self.state = WlanHandshakeState::Failed;
        self.pairwise_key_installed = false;
        self.last_failure_reason = Some(reason.into());
    }

    pub fn disconnect(&mut self) {
        self.state = WlanHandshakeState::Disconnected;
        self.active_profile = None;
        self.active_bssid = None;
        self.signal_quality_pct = 0;
        self.pairwise_key_installed = false;
    }
}
