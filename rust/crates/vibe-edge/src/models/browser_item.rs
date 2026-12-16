//! Faithful 1:1 port of `LegacyEdge/Models/BrowserItem.cs` (lines 1-15).

use serde::{Deserialize, Serialize};

use crate::util::{current_unix_seconds, format_general_datetime};

/// Persisted browser entry used for Favorites, Reading List, History,
/// legacy Downloads, and Set-Aside Tabs.
///
/// Mirrors `LegacyEdge.Models.BrowserItem` (L5-L14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowserItem {
    #[serde(rename = "title", default)]
    pub title: String,
    #[serde(rename = "url", default)]
    pub url: String,
    #[serde(rename = "icon", default)]
    pub icon_url: String,
    #[serde(rename = "token", default)]
    pub token: String,
    #[serde(rename = "folder", default)]
    pub folder: String,
    /// Unix timestamp in seconds, matching `DateTimeOffset Added = DateTimeOffset.Now`.
    #[serde(rename = "added", default = "current_unix_seconds")]
    pub added: i64,
}

impl Default for BrowserItem {
    fn default() -> Self {
        Self {
            title: String::new(),
            url: String::new(),
            icon_url: String::new(),
            token: String::new(),
            folder: String::new(),
            added: current_unix_seconds(),
        }
    }
}

impl BrowserItem {
    /// Creates a new `BrowserItem` with the given title and URL and current timestamp.
    pub fn new(title: impl Into<String>, url: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            url: url.into(),
            added: current_unix_seconds(),
            ..Self::default()
        }
    }

    /// Mirrors `public string Detail => Added.ToString("g");` (L13).
    pub fn detail(&self) -> String {
        format_general_datetime(self.added)
    }
}
