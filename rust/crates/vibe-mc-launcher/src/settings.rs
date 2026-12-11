//! The launcher's settings, saved as JSON under the storage key `settings`.

use crate::host::Host;
use anyhow::Result;
use serde::{Deserialize, Serialize};

const KEY: &str = "settings";

/// How the player identifies to servers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// A chosen name and `--accessToken offline`: joins servers with `online-mode=false`.
    #[default]
    Offline,
    /// A signed-in Microsoft account: joins online-mode servers too.
    Microsoft,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub mode: Mode,
    /// The offline name.
    pub username: String,
    /// The signed-in account used in Microsoft mode.
    pub account: Option<String>,
    pub ram_mb: u32,
    pub game_dir: String,
    pub selected_version: Option<String>,
    pub show_snapshots: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            mode: Mode::Offline,
            username: "Player".into(),
            account: None,
            ram_mb: 2048,
            game_dir: crate::DEFAULT_GAME_DIR.into(),
            selected_version: None,
            show_snapshots: false,
        }
    }
}

impl Settings {
    /// Settings from JSON; missing or bad fields fall back to their defaults.
    pub fn from_json(text: &str) -> Self {
        let mut settings: Settings = serde_json::from_str(text).unwrap_or_default();
        settings.normalize();
        settings
    }

    /// Keeps values the game and the JVM accept.
    pub fn normalize(&mut self) {
        if crate::offline::validate_username(&self.username).is_err() {
            self.username = Settings::default().username;
        }
        self.ram_mb = self.ram_mb.clamp(512, 16384);
        if !self.game_dir.starts_with('/') || self.game_dir.split('/').any(|c| c == "..") {
            self.game_dir = crate::DEFAULT_GAME_DIR.into();
        }
    }

    pub fn load<H: Host>(host: &H) -> Self {
        host.storage_get(KEY)
            .ok()
            .flatten()
            .map(|text| Settings::from_json(&text))
            .unwrap_or_default()
    }

    pub fn save<H: Host>(&self, host: &H) -> Result<()> {
        host.storage_set(KEY, &serde_json::to_string(self)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let s = Settings::from_json(r#"{"mode":"microsoft","ramMb":4096}"#);
        assert_eq!(s.mode, Mode::Microsoft);
        assert_eq!(s.ram_mb, 4096);
        assert_eq!(s.game_dir, "/home/user/.minecraft");
        assert_eq!(s.username, "Player");
    }

    #[test]
    fn bad_values_are_fixed() {
        let s = Settings::from_json(r#"{"username":"a b","ramMb":1,"gameDir":"../x"}"#);
        assert_eq!(s.username, "Player");
        assert_eq!(s.ram_mb, 512);
        assert_eq!(s.game_dir, "/home/user/.minecraft");
        assert_eq!(Settings::from_json("not json"), Settings::default());
    }
}
