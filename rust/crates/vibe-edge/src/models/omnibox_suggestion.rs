//! Faithful 1:1 port of `LegacyEdge/Models/OmniboxSuggestion.cs` (lines 1-18).

use serde::{Deserialize, Serialize};

use crate::util::Guid;

/// Address bar / omnibox autocomplete suggestion entry.
///
/// Mirrors `LegacyEdge.Models.OmniboxSuggestion` (L5-L17).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct OmniboxSuggestion {
    pub title: String,
    pub detail: String,
    pub address: String,
    pub glyph: String,
    pub kind: String,
    pub action_label: String,
    pub tab_id: Guid,
    pub rank: i32,
    pub can_delete: bool,
}

impl OmniboxSuggestion {
    /// Mirrors `public string AutomationName => string.IsNullOrWhiteSpace(Detail) ? Title : Title + ", " + Detail;` (L16).
    pub fn automation_name(&self) -> String {
        if self.detail.trim().is_empty() {
            self.title.clone()
        } else {
            format!("{}, {}", self.title, self.detail)
        }
    }
}
