//! `mstsc.exe`: Microsoft Terminal Services Client (Remote Desktop Connection).
//!
//! Implements `.rdp` file parsing and serialization, Display / Local Resources /
//! Audio / Experience configuration tabs, and a full RDP session connection
//! state machine.

use std::collections::BTreeMap;

/// Remote audio playback redirection mode (`audiomode:i:N`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RdpAudioMode {
    /// Play on this computer (0).
    PlayLocal = 0,
    /// Play on remote computer (1).
    PlayRemote = 1,
    /// Do not play (2).
    DoNotPlay = 2,
}

impl RdpAudioMode {
    pub fn from_i32(v: i32) -> Self {
        match v {
            1 => RdpAudioMode::PlayRemote,
            2 => RdpAudioMode::DoNotPlay,
            _ => RdpAudioMode::PlayLocal,
        }
    }
}

/// Active tab in the Remote Desktop Connection options dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MstscTab {
    General,
    Display,
    LocalResources,
    Experience,
    Advanced,
}

/// Display tab configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RdpDisplayConfig {
    pub desktop_width: u16,
    pub desktop_height: u16,
    pub session_bpp: u8,
    pub full_screen: bool,
    pub use_multimon: bool,
    pub smart_sizing: bool,
}

impl Default for RdpDisplayConfig {
    fn default() -> Self {
        Self {
            desktop_width: 1920,
            desktop_height: 1080,
            session_bpp: 32,
            full_screen: false,
            use_multimon: false,
            smart_sizing: false,
        }
    }
}

/// Local Resources tab configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RdpLocalResources {
    pub audio_mode: RdpAudioMode,
    pub audio_capture_mode: bool,
    pub redirect_clipboard: bool,
    pub redirect_printers: bool,
    pub redirect_drives: bool,
    pub redirect_smartcards: bool,
}

impl Default for RdpLocalResources {
    fn default() -> Self {
        Self {
            audio_mode: RdpAudioMode::PlayLocal,
            audio_capture_mode: false,
            redirect_clipboard: true,
            redirect_printers: true,
            redirect_drives: false,
            redirect_smartcards: false,
        }
    }
}

/// RDP session connection state machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RdpConnectionState {
    Disconnected,
    ResolvingHost,
    ConnectingTcp,
    TlsHandshake,
    CredSspAuth,
    ChannelSetup,
    Connected,
    Reconnecting { attempt: u8 },
    Disconnecting,
    Error(String),
}

/// Complete `mstsc.exe` configuration and live session state.
#[derive(Debug, Clone)]
pub struct MstscApp {
    pub full_address: String,
    pub username: String,
    pub active_tab: MstscTab,
    pub display: RdpDisplayConfig,
    pub local_resources: RdpLocalResources,
    pub extra_rdp_fields: BTreeMap<String, String>,
    pub state: RdpConnectionState,
    pub state_history: Vec<RdpConnectionState>,
}

impl Default for MstscApp {
    fn default() -> Self {
        Self::new()
    }
}

impl MstscApp {
    pub fn new() -> Self {
        Self {
            full_address: String::new(),
            username: String::new(),
            active_tab: MstscTab::General,
            display: RdpDisplayConfig::default(),
            local_resources: RdpLocalResources::default(),
            extra_rdp_fields: BTreeMap::new(),
            state: RdpConnectionState::Disconnected,
            state_history: vec![RdpConnectionState::Disconnected],
        }
    }

    fn transition(&mut self, next: RdpConnectionState) {
        self.state = next.clone();
        self.state_history.push(next);
    }

    /// Initiates a connection attempt to `full_address`.
    pub fn begin_connect(&mut self) -> Result<(), String> {
        if self.full_address.trim().is_empty() {
            let err = "Remote computer address is empty".to_string();
            self.transition(RdpConnectionState::Error(err.clone()));
            return Err(err);
        }
        self.transition(RdpConnectionState::ResolvingHost);
        Ok(())
    }

    /// Advances the connection state machine by one protocol phase.
    pub fn advance_handshake(&mut self) -> &RdpConnectionState {
        let next = match &self.state {
            RdpConnectionState::ResolvingHost => Some(RdpConnectionState::ConnectingTcp),
            RdpConnectionState::ConnectingTcp => Some(RdpConnectionState::TlsHandshake),
            RdpConnectionState::TlsHandshake => Some(RdpConnectionState::CredSspAuth),
            RdpConnectionState::CredSspAuth => Some(RdpConnectionState::ChannelSetup),
            RdpConnectionState::ChannelSetup => Some(RdpConnectionState::Connected),
            RdpConnectionState::Reconnecting { .. } => Some(RdpConnectionState::Connected),
            RdpConnectionState::Disconnecting => Some(RdpConnectionState::Disconnected),
            _ => None,
        };
        if let Some(state) = next {
            self.transition(state);
        }
        &self.state
    }

