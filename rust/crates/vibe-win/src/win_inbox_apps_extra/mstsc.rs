//! `mstsc.exe`: Microsoft Terminal Services Client (Remote Desktop Connection).
//!
//! Implements `.rdp` file parsing and serialization, Display / Local Resources /
//! Audio / Experience / Advanced configuration tabs, a full RDP session
//! connection state machine, interactive mouse/keyboard/text input, and RGBA32
//! rendering through `crate::ported::text_render`.

use std::collections::BTreeMap;

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Remote Desktop Connection.
pub const MSTSC_OWNER_NAME: &str = "Darcy Reed";
pub const MSTSC_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const MSTSC_USER_PROFILE: &str = r"C:\Users\user";

const RESOLUTION_PRESETS: &[(u16, u16)] = &[
    (800, 600),
    (1024, 768),
    (1280, 720),
    (1600, 900),
    (1920, 1080),
    (2560, 1440),
];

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

    pub fn label(self) -> &'static str {
        match self {
            RdpAudioMode::PlayLocal => "Play on this computer",
            RdpAudioMode::PlayRemote => "Play on remote computer",
            RdpAudioMode::DoNotPlay => "Do not play",
        }
    }

    pub fn next(self) -> Self {
        match self {
            RdpAudioMode::PlayLocal => RdpAudioMode::PlayRemote,
            RdpAudioMode::PlayRemote => RdpAudioMode::DoNotPlay,
            RdpAudioMode::DoNotPlay => RdpAudioMode::PlayLocal,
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

impl MstscTab {
    pub fn all() -> &'static [MstscTab] {
        &[
            MstscTab::General,
            MstscTab::Display,
            MstscTab::LocalResources,
            MstscTab::Experience,
            MstscTab::Advanced,
        ]
    }

    pub fn label(self) -> &'static str {
        match self {
            MstscTab::General => "General",
            MstscTab::Display => "Display",
            MstscTab::LocalResources => "Local Res.",
            MstscTab::Experience => "Experience",
            MstscTab::Advanced => "Advanced",
        }
    }

    pub fn next(self) -> Self {
        match self {
            MstscTab::General => MstscTab::Display,
            MstscTab::Display => MstscTab::LocalResources,
            MstscTab::LocalResources => MstscTab::Experience,
            MstscTab::Experience => MstscTab::Advanced,
            MstscTab::Advanced => MstscTab::General,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            MstscTab::General => MstscTab::Advanced,
            MstscTab::Display => MstscTab::General,
            MstscTab::LocalResources => MstscTab::Display,
            MstscTab::Experience => MstscTab::LocalResources,
            MstscTab::Advanced => MstscTab::Experience,
        }
    }
}