    /// Triggers a reconnect attempt from an active session.
    pub fn trigger_reconnect(&mut self) {
        let attempt = match self.state {
            RdpConnectionState::Reconnecting { attempt } => attempt.saturating_add(1),
            _ => 1,
        };
        self.transition(RdpConnectionState::Reconnecting { attempt });
    }

    /// Gracefully disconnects the session.
    pub fn disconnect(&mut self) {
        if self.state != RdpConnectionState::Disconnected {
            self.transition(RdpConnectionState::Disconnecting);
            self.transition(RdpConnectionState::Disconnected);
        }
    }

    /// Serializes the current settings into standard `.rdp` file format.
    pub fn to_rdp_file(&self) -> String {
        let mut lines = vec![
            format!("full address:s:{}", self.full_address),
            format!("username:s:{}", self.username),
            format!(
                "screen mode id:i:{}",
                if self.display.full_screen { 2 } else { 1 }
            ),
            format!(
                "use multimon:i:{}",
                if self.display.use_multimon { 1 } else { 0 }
            ),
            format!("desktopwidth:i:{}", self.display.desktop_width),
            format!("desktopheight:i:{}", self.display.desktop_height),
            format!("session bpp:i:{}", self.display.session_bpp),
            format!(
                "smart sizing:i:{}",
                if self.display.smart_sizing { 1 } else { 0 }
            ),
            format!("audiomode:i:{}", self.local_resources.audio_mode as i32),
            format!(
                "audiocapturemode:i:{}",
                if self.local_resources.audio_capture_mode {
                    1
                } else {
                    0
                }
            ),
            format!(
                "redirectclipboard:i:{}",
                if self.local_resources.redirect_clipboard {
                    1
                } else {
                    0
                }
            ),
            format!(
                "redirectprinters:i:{}",
                if self.local_resources.redirect_printers {
                    1
                } else {
                    0
                }
            ),
            format!(
                "drivestoredirect:s:{}",
                if self.local_resources.redirect_drives {
                    "*"
                } else {
                    ""
                }
            ),
            format!(
                "redirectsmartcards:i:{}",
                if self.local_resources.redirect_smartcards {
                    1
                } else {
                    0
                }
            ),
        ];
        for (k, v) in &self.extra_rdp_fields {
            lines.push(format!("{}:{}", k, v));
        }
        lines.join("\r\n") + "\r\n"
    }

    /// Parses a `.rdp` text file into an `MstscApp` configuration.
    pub fn from_rdp_file(content: &str) -> Result<Self, String> {
        let mut app = MstscApp::new();
        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let mut parts = line.splitn(3, ':');
            let key = parts
                .next()
                .ok_or_else(|| format!("Invalid RDP line: {}", line))?
                .trim();
            let kind = parts
                .next()
                .ok_or_else(|| format!("Missing type in RDP line: {}", line))?
                .trim();
            let val = parts.next().unwrap_or("").trim();

            match (key, kind) {
                ("full address", "s") => app.full_address = val.to_string(),
                ("username", "s") => app.username = val.to_string(),
                ("screen mode id", "i") => app.display.full_screen = val == "2",
                ("use multimon", "i") => app.display.use_multimon = val != "0",
                ("desktopwidth", "i") => {
                    if let Ok(w) = val.parse::<u16>() {
                        app.display.desktop_width = w;
                    }
                }
                ("desktopheight", "i") => {
                    if let Ok(h) = val.parse::<u16>() {
                        app.display.desktop_height = h;
                    }
                }
                ("session bpp", "i") => {
                    if let Ok(bpp) = val.parse::<u8>() {
                        app.display.session_bpp = bpp;
                    }
                }
                ("smart sizing", "i") => app.display.smart_sizing = val != "0",
                ("audiomode", "i") => {
                    if let Ok(m) = val.parse::<i32>() {
                        app.local_resources.audio_mode = RdpAudioMode::from_i32(m);
                    }
                }
                ("audiocapturemode", "i") => app.local_resources.audio_capture_mode = val != "0",
                ("redirectclipboard", "i") => app.local_resources.redirect_clipboard = val != "0",
                ("redirectprinters", "i") => app.local_resources.redirect_printers = val != "0",
                ("drivestoredirect", "s") => app.local_resources.redirect_drives = !val.is_empty(),
                ("redirectsmartcards", "i") => {
                    app.local_resources.redirect_smartcards = val != "0"
                }
                _ => {
                    app.extra_rdp_fields
                        .insert(key.to_string(), format!("{}:{}", kind, val));
                }
            }
        }
        Ok(app)
    }
}