/// Text input field currently focused in the General tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MstscFocusField {
    None,
    Computer,
    Username,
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
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub options_expanded: bool,
    pub focused_field: MstscFocusField,
    pub save_credentials: bool,
    pub font_smoothing: bool,
    pub persistent_bitmap_cache: bool,
    pub status_message: String,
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
            owner_name: MSTSC_OWNER_NAME.to_string(),
            owner_email: MSTSC_OWNER_EMAIL.to_string(),
            user_profile: MSTSC_USER_PROFILE.to_string(),
            options_expanded: true,
            focused_field: MstscFocusField::Computer,
            save_credentials: true,
            font_smoothing: true,
            persistent_bitmap_cache: true,
            status_message: "Ready to connect".to_string(),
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

    fn resolution_preset_index(&self) -> usize {
        RESOLUTION_PRESETS
            .iter()
            .position(|&(w, h)| w == self.display.desktop_width && h == self.display.desktop_height)
            .unwrap_or(4)
    }

    fn set_resolution_preset(&mut self, idx: usize) {
        let clamped = idx.min(RESOLUTION_PRESETS.len() - 1);
        let (w, h) = RESOLUTION_PRESETS[clamped];
        self.display.desktop_width = w;
        self.display.desktop_height = h;
        self.status_message = format!("Display resolution: {} x {}", w, h);
    }

    fn state_label(&self) -> String {
        match &self.state {
            RdpConnectionState::Disconnected => "Disconnected".to_string(),
            RdpConnectionState::ResolvingHost => "Resolving host...".to_string(),
            RdpConnectionState::ConnectingTcp => "Connecting TCP:3389...".to_string(),
            RdpConnectionState::TlsHandshake => "TLS handshake...".to_string(),
            RdpConnectionState::CredSspAuth => "CredSSP authenticating...".to_string(),
            RdpConnectionState::ChannelSetup => "Setting up virtual channels...".to_string(),
            RdpConnectionState::Connected => "Connected".to_string(),
            RdpConnectionState::Reconnecting { attempt } => {
                format!("Reconnecting (attempt {})...", attempt)
            }
            RdpConnectionState::Disconnecting => "Disconnecting...".to_string(),
            RdpConnectionState::Error(msg) => format!("Error: {}", msg),
        }
    }

    /// Handles a left mouse click at `(x, y)` in a viewport of `(width, height)`.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let wi = width.max(480) as i32;
        let hi = height.max(360) as i32;
        if x < 0 || y < 0 || x >= wi || y >= hi {
            return false;
        }

        // Bottom action bar (y: hi-54..hi-24)
        let bar_y = hi - 52;
        if y >= bar_y && y <= bar_y + 26 {
            // Show/Hide Options button (x: 14..128)
            if (14..=128).contains(&x) {
                self.options_expanded = !self.options_expanded;
                self.status_message = if self.options_expanded {
                    "Options expanded".to_string()
                } else {
                    "Options collapsed".to_string()
                };
                return true;
            }
            // Connect / Advance button (x: wi-206..wi-110)
            if x >= wi - 206 && x <= wi - 110 {
                match self.state {
                    RdpConnectionState::Disconnected | RdpConnectionState::Error(_) => {
                        match self.begin_connect() {
                            Ok(()) => {
                                self.status_message =
                                    format!("Connecting to {}...", self.full_address);
                            }
                            Err(e) => {
                                self.status_message = e;
                            }
                        }
                    }
                    RdpConnectionState::Connected => {
                        self.trigger_reconnect();
                        self.status_message = self.state_label();
                    }
                    _ => {
                        self.advance_handshake();
                        self.status_message = self.state_label();
                    }
                }
                return true;
            }
            // Disconnect button (x: wi-102..wi-14)
            if x >= wi - 102 && x <= wi - 14 {
                self.disconnect();
                self.status_message = "Disconnected".to_string();
                return true;
            }
        }

        if !self.options_expanded {
            return false;
        }

        // Tab strip (y: 52..76)
        if (52..=76).contains(&y) {
            for (i, &tab) in MstscTab::all().iter().enumerate() {
                let tx = 14 + (i as i32) * 88;
                if x >= tx && x < tx + 84 {
                    self.active_tab = tab;
                    self.status_message = format!("Tab: {}", tab.label());
                    return true;
                }
            }
        }

        // Active tab body controls
        match self.active_tab {
            MstscTab::General => {
                // Computer input box (y: 102..126)
                if x >= 118 && x <= wi - 26 && (102..=126).contains(&y) {
                    self.focused_field = MstscFocusField::Computer;
                    self.status_message = "Editing Computer address".to_string();
                    return true;
                }
                // Username input box (y: 136..160)
                if x >= 118 && x <= wi - 26 && (136..=160).contains(&y) {
                    self.focused_field = MstscFocusField::Username;
                    self.status_message = "Editing User name".to_string();
                    return true;
                }
                // Allow me to save credentials checkbox (y: 174..192)
                if (26..=260).contains(&x) && (174..=192).contains(&y) {
                    self.save_credentials = !self.save_credentials;
                    self.status_message = if self.save_credentials {
                        "Credential saving enabled".to_string()
                    } else {
                        "Credential saving disabled".to_string()
                    };
                    return true;
                }
                // Save Default.rdp button (y: 214..238)
                if (26..=156).contains(&x) && (214..=238).contains(&y) {
                    let rdp_txt = self.to_rdp_file();
                    self.status_message = format!(
                        r"Saved {}\Documents\Default.rdp ({} bytes)",
                        self.user_profile,
                        rdp_txt.len()
                    );
                    return true;
                }
            }
            MstscTab::Display => {
                // Resolution slider track (x: 34..wi-34, y: 112..136)
                let track_x = 34;
                let track_w = (wi - 68).max(120);
                if x >= track_x && x <= track_x + track_w && (112..=136).contains(&y) {
                    let frac = ((x - track_x) as f32 / (track_w as f32)).clamp(0.0, 1.0);
                    let idx = (frac * ((RESOLUTION_PRESETS.len() - 1) as f32)).round() as usize;
                    self.set_resolution_preset(idx);
                    return true;
                }
                // Checkboxes
                if (26..=260).contains(&x) && (164..=182).contains(&y) {
                    self.display.full_screen = !self.display.full_screen;
                    self.status_message = format!("Full screen: {}", self.display.full_screen);
                    return true;
                }
                if (26..=260).contains(&x) && (192..=210).contains(&y) {
                    self.display.use_multimon = !self.display.use_multimon;
                    self.status_message = format!("All monitors: {}", self.display.use_multimon);
                    return true;
                }
                if (26..=260).contains(&x) && (220..=238).contains(&y) {
                    self.display.smart_sizing = !self.display.smart_sizing;
                    self.status_message = format!("Smart sizing: {}", self.display.smart_sizing);
                    return true;
                }
            }
            MstscTab::LocalResources => {
                // Audio mode cycle button (y: 106..130)
                if x >= 120 && x <= wi - 26 && (106..=130).contains(&y) {
                    self.local_resources.audio_mode = self.local_resources.audio_mode.next();
                    self.status_message =
                        format!("Remote audio: {}", self.local_resources.audio_mode.label());
                    return true;
                }
                // Redirection checkboxes
                if (26..=240).contains(&x) && (152..=170).contains(&y) {
                    self.local_resources.redirect_clipboard =
                        !self.local_resources.redirect_clipboard;
                    return true;
                }
                if (26..=240).contains(&x) && (178..=196).contains(&y) {
                    self.local_resources.redirect_printers =
                        !self.local_resources.redirect_printers;
                    return true;
                }
                if (26..=240).contains(&x) && (204..=222).contains(&y) {
                    self.local_resources.redirect_drives = !self.local_resources.redirect_drives;
                    return true;
                }
                if (26..=240).contains(&x) && (230..=248).contains(&y) {
                    self.local_resources.redirect_smartcards =
                        !self.local_resources.redirect_smartcards;
                    return true;
                }
            }
            MstscTab::Experience => {
                if (26..=280).contains(&x) && (116..=134).contains(&y) {
                    self.font_smoothing = !self.font_smoothing;
                    return true;
                }
                if (26..=280).contains(&x) && (144..=162).contains(&y) {
                    self.persistent_bitmap_cache = !self.persistent_bitmap_cache;
                    return true;
                }
            }
            MstscTab::Advanced => {}
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            0x09 => {
                // VK_TAB cycles active tab
                self.active_tab = self.active_tab.next();
                self.status_message = format!("Tab: {}", self.active_tab.label());
                true
            }
            0x27 => {
                // VK_RIGHT
                if self.active_tab == MstscTab::Display {
                    let idx = self.resolution_preset_index();
                    if idx + 1 < RESOLUTION_PRESETS.len() {
                        self.set_resolution_preset(idx + 1);
                        return true;
                    }
                    return false;
                }
                self.active_tab = self.active_tab.next();
                true
            }
            0x25 => {
                // VK_LEFT
                if self.active_tab == MstscTab::Display {
                    let idx = self.resolution_preset_index();
                    if idx > 0 {
                        self.set_resolution_preset(idx - 1);
                        return true;
                    }
                    return false;
                }
                self.active_tab = self.active_tab.prev();
                true
            }
            0x08 => {
                // VK_BACK
                match self.focused_field {
                    MstscFocusField::Computer => self.full_address.pop().is_some(),
                    MstscFocusField::Username => self.username.pop().is_some(),
                    MstscFocusField::None => false,
                }
            }
            0x20 => {
                // VK_SPACE toggles primary checkbox on active tab
                match self.active_tab {
                    MstscTab::General => {
                        self.save_credentials = !self.save_credentials;
                        true
                    }
                    MstscTab::Display => {
                        self.display.full_screen = !self.display.full_screen;
                        true
                    }
                    MstscTab::LocalResources => {
                        self.local_resources.redirect_clipboard =
                            !self.local_resources.redirect_clipboard;
                        true
                    }
                    MstscTab::Experience => {
                        self.font_smoothing = !self.font_smoothing;
                        true
                    }
                    MstscTab::Advanced => false,
                }
            }
            0x0D => {
                // VK_RETURN starts or advances connection
                match self.state {
                    RdpConnectionState::Disconnected | RdpConnectionState::Error(_) => {
                        let _ = self.begin_connect();
                    }
                    _ => {
                        self.advance_handshake();
                    }
                }
                self.status_message = self.state_label();
                true
            }
            _ => false,
        }
    }

    /// Handles printable text input for focused Computer / User name fields.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() || !ch.is_ascii() {
            return false;
        }
        match self.focused_field {
            MstscFocusField::Computer => {
                if self.full_address.len() < 64 {
                    self.full_address.push(ch);
                    return true;
                }
                false
            }
            MstscFocusField::Username => {
                if self.username.len() < 64 {
                    self.username.push(ch);
                    return true;
                }
                false
            }
            MstscFocusField::None => false,
        }
    }

    /// Renders Remote Desktop Connection to an RGBA32 framebuffer using
    /// `crate::ported::text_render`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(480) as usize;
        let h = height.max(360) as usize;
        let wi = w as i32;
        let hi = h as i32;
        let mut buf = vec![0xFFu8; w * h * 4];

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xBD, 0xBD, 0xBD, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];
        let accent = [0x00, 0x66, 0xCC, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Classic blue RDP top banner
        fill_rect(&mut buf, w, 0, 0, wi, 46, [0x0F, 0x4C, 0x81, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            8,
            "Remote Desktop Connection",
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(13.5),
            wi - 14,
        );
        let subtitle = format!(
            "Profile: {} ({}) | {}",
            self.owner_name, self.owner_email, self.state_label()
        );
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            27,
            &subtitle,
            [0xD8, 0xEB, 0xFF, 0xFF],
            TextStyle::regular(10.0),
            wi - 14,
        );

        if self.options_expanded {
            // Tab strip
            for (i, &tab) in MstscTab::all().iter().enumerate() {
                let tx = 14 + (i as i32) * 88;
                let active = tab == self.active_tab;
                fill_rect(
                    &mut buf,
                    w,
                    tx,
                    52,
                    84,
                    24,
                    if active { surface } else { [0xE2, 0xE2, 0xE2, 0xFF] },
                );
                stroke_rect(&mut buf, w, tx, 52, 84, 24, border);
                if active {
                    fill_rect(&mut buf, w, tx + 1, 52, 82, 2, accent);
                }
                let tw = measure_text_px(tab.label(), TextStyle::bold(10.0));
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tx + ((84 - tw) / 2).max(4),
                    58,
                    tab.label(),
                    fg,
                    TextStyle::bold(10.0),
                    tx + 80,
                );
            }

            // Tab body frame
            let body_x = 14;
            let body_y = 76;
            let body_w = wi - 28;
            let body_h = (hi - 138).max(150);
            fill_rect(&mut buf, w, body_x, body_y, body_w, body_h, surface);
            stroke_rect(&mut buf, w, body_x, body_y, body_w, body_h, border);

            match self.active_tab {
                MstscTab::General => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        26,
                        84,
                        "Logon settings",
                        fg,
                        TextStyle::bold(11.0),
                        wi - 26,
                    );

                    draw_text_rgba32(&mut buf, w, 26, 108, "Computer:", fg, TextStyle::regular(10.5), 114);
                    fill_rect(&mut buf, w, 118, 102, wi - 144, 24, surface);
                    stroke_rect(
                        &mut buf,
                        w,
                        118,
                        102,
                        wi - 144,
                        24,
                        if self.focused_field == MstscFocusField::Computer {
                            accent
                        } else {
                            border
                        },
                    );
                    let comp_txt = if self.full_address.is_empty() {
                        "Example: 10.0.0.50:3389"
                    } else {
                        &self.full_address
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        124,
                        108,
                        comp_txt,
                        if self.full_address.is_empty() { muted } else { fg },
                        TextStyle::regular(10.5),
                        wi - 30,
                    );

                    draw_text_rgba32(&mut buf, w, 26, 142, "User name:", fg, TextStyle::regular(10.5), 114);
                    fill_rect(&mut buf, w, 118, 136, wi - 144, 24, surface);
                    stroke_rect(
                        &mut buf,
                        w,
                        118,
                        136,
                        wi - 144,
                        24,
                        if self.focused_field == MstscFocusField::Username {
                            accent
                        } else {
                            border
                        },
                    );
                    let user_txt = if self.username.is_empty() {
                        &self.owner_email
                    } else {
                        &self.username
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        124,
                        142,
                        user_txt,
                        if self.username.is_empty() { muted } else { fg },
                        TextStyle::regular(10.5),
                        wi - 30,
                    );

                    draw_checkbox(
                        &mut buf,
                        w,
                        26,
                        176,
                        self.save_credentials,
                        "Allow me to save credentials",
                        fg,
                        accent,
                        wi - 26,
                    );
                    draw_button(&mut buf, w, 26, 214, 130, 24, "Save Default.rdp", fg);
                    let rdp_hint = format!(r"{}\Documents\Default.rdp", self.user_profile);
                    draw_text_rgba32(&mut buf, w, 166, 220, &rdp_hint, muted, TextStyle::regular(9.5), wi - 24);
                }
                MstscTab::Display => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        26,
                        86,
                        "Display configuration",
                        fg,
                        TextStyle::bold(11.0),
                        wi - 26,
                    );
                    let track_x = 34;
                    let track_w = (wi - 68).max(120);
                    fill_rect(&mut buf, w, track_x, 122, track_w, 4, [0xCC, 0xCC, 0xCC, 0xFF]);
                    let idx = self.resolution_preset_index();
                    let thumb_x = track_x
                        + ((idx as i32) * (track_w - 12))
                            / ((RESOLUTION_PRESETS.len() - 1) as i32);
                    fill_rect(&mut buf, w, thumb_x, 114, 12, 20, accent);

                    let res_lbl = format!(
                        "{} x {} pixels ({}-bit color)",
                        self.display.desktop_width,
                        self.display.desktop_height,
                        self.display.session_bpp
                    );
                    draw_text_rgba32(&mut buf, w, 34, 140, &res_lbl, fg, TextStyle::bold(10.5), wi - 26);

                    draw_checkbox(&mut buf, w, 26, 166, self.display.full_screen, "Full screen mode", fg, accent, wi - 26);
                    draw_checkbox(&mut buf, w, 26, 194, self.display.use_multimon, "Use all my monitors for the remote session", fg, accent, wi - 26);
                    draw_checkbox(&mut buf, w, 26, 222, self.display.smart_sizing, "Enable smart sizing", fg, accent, wi - 26);
                }
                MstscTab::LocalResources => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        26,
                        84,
                        "Remote audio & local devices",
                        fg,
                        TextStyle::bold(11.0),
                        wi - 26,
                    );
                    draw_text_rgba32(&mut buf, w, 26, 112, "Audio:", fg, TextStyle::regular(10.5), 114);
                    draw_button(
                        &mut buf,
                        w,
                        120,
                        106,
                        wi - 146,
                        24,
                        self.local_resources.audio_mode.label(),
                        fg,
                    );
                    draw_checkbox(&mut buf, w, 26, 154, self.local_resources.redirect_clipboard, "Clipboard", fg, accent, wi - 26);
                    draw_checkbox(&mut buf, w, 26, 180, self.local_resources.redirect_printers, "Printers", fg, accent, wi - 26);
                    draw_checkbox(&mut buf, w, 26, 206, self.local_resources.redirect_drives, "Local drives", fg, accent, wi - 26);
                    draw_checkbox(&mut buf, w, 26, 232, self.local_resources.redirect_smartcards, "Smart cards", fg, accent, wi - 26);
                }
                MstscTab::Experience => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        26,
                        86,
                        "Performance",
                        fg,
                        TextStyle::bold(11.0),
                        wi - 26,
                    );
                    draw_checkbox(&mut buf, w, 26, 118, self.font_smoothing, "Font smoothing (ClearType)", fg, accent, wi - 26);
                    draw_checkbox(&mut buf, w, 26, 146, self.persistent_bitmap_cache, "Persistent bitmap caching", fg, accent, wi - 26);
                }
                MstscTab::Advanced => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        26,
                        86,
                        "Server authentication & profile",
                        fg,
                        TextStyle::bold(11.0),
                        wi - 26,
                    );
                    let lines = [
                        format!("Account: {} <{}>", self.owner_name, self.owner_email),
                        format!("Profile Directory: {}", self.user_profile),
                        format!("Session State: {}", self.state_label()),
                        format!("Handshake Transitions: {}", self.state_history.len()),
                    ];
                    for (i, line) in lines.iter().enumerate() {
                        draw_text_rgba32(&mut buf, w, 26, 116 + (i as i32) * 22, line, fg, TextStyle::regular(10.5), wi - 24);
                    }
                }
            }
        }

        // Bottom action bar
        let bar_y = hi - 52;
        let opt_lbl = if self.options_expanded {
            "Hide Options"
        } else {
            "Show Options"
        };
        draw_button(&mut buf, w, 14, bar_y, 114, 24, opt_lbl, fg);

        let connect_lbl = match self.state {
            RdpConnectionState::Disconnected | RdpConnectionState::Error(_) => "Connect",
            RdpConnectionState::Connected => "Reconnect",
            _ => "Advance",
        };
        draw_button(&mut buf, w, wi - 206, bar_y, 96, 24, connect_lbl, fg);
        draw_button(&mut buf, w, wi - 102, bar_y, 88, 24, "Disconnect", fg);

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
            &self.status_message,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.0));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        y + 5,
        label,
        fg,
        TextStyle::regular(10.0),
        x + w - 4,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_checkbox(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    checked: bool,
    label: &str,
    fg: [u8; 4],
    accent: [u8; 4],
    max_x: i32,
) {
    fill_rect(buf, stride_px, x, y, 13, 13, [0xFF, 0xFF, 0xFF, 0xFF]);
    stroke_rect(buf, stride_px, x, y, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
    if checked {
        fill_rect(buf, stride_px, x + 3, y + 3, 7, 7, accent);
    }
    draw_text_rgba32(
        buf,
        stride_px,
        x + 20,
        y,
        label,
        fg,
        TextStyle::regular(10.5),
        max_x,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mstsc_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = MstscApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 520u32;
        let h = 380u32;
        let fb_initial = app.render_rgba32(w, h);

        // Type remote address into focused Computer field
        for ch in "10.0.0.42:3389".chars() {
            assert!(app.handle_char(ch));
        }
        assert_eq!(app.full_address, "10.0.0.42:3389");
        let fb_typed = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_typed);

        // Click Display tab (index 1 -> x = 14 + 88 = 102)
        assert!(app.handle_mouse_click(120, 62, w, h));
        assert_eq!(app.active_tab, MstscTab::Display);
        let fb_display = app.render_rgba32(w, h);
        assert_ne!(fb_typed, fb_display);

        // Click left end of resolution slider -> 800x600
        assert!(app.handle_mouse_click(36, 124, w, h));
        assert_eq!(app.display.desktop_width, 800);
        assert_eq!(app.display.desktop_height, 600);
        let fb_res = app.render_rgba32(w, h);
        assert_ne!(fb_display, fb_res);

        // Press Tab to move to Local Resources and Space to toggle clipboard redirection
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_tab, MstscTab::LocalResources);
        assert!(app.local_resources.redirect_clipboard);
        assert!(app.handle_keydown(0x20));
        assert!(!app.local_resources.redirect_clipboard);
        let fb_local_res = app.render_rgba32(w, h);
        assert_ne!(fb_res, fb_local_res);

        // Click Connect button to begin handshake
        assert!(app.handle_mouse_click((w as i32) - 150, (h as i32) - 40, w, h));
        assert_eq!(app.state, RdpConnectionState::ResolvingHost);
        let fb_connecting = app.render_rgba32(w, h);
        assert_ne!(fb_local_res, fb_connecting);

        // Verify host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
