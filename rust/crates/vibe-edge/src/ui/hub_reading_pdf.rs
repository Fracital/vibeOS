//! Faithful 1:1 port of `LegacyEdge/MainPage.xaml.cs` lines 2501-5300:
//! - Omnibox autocomplete scoring, ranking, selection, and popup geometry (L2501-L2790)
//! - Security flyout and Favorite flyout controllers (L2791-L2922)
//! - Reading View eligibility, extraction, themes, typography, and HTML generation (L2923-L2958, L7478-L7583)
//! - Read Aloud speech segmentation, playback, rate/voice controls, and DOM highlight scripts (L2959-L3248)
//! - Hub pane (Favorites, Reading List, Books, History, Downloads, Set-Aside Tabs, Open Tabs),
//!   Tab Preview Bar, Tab Context Menu, Download Shelf, Hub Pin/Expand, and Legacy Support banner (L3249-L4267)
//! - Find on Page state machine, match highlight scripts, and case-sensitivity (L4268-L4580)
//! - Page Zoom controls and per-host zoom preferences (L4581-L4620)
//! - Local file viewer and PDF Reader (navigation, zoom, fit-width/fit-page, rotation,
//!   two-page spread, TOC, search, toolbar auto-hide, save/print) (L4621-L5300)
//! - F12 DevTools integration hooks wired to `crate::devtools::EdgeDevTools`

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::devtools::{
    ConsoleLevel, DevToolsPanel, EdgeDevTools, JsEvalResult, JsRuntimeBridge, NetworkRecord,
    NetworkTiming, ScriptSource,
};
use crate::models::browser_tab::{PdfDocumentMeta, PdfPageImage};
use crate::models::{
    BrowserItem, BrowserTab, DownloadItem, LegacyDownloadState, OmniboxSuggestion, StorageFileRef,
    Visibility,
};
use crate::services::{BrowserDataStore, DownloadCoordinator, FutureAccessRegistry};
use crate::stomp_bridge::{StompRequest, StompResponse};
use crate::theme::{EDGE_BLUE, EDGE_PDF_CANVAS_BG, EDGE_PDF_TOOLBAR_BG, EDGE_SECURE_LOCK_GREEN, RgbaColor};
use crate::util::{
    Guid, current_unix_seconds, extract_uri_host, extract_uri_scheme, percent_decode,
};

/// Alias matching callers that refer to `crate::devtools::EdgeDevTools` as `DevToolsSession`.
pub type DevToolsSession = EdgeDevTools;

// =============================================================================
// Shared pure helpers (mirrors L7462-L7477 and L2618-L2673)
// =============================================================================

/// Mirrors `IsWebAddress(string value)` (L7462).
pub fn is_web_address(value: &str) -> bool {
    matches!(
        extract_uri_scheme(value).as_deref(),
        Some("http") | Some("https")
    )
}

/// Mirrors `HostLabel(string value)` (L7463).
pub fn host_label(value: &str) -> String {
    extract_uri_host(value).unwrap_or_else(|| "New tab".to_string())
}

/// Mirrors `SafeFileName(string value)` (L7466-L7471).
pub fn safe_file_name(value: &str) -> String {
    let raw = if value.trim().is_empty() {
        "download"
    } else {
        value
    };
    let mut cleaned = String::with_capacity(raw.len().min(80));
    for ch in raw.chars() {
        if cleaned.len() >= 80 {
            break;
        }
        if matches!(
            ch,
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'..='\x1F'
        ) {
            cleaned.push('_');
        } else {
            cleaned.push(ch);
        }
    }
    if cleaned.is_empty() {
        "download".to_string()
    } else {
        cleaned
    }
}

/// Mirrors `HtmlEncode(string value)` (L7473-L7476).
pub fn html_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Mirrors `NormalizeReadingText(string value)` (L7530-L7533).
pub fn normalize_reading_text(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Mirrors `SearchProviderFromTemplate(string template)` (L6122-L6130).
pub fn search_provider_from_template(template: &str) -> &'static str {
    let lower = template.to_ascii_lowercase();
    if lower.contains("google.") {
        "Google"
    } else if lower.contains("duckduckgo.") {
        "DuckDuckGo"
    } else if lower.contains("yahoo.") {
        "Yahoo"
    } else if lower.contains("bing.") {
        "Bing"
    } else {
        "Web"
    }
}

/// Percent-encodes query text for search template substitution.
fn escape_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{:02X}", byte);
        }
    }
    out
}

/// Normalizes a direct address bar input into an absolute URL.
fn normalize_direct_address(input: &str) -> String {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if extract_uri_scheme(trimmed).is_some() {
        return trimmed.to_string();
    }
    if trimmed.to_ascii_lowercase().starts_with("localhost") {
        return format!("http://{trimmed}");
    }
    format!("https://{trimmed}")
}

fn contains_ignore_ascii_case(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack
        .to_ascii_lowercase()
        .contains(&needle.to_ascii_lowercase())
}

fn starts_with_ignore_ascii_case(haystack: &str, prefix: &str) -> bool {
    haystack
        .to_ascii_lowercase()
        .starts_with(&prefix.to_ascii_lowercase())
}

// =============================================================================
// 1. Omnibox Suggestions & Geometry (MainPage.xaml.cs L2501-L2790)
// =============================================================================

/// Mirrors `ScoreOmniboxMatch(string query, string title, string address)` (L2618-L2645).
pub fn score_omnibox_match(query: &str, title: &str, address: &str) -> i32 {
    if query.is_empty() {
        return 0;
    }
    let searchable = format!("{title} {address}");
    for token in query.split(' ').filter(|t| !t.is_empty()) {
        if !contains_ignore_ascii_case(&searchable, token) {
            return -1;
        }
    }

    let mut score = 0;
    if address.eq_ignore_ascii_case(query) {
        score += 1600;
    } else if starts_with_ignore_ascii_case(address, query) {
        score += 900;
    } else if contains_ignore_ascii_case(address, query) {
        score += 450;
    }

    if title.eq_ignore_ascii_case(query) {
        score += 1400;
    } else if starts_with_ignore_ascii_case(title, query) {
        score += 800;
    } else if contains_ignore_ascii_case(title, query) {
        score += 350;
    }

    if let Some(host) = extract_uri_host(address) {
        if host.eq_ignore_ascii_case(query) {
            score += 1200;
        } else if starts_with_ignore_ascii_case(&host, query) {
            score += 700;
        }
    }
    score
}

/// Mirrors `LooksLikeDirectAddressInput(string input)` (L2647-L2655).
pub fn looks_like_direct_address_input(input: &str) -> bool {
    if input.trim().is_empty() || input.contains(' ') {
        return false;
    }
    if starts_with_ignore_ascii_case(input, "view-source:")
        || starts_with_ignore_ascii_case(input, "legacyedge-file:")
        || starts_with_ignore_ascii_case(input, "localhost")
    {
        return true;
    }
    if extract_uri_scheme(input).is_some() {
        return true;
    }
    input.contains('.')
}

/// Mirrors `OmniboxAddressKey(string address)` (L2657-L2663).
pub fn omnibox_address_key(address: &str) -> String {
    let trimmed = address.trim();
    if trimmed.ends_with('/') && !trimmed.contains('?') && !trimmed.contains('#') {
        trimmed.trim_end_matches('/').to_string()
    } else {
        trimmed.to_string()
    }
}

/// Mirrors `DisplayOmniboxAddress(string address)` (L2665-L2672).
pub fn display_omnibox_address(address: &str) -> String {
    let mut value = address.trim();
    if value.len() >= 8 && value[..8].eq_ignore_ascii_case("https://") {
        value = &value[8..];
    } else if value.len() >= 7 && value[..7].eq_ignore_ascii_case("http://") {
        value = &value[7..];
    }
    if value.ends_with('/') && !value.contains('?') && !value.contains('#') {
        value = value.trim_end_matches('/');
    }
    value.to_string()
}

/// Computed layout geometry for the Omnibox popup (mirrors `PositionOmniboxPopup`, L2728-L2746).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct OmniboxPopupGeometry {
    pub width: f64,
    pub max_height: f64,
    pub list_max_height: f64,
    pub horizontal_offset: f64,
    pub vertical_offset: f64,
}

/// Action returned by `OmniboxController::activate_suggestion` (L2692-L2717).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum OmniboxActivation {
    None,
    SwitchToTab(Guid),
    NavigateCurrentTab(String),
    OpenNewTab { address: String, is_private: bool },
}

/// Focus target selected by `focus_current_content` (L2783-L2789).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ContentFocusTarget {
    PdfScrollViewer,
    WebView,
    None,
}

/// State machine for the Legacy Edge address bar autocomplete dropdown (L2480-L2790).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OmniboxController {
    pub suggestions: Vec<OmniboxSuggestion>,
    pub selected_index: Option<usize>,
    pub is_open: bool,
    pub address_text: String,
    pub typed_text: String,
    pub original_text: String,
    pub is_editing: bool,
    pub suppress_text_changed: bool,
    pub popup_geometry: OmniboxPopupGeometry,
}

impl OmniboxController {
    /// Mirrors `RefreshOmniboxSuggestions` (L2480-L2616).
    #[allow(clippy::too_many_arguments)]
    pub fn refresh_suggestions(
        &mut self,
        raw_query: &str,
        tabs: &[BrowserTab],
        current_tab_id: Option<Guid>,
        current_private: bool,
        favorites: &[BrowserItem],
        history: &[BrowserItem],
        store: &BrowserDataStore,
    ) {
        let query = raw_query.trim();
        self.typed_text = query.to_string();
        let mut candidates: Vec<OmniboxSuggestion> = Vec::new();

        for (index, tab) in tabs.iter().enumerate() {
            if Some(tab.id) == current_tab_id || tab.address.trim().is_empty() {
                continue;
            }
            if tab.is_private != current_private {
                continue;
            }
            let score = score_omnibox_match(query, &tab.title, &tab.address);
            if score < 0 {
                continue;
            }
            let tab_label = if tab.title.trim().is_empty() {
                host_label(&tab.address)
            } else {
                tab.title.clone()
            };
            candidates.push(OmniboxSuggestion {
                title: display_omnibox_address(&tab.address),
                detail: format!("Open tab  \u{00B7}  {}", tab.address),
                address: tab.address.clone(),
                glyph: "\u{E737}".to_string(),
                kind: "tab".to_string(),
                action_label: format!("{tab_label}  \u{00B7}  Switch to tab"),
                tab_id: tab.id,
                rank: 30000 + score - (index as i32),
                can_delete: false,
            });
        }

        for (index, favorite) in favorites.iter().enumerate() {
            if favorite.url.trim().is_empty() {
                continue;
            }
            let score = score_omnibox_match(query, &favorite.title, &favorite.url);
            if score < 0 {
                continue;
            }
            candidates.push(OmniboxSuggestion {
                title: display_omnibox_address(&favorite.url),
                detail: format!("Favorite  \u{00B7}  {}", favorite.url),
                address: favorite.url.clone(),
                glyph: "\u{E734}".to_string(),
                kind: "favorite".to_string(),
                action_label: if favorite.title.trim().is_empty() {
                    "Favorite".to_string()
                } else {
                    favorite.title.clone()
                },
                tab_id: Guid::EMPTY,
                rank: 20000 + score - (index as i32),
                can_delete: false,
            });
        }

        if !current_private {
            for (index, item) in history.iter().enumerate() {
                if item.url.trim().is_empty() {
                    continue;
                }
                let score = score_omnibox_match(query, &item.title, &item.url);
                if score < 0 {
                    continue;
                }
                candidates.push(OmniboxSuggestion {
                    title: display_omnibox_address(&item.url),
                    detail: format!("History  \u{00B7}  {}", item.url),
                    address: item.url.clone(),
                    glyph: "\u{E81C}".to_string(),
                    kind: "history".to_string(),
                    action_label: if item.title.trim().is_empty() {
                        "History".to_string()
                    } else {
                        item.title.clone()
                    },
                    tab_id: Guid::EMPTY,
                    rank: 10000 + score - (index as i32),
                    can_delete: true,
                });
            }
        }

        let is_direct_input = looks_like_direct_address_input(query);
        if is_direct_input {
            let target = normalize_direct_address(query);
            candidates.push(OmniboxSuggestion {
                title: query.to_string(),
                detail: target.clone(),
                address: target,
                glyph: "\u{E774}".to_string(),
                kind: "website".to_string(),
                action_label: "Go to website".to_string(),
                tab_id: Guid::EMPTY,
                rank: 29000,
                can_delete: false,
            });
        }

        candidates.sort_by(|a, b| {
            b.rank
                .cmp(&a.rank)
                .then_with(|| a.title.to_ascii_lowercase().cmp(&b.title.to_ascii_lowercase()))
        });

        let has_search_action = !query.is_empty() && store.show_search_suggestions();
        let search_action = if has_search_action {
            let template = store.search_template();
            let provider = search_provider_from_template(&template);
            let escaped = escape_query_component(query);
            let search_url = template.replace("{0}", &escaped);
            Some(OmniboxSuggestion {
                title: query.to_string(),
                detail: format!("Search the web for \"{query}\""),
                address: search_url,
                glyph: "\u{E721}".to_string(),
                kind: "search".to_string(),
                action_label: format!("{provider} search"),
                tab_id: Guid::EMPTY,
                rank: 0,
                can_delete: false,
            })
        } else {
            None
        };

        self.suggestions.clear();
        if let Some(ref action) = search_action
            && !is_direct_input
        {
            self.suggestions.push(action.clone());
        }

        let mut used_addresses: HashSet<String> = HashSet::new();
        let result_limit = if has_search_action { 7 } else { 8 };
        let mut local_result_count = 0usize;
        for candidate in candidates {
            let key = omnibox_address_key(&candidate.address).to_ascii_lowercase();
            if !key.is_empty() && !used_addresses.insert(key) {
                continue;
            }
            self.suggestions.push(candidate);
            local_result_count += 1;
            if local_result_count >= result_limit {
                break;
            }
        }

        if let Some(action) = search_action
            && is_direct_input
        {
            self.suggestions.push(action);
        }

        if self.suggestions.is_empty() {
            self.selected_index = None;
            self.is_open = false;
        } else {
            self.selected_index = if !query.is_empty() { Some(0) } else { None };
            self.is_open = true;
        }
    }

    /// Mirrors `MoveOmniboxSelection(int direction)` (L2674-L2690).
    pub fn move_selection(&mut self, direction: i32) -> Option<&OmniboxSuggestion> {
        let len = self.suggestions.len();
        if len == 0 {
            return None;
        }
        let next = match (self.selected_index, direction > 0) {
            (None, true) => 0,
            (None, false) => len - 1,
            (Some(idx), true) => (idx + 1) % len,
            (Some(idx), false) => (idx + len - 1) % len,
        };
        self.selected_index = Some(next);
        let preview = if self.suggestions[next].kind == "search" {
            self.typed_text.clone()
        } else {
            self.suggestions[next].address.clone()
        };
        self.set_address_box_text(&preview);
        self.suggestions.get(next)
    }

    /// Mirrors `ActivateOmniboxSuggestion(OmniboxSuggestion suggestion)` (L2692-L2717).
    pub fn activate_suggestion(
        &mut self,
        suggestion: &OmniboxSuggestion,
        open_in_new_tab: bool,
        tabs: &[BrowserTab],
        current_private: bool,
    ) -> OmniboxActivation {
        if suggestion.kind == "tab" && !open_in_new_tab {
            let found = tabs.iter().any(|t| t.id == suggestion.tab_id);
            self.close_popup(false, true, None);
            if found {
                return OmniboxActivation::SwitchToTab(suggestion.tab_id);
            }
        }

        let address = suggestion.address.clone();
        self.close_popup(false, true, None);
        if address.trim().is_empty() {
            return OmniboxActivation::None;
        }
        if open_in_new_tab {
            OmniboxActivation::OpenNewTab {
                address,
                is_private: current_private,
            }
        } else {
            OmniboxActivation::NavigateCurrentTab(address)
        }
    }

    /// Mirrors `DeleteHistorySuggestion(OmniboxSuggestion suggestion)` (L2719-L2726).
    pub fn delete_history_suggestion(
        &self,
        suggestion: &OmniboxSuggestion,
        history: &mut Vec<BrowserItem>,
        store: &BrowserDataStore,
    ) -> Option<&'static str> {
        if !suggestion.can_delete {
            return None;
        }
        let target_key = omnibox_address_key(&suggestion.address);
        let urls_to_remove: Vec<String> = history
            .iter()
            .filter(|item| omnibox_address_key(&item.url).eq_ignore_ascii_case(&target_key))
            .map(|item| item.url.clone())
            .collect();
        *history = store.remove_history_urls(&urls_to_remove);
        Some("Removed from history.")
    }

    /// Mirrors `PositionOmniboxPopup()` (L2728-L2746).
    #[allow(clippy::too_many_arguments)]
    pub fn position_popup(
        &mut self,
        window_width: f64,
        window_height: f64,
        toolbar_bottom_y: f64,
        address_bar_x: f64,
        address_bar_width: f64,
        download_shelf_inset: f64,
        legacy_support_open: bool,
        legacy_support_height: f64,
    ) {
        if window_width <= 0.0 || window_height <= 0.0 {
            return;
        }
        let mut reserved_bottom = 12.0 + download_shelf_inset;
        if legacy_support_open {
            reserved_bottom += legacy_support_height + 8.0;
        }
        let available_height = (window_height - toolbar_bottom_y - reserved_bottom).max(56.0);
        self.popup_geometry = OmniboxPopupGeometry {
            width: address_bar_width.max(0.0),
            max_height: available_height,
            list_max_height: (available_height - 8.0).max(48.0),
            horizontal_offset: address_bar_x.max(0.0),
            vertical_offset: toolbar_bottom_y.max(0.0),
        };
    }

    /// Mirrors `DismissOmniboxSelectionPreview()` (L2748-L2755).
    pub fn dismiss_selection_preview(&mut self) {
        let typed = self.typed_text.clone();
        self.set_address_box_text(&typed);
        self.is_open = false;
        self.selected_index = None;
        self.suggestions.clear();
    }

    /// Mirrors `CloseOmniboxPopup(bool restoreAddress, bool endEditing)` (L2757-L2764).
    pub fn close_popup(
        &mut self,
        restore_address: bool,
        end_editing: bool,
        current_tab_address: Option<&str>,
    ) {
        self.is_open = false;
        self.selected_index = None;
        self.suggestions.clear();
        if restore_address {
            let restored = current_tab_address
                .unwrap_or(self.original_text.as_str())
                .to_string();
            self.set_address_box_text(&restored);
        }
        if end_editing {
            self.is_editing = false;
        }
    }

    /// Mirrors `SetAddressBoxText(string value)` (L2766-L2771).
    pub fn set_address_box_text(&mut self, value: &str) {
        self.suppress_text_changed = true;
        self.address_text = value.to_string();
        self.suppress_text_changed = false;
    }

    /// Mirrors `IsInsideOmnibox(DependencyObject element)` (L2773-L2781).
    pub fn is_inside_omnibox(element_id: &str) -> bool {
        element_id == "AddressBox" || element_id == "OmniboxBorder"
    }

    /// Mirrors `FocusCurrentContent()` (L2783-L2789).
    pub fn focus_current_content(current_tab: Option<&BrowserTab>) -> ContentFocusTarget {
        match current_tab {
            Some(tab) if tab.is_pdf_view => ContentFocusTarget::PdfScrollViewer,
            Some(_) => ContentFocusTarget::WebView,
            None => ContentFocusTarget::None,
        }
    }
}

// =============================================================================
// 2. Security Flyout & Favorite Flyout (MainPage.xaml.cs L2791-L2922)
// =============================================================================

/// Presentation model for the address bar site-security flyout (L2791-L2842).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecurityFlyoutState {
    pub icon_glyph: String,
    pub icon_color: RgbaColor,
    pub heading: String,
    pub host: String,
    pub detail: String,
    pub protocol: String,
}

impl SecurityFlyoutState {
    /// Mirrors `SecurityFlyout_Opening` (L2791-L2842).
    pub fn populate_for_tab(tab: Option<&BrowserTab>) -> Self {
        if let Some(tab) = tab
            && let Some(ref local_file) = tab.local_file
        {
            return Self {
                icon_glyph: "\u{E8A5}".to_string(),
                icon_color: RgbaColor::rgb(95, 95, 95),
                heading: "Local file".to_string(),
                host: local_file.name.clone(),
                detail: "This document is stored on your device and was opened with permission granted through Windows.".to_string(),
                protocol: local_file.path.clone(),
            };
        }

        let address = tab.map(|t| t.address.as_str()).unwrap_or("");
        let scheme = extract_uri_scheme(address);
        let https_address = scheme.as_deref() == Some("https");
        let secure = https_address && tab.is_some_and(|t| t.last_navigation_succeeded);
        let web_address = matches!(scheme.as_deref(), Some("http") | Some("https"));
        let host = extract_uri_host(address).unwrap_or_else(|| address.to_string());

        if secure {
            Self {
                icon_glyph: "\u{E72E}".to_string(),
                icon_color: EDGE_SECURE_LOCK_GREEN,
                heading: "Connection is secure".to_string(),
                host,
                detail: "Your information (for example, passwords or credit card numbers) is private when it is sent to this site.".to_string(),
                protocol: "The EdgeHTML security subsystem verified this site's HTTPS connection.".to_string(),
            }
        } else if https_address {
            Self {
                icon_glyph: "\u{E946}".to_string(),
                icon_color: RgbaColor::rgb(95, 95, 95),
                heading: "Connection information unavailable".to_string(),
                host,
                detail: "This page did not finish loading, so its connection could not be verified.".to_string(),
                protocol: "Try reloading the page before entering sensitive information.".to_string(),
            }
        } else if web_address {
            Self {
                icon_glyph: "\u{E7BA}".to_string(),
                icon_color: RgbaColor::rgb(196, 43, 28),
                heading: "Connection is not secure".to_string(),
                host,
                detail: "Do not enter sensitive information on this site. It could be seen or changed by someone else.".to_string(),
                protocol: "This page was loaded over an unencrypted HTTP connection.".to_string(),
            }
        } else {
            Self {
                icon_glyph: "\u{E946}".to_string(),
                icon_color: RgbaColor::rgb(95, 95, 95),
                heading: "Site information".to_string(),
                host,
                detail: "This page has no connection information.".to_string(),
                protocol: "Browser and local pages do not use a website connection.".to_string(),
            }
        }
    }
}

/// Presentation and action state for the star/favorite flyout (L2844-L2922).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FavoriteFlyoutState {
    pub is_open: bool,
    pub heading: String,
    pub name_text: String,
    pub location_folder: String,
    pub remove_visible: bool,
    pub primary_button_label: String,
    pub reading_list_button_label: String,
}

impl FavoriteFlyoutState {
    /// Mirrors `FavoriteFlyout_Opening` (L2844-L2860).
    pub fn opening(
        &mut self,
        tab: Option<&BrowserTab>,
        favorites: &mut Vec<BrowserItem>,
        reading_list: &mut Vec<BrowserItem>,
        store: &BrowserDataStore,
    ) -> bool {
        let Some(tab) = tab else {
            return false;
        };
        if !is_web_address(&tab.address) {
            return false;
        }
        *favorites = store.load_favorites();
        *reading_list = store.load_reading_list();
        let existing = favorites
            .iter()
            .find(|item| item.url.eq_ignore_ascii_case(&tab.address));
        let reading_item = reading_list
            .iter()
            .find(|item| item.url.eq_ignore_ascii_case(&tab.address));
        let title = existing
            .map(|e| e.title.clone())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| {
                if tab.title.is_empty() {
                    tab.address.clone()
                } else {
                    tab.title.clone()
                }
            });

        self.is_open = true;
        self.heading = if existing.is_none() {
            "Save this page".to_string()
        } else {
            "Favorite saved".to_string()
        };
        self.name_text = title;
        self.location_folder = if existing.is_some_and(|e| e.folder.eq_ignore_ascii_case("FavoritesBar")) {
            "FavoritesBar".to_string()
        } else {
            "Favorites".to_string()
        };
        self.remove_visible = existing.is_some();
        self.primary_button_label = if existing.is_none() {
            "Add".to_string()
        } else {
            "Save".to_string()
        };
        self.reading_list_button_label = if reading_item.is_none() {
            "Add to reading list".to_string()
        } else {
            "Remove from reading list".to_string()
        };
        true
    }

    /// Mirrors `SaveFavorite_Click` (L2868-L2890).
    pub fn save_favorite(
        &mut self,
        tab: Option<&BrowserTab>,
        favorites: &mut Vec<BrowserItem>,
        store: &BrowserDataStore,
    ) -> Option<&'static str> {
        let tab = tab?;
        if !is_web_address(&tab.address) {
            return None;
        }
        let existing_present = favorites
            .iter()
            .any(|item| item.url.eq_ignore_ascii_case(&tab.address));
        let title = if self.name_text.trim().is_empty() {
            tab.title.clone()
        } else {
            self.name_text.trim().to_string()
        };
        let folder = if self.location_folder.trim().is_empty() {
            "Favorites".to_string()
        } else {
            self.location_folder.clone()
        };
        let item = BrowserItem {
            title,
            url: tab.address.clone(),
            icon_url: tab.icon_url.clone().unwrap_or_default(),
            token: String::new(),
            folder,
            added: current_unix_seconds(),
        };
        *favorites = store.upsert_favorite(item);
        self.is_open = false;
        Some(if existing_present {
            "Favorite updated."
        } else {
            "Added to favorites."
        })
    }

    /// Mirrors `RemoveFavorite_Click` (L2892-L2902).
    pub fn remove_favorite(
        &mut self,
        tab: Option<&BrowserTab>,
        favorites: &mut Vec<BrowserItem>,
        store: &BrowserDataStore,
    ) -> Option<&'static str> {
        let tab = tab?;
        let existing_url = favorites
            .iter()
            .find(|item| item.url.eq_ignore_ascii_case(&tab.address))
            .map(|item| item.url.clone())?;
        *favorites = store.remove_favorite(&existing_url);
        self.is_open = false;
        Some("Removed from favorites.")
    }

    /// Mirrors `ToggleReadingList_Click` (L2904-L2919).
    pub fn toggle_reading_list(
        &mut self,
        tab: Option<&BrowserTab>,
        reading_list: &mut Vec<BrowserItem>,
        store: &BrowserDataStore,
    ) -> Option<&'static str> {
        let tab = tab?;
        if !is_web_address(&tab.address) {
            return None;
        }
        let existing = reading_list
            .iter()
            .find(|item| item.url.eq_ignore_ascii_case(&tab.address))
            .cloned();
        self.is_open = false;
        if let Some(item) = existing {
            *reading_list = store.set_reading_list_item(item, false);
            Some("Removed from reading list.")
        } else {
            let item = BrowserItem {
                title: tab.title.clone(),
                url: tab.address.clone(),
                icon_url: tab.icon_url.clone().unwrap_or_default(),
                token: String::new(),
                folder: String::new(),
                added: current_unix_seconds(),
            };
            *reading_list = store.set_reading_list_item(item, true);
            Some("Added to reading list.")
        }
    }

    /// Mirrors `CloseFavoriteFlyout_Click` (L2921).
    pub fn close(&mut self) {
        self.is_open = false;
    }
}

// =============================================================================
// 3. Reading View & Read Aloud (MainPage.xaml.cs L2923-L3248, L7478-L7583)
// =============================================================================

/// EdgeHTML Reading View color themes (Light, Medium, Dark, Sepia).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum ReadingTheme {
    #[default]
    Sepia,
    Light,
    Medium,
    Dark,
}

impl ReadingTheme {
    /// Returns `(background_hex, text_hex, muted_hex, border_hex, highlight_hex)` CSS colors.
    pub const fn palette(self) -> (&'static str, &'static str, &'static str, &'static str, &'static str) {
        match self {
            Self::Sepia => ("#f7f4ec", "#282722", "#6c6860", "#b8afa1", "#d8eaf8"),
            Self::Light => ("#ffffff", "#1f1f1f", "#666666", "#cccccc", "#d8eaf8"),
            Self::Medium => ("#eaeaea", "#242424", "#5c5c5c", "#b0b0b0", "#c8e0f4"),
            Self::Dark => ("#1e1e1e", "#e6e6e6", "#a8a8a8", "#555555", "#264f78"),
        }
    }
}

/// EdgeHTML Reading View font size presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum ReadingFontSize {
    Small,
    #[default]
    Medium,
    Large,
    ExtraLarge,
}

impl ReadingFontSize {
    pub const fn body_px(self) -> u32 {
        match self {
            Self::Small => 16,
            Self::Medium => 20,
            Self::Large => 24,
            Self::ExtraLarge => 28,
        }
    }
}

/// EdgeHTML Reading View typeface selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum ReadingFontStyle {
    #[default]
    Serif,
    SansSerif,
}

impl ReadingFontStyle {
    pub const fn css_family(self) -> &'static str {
        match self {
            Self::Serif => "Georgia,'Times New Roman',serif",
            Self::SansSerif => "'Segoe UI',sans-serif",
        }
    }
}

/// A single extracted article block (mirrors `ReadingBlock` in L7498-L7505).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadingBlock {
    pub kind: String,
    pub text: String,
    pub url: String,
    pub alt: String,
    pub speech_index: i32,
}

/// Extracted clean article content (mirrors `ReadingContent` in L7488-L7508).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadingContent {
    pub title: String,
    pub byline: String,
    pub blocks: Vec<ReadingBlock>,
}

/// Reading View presentation settings and active state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadingViewOptions {
    pub theme: ReadingTheme,
    pub font_size: ReadingFontSize,
    pub font_style: ReadingFontStyle,
}

/// Determines whether a tab is eligible for Reading View.
pub fn is_reading_view_eligible(tab: &BrowserTab, extracted: Option<&ReadingContent>) -> bool {
    if tab.is_pdf_view || !is_web_address(&tab.address) {
        return false;
    }
    match extracted {
        Some(content) => {
            let text_chars: usize = content
                .blocks
                .iter()
                .filter(|b| b.kind != "img")
                .map(|b| b.text.len())
                .sum();
            text_chars >= 80 && !content.blocks.is_empty()
        }
        None => true,
    }
}

/// Lightweight deterministic HTML article extractor for headless / WASM / unit tests.
/// Strips `<script>`, `<style>`, `<nav>`, `<aside>`, `<footer>`, `<form>`, extracts title + blocks.
pub fn extract_reading_content_from_html(html: &str, fallback_title: &str) -> Option<ReadingContent> {
    let cleaned = strip_html_sections(html, &["script", "style", "noscript", "nav", "aside", "footer", "form"]);
    let title = extract_first_tag_text(&cleaned, "h1")
        .or_else(|| extract_first_tag_text(&cleaned, "title"))
        .unwrap_or_else(|| normalize_reading_text(fallback_title));

    let mut blocks = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut speech_index: i32 = 0;

    for tag in ["h1", "h2", "h3", "p", "blockquote", "li", "figcaption"] {
        for raw_text in extract_all_tag_texts(&cleaned, tag) {
            let text = normalize_reading_text(&strip_tags(&raw_text));
            if text.is_empty() {
                continue;
            }
            if text.len() < 20 && matches!(tag, "p" | "li" | "blockquote") {
                continue;
            }
            if !seen.insert(text.clone()) {
                continue;
            }
            blocks.push(ReadingBlock {
                kind: tag.to_string(),
                text,
                url: String::new(),
                alt: String::new(),
                speech_index,
            });
            speech_index += 1;
            if blocks.len() >= 300 {
                break;
            }
        }
    }

    if blocks.is_empty() {
        let fallback = normalize_reading_text(&strip_tags(&cleaned));
        if !fallback.is_empty() {
            blocks.push(ReadingBlock {
                kind: "p".to_string(),
                text: fallback,
                url: String::new(),
                alt: String::new(),
                speech_index: 0,
            });
        }
    }

    if blocks.is_empty() {
        None
    } else {
        Some(ReadingContent {
            title,
            byline: String::new(),
            blocks,
        })
    }
}

fn strip_html_sections(html: &str, tags: &[&str]) -> String {
    let mut current = html.to_string();
    for tag in tags {
        let open_pat = format!("<{tag}");
        let close_pat = format!("</{tag}>");
        loop {
            let lower = current.to_ascii_lowercase();
            let Some(start) = lower.find(&open_pat) else {
                break;
            };
            let end = lower[start..]
                .find(&close_pat)
                .map(|rel| start + rel + close_pat.len())
                .unwrap_or(current.len());
            current.replace_range(start..end, " ");
        }
    }
    current
}

fn extract_first_tag_text(html: &str, tag: &str) -> Option<String> {
    extract_all_tag_texts(html, tag)
        .into_iter()
        .map(|raw| normalize_reading_text(&strip_tags(&raw)))
        .find(|t| !t.is_empty())
}

fn extract_all_tag_texts(html: &str, tag: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut cursor = 0;
    while let Some(rel_start) = lower[cursor..].find(&open_pat) {
        let start = cursor + rel_start;
        let after_tag = start + open_pat.len();
        if let Some(next_ch) = lower.as_bytes().get(after_tag)
            && !matches!(next_ch, b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')
        {
            cursor = after_tag;
            continue;
        }
        let Some(rel_gt) = lower[start..].find('>') else {
            break;
        };
        let content_start = start + rel_gt + 1;
        let Some(rel_end) = lower[content_start..].find(&close_pat) else {
            break;
        };
        let content_end = content_start + rel_end;
        out.push(html[content_start..content_end].to_string());
        cursor = content_end + close_pat.len();
    }
    out
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

/// Mirrors `BuildReadingViewHtml(ReadingContent content)` (L7535-L7582) with theme/font options.
pub fn build_reading_view_html(content: &ReadingContent, options: &ReadingViewOptions) -> String {
    let title = if content.title.trim().is_empty() {
        "Reading view"
    } else {
        content.title.as_str()
    };
    let (bg, fg, muted, border, highlight) = options.theme.palette();
    let body_px = options.font_size.body_px();
    let font_family = options.font_style.css_family();

    let title_norm = normalize_reading_text(title);
    let title_block_idx = content.blocks.iter().position(|b| {
        b.kind.eq_ignore_ascii_case("h1")
            && normalize_reading_text(&b.text).eq_ignore_ascii_case(&title_norm)
    });
    let title_attr = title_block_idx
        .map(|idx| format!(" data-legacy-edge-speech-index='{}'", content.blocks[idx].speech_index))
        .unwrap_or_default();

    let mut html = String::with_capacity(2048);
    html.push_str("<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>");
    html.push_str(&html_encode(title));
    html.push_str("</title><style>");
    html.push_str(&format!(
        "*{{box-sizing:border-box}}body{{margin:0;background:{bg};color:{fg};font-family:{font_family}}}\
article{{max-width:780px;margin:0 auto;padding:68px 50px 110px}}\
h1{{font:42px/1.16 'Segoe UI Light','Segoe UI',sans-serif;font-weight:300;margin:0 0 12px;color:{fg}}}\
h2{{font:29px/1.3 'Segoe UI Semibold','Segoe UI',sans-serif;margin:42px 0 14px}}\
h3{{font:23px/1.35 'Segoe UI Semibold','Segoe UI',sans-serif;margin:34px 0 12px}}\
.byline{{font:14px/1.5 'Segoe UI',sans-serif;color:{muted};margin:0 0 38px}}\
p,blockquote{{font-size:{body_px}px;line-height:1.72;margin:0 0 24px}}\
blockquote{{margin-left:0;padding:4px 0 4px 24px;border-left:4px solid {border};color:{muted};font-style:italic}}\
.list{{padding-left:26px;position:relative}}.list:before{{content:'\\2022';position:absolute;left:6px}}\
.caption{{font:14px/1.5 'Segoe UI',sans-serif;color:{muted};margin-top:-14px}}\
img{{display:block;max-width:100%;height:auto;margin:32px auto 24px}}\
.legacy-edge-speaking{{background:{highlight};box-shadow:0 0 0 4px {highlight};border-radius:1px}}"
    ));
    html.push_str("</style></head><body><article><h1");
    html.push_str(&title_attr);
    html.push('>');
    html.push_str(&html_encode(title));
    html.push_str("</h1>");

    if !content.byline.trim().is_empty() {
        html.push_str("<div class='byline'>");
        html.push_str(&html_encode(&content.byline));
        html.push_str("</div>");
    } else {
        html.push_str("<div class='byline'>Reading view</div>");
    }

    for (idx, block) in content.blocks.iter().enumerate() {
        if Some(idx) == title_block_idx {
            continue;
        }
        if block.kind.eq_ignore_ascii_case("img") {
            if is_web_address(&block.url) {
                html.push_str("<img src='");
                html.push_str(&html_encode(&block.url));
                html.push_str("' alt='");
                html.push_str(&html_encode(&block.alt));
                html.push_str("'>");
            }
            continue;
        }
        let text = normalize_reading_text(&block.text);
        if text.is_empty() {
            continue;
        }
        let attr = if block.speech_index < 0 {
            String::new()
        } else {
            format!(" data-legacy-edge-speech-index='{}'", block.speech_index)
        };
        match block.kind.to_ascii_lowercase().as_str() {
            "h1" | "h2" => {
                html.push_str(&format!("<h2{attr}>{}</h2>", html_encode(&text)));
            }
            "h3" => {
                html.push_str(&format!("<h3{attr}>{}</h3>", html_encode(&text)));
            }
            "blockquote" => {
                html.push_str(&format!("<blockquote{attr}>{}</blockquote>", html_encode(&text)));
            }
            "li" => {
                html.push_str(&format!("<p class='list'{attr}>{}</p>", html_encode(&text)));
            }
            "figcaption" => {
                html.push_str(&format!("<p class='caption'{attr}>{}</p>", html_encode(&text)));
            }
            _ => {
                html.push_str(&format!("<p{attr}>{}</p>", html_encode(&text)));
            }
        }
    }

    html.push_str("</article></body></html>");
    html
}

/// Outcome of toggling Reading View on a tab (mirrors `ReadingView_Click`, L2923-L2957).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReadingViewAction {
    NotAvailable(&'static str),
    ExitToOriginal(String),
    EnterWithHtml { title: String, html: String },
}

/// Controller for Reading View state and typography options.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ReadingViewController {
    pub options: ReadingViewOptions,
}

impl ReadingViewController {
    /// Mirrors `ReadingView_Click` (L2923-L2957).
    pub fn toggle_reading_view(
        &self,
        tab: &mut BrowserTab,
        extracted: Option<&ReadingContent>,
        read_aloud: &mut ReadAloudController,
    ) -> ReadingViewAction {
        if tab.is_pdf_view {
            return ReadingViewAction::NotAvailable(
                "Reading view is not available for PDF documents.",
            );
        }
        read_aloud.stop(false);
        if tab.is_reading_view {
            let original = tab.original_address.take().unwrap_or_default();
            tab.is_reading_view = false;
            return ReadingViewAction::ExitToOriginal(original);
        }
        if !is_web_address(&tab.address) {
            return ReadingViewAction::NotAvailable("Reading view is not available for this page.");
        }
        let Some(content) = extracted else {
            return ReadingViewAction::NotAvailable("Reading view is not available for this page.");
        };
        if content.blocks.is_empty() {
            return ReadingViewAction::NotAvailable("Reading view is not available for this page.");
        }
        tab.original_address = Some(tab.address.clone());
        tab.is_reading_view = true;
        if !content.title.trim().is_empty() {
            tab.title = content.title.clone();
        }
        let html = build_reading_view_html(content, &self.options);
        ReadingViewAction::EnterWithHtml {
            title: tab.title.clone(),
            html,
        }
    }

    pub fn set_theme(&mut self, theme: ReadingTheme) {
        self.options.theme = theme;
    }

    pub fn set_font_size(&mut self, size: ReadingFontSize) {
        self.options.font_size = size;
    }

    pub fn set_font_style(&mut self, style: ReadingFontStyle) {
        self.options.font_style = style;
    }
}

/// Speech voice metadata (mirrors `Windows.Media.SpeechSynthesis.VoiceInformation`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechVoice {
    pub id: String,
    pub display_name: String,
    pub language: String,
}

/// A single synthesized speech segment (mirrors `SpeechSegment` in L3031-L3062).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechSegment {
    pub text: String,
    pub element_index: i32,
}

/// Mirrors `AddSpeechSegments(string text, int elementIndex, IList<SpeechSegment>)` (L3031-L3062).
pub fn add_speech_segments(text: &str, element_index: i32, destination: &mut Vec<SpeechSegment>) {
    let mut remaining = normalize_reading_text(text);
    const MAXIMUM_LENGTH: usize = 900;
    while !remaining.is_empty() {
        let chars: Vec<char> = remaining.chars().collect();
        let mut char_len = MAXIMUM_LENGTH.min(chars.len());
        if char_len < chars.len() {
            let mut sentence_break: Option<usize> = None;
            let min_idx = 450.min(char_len);
            for idx in (min_idx..=char_len).rev() {
                if idx > 0 && matches!(chars[idx - 1], '.' | '!' | '?') {
                    sentence_break = Some(idx);
                    break;
                }
            }
            if let Some(sb) = sentence_break {
                char_len = sb;
            } else if let Some(word_break) = (0..char_len).rev().find(|&i| chars[i] == ' ')
                && word_break > 0
            {
                char_len = word_break;
            }
        }
        let byte_split = remaining
            .char_indices()
            .nth(char_len)
            .map(|(i, _)| i)
            .unwrap_or(remaining.len());
        let segment = remaining[..byte_split].trim().to_string();
        if !segment.is_empty() {
            destination.push(SpeechSegment {
                text: segment,
                element_index,
            });
        }
        remaining = remaining[byte_split..].trim_start().to_string();
    }
}

/// Mirrors `HighlightReadAloudElementAsync` script builder (L3235-L3247).
pub fn build_read_aloud_highlight_script(element_index: i32) -> String {
    let mut script = String::from(
        "(function(){var old=document.querySelectorAll('.legacy-edge-speaking');for(var i=0;i<old.length;i++)old[i].classList.remove('legacy-edge-speaking');",
    );
    if element_index >= 0 {
        script.push_str(&format!(
            "var e=document.querySelector('[data-legacy-edge-speech-index=\\\"{element_index}\\\"]');if(e){{e.classList.add('legacy-edge-speaking');e.scrollIntoView(false);}}"
        ));
    }
    script.push_str("return 'ok';})()");
    script
}

/// Complete Read Aloud state machine (mirrors L2959-L3248).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadAloudController {
    pub visible: bool,
    pub tab_id: Option<Guid>,
    pub segments: Vec<SpeechSegment>,
    pub current_index: isize,
    pub is_playing: bool,
    pub is_completed: bool,
    pub generation: u64,
    pub speaking_rate: f64,
    pub rate_label: String,
    pub voices: Vec<SpeechVoice>,
    pub selected_voice_id: Option<String>,
    pub play_pause_glyph: String,
    pub play_pause_tooltip: String,
    pub position_text: String,
    pub has_active_stream: bool,
}

impl Default for ReadAloudController {
    fn default() -> Self {
        let default_voice = SpeechVoice {
            id: "ms-david-en-us".to_string(),
            display_name: "Microsoft David".to_string(),
            language: "en-US".to_string(),
        };
        Self {
            visible: false,
            tab_id: None,
            segments: Vec::new(),
            current_index: -1,
            is_playing: false,
            is_completed: false,
            generation: 0,
            speaking_rate: 1.0,
            rate_label: "1.0\u{00D7}".to_string(),
            voices: vec![default_voice.clone()],
            selected_voice_id: Some(default_voice.id),
            play_pause_glyph: "\u{E768}".to_string(),
            play_pause_tooltip: "Play".to_string(),
            position_text: String::new(),
            has_active_stream: false,
        }
    }
}

impl ReadAloudController {
    /// Mirrors `StartReadAloudAsync(string selectedText)` (L2965-L3010).
    pub fn start(
        &mut self,
        tab: &BrowserTab,
        selected_text: Option<&str>,
        extracted: Option<&ReadingContent>,
    ) -> Result<String, &'static str> {
        if tab.is_pdf_view {
            return Err("Read aloud isn't available for PDF text in this version.");
        }
        self.stop(false);

        if let Some(sel) = selected_text
            && !sel.trim().is_empty()
        {
            add_speech_segments(sel, -1, &mut self.segments);
        } else if let Some(content) = extracted {
            for block in &content.blocks {
                if !block.text.trim().is_empty() {
                    add_speech_segments(&block.text, block.speech_index, &mut self.segments);
                }
            }
        }

        if self.segments.is_empty() {
            return Err("Read aloud is not available for this page.");
        }

        self.tab_id = Some(tab.id);
        self.current_index = 0;
        self.is_completed = false;
        self.visible = true;
        Ok(self.speak_current_segment())
    }

    /// Mirrors `SpeakCurrentSegmentAsync()` (L3064-L3103). Returns highlight JS script.
    pub fn speak_current_segment(&mut self) -> String {
        if self.current_index < 0
            || (self.current_index as usize) >= self.segments.len()
            || self.tab_id.is_none()
        {
            self.complete();
            return build_read_aloud_highlight_script(-1);
        }
        self.generation += 1;
        let elem_idx = self.segments[self.current_index as usize].element_index;
        self.is_completed = false;
        self.is_playing = true;
        self.has_active_stream = true;
        self.update_chrome();
        build_read_aloud_highlight_script(elem_idx)
    }

    /// Mirrors `ReadAloudPrevious_Click` (L3105-L3110).
    pub fn previous_segment(&mut self) -> Option<String> {
        if self.segments.is_empty() {
            return None;
        }
        self.current_index = (self.current_index - 1).max(0);
        Some(self.speak_current_segment())
    }

    /// Mirrors `ReadAloudNext_Click` (L3112-L3121).
    pub fn next_segment(&mut self) -> Option<String> {
        if self.segments.is_empty() {
            return None;
        }
        if (self.current_index as usize) + 1 >= self.segments.len() {
            self.complete();
            Some(build_read_aloud_highlight_script(-1))
        } else {
            self.current_index += 1;
            Some(self.speak_current_segment())
        }
    }

    /// Mirrors `ReadAloudPlayPause_Click` (L3123-L3148).
    pub fn play_pause(&mut self) -> Option<String> {
        if self.is_playing {
            self.is_playing = false;
            self.update_chrome();
            return None;
        }
        if self.is_completed {
            self.current_index = 0;
            Some(self.speak_current_segment())
        } else if self.has_active_stream {
            self.is_playing = true;
            self.update_chrome();
            None
        } else {
            Some(self.speak_current_segment())
        }
    }

    /// Mirrors `ReadAloudPlayer_MediaEnded` (L3150-L3159).
    pub fn on_media_ended(&mut self) -> Option<String> {
        if !self.visible || !self.is_playing {
            return None;
        }
        if (self.current_index as usize) + 1 >= self.segments.len() {
            self.complete();
            Some(build_read_aloud_highlight_script(-1))
        } else {
            self.current_index += 1;
            Some(self.speak_current_segment())
        }
    }

    /// Mirrors `ReadAloudPlayer_MediaFailed` (L3161-L3167).
    pub fn on_media_failed(&mut self) -> Option<&'static str> {
        if !self.visible {
            return None;
        }
        self.is_playing = false;
        self.update_chrome();
        Some("Windows could not play the synthesized speech.")
    }

    /// Mirrors `ReadAloudRateSlider_ValueChanged` (L3169-L3175).
    pub fn set_rate(&mut self, rate: f64) -> Option<String> {
        let clamped = rate.clamp(0.5, 3.0);
        self.speaking_rate = clamped;
        self.rate_label = format!("{clamped:.1}\u{00D7}");
        if self.is_playing && self.visible {
            Some(self.speak_current_segment())
        } else {
            None
        }
    }

    /// Mirrors `ReadAloudVoiceBox_SelectionChanged` (L3177-L3182).
    pub fn set_voice(&mut self, voice_id: &str) -> Option<String> {
        if !self.voices.iter().any(|v| v.id == voice_id) {
            return None;
        }
        self.selected_voice_id = Some(voice_id.to_string());
        if self.is_playing && self.visible {
            Some(self.speak_current_segment())
        } else {
            None
        }
    }

    /// Mirrors `CompleteReadAloud()` (L3186-L3194).
    pub fn complete(&mut self) {
        self.generation += 1;
        self.has_active_stream = false;
        self.is_playing = false;
        self.is_completed = true;
        self.update_chrome();
    }

    /// Mirrors `StopReadAloud(bool disposeSynthesizer)` (L3196-L3216).
    pub fn stop(&mut self, _dispose_synthesizer: bool) {
        self.generation += 1;
        self.has_active_stream = false;
        self.segments.clear();
        self.current_index = -1;
        self.is_playing = false;
        self.is_completed = false;
        self.tab_id = None;
        self.visible = false;
        self.update_chrome();
    }

    /// Mirrors `UpdateReadAloudChrome()` (L3225-L3233).
    pub fn update_chrome(&mut self) {
        self.play_pause_glyph = if self.is_playing {
            "\u{E769}".to_string()
        } else {
            "\u{E768}".to_string()
        };
        self.play_pause_tooltip = if self.is_playing {
            "Pause".to_string()
        } else {
            "Play".to_string()
        };
        self.position_text = if self.is_completed {
            "Finished".to_string()
        } else if self.current_index >= 0 && !self.segments.is_empty() {
            format!("{} of {}", self.current_index + 1, self.segments.len())
        } else {
            String::new()
        };
    }
}

// =============================================================================
// 4. Hub Pane, Tab Previews, Download Shelf, Side Pane (L3249-L4267)
// =============================================================================

/// Active section in the Legacy Edge Hub pane (L3256-L3269, L3656-L3751).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum HubSection {
    #[default]
    Favorites,
    Reading,
    Books,
    History,
    Downloads,
    SetAside,
    Tabs,
}

impl HubSection {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Favorites => "favorites",
            Self::Reading => "reading",
            Self::Books => "books",
            Self::History => "history",
            Self::Downloads => "downloads",
            Self::SetAside => "setaside",
            Self::Tabs => "tabs",
        }
    }

    pub fn from_str_name(name: &str) -> Self {
        match name {
            "reading" => Self::Reading,
            "books" => Self::Books,
            "history" => Self::History,
            "downloads" => Self::Downloads,
            "setaside" => Self::SetAside,
            "tabs" => Self::Tabs,
            _ => Self::Favorites,
        }
    }

    pub const fn heading(self) -> &'static str {
        match self {
            Self::Favorites => "Favorites",
            Self::Reading => "Reading list",
            Self::Books => "Books",
            Self::History => "History",
            Self::Downloads => "Downloads",
            Self::SetAside => "Tabs you've set aside",
            Self::Tabs => "Open tabs",
        }
    }

    /// Mirrors `UpdateHubPresentation` empty-state strings and MDL2 glyphs (L3713-L3750).
    pub const fn empty_state(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Reading => (
                "\u{E736}",
                "Your reading list is empty",
                "Save articles from the star menu to read them later.",
            ),
            Self::History => (
                "\u{E81C}",
                "No browsing history",
                "Pages you visit outside InPrivate tabs appear here.",
            ),
            Self::Books => (
                "\u{E82D}",
                "No books yet",
                "Open an EPUB book to add it to your library.",
            ),
            Self::Downloads => (
                "\u{E896}",
                "No downloads",
                "Files downloaded with Microsoft Edge appear here.",
            ),
            Self::SetAside => (
                "\u{E8A9}",
                "No tabs set aside",
                "Use the set-aside button on the tab strip to save a group of tabs.",
            ),
            Self::Tabs => (
                "\u{E7AD}",
                "No open tabs",
                "Create a new tab to start browsing.",
            ),
            Self::Favorites => (
                "\u{E734}",
                "No favorites yet",
                "Select the star in the address bar to save this page.",
            ),
        }
    }
}

/// Date bucket for grouped browsing history display in the Hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryDateGroup {
    pub label: String,
    pub items: Vec<BrowserItem>,
}

/// Presentation state for the Hub pane (mirrors `UpdateHubPresentation`, L3687-L3751).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubPresentation {
    pub active_section: HubSection,
    pub heading: String,
    pub item_count: usize,
    pub is_empty: bool,
    pub hub_list_visible: bool,
    pub downloads_list_visible: bool,
    pub active_downloads_visible: bool,
    pub past_downloads_visible: bool,
    pub empty_state_visible: bool,
    pub clear_button_visible: bool,
    pub open_downloads_button_visible: bool,
    pub empty_glyph: String,
    pub empty_title: String,
    pub empty_detail: String,
}

/// Presentation state for the bottom Download Shelf (mirrors `UpdateDownloadShelf`, L3823-L3916).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DownloadShelfState {
    pub visible: bool,
    pub hidden_by_user: bool,
    pub item_id: Option<String>,
    pub last_state: Option<LegacyDownloadState>,
    pub title_text: String,
    pub detail_text: String,
    pub pause_button_label: String,
    pub pause_button_visible: bool,
    pub cancel_button_visible: bool,
    pub open_button_label: String,
    pub open_button_visible: bool,
    pub folder_button_visible: bool,
    pub folder_button_label: String,
    pub folder_button_tooltip: String,
    pub view_button_visible: bool,
    pub progress_visible: bool,
    pub progress_indeterminate: bool,
    pub progress_value: f64,
    pub width: f64,
    pub min_height: f64,
    pub compact: bool,
}

/// Side-pane layout geometry (mirrors `PositionSidePane` and `UpdateSidePaneWidth`, L4096-L4150).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct SidePaneGeometry {
    pub width: f64,
    pub height: f64,
    pub horizontal_offset: f64,
    pub vertical_offset: f64,
    pub docked_width: f64,
    pub settings_compact: bool,
}

/// Legacy support bottom notification banner state (mirrors L3918-L3947, L4151-L4208).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LegacySupportBannerState {
    pub is_open: bool,
    pub width: f64,
    pub min_height: f64,
    pub horizontal_offset: f64,
    pub vertical_offset: f64,
    pub compact: bool,
}

impl Default for LegacySupportBannerState {
    fn default() -> Self {
        Self {
            is_open: false,
            width: 320.0,
            min_height: 80.0,
            horizontal_offset: 0.0,
            vertical_offset: 0.0,
            compact: false,
        }
    }
}

/// A single card in the collapsible `TabPreviewBar` (mirrors `RebuildTabPreviewCards`, L3334-L3445).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TabPreviewCard {
    pub tab_id: Guid,
    pub width: f64,
    pub height: f64,
    pub is_active: bool,
    pub is_pinned: bool,
    pub is_pdf: bool,
    pub title: String,
    pub tooltip: String,
    pub border_color: RgbaColor,
    pub fallback_glyph: String,
    pub has_preview_image: bool,
}

/// Tab context menu descriptor (mirrors `BuildTabContextMenu`, L3563-L3590).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TabContextMenuItem {
    pub id: &'static str,
    pub label: String,
    pub enabled: bool,
}

/// Action returned when clicking an item in the Hub list (mirrors `HubList_ItemClick`, L4059-L4092).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum HubItemAction {
    None,
    SwitchToTab(Guid),
    LaunchDownloadToken(String),
    OpenNewTab(String),
}

/// Complete Hub, Downloads, Tab Preview, and Side Pane controller (L3249-L4267).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HubController {
    pub is_open: bool,
    pub hub_visible: bool,
    pub settings_visible: bool,
    pub active_section: HubSection,
    pub expanded: bool,
    pub pinned: bool,
    pub pin_button_glyph: String,
    pub pin_button_tooltip: String,
    pub light_dismiss_enabled: bool,
    pub favorites: Vec<BrowserItem>,
    pub reading_list: Vec<BrowserItem>,
    pub books: Vec<BrowserItem>,
    pub history: Vec<BrowserItem>,
    pub set_aside_tabs: Vec<BrowserItem>,
    pub open_tabs_snapshot: Vec<BrowserItem>,
    pub downloads: Vec<DownloadItem>,
    pub active_downloads: Vec<DownloadItem>,
    pub past_downloads: Vec<DownloadItem>,
    pub open_after_download_id: Option<String>,
    pub pending_download_uri: Option<String>,
    pub download_shelf: DownloadShelfState,
    pub legacy_support: LegacySupportBannerState,
    pub presentation: HubPresentation,
    pub side_pane: SidePaneGeometry,
    pub tab_preview_visible: bool,
    pub tab_preview_toggle_glyph: String,
    pub tab_preview_toggle_tooltip: String,
    pub tab_preview_generation: u64,
    pub tab_preview_cards: Vec<TabPreviewCard>,
    pub more_menu_open: bool,
    pub active_more_submenu: Option<String>,
    pub closed_tabs: Vec<String>,
}

impl Default for HubController {
    fn default() -> Self {
        Self {
            is_open: false,
            hub_visible: false,
            settings_visible: false,
            active_section: HubSection::Favorites,
            expanded: false,
            pinned: false,
            pin_button_glyph: "\u{E718}".to_string(),
            pin_button_tooltip: "Pin this pane".to_string(),
            light_dismiss_enabled: true,
            favorites: Vec::new(),
            reading_list: Vec::new(),
            books: Vec::new(),
            history: Vec::new(),
            set_aside_tabs: Vec::new(),
            open_tabs_snapshot: Vec::new(),
            downloads: Vec::new(),
            active_downloads: Vec::new(),
            past_downloads: Vec::new(),
            open_after_download_id: None,
            pending_download_uri: None,
            download_shelf: DownloadShelfState::default(),
            legacy_support: LegacySupportBannerState::default(),
            presentation: HubPresentation::default(),
            side_pane: SidePaneGeometry::default(),
            tab_preview_visible: false,
            tab_preview_toggle_glyph: "\u{E70D}".to_string(),
            tab_preview_toggle_tooltip: "Show tab previews".to_string(),
            tab_preview_generation: 0,
            tab_preview_cards: Vec::new(),
            more_menu_open: false,
            active_more_submenu: None,
            closed_tabs: Vec::new(),
        }
    }
}

impl HubController {
    /// Mirrors `Hub_Click` (L3249-L3255).
    pub fn toggle_hub(&mut self, store: &BrowserDataStore, window_width: f64, window_height: f64) {
        if self.is_open && self.hub_visible {
            self.is_open = false;
        } else {
            self.open_hub(self.active_section, store, window_width, window_height);
        }
    }

    /// Mirrors `OpenHub(string section)` (L3656-L3685).
    pub fn open_hub(
        &mut self,
        section: HubSection,
        store: &BrowserDataStore,
        window_width: f64,
        window_height: f64,
    ) {
        self.active_section = section;
        self.hub_visible = true;
        self.settings_visible = false;
        match section {
            HubSection::Favorites => self.favorites = store.load_favorites(),
            HubSection::Reading => self.reading_list = store.load_reading_list(),
            HubSection::History => self.history = store.load_history(),
            HubSection::SetAside => self.set_aside_tabs = store.load_set_aside_tabs(),
            HubSection::Books | HubSection::Downloads | HubSection::Tabs => {}
        }
        self.update_presentation();
        self.position_side_pane(window_width, window_height);
        self.is_open = true;
        self.apply_pin_layout(window_width);
    }

    /// Mirrors `ClosePane_Click` (L4094).
    pub fn close_pane(&mut self) {
        self.is_open = false;
    }

    /// Mirrors `UpdateHubPresentation()` (L3687-L3751).
    pub fn update_presentation(&mut self) {
        let downloads_active = self.active_section == HubSection::Downloads;
        let item_count = match self.active_section {
            HubSection::Favorites => self.favorites.len(),
            HubSection::Reading => self.reading_list.len(),
            HubSection::Books => self.books.len(),
            HubSection::History => self.history.len(),
            HubSection::Downloads => self.downloads.len(),
            HubSection::SetAside => self.set_aside_tabs.len(),
            HubSection::Tabs => self.open_tabs_snapshot.len(),
        };
        let is_empty = item_count == 0;
        let (glyph, empty_title, empty_detail) = self.active_section.empty_state();
        self.presentation = HubPresentation {
            active_section: self.active_section,
            heading: self.active_section.heading().to_string(),
            item_count,
            is_empty,
            hub_list_visible: !downloads_active && !is_empty,
            downloads_list_visible: downloads_active && !is_empty,
            active_downloads_visible: downloads_active && !self.active_downloads.is_empty(),
            past_downloads_visible: downloads_active && !self.past_downloads.is_empty(),
            empty_state_visible: is_empty,
            clear_button_visible: !is_empty
                && matches!(self.active_section, HubSection::History | HubSection::SetAside),
            open_downloads_button_visible: downloads_active,
            empty_glyph: glyph.to_string(),
            empty_title: empty_title.to_string(),
            empty_detail: empty_detail.to_string(),
        };
    }

    // --- Favorites manager (folders, bar, add/edit/delete, import/export) ---

    /// Returns items belonging to the Favorites Bar (`folder == "FavoritesBar"`).
    pub fn favorites_bar_items(&self) -> Vec<&BrowserItem> {
        self.favorites
            .iter()
            .filter(|f| f.folder.eq_ignore_ascii_case("FavoritesBar"))
            .collect()
    }

    /// Returns distinct favorite folder names in deterministic order.
    pub fn favorite_folders(&self) -> Vec<String> {
        let mut folders = vec!["Favorites".to_string(), "FavoritesBar".to_string()];
        for fav in &self.favorites {
            let f = fav.folder.trim();
            if !f.is_empty() && !folders.iter().any(|k| k.eq_ignore_ascii_case(f)) {
                folders.push(f.to_string());
            }
        }
        folders
    }

    /// Adds or edits a favorite in `store` and refreshes the in-memory list.
    pub fn upsert_favorite(
        &mut self,
        title: impl Into<String>,
        url: impl Into<String>,
        folder: impl Into<String>,
        icon_url: impl Into<String>,
        store: &BrowserDataStore,
    ) {
        let item = BrowserItem {
            title: title.into(),
            url: url.into(),
            icon_url: icon_url.into(),
            token: String::new(),
            folder: folder.into(),
            added: current_unix_seconds(),
        };
        self.favorites = store.upsert_favorite(item);
        self.update_presentation();
    }

    /// Deletes a favorite by URL from `store`.
    pub fn delete_favorite(&mut self, url: &str, store: &BrowserDataStore) {
        self.favorites = store.remove_favorite(url);
        self.update_presentation();
    }

    /// Exports favorites as a Netscape Bookmark HTML file (standard Edge/Chrome/Firefox format).
    pub fn export_favorites_html(&self) -> String {
        let mut html = String::from(
            "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n",
        );
        for fav in &self.favorites {
            html.push_str(&format!(
                "    <DT><A HREF=\"{}\" ADD_DATE=\"{}\" FOLDER=\"{}\">{}</A>\n",
                html_encode(&fav.url),
                fav.added,
                html_encode(&fav.folder),
                html_encode(&fav.title)
            ));
        }
        html.push_str("</DL><p>\n");
        html
    }

    /// Exports favorites as JSON.
    pub fn export_favorites_json(&self) -> Result<String, String> {
        serde_json::to_string_pretty(&self.favorites).map_err(|e| e.to_string())
    }

    /// Imports favorites from JSON, merging into `store`.
    pub fn import_favorites_json(
        &mut self,
        json_text: &str,
        store: &BrowserDataStore,
    ) -> Result<usize, String> {
        let imported: Vec<BrowserItem> =
            serde_json::from_str(json_text).map_err(|e| e.to_string())?;
        let mut count = 0;
        for item in imported {
            if !item.url.trim().is_empty() {
                self.favorites = store.upsert_favorite(item);
                count += 1;
            }
        }
        self.update_presentation();
        Ok(count)
    }

    // --- Reading List manager ---

    pub fn add_to_reading_list(&mut self, item: BrowserItem, store: &BrowserDataStore) {
        self.reading_list = store.set_reading_list_item(item, true);
        self.update_presentation();
    }

    pub fn remove_from_reading_list(&mut self, url: &str, store: &BrowserDataStore) {
        if let Some(existing) = self
            .reading_list
            .iter()
            .find(|i| i.url.eq_ignore_ascii_case(url))
            .cloned()
        {
            self.reading_list = store.set_reading_list_item(existing, false);
            self.update_presentation();
        }
    }

    pub fn filter_reading_list(&self, query: &str) -> Vec<&BrowserItem> {
        let q = query.trim();
        if q.is_empty() {
            return self.reading_list.iter().collect();
        }
        self.reading_list
            .iter()
            .filter(|i| contains_ignore_ascii_case(&i.title, q) || contains_ignore_ascii_case(&i.url, q))
            .collect()
    }

    // --- History grouped by date, search, and clear ---

    /// Groups history items by relative date bucket (`Today`, `Yesterday`, `Last week`, `Older`)
    /// optionally filtered by `search_query`.
    pub fn history_grouped_by_date(
        &self,
        now_unix_seconds: i64,
        search_query: &str,
    ) -> Vec<HistoryDateGroup> {
        let q = search_query.trim();
        let today_day = now_unix_seconds.div_euclid(86_400);
        let mut today = Vec::new();
        let mut yesterday = Vec::new();
        let mut last_week = Vec::new();
        let mut older = Vec::new();

        for item in &self.history {
            if !q.is_empty()
                && !contains_ignore_ascii_case(&item.title, q)
                && !contains_ignore_ascii_case(&item.url, q)
            {
                continue;
            }
            let item_day = item.added.div_euclid(86_400);
            let diff = today_day - item_day;
            if diff <= 0 {
                today.push(item.clone());
            } else if diff == 1 {
                yesterday.push(item.clone());
            } else if diff <= 7 {
                last_week.push(item.clone());
            } else {
                older.push(item.clone());
            }
        }

        let mut groups = Vec::new();
        for (label, items) in [
            ("Today", today),
            ("Yesterday", yesterday),
            ("Last week", last_week),
            ("Older", older),
        ] {
            if !items.is_empty() {
                groups.push(HistoryDateGroup {
                    label: label.to_string(),
                    items,
                });
            }
        }
        groups
    }

    // --- Downloads wired to DownloadCoordinator (L3753-L3916) ---

    /// Pulls the latest snapshots from `DownloadCoordinator` and updates Hub + Download Shelf.
    pub fn sync_downloads_from_coordinator(
        &mut self,
        coordinator: &DownloadCoordinator,
        notify_shelf: bool,
    ) -> Option<DownloadItem> {
        let snapshots = coordinator.get_snapshots();
        self.apply_download_snapshots(&snapshots, notify_shelf)
    }

    /// Mirrors `ApplyDownloadSnapshots(IEnumerable<DownloadItem> snapshots, bool notifyShelf)` (L3753-L3787).
    /// Returns `Some(item)` if `open_after_download_id` just completed and should be opened.
    pub fn apply_download_snapshots(
        &mut self,
        snapshots: &[DownloadItem],
        notify_shelf: bool,
    ) -> Option<DownloadItem> {
        let mut ordered: Vec<DownloadItem> =
            snapshots.iter().map(DownloadItem::clone_snapshot).collect();
        ordered.sort_by_key(|a| std::cmp::Reverse(a.added));

        self.downloads = ordered.iter().map(DownloadItem::clone_snapshot).collect();
        let active: Vec<DownloadItem> = ordered.iter().filter(|i| i.is_active()).cloned().collect();
        let past: Vec<DownloadItem> = ordered.iter().filter(|i| !i.is_active()).cloned().collect();
        Self::merge_download_collection(&mut self.active_downloads, &active);
        Self::merge_download_collection(&mut self.past_downloads, &past);

        let mut to_open = None;
        if let Some(ref open_id) = self.open_after_download_id.clone()
            && let Some(item) = ordered.iter().find(|i| &i.id == open_id)
        {
            if item.state == LegacyDownloadState::Completed {
                self.open_after_download_id = None;
                to_open = Some(item.clone_snapshot());
            } else if item.is_terminal() {
                self.open_after_download_id = None;
            }
        }

        let newest = ordered.first().cloned();
        self.update_download_shelf(newest.as_ref(), notify_shelf);
        if self.active_section == HubSection::Downloads && self.hub_visible {
            self.update_presentation();
        }
        to_open
    }

    /// Mirrors `MergeDownloadCollection` (L3789-L3821), preserving existing instances in place.
    pub fn merge_download_collection(target: &mut Vec<DownloadItem>, desired: &[DownloadItem]) {
        let desired_ids: HashSet<&str> = desired.iter().map(|i| i.id.as_str()).collect();
        target.retain(|item| desired_ids.contains(item.id.as_str()));

        for (index, snapshot) in desired.iter().enumerate() {
            let existing_pos = target
                .iter()
                .enumerate()
                .skip(index)
                .find(|(_, item)| item.id == snapshot.id)
                .map(|(pos, _)| pos);

            match existing_pos {
                None => target.insert(index, snapshot.clone_snapshot()),
                Some(pos) => {
                    if pos != index {
                        let moved = target.remove(pos);
                        target.insert(index, moved);
                    }
                    target[index].copy_presentation_from(snapshot);
                }
            }
        }
    }

    /// Mirrors `UpdateDownloadShelf(DownloadItem newest, bool notify)` (L3823-L3871).
    pub fn update_download_shelf(&mut self, newest: Option<&DownloadItem>, notify: bool) {
        if self.pending_download_uri.is_some() {
            return;
        }
        self.configure_download_shelf_action_buttons(false);
        let Some(newest) = newest else {
            self.download_shelf.item_id = None;
            self.download_shelf.last_state = None;
            self.download_shelf.visible = false;
            return;
        };

        let item_changed = self.download_shelf.item_id.as_deref() != Some(newest.id.as_str());
        let state_changed = self.download_shelf.last_state != Some(newest.state);
        if notify && (item_changed || state_changed) {
            self.download_shelf.hidden_by_user = false;
        }
        if !notify {
            self.download_shelf.hidden_by_user = true;
        }
        self.download_shelf.item_id = Some(newest.id.clone());
        self.download_shelf.last_state = Some(newest.state);

        match newest.state {
            LegacyDownloadState::Completed => {
                self.download_shelf.title_text = format!("{} finished downloading.", newest.title);
                self.download_shelf.detail_text = format!("From: {}", newest.source_text());
            }
            LegacyDownloadState::Failed
            | LegacyDownloadState::Canceled
            | LegacyDownloadState::Missing => {
                self.download_shelf.title_text =
                    format!("{} couldn't be downloaded.", newest.title);
                self.download_shelf.detail_text = newest.status_text();
            }
            _ => {
                self.download_shelf.title_text = newest.title.clone();
                let src = newest.source_text();
                self.download_shelf.detail_text = if src.trim().is_empty() {
                    newest.status_text()
                } else {
                    format!("{}  From: {}", newest.status_text(), src)
                };
            }
        }

        self.download_shelf.pause_button_label = if newest.can_resume() {
            "Resume".to_string()
        } else {
            "Pause".to_string()
        };
        self.download_shelf.pause_button_visible = newest.can_pause() || newest.can_resume();
        self.download_shelf.cancel_button_visible = newest.can_cancel();
        self.download_shelf.open_button_label = if newest.can_retry() {
            "Retry".to_string()
        } else {
            "Open".to_string()
        };
        self.download_shelf.open_button_visible = newest.can_open() || newest.can_retry();
        self.download_shelf.folder_button_visible = newest.can_open();
        self.download_shelf.view_button_visible = true;
        self.download_shelf.progress_visible = newest.is_active();
        self.download_shelf.progress_indeterminate = newest.is_indeterminate();
        self.download_shelf.progress_value = newest.progress_value();
        self.download_shelf.visible = !self.download_shelf.hidden_by_user;
    }

    /// Mirrors `ConfigureDownloadShelfActionButtons(bool prompt)` (L3873-L3883).
    pub fn configure_download_shelf_action_buttons(&mut self, prompt: bool) {
        self.download_shelf.folder_button_label = if prompt {
            "\u{E70D}".to_string()
        } else {
            "Open folder".to_string()
        };
        self.download_shelf.folder_button_tooltip = if prompt {
            "Save as".to_string()
        } else {
            "Open folder".to_string()
        };
    }

    /// Mirrors `UpdateDownloadShelfLayout(double width)` (L3885-L3916).
    pub fn update_download_shelf_layout(&mut self, width: f64) {
        let shelf_width = width.clamp(320.0, 960.0);
        let compact = shelf_width < 760.0;
        self.download_shelf.width = shelf_width;
        self.download_shelf.compact = compact;
        self.download_shelf.min_height = if compact { 120.0 } else { 72.0 };
    }

    // --- Hub expansion, pinning, side-pane positioning (L3949-L4208) ---

    /// Mirrors `HubNavigationToggle_Click` (L3949-L3963).
    pub fn toggle_navigation(
        &mut self,
        window_width: f64,
        window_height: f64,
    ) -> Option<&'static str> {
        if !self.expanded && self.pinned && window_width < 562.0 + 560.0 {
            return Some("Make the window wider to expand the pinned Hub.");
        }
        self.expanded = !self.expanded;
        self.position_side_pane(window_width, window_height);
        None
    }

    /// Mirrors `IsHubEffectivelyExpanded()` (L3973-L3977).
    pub fn is_effectively_expanded(&self, window_width: f64) -> bool {
        self.expanded && window_width >= 720.0
    }

    /// Mirrors `CanDockHub()` (L4008-L4012).
    pub fn can_dock_hub(&self, window_width: f64) -> bool {
        window_width >= self.side_pane.width + 560.0
    }

    /// Mirrors `GetDockedPaneWidth()` (L4014-L4019).
    pub fn get_docked_pane_width(&self, window_width: f64) -> f64 {
        if self.pinned && self.is_open && self.hub_visible && self.can_dock_hub(window_width) {
            self.side_pane.width
        } else {
            0.0
        }
    }

    /// Mirrors `HubPin_Click` (L3989-L3997).
    pub fn toggle_pin(&mut self, window_width: f64) -> Option<&'static str> {
        if !self.pinned && !self.can_dock_hub(window_width) {
            return Some("Make the window wider to pin the Hub beside the page.");
        }
        let next = !self.pinned;
        self.set_pinned(next, window_width);
        None
    }

    /// Mirrors `SetHubPinned(bool pinned)` (L3999-L4006).
    pub fn set_pinned(&mut self, pinned: bool, window_width: f64) {
        self.pinned = pinned;
        self.light_dismiss_enabled = !pinned;
        self.pin_button_glyph = if pinned {
            "\u{E77A}".to_string()
        } else {
            "\u{E718}".to_string()
        };
        self.pin_button_tooltip = if pinned {
            "Unpin this pane".to_string()
        } else {
            "Pin this pane".to_string()
        };
        self.apply_pin_layout(window_width);
    }

    /// Mirrors `ApplyHubPinLayout()` (L4021-L4038).
    pub fn apply_pin_layout(&mut self, window_width: f64) {
        self.side_pane.docked_width = self.get_docked_pane_width(window_width);
    }

    /// Mirrors `UpdateSidePaneWidth()` (L4096-L4102).
    pub fn update_side_pane_width(&mut self, window_width: f64) {
        let preferred: f64 = if self.settings_visible {
            600.0
        } else if self.is_effectively_expanded(window_width) {
            562.0
        } else {
            480.0
        };
        self.side_pane.width = preferred.min(window_width.max(320.0)).max(320.0);
    }

    /// Mirrors `EnsurePinnedHubFits()` (L4104-L4115).
    pub fn ensure_pinned_hub_fits(&mut self, window_width: f64) {
        if !self.pinned || !self.is_open || !self.hub_visible {
            return;
        }
        if self.expanded && !self.can_dock_hub(window_width) {
            self.expanded = false;
            self.update_side_pane_width(window_width);
        }
        if !self.can_dock_hub(window_width) {
            self.set_pinned(false, window_width);
        }
    }

    /// Mirrors `PositionSidePane()` (L4137-L4149).
    pub fn position_side_pane(&mut self, window_width: f64, window_height: f64) {
        self.update_side_pane_width(window_width);
        self.ensure_pinned_hub_fits(window_width);
        self.side_pane.settings_compact = self.side_pane.width <= 520.0;
        let title_height = if self.tab_preview_visible { 178.0 } else { 40.0 };
        self.side_pane.height = (window_height - title_height).max(220.0);
        self.side_pane.horizontal_offset = (window_width - self.side_pane.width).max(0.0);
        self.side_pane.vertical_offset = title_height;
        self.apply_pin_layout(window_width);
    }

    /// Mirrors `ClearHub_Click` (L4040-L4057).
    pub fn clear_active_section(
        &mut self,
        store: &BrowserDataStore,
        coordinator: &DownloadCoordinator,
    ) {
        match self.active_section {
            HubSection::History => self.history = store.clear_history(),
            HubSection::Downloads => {
                coordinator.clear_terminal();
                let snapshots = coordinator.get_snapshots();
                self.apply_download_snapshots(&snapshots, false);
            }
            HubSection::SetAside => self.set_aside_tabs = store.clear_set_aside_tabs(),
            _ => return,
        }
        self.update_presentation();
    }

    /// Mirrors `HubList_ItemClick` (L4059-L4092).
    pub fn on_item_click(
        &mut self,
        item: &BrowserItem,
        store: &BrowserDataStore,
    ) -> HubItemAction {
        if self.active_section == HubSection::Tabs {
            if !self.pinned {
                self.is_open = false;
            }
            return Guid::try_parse(&item.token)
                .map(HubItemAction::SwitchToTab)
                .unwrap_or(HubItemAction::None);
        }
        if self.active_section == HubSection::Downloads {
            if !item.token.trim().is_empty() {
                return HubItemAction::LaunchDownloadToken(item.token.clone());
            }
            return HubItemAction::None;
        }
        if self.active_section == HubSection::SetAside {
            self.set_aside_tabs = store.remove_set_aside_tab(item);
            self.update_presentation();
        }
        if !self.pinned {
            self.is_open = false;
        }
        HubItemAction::OpenNewTab(item.url.clone())
    }

    // --- Set-Aside Tabs (L3261-L3305) ---

    /// Mirrors `SetTabsAside_Click` (L3271-L3305).
    pub fn set_tabs_aside(
        &mut self,
        window_is_private: bool,
        tabs: &mut Vec<BrowserTab>,
        store: &BrowserDataStore,
    ) -> Result<usize, &'static str> {
        if window_is_private {
            return Err("Tabs set aside isn't available in an InPrivate window.");
        }
        if tabs.is_empty() {
            return Ok(0);
        }
        let batch: Vec<BrowserItem> = tabs
            .iter()
            .filter(|t| !t.is_private)
            .map(|tab| {
                let title = if tab.title.trim().is_empty() {
                    "New tab".to_string()
                } else {
                    tab.title.clone()
                };
                let url = if let Some(ref token) = tab.local_file_token
                    && !token.trim().is_empty()
                {
                    format!("legacyedge-file:{token}")
                } else if tab.address.trim().is_empty() {
                    "about:blank".to_string()
                } else {
                    tab.address.clone()
                };
                BrowserItem {
                    title,
                    url,
                    icon_url: tab.icon_url.clone().unwrap_or_default(),
                    token: String::new(),
                    folder: String::new(),
                    added: current_unix_seconds(),
                }
            })
            .collect();
        let count = batch.len();
        self.set_aside_tabs = store.add_set_aside_tabs(batch);
        self.tab_preview_generation += 1;
        tabs.clear();
        tabs.push(BrowserTab::new());
        Ok(count)
    }

    // --- Tab Preview Bar & Tab Context Menu (L3307-L3654) ---

    /// Mirrors `ShowTabs_Click` / `HideTabPreviews` (L3307-L3332).
    pub fn toggle_tab_previews(
        &mut self,
        tabs: &[BrowserTab],
        current_tab_id: Option<Guid>,
        is_dark: bool,
    ) {
        if self.tab_preview_visible {
            self.hide_tab_previews();
        } else {
            self.tab_preview_visible = true;
            self.tab_preview_toggle_glyph = "\u{E70E}".to_string();
            self.tab_preview_toggle_tooltip = "Hide tab previews".to_string();
            self.rebuild_tab_preview_cards(tabs, current_tab_id, is_dark);
        }
    }

    pub fn hide_tab_previews(&mut self) {
        self.tab_preview_generation += 1;
        self.tab_preview_visible = false;
        self.tab_preview_toggle_glyph = "\u{E70D}".to_string();
        self.tab_preview_toggle_tooltip = "Show tab previews".to_string();
    }

    /// Mirrors `RebuildTabPreviewCards` (L3334-L3445).
    pub fn rebuild_tab_preview_cards(
        &mut self,
        tabs: &[BrowserTab],
        current_tab_id: Option<Guid>,
        is_dark: bool,
    ) {
        if !self.tab_preview_visible {
            return;
        }
        self.tab_preview_generation += 1;
        let unselected_border = if is_dark {
            RgbaColor::rgb(91, 91, 91)
        } else {
            RgbaColor::rgb(148, 148, 148)
        };
        self.tab_preview_cards = tabs
            .iter()
            .map(|tab| {
                let is_active = Some(tab.id) == current_tab_id;
                let raw_title = if tab.title.trim().is_empty() {
                    "New tab"
                } else {
                    tab.title.as_str()
                };
                let title = if tab.is_pinned {
                    format!("Pinned  {raw_title}")
                } else {
                    raw_title.to_string()
                };
                TabPreviewCard {
                    tab_id: tab.id,
                    width: if tab.is_pinned { 150.0 } else { 220.0 },
                    height: 120.0,
                    is_active,
                    is_pinned: tab.is_pinned,
                    is_pdf: tab.is_pdf_view,
                    title,
                    tooltip: if tab.address.trim().is_empty() {
                        tab.title.clone()
                    } else {
                        tab.address.clone()
                    },
                    border_color: if is_active {
                        EDGE_BLUE
                    } else {
                        unselected_border
                    },
                    fallback_glyph: if tab.is_pdf_view {
                        "\u{EA90}".to_string()
                    } else {
                        "\u{E774}".to_string()
                    },
                    has_preview_image: tab.preview_image.is_some(),
                }
            })
            .collect();
    }

    /// Mirrors `BuildTabContextMenu(BrowserTab tab)` (L3563-L3590).
    pub fn build_tab_context_menu(
        &self,
        tab: &BrowserTab,
        tabs: &[BrowserTab],
    ) -> Vec<TabContextMenuItem> {
        let pos = tabs.iter().position(|t| t.id == tab.id);
        let contains = pos.is_some();
        let has_right = pos.is_some_and(|i| i + 1 < tabs.len());
        vec![
            TabContextMenuItem {
                id: "reload",
                label: "Reload tab".to_string(),
                enabled: contains,
            },
            TabContextMenuItem {
                id: "duplicate",
                label: "Duplicate tab".to_string(),
                enabled: contains,
            },
            TabContextMenuItem {
                id: "pin",
                label: if tab.is_pinned {
                    "Unpin tab".to_string()
                } else {
                    "Pin tab".to_string()
                },
                enabled: contains,
            },
            TabContextMenuItem {
                id: "move_window",
                label: "Move tab to new window".to_string(),
                enabled: tabs.len() > 1,
            },
            TabContextMenuItem {
                id: "close",
                label: "Close tab".to_string(),
                enabled: contains,
            },
            TabContextMenuItem {
                id: "close_others",
                label: "Close other tabs".to_string(),
                enabled: tabs.len() > 1,
            },
            TabContextMenuItem {
                id: "close_right",
                label: "Close tabs to the right".to_string(),
                enabled: has_right,
            },
            TabContextMenuItem {
                id: "reopen",
                label: "Reopen closed tab".to_string(),
                enabled: !self.closed_tabs.is_empty(),
            },
        ]
    }

    /// Mirrors `TogglePinnedTab(BrowserTab tab)` (L3616-L3626).
    pub fn toggle_pinned_tab(tabs: &mut Vec<BrowserTab>, tab_id: Guid) -> bool {
        let Some(pos) = tabs.iter().position(|t| t.id == tab_id) else {
            return false;
        };
        let mut tab = tabs.remove(pos);
        tab.is_pinned = !tab.is_pinned;
        let insertion_index = tabs.iter().take_while(|t| t.is_pinned).count();
        tabs.insert(insertion_index, tab);
        true
    }

    /// Mirrors `CloseOtherTabs(BrowserTab tab)` (L3636-L3641).
    pub fn close_other_tabs(&mut self, tabs: &mut Vec<BrowserTab>, keep_id: Guid) {
        if !tabs.iter().any(|t| t.id == keep_id) {
            return;
        }
        for tab in tabs.iter() {
            if tab.id != keep_id && !tab.address.trim().is_empty() && !tab.is_private {
                self.closed_tabs.push(tab.address.clone());
            }
        }
        tabs.retain(|t| t.id == keep_id);
    }

    /// Mirrors `CloseTabsToRight(BrowserTab tab)` (L3643-L3649).
    pub fn close_tabs_to_right(&mut self, tabs: &mut Vec<BrowserTab>, tab_id: Guid) {
        let Some(pos) = tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        for tab in tabs.iter().skip(pos + 1) {
            if !tab.address.trim().is_empty() && !tab.is_private {
                self.closed_tabs.push(tab.address.clone());
            }
        }
        tabs.truncate(pos + 1);
    }

    /// Mirrors `ReopenClosedTab()` (L3651-L3654).
    pub fn pop_closed_tab(&mut self) -> Option<String> {
        self.closed_tabs.pop()
    }

    // --- Legacy Support Popup (L3918-L3947, L4151-L4208) ---

    /// Mirrors `UpdateLegacySupportPopup()` + `PositionLegacySupportPopup()` (L4151-L4192).
    pub fn update_legacy_support_popup(
        &mut self,
        store: &BrowserDataStore,
        window_width: f64,
        window_height: f64,
        is_full_screen: bool,
    ) {
        let chrome_height = (if self.tab_preview_visible { 178.0 } else { 40.0 }) + 53.0;
        let shelf_inset = if self.download_shelf.visible {
            self.download_shelf.min_height
        } else {
            0.0
        };
        let compact = window_width < 720.0;
        self.legacy_support.compact = compact;
        self.legacy_support.min_height = if compact { 124.0 } else { 80.0 };

        let enough_height = !self.download_shelf.visible
            || window_height >= chrome_height + shelf_inset + self.legacy_support.min_height + 80.0;
        self.legacy_support.is_open =
            store.show_legacy_support_notice() && !is_full_screen && enough_height;

        if self.legacy_support.is_open && window_width > 0.0 && window_height > 0.0 {
            let available_width = (window_width - self.get_docked_pane_width(window_width)).max(320.0);
            let h_margin = if available_width >= 700.0 { 26.0 } else { 0.0 };
            self.legacy_support.width = (available_width - h_margin * 2.0).max(320.0);
            self.legacy_support.horizontal_offset = h_margin;
            self.legacy_support.vertical_offset =
                (window_height - shelf_inset - self.legacy_support.min_height).max(0.0);
        }
    }

    /// Mirrors `DismissLegacySupport_Click` (L4194-L4201).
    pub fn dismiss_legacy_support(&mut self, store: &BrowserDataStore) {
        store.set_show_legacy_support_notice(false);
        self.legacy_support.is_open = false;
    }

    // --- More Menu / Submenu Tracking (L4210-L4266) ---

    pub fn open_more_menu(&mut self) {
        self.more_menu_open = true;
    }

    pub fn close_more_menu(&mut self) {
        self.more_menu_open = false;
        self.active_more_submenu = None;
    }

    pub fn open_more_submenu(&mut self, name: impl Into<String>) {
        self.active_more_submenu = Some(name.into());
    }

    pub fn close_more_submenu(&mut self, name: &str) {
        if self.active_more_submenu.as_deref() == Some(name) {
            self.active_more_submenu = None;
        }
    }
}

// =============================================================================
// 5. Find on Page (MainPage.xaml.cs L4268-L4580)
// =============================================================================

/// Parsed result returned by injected find scripts (mirrors `TryParseFindResult`, L4524-L4535).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FindMatchResult {
    pub count: usize,
    pub index: usize,
    pub truncated: bool,
}

/// Mirrors `TryParseFindResult` (L4524-L4535).
pub fn try_parse_find_result(value: &str) -> Option<FindMatchResult> {
    let parts: Vec<&str> = value.split('|').collect();
    if parts.len() < 2 {
        return None;
    }
    let count = parts[0].parse::<i64>().ok()?.max(0) as usize;
    let index = (parts[1].parse::<i64>().ok()?.max(0) as usize).min(count);
    let truncated = parts.get(2).is_some_and(|p| *p == "1");
    Some(FindMatchResult {
        count,
        index,
        truncated,
    })
}

/// Mirrors `BuildClearFindHighlightsScript()` (L4537-L4544).
pub fn build_clear_find_highlights_script() -> &'static str {
    "(function(){\
var marks=document.querySelectorAll('span[data-legacy-edge-find=\"1\"]'),parents=[],i,m,p;\
for(i=marks.length-1;i>=0;i--){m=marks[i];p=m.parentNode;if(!p)continue;p.replaceChild(document.createTextNode(m.textContent||''),m);if(parents.indexOf(p)<0)parents.push(p);}\
for(i=0;i<parents.length;i++){try{parents[i].normalize();}catch(ignore){}}\
window.__legacyEdgeFind=null;return '0|0|0';})()"
}

/// Mirrors `BuildFindInitializationScript(string query)` (L4546-L4561) with optional case sensitivity.
pub fn build_find_initialization_script(query: &str, case_sensitive: bool) -> String {
    let query_literal = serde_json::to_string(query).unwrap_or_else(|_| "\"\"".to_string());
    let cs = if case_sensitive { "true" } else { "false" };
    format!(
        "(function(q,cs){{\
function clear(){{var a=document.querySelectorAll('span[data-legacy-edge-find=\"1\"]'),ps=[],i,m,p;for(i=a.length-1;i>=0;i--){{m=a[i];p=m.parentNode;if(!p)continue;p.replaceChild(document.createTextNode(m.textContent||''),m);if(ps.indexOf(p)<0)ps.push(p);}}for(i=0;i<ps.length;i++){{try{{ps[i].normalize();}}catch(ignore){{}}}}window.__legacyEdgeFind=null;}}\
function paint(el,on){{if(!el)return;el.style.setProperty('background-color',on?'#ffb900':'#fff59d','important');el.style.setProperty('color','#000','important');el.style.setProperty('outline',on?'1px solid #9b5c00':'none','important');el.style.setProperty('display','inline','important');}}\
function reveal(el){{try{{el.scrollIntoView(false);}}catch(ignore){{}}}}\
clear();q=String(q||'');if(!q)return '0|0|0';\
var root=document.body||document.documentElement;if(!root)return '0|0|0';\
var needle=cs?q:q.toLocaleLowerCase(),walker=document.createTreeWalker(root,4,null,false);\
var nodes=[],node,scanTruncated=false,started=Date.now();while((node=walker.nextNode())){{nodes.push(node);if(nodes.length>=50000||Date.now()-started>150){{scanTruncated=true;break;}}}}\
var state={{matches:[],index:-1,truncated:scanTruncated,query:q}},limit=2000,stop=false,n,text,hay,cursor,pos,frag,mark;\
for(n=0;n<nodes.length&&!stop;n++){{if(Date.now()-started>350){{state.truncated=true;break;}}node=nodes[n];text=node.nodeValue;hay=cs?text:text.toLocaleLowerCase();cursor=0;frag=document.createDocumentFragment();while((pos=hay.indexOf(needle,cursor))>=0){{if(state.matches.length>=limit||Date.now()-started>350){{state.truncated=true;stop=true;break;}}if(pos>cursor)frag.appendChild(document.createTextNode(text.substring(cursor,pos)));mark=document.createElement('span');mark.setAttribute('data-legacy-edge-find','1');mark.appendChild(document.createTextNode(text.substr(pos,q.length)));paint(mark,false);frag.appendChild(mark);state.matches.push(mark);cursor=pos+q.length;}}if(cursor>0){{frag.appendChild(document.createTextNode(text.substring(cursor)));if(node.parentNode)node.parentNode.replaceChild(frag,node);}}}}\
window.__legacyEdgeFind=state;if(state.matches.length){{state.index=0;paint(state.matches[0],true);reveal(state.matches[0]);}}\
return String(state.matches.length)+'|'+String(state.index+1)+'|'+(state.truncated?'1':'0');}})({query_literal},{cs})"
    )
}

/// Mirrors `BuildFindNavigationScript(bool backwards)` (L4563-L4569).
pub fn build_find_navigation_script(backwards: bool) -> String {
    let step = if backwards { "-1" } else { "1" };
    format!(
        "(function(step){{\
function paint(el,on){{if(!el)return;el.style.setProperty('background-color',on?'#ffb900':'#fff59d','important');el.style.setProperty('color','#000','important');el.style.setProperty('outline',on?'1px solid #9b5c00':'none','important');}}\
var s=window.__legacyEdgeFind;if(!s||!s.matches)return '0|0|0';var active=s.index>=0?s.matches[s.index]:null,live=[],i;if(active&&active.parentNode)paint(active,false);for(i=0;i<s.matches.length;i++)if(s.matches[i]&&s.matches[i].parentNode)live.push(s.matches[i]);s.matches=live;if(!live.length){{s.index=-1;return '0|0|'+(s.truncated?'1':'0');}}\
i=active?live.indexOf(active):-1;if(i<0)i=step<0?0:-1;s.index=(i+step+live.length)%live.length;active=live[s.index];paint(active,true);try{{active.scrollIntoView(false);}}catch(ignore){{}}return String(live.length)+'|'+String(s.index+1)+'|'+(s.truncated?'1':'0');}})({step})"
    )
}

/// Find on Page state machine (mirrors L4268-L4580).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FindOnPageController {
    pub visible: bool,
    pub query: String,
    pub case_sensitive: bool,
    pub match_count: usize,
    pub match_index: usize,
    pub truncated: bool,
    pub status_text: String,
    pub generation: u64,
    pub highlighted_tabs: HashSet<Guid>,
    /// Byte offsets of matches when running in-memory search (headless / unit / WASM).
    pub match_offsets: Vec<usize>,
}

impl FindOnPageController {
    pub const MAX_MATCHES: usize = 2000;

    /// Mirrors `OpenFindBar()` (L4277-L4297).
    pub fn open(&mut self, current_tab: Option<&BrowserTab>) -> Result<(), &'static str> {
        if current_tab.is_some_and(|t| t.is_pdf_view) {
            return Err("Text search isn't available for PDF documents in this version.");
        }
        self.visible = true;
        if self.status_text.is_empty() {
            self.status_text = "0 of 0".to_string();
        }
        Ok(())
    }

    /// Mirrors `CloseFind_Click` (L4316-L4332).
    pub fn close(&mut self, current_tab_id: Option<Guid>) {
        self.generation += 1;
        self.visible = false;
        self.query.clear();
        self.match_count = 0;
        self.match_index = 0;
        self.truncated = false;
        self.match_offsets.clear();
        self.status_text = "0 of 0".to_string();
        if let Some(id) = current_tab_id {
            self.highlighted_tabs.remove(&id);
        }
    }

    /// Toggles case-sensitive matching and re-runs in-memory search if text is supplied.
    pub fn set_case_sensitive(
        &mut self,
        case_sensitive: bool,
        tab_id: Option<Guid>,
        page_text: Option<&str>,
    ) {
        self.case_sensitive = case_sensitive;
        if let Some(text) = page_text {
            let q = self.query.clone();
            self.search_text(&q, tab_id, text);
        }
    }

    /// Runs deterministic Find on Page against plain document text.
    pub fn search_text(
        &mut self,
        query: &str,
        tab_id: Option<Guid>,
        document_text: &str,
    ) -> FindMatchResult {
        self.generation += 1;
        self.query = query.to_string();
        self.match_offsets.clear();
        self.truncated = false;

        if query.is_empty() {
            self.match_count = 0;
            self.match_index = 0;
            if let Some(id) = tab_id {
                self.highlighted_tabs.remove(&id);
            }
            self.update_status();
            return FindMatchResult {
                count: 0,
                index: 0,
                truncated: false,
            };
        }

        let (haystack, needle) = if self.case_sensitive {
            (document_text.to_string(), query.to_string())
        } else {
            (document_text.to_lowercase(), query.to_lowercase())
        };

        let mut cursor = 0usize;
        while let Some(rel) = haystack[cursor..].find(&needle) {
            if self.match_offsets.len() >= Self::MAX_MATCHES {
                self.truncated = true;
                break;
            }
            let pos = cursor + rel;
            self.match_offsets.push(pos);
            cursor = pos + needle.len().max(1);
        }

        self.match_count = self.match_offsets.len();
        self.match_index = if self.match_count > 0 { 1 } else { 0 };
        if let Some(id) = tab_id {
            if self.match_count > 0 {
                self.highlighted_tabs.insert(id);
            } else {
                self.highlighted_tabs.remove(&id);
            }
        }
        self.update_status();
        FindMatchResult {
            count: self.match_count,
            index: self.match_index,
            truncated: self.truncated,
        }
    }

    /// Applies a parsed result from a WebView script evaluation.
    pub fn apply_script_result(&mut self, raw: &str, tab_id: Option<Guid>) -> bool {
        let Some(parsed) = try_parse_find_result(raw) else {
            self.status_text = "Unavailable".to_string();
            return false;
        };
        self.match_count = parsed.count;
        self.match_index = parsed.index;
        self.truncated = parsed.truncated;
        if let Some(id) = tab_id {
            if parsed.count > 0 {
                self.highlighted_tabs.insert(id);
            } else {
                self.highlighted_tabs.remove(&id);
            }
        }
        self.update_status();
        true
    }

    /// Advances highlight forward (`backwards = false`) or backward (`backwards = true`).
    pub fn step(&mut self, backwards: bool) -> FindMatchResult {
        if self.match_count == 0 {
            self.match_index = 0;
            self.update_status();
            return FindMatchResult {
                count: 0,
                index: 0,
                truncated: self.truncated,
            };
        }
        let zero_based = self.match_index.saturating_sub(1);
        let next = if backwards {
            (zero_based + self.match_count - 1) % self.match_count
        } else {
            (zero_based + 1) % self.match_count
        };
        self.match_index = next + 1;
        self.update_status();
        FindMatchResult {
            count: self.match_count,
            index: self.match_index,
            truncated: self.truncated,
        }
    }

    /// Mirrors `UpdateFindStatus()` (L4571-L4579).
    pub fn update_status(&mut self) {
        if self.match_count == 0 {
            self.status_text = "0 of 0".to_string();
        } else if self.truncated {
            self.status_text = format!("{} of {}+", self.match_index, self.match_count);
        } else {
            self.status_text = format!("{} of {}", self.match_index, self.match_count);
        }
    }
}

// =============================================================================
// 6. Zoom Controls & Per-Host Zoom (MainPage.xaml.cs L4581-L4620)
// =============================================================================

/// Standard Edge zoom presets from 25% to 500%.
pub const EDGE_ZOOM_PRESETS: &[f64] = &[
    25.0, 33.0, 50.0, 67.0, 75.0, 80.0, 90.0, 100.0, 110.0, 125.0, 150.0, 175.0, 200.0, 250.0,
    300.0, 400.0, 500.0,
];

/// Page and per-host zoom controller (mirrors L4581-L4619).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ZoomController {
    pub per_host_zoom: BTreeMap<String, f64>,
}

impl ZoomController {
    pub const MIN_ZOOM_PERCENT: f64 = 25.0;
    pub const MAX_ZOOM_PERCENT: f64 = 500.0;
    pub const DEFAULT_ZOOM_PERCENT: f64 = 100.0;

    /// Mirrors `ChangeZoom(double amount)` (L4596-L4607).
    pub fn change_zoom(&mut self, tab: &mut BrowserTab, delta_percent: f64) -> f64 {
        if tab.is_pdf_view {
            tab.pdf_zoom = (tab.pdf_zoom + delta_percent / 100.0).clamp(0.25, 4.0);
            tab.pdf_fit_width = false;
            return (tab.pdf_zoom * 100.0).round();
        }
        let next = (tab.zoom_percent + delta_percent)
            .clamp(Self::MIN_ZOOM_PERCENT, Self::MAX_ZOOM_PERCENT);
        tab.zoom_percent = next;
        self.record_host_zoom(&tab.address, next);
        next
    }

    /// Mirrors `ZoomIn_Click` (+10%) (L4581).
    pub fn zoom_in(&mut self, tab: &mut BrowserTab) -> f64 {
        self.change_zoom(tab, 10.0)
    }

    /// Mirrors `ZoomOut_Click` (-10%) (L4582).
    pub fn zoom_out(&mut self, tab: &mut BrowserTab) -> f64 {
        self.change_zoom(tab, -10.0)
    }

    /// Steps to the next higher Edge preset (`25%..=500%`).
    pub fn step_preset_up(&mut self, tab: &mut BrowserTab) -> f64 {
        let next = EDGE_ZOOM_PRESETS
            .iter()
            .copied()
            .find(|&p| p > tab.zoom_percent + 0.01)
            .unwrap_or(Self::MAX_ZOOM_PERCENT);
        tab.zoom_percent = next;
        self.record_host_zoom(&tab.address, next);
        next
    }

    /// Steps to the next lower Edge preset (`25%..=500%`).
    pub fn step_preset_down(&mut self, tab: &mut BrowserTab) -> f64 {
        let next = EDGE_ZOOM_PRESETS
            .iter()
            .rev()
            .copied()
            .find(|&p| p < tab.zoom_percent - 0.01)
            .unwrap_or(Self::MIN_ZOOM_PERCENT);
        tab.zoom_percent = next;
        self.record_host_zoom(&tab.address, next);
        next
    }

    /// Mirrors `ResetZoom_Click` (L4583-L4594).
    pub fn reset_zoom(&mut self, tab: &mut BrowserTab) -> f64 {
        if tab.is_pdf_view {
            tab.pdf_zoom = 1.0;
            tab.pdf_fit_width = false;
            return 100.0;
        }
        tab.zoom_percent = Self::DEFAULT_ZOOM_PERCENT;
        if let Some(host) = extract_uri_host(&tab.address) {
            self.per_host_zoom.remove(&host);
        }
        Self::DEFAULT_ZOOM_PERCENT
    }

    /// Stores a per-host zoom preference (removes entry when back at 100%).
    pub fn record_host_zoom(&mut self, url: &str, percent: f64) {
        if let Some(host) = extract_uri_host(url) {
            let clamped = percent.clamp(Self::MIN_ZOOM_PERCENT, Self::MAX_ZOOM_PERCENT);
            if (clamped - Self::DEFAULT_ZOOM_PERCENT).abs() < 0.01 {
                self.per_host_zoom.remove(&host);
            } else {
                self.per_host_zoom.insert(host, clamped);
            }
        }
    }

    /// Looks up the effective zoom percent for a URL (defaulting to 100%).
    pub fn effective_zoom_for_url(&self, url: &str) -> f64 {
        extract_uri_host(url)
            .and_then(|host| self.per_host_zoom.get(&host).copied())
            .unwrap_or(Self::DEFAULT_ZOOM_PERCENT)
    }

    /// Mirrors `ApplyZoomAsync` script generator (L4609-L4619).
    pub fn build_apply_zoom_script(zoom_percent: f64) -> String {
        format!(
            "document.documentElement.style.zoom='{}%'; 'ok'",
            zoom_percent.round() as i32
        )
    }
}

// =============================================================================
// 7. Local Files & PDF Reader (MainPage.xaml.cs L4621-L5300)
// =============================================================================

/// Mirrors `LooksLikePdf(Uri uri, string mediaType)` (L4621-L4626).
pub fn looks_like_pdf(url: Option<&str>, media_type: Option<&str>) -> bool {
    if let Some(mt) = media_type
        && contains_ignore_ascii_case(mt, "pdf")
    {
        return true;
    }
    let Some(raw) = url else {
        return false;
    };
    let path_part = raw.split(['?', '#']).next().unwrap_or(raw);
    path_part.to_ascii_lowercase().ends_with(".pdf")
}

/// Checks if a local file extension is supported by Legacy Edge (L4669-L4674).
pub fn is_supported_local_file(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    lower.ends_with(".pdf")
        || lower.ends_with(".html")
        || lower.ends_with(".htm")
        || lower.ends_with(".svg")
        || lower.ends_with(".txt")
}

/// Wraps local `.txt` or `.svg` content in Edge HTML viewer chrome (mirrors L4707-L4711).
pub fn build_local_file_html(file_name: &str, raw_content: &str) -> String {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".txt") {
        format!(
            "<!doctype html><html><head><meta charset='utf-8'><title>{}</title><style>body{{margin:0;padding:24px;background:#fff;color:#222;font:14px/1.55 Consolas,monospace;white-space:pre-wrap}}</style></head><body>{}</body></html>",
            html_encode(file_name),
            html_encode(raw_content)
        )
    } else if lower.ends_with(".svg") {
        format!(
            "<!doctype html><html><head><meta charset='utf-8'><title>{}</title><style>html,body{{margin:0;min-height:100%;background:#fff}}body{{display:flex;align-items:flex-start;justify-content:center;padding:18px;box-sizing:border-box}}svg{{max-width:100%;height:auto}}</style></head><body>{}</body></html>",
            html_encode(file_name),
            raw_content
        )
    } else {
        raw_content.to_string()
    }
}

/// Mirrors `ClearLocalFileState(BrowserTab tab)` (L4794-L4812).
pub fn clear_local_file_state(
    tab: &mut BrowserTab,
    other_tabs: &[BrowserTab],
    closed_tabs: &[String],
    set_aside_tabs: &[BrowserItem],
    store: &BrowserDataStore,
    fal: &dyn FutureAccessRegistry,
) {
    let token = tab.local_file_token.take();
    tab.local_file = None;
    let Some(token) = token else {
        return;
    };
    if token.trim().is_empty() {
        return;
    }
    let stored_address = format!("legacyedge-file:{token}");
    let still_referenced = other_tabs
        .iter()
        .any(|t| t.id != tab.id && t.local_file_token.as_deref() == Some(token.as_str()))
        || closed_tabs.iter().any(|u| u == &stored_address)
        || set_aside_tabs.iter().any(|i| i.url == stored_address)
        || store.load_session().iter().any(|u| u == &stored_address);
    if !still_referenced && fal.contains_item(&token) {
        fal.remove(&token);
    }
}

/// PDF zoom mode selector.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum PdfZoomMode {
    #[default]
    FitWidth,
    FitPage,
    ActualSize,
    Custom,
}

/// PDF page layout mode (single-page continuous vs two-page spread).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum PdfLayoutMode {
    #[default]
    SinglePage,
    TwoPageSpread,
}

/// Table of Contents entry for a PDF document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfTocEntry {
    pub title: String,
    pub page_number: u32,
    pub depth: u8,
}

/// A search match inside extracted PDF page text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfSearchMatch {
    pub page_number: u32,
    pub offset: usize,
    pub snippet: String,
}

/// Page dimensions in PDF points (default US Letter 816x1056 px at 96 DPI, L5001).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PdfPageDimensions {
    pub width: f64,
    pub height: f64,
}

impl Default for PdfPageDimensions {
    fn default() -> Self {
        Self {
            width: 816.0,
            height: 1056.0,
        }
    }
}

/// Rendered page slot in `PdfPagesPanel` (mirrors `PdfPageVisual`, L5003-L5051).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PdfPageVisual {
    pub page_index: u32,
    pub display_width: f64,
    pub display_height: f64,
    pub unrotated_width: f64,
    pub unrotated_height: f64,
    pub rotation: i32,
    pub top_y: f64,
    pub has_image: bool,
    pub placeholder_text: String,
    pub placeholder_visibility: Visibility,
}

/// PDF toolbar presentation matching `docs/screenshots/pdf-reader.png` (`#2B2B2B` / `#4A4A4A`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PdfToolbarState {
    pub visible: bool,
    pub auto_hide_enabled: bool,
    pub idle_ms: u64,
    pub auto_hide_delay_ms: u64,
    pub toolbar_bg: RgbaColor,
    pub canvas_bg: RgbaColor,
    pub title_text: String,
    pub page_box_text: String,
    pub page_count_text: String,
    pub zoom_text: String,
    pub fit_button_active: bool,
    pub fit_button_color: RgbaColor,
    pub two_page_spread: bool,
    pub toc_open: bool,
}

impl Default for PdfToolbarState {
    fn default() -> Self {
        Self {
            visible: false,
            auto_hide_enabled: true,
            idle_ms: 0,
            auto_hide_delay_ms: 3000,
            toolbar_bg: EDGE_PDF_TOOLBAR_BG,
            canvas_bg: EDGE_PDF_CANVAS_BG,
            title_text: "PDF document".to_string(),
            page_box_text: "1".to_string(),
            page_count_text: "/ 0".to_string(),
            zoom_text: "100%".to_string(),
            fit_button_active: true,
            fit_button_color: RgbaColor::rgb(64, 156, 255),
            two_page_spread: false,
            toc_open: false,
        }
    }
}

/// Complete PDF Reader controller (mirrors L4730-L5300 + TOC, two-page spread, PDF search, toolbar auto-hide).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PdfViewerController {
    pub surface_visible: bool,
    pub loading_overlay_visible: bool,
    pub loading_ring_active: bool,
    pub loading_text: String,
    pub visual_tab_id: Guid,
    pub render_generation: u64,
    pub zoom_mode: PdfZoomMode,
    pub layout_mode: PdfLayoutMode,
    pub toolbar: PdfToolbarState,
    pub page_dimensions: Vec<PdfPageDimensions>,
    pub page_visuals: Vec<PdfPageVisual>,
    pub toc: Vec<PdfTocEntry>,
    pub page_texts: BTreeMap<u32, String>,
    pub search_query: String,
    pub search_matches: Vec<PdfSearchMatch>,
    pub active_search_index: Option<usize>,
    pub scroll_vertical_offset: f64,
}

impl PdfViewerController {
    pub const CACHE_LIMIT: usize = 6;
    pub const MIN_PDF_ZOOM: f64 = 0.25;
    pub const MAX_PDF_ZOOM: f64 = 4.0;

    /// Mirrors `OpenLocalPdfAsync` (L4730-L4792).
    pub fn open_local_pdf(
        &mut self,
        tab: &mut BrowserTab,
        file: StorageFileRef,
        doc: PdfDocumentMeta,
        page_dims: Vec<PdfPageDimensions>,
        surface_width: f64,
        raster_scale: f64,
    ) {
        tab.navigation_generation += 1;
        tab.pdf_load_generation += 1;
        if !tab.is_pdf_view {
            tab.pdf_return_address = Some(tab.previous_address.clone().unwrap_or_default());
            tab.pdf_return_title = Some(
                tab.previous_title
                    .clone()
                    .unwrap_or_else(|| "New tab".to_string()),
            );
            tab.pdf_zoom = 1.0;
            tab.pdf_fit_width = true;
            tab.pdf_rotation = 0;
            tab.pdf_current_page = 1;
            tab.pdf_vertical_offset = 0.0;
        }
        tab.is_pdf_view = true;
        tab.pdf_source_address = Some(file.path.clone());
        tab.address = file.path.clone();
        tab.title = file.name.clone();
        tab.pdf_file = Some(file);
        tab.pdf_document = Some(doc);
        tab.pdf_page_images.clear();
        tab.is_loading = false;
        tab.preview_image = None;

        self.page_dimensions = page_dims;
        self.zoom_mode = PdfZoomMode::FitWidth;
        if tab.pdf_fit_width {
            tab.pdf_zoom = self.calculate_fit_zoom(tab, surface_width);
        }
        self.show_pdf_tab(tab, raster_scale);
    }

    /// Mirrors `OpenPdfAsync` (L4814-L4904) once the remote PDF bytes are downloaded and parsed.
    #[allow(clippy::too_many_arguments)]
    pub fn open_remote_pdf(
        &mut self,
        tab: &mut BrowserTab,
        url: &str,
        temp_file: StorageFileRef,
        doc: PdfDocumentMeta,
        page_dims: Vec<PdfPageDimensions>,
        surface_width: f64,
        raster_scale: f64,
        store: &BrowserDataStore,
    ) {
        tab.navigation_generation += 1;
        tab.pdf_load_generation += 1;
        if !tab.is_pdf_view {
            let already_reached = tab.address.eq_ignore_ascii_case(url);
            tab.pdf_return_address = Some(if already_reached {
                tab.previous_address
                    .clone()
                    .unwrap_or_else(|| tab.address.clone())
            } else {
                tab.address.clone()
            });
            tab.pdf_return_title = Some(if already_reached {
                tab.previous_title
                    .clone()
                    .unwrap_or_else(|| tab.title.clone())
            } else {
                tab.title.clone()
            });
            tab.pdf_zoom = 1.0;
            tab.pdf_fit_width = true;
            tab.pdf_rotation = 0;
            tab.pdf_current_page = 1;
            tab.pdf_vertical_offset = 0.0;
        }

        let path_part = url.split(['?', '#']).next().unwrap_or(url);
        let raw_name = percent_decode(path_part.rsplit('/').next().unwrap_or(""));
        let mut file_name = if raw_name.trim().is_empty() {
            "document.pdf".to_string()
        } else {
            raw_name
        };
        if !file_name.to_ascii_lowercase().ends_with(".pdf") {
            file_name.push_str(".pdf");
        }
        file_name = safe_file_name(&file_name);

        tab.is_pdf_view = true;
        tab.pdf_source_address = Some(url.to_string());
        tab.address = url.to_string();
        tab.title = file_name;
        tab.pdf_file = Some(temp_file);
        let page_count = doc.page_count.max(1);
        tab.pdf_document = Some(doc);
        tab.is_loading = false;
        tab.pdf_page_images.clear();
        tab.pdf_current_page = tab.pdf_current_page.clamp(1, page_count);
        self.page_dimensions = page_dims;
        self.zoom_mode = PdfZoomMode::FitWidth;
        if tab.pdf_fit_width {
            tab.pdf_zoom = self.calculate_fit_zoom(tab, surface_width);
        }
        if !tab.is_private {
            store.record_history(&tab.title, &tab.address, "");
        }
        self.show_pdf_tab(tab, raster_scale);
    }

    /// Mirrors `ShowPdfTab(BrowserTab tab)` (L4906-L4922).
    pub fn show_pdf_tab(&mut self, tab: &mut BrowserTab, raster_scale: f64) {
        if !tab.is_pdf_view {
            return;
        }
        self.surface_visible = true;
        self.toolbar.visible = true;
        self.toolbar.idle_ms = 0;
        self.loading_overlay_visible = tab.pdf_document.is_none();
        self.loading_ring_active = tab.is_loading;
        self.loading_text = if tab.is_loading {
            "Opening PDF...".to_string()
        } else {
            "This PDF could not be displayed.".to_string()
        };
        self.update_toolbar(tab);

        if let Some(ref doc) = tab.pdf_document
            && (self.visual_tab_id != tab.id || self.page_visuals.len() as u32 != doc.page_count)
        {
            self.build_pdf_pages(tab, raster_scale);
        }
    }

    /// Mirrors `HidePdfSurface()` (L4924-L4934).
    pub fn hide_pdf_surface(&mut self, current_tab: Option<&mut BrowserTab>) {
        if let Some(tab) = current_tab
            && tab.is_pdf_view
        {
            tab.pdf_vertical_offset = self.scroll_vertical_offset;
        }
        self.render_generation += 1;
        self.visual_tab_id = Guid::EMPTY;
        self.page_visuals.clear();
        self.surface_visible = false;
        self.toolbar.visible = false;
        self.loading_ring_active = false;
    }

    /// Mirrors `ClearPdfState(BrowserTab tab)` (L4936-L4963).
    pub fn clear_pdf_state(&mut self, tab: &mut BrowserTab, is_current_tab: bool) {
        if !tab.is_pdf_view {
            return;
        }
        let return_address = tab.pdf_return_address.clone();
        let return_title = tab.pdf_return_title.clone();
        tab.clear_pdf_state();
        if let Some(addr) = return_address {
            tab.address = addr;
        }
        if let Some(title) = return_title
            && !title.trim().is_empty()
        {
            tab.title = title;
        }
        if is_current_tab {
            self.hide_pdf_surface(None);
        }
    }

    /// Mirrors `CalculatePdfFitZoom(BrowserTab tab)` (L4965-L4978).
    pub fn calculate_fit_zoom(&self, tab: &BrowserTab, surface_width: f64) -> f64 {
        let Some(ref doc) = tab.pdf_document else {
            return 1.0;
        };
        if doc.page_count == 0 {
            return 1.0;
        }
        let page0 = self.page_dimensions.first().copied().unwrap_or_default();
        let page_width = if tab.pdf_rotation % 180 == 0 {
            page0.width
        } else {
            page0.height
        };
        let divisor = if self.layout_mode == PdfLayoutMode::TwoPageSpread {
            (page_width * 2.0 + 24.0).max(1.0)
        } else {
            page_width.max(1.0)
        };
        let available = (surface_width - 76.0).max(320.0);
        (available / divisor).clamp(Self::MIN_PDF_ZOOM, Self::MAX_PDF_ZOOM)
    }

    /// Calculates zoom to fit a full page inside `surface_width x surface_height`.
    pub fn calculate_fit_page_zoom(
        &self,
        tab: &BrowserTab,
        surface_width: f64,
        surface_height: f64,
    ) -> f64 {
        let Some(ref doc) = tab.pdf_document else {
            return 1.0;
        };
        if doc.page_count == 0 {
            return 1.0;
        }
        let page0 = self.page_dimensions.first().copied().unwrap_or_default();
        let (pw, ph) = if tab.pdf_rotation % 180 == 0 {
            (page0.width, page0.height)
        } else {
            (page0.height, page0.width)
        };
        let zw = (surface_width - 76.0).max(320.0) / pw.max(1.0);
        let zh = (surface_height - 76.0).max(240.0) / ph.max(1.0);
        zw.min(zh).clamp(Self::MIN_PDF_ZOOM, Self::MAX_PDF_ZOOM)
    }

    /// Mirrors `BuildPdfPages(BrowserTab tab)` (L4980-L5060).
    pub fn build_pdf_pages(&mut self, tab: &mut BrowserTab, raster_scale: f64) {
        let Some(ref doc) = tab.pdf_document else {
            return;
        };
        let scale = raster_scale.max(1.0);
        if (tab.pdf_raster_scale - scale).abs() > 0.05 {
            tab.pdf_raster_scale = scale;
            tab.pdf_page_images.clear();
        }
        self.render_generation += 1;
        self.visual_tab_id = tab.id;
        self.page_visuals.clear();

        let mut cursor_y = 0.0;
        for index in 0..doc.page_count {
            let dims = self
                .page_dimensions
                .get(index as usize)
                .copied()
                .unwrap_or_default();
            let unrotated_width = (dims.width * tab.pdf_zoom).max(160.0);
            let unrotated_height = (dims.height * tab.pdf_zoom).max(200.0);
            let sideways = tab.pdf_rotation % 180 != 0;
            let display_width = if sideways {
                unrotated_height
            } else {
                unrotated_width
            };
            let display_height = if sideways {
                unrotated_width
            } else {
                unrotated_height
            };
            let has_image = tab.pdf_page_images.contains_key(&index);
            self.page_visuals.push(PdfPageVisual {
                page_index: index,
                display_width,
                display_height,
                unrotated_width,
                unrotated_height,
                rotation: tab.pdf_rotation,
                top_y: cursor_y,
                has_image,
                placeholder_text: format!("Page {}", index + 1),
                placeholder_visibility: Visibility::from_bool(!has_image),
            });

            let advance_row = match self.layout_mode {
                PdfLayoutMode::SinglePage => true,
                PdfLayoutMode::TwoPageSpread => index % 2 == 1 || index + 1 == doc.page_count,
            };
            if advance_row {
                cursor_y += display_height + 18.0;
            }
        }
        self.update_toolbar(tab);
    }

    /// Mirrors `RenderVisiblePdfPagesAsync` + `TrimPdfPageCache` (L5062-L5178).
    /// Populates placeholder raster entries for pages within +/-650px of the viewport and trims cache to 6 pages.
    pub fn render_visible_pages(
        &mut self,
        tab: &mut BrowserTab,
        viewport_height: f64,
        raster_scale: f64,
    ) -> Vec<u32> {
        if !tab.is_pdf_view || tab.pdf_document.is_none() || !self.surface_visible {
            return Vec::new();
        }
        let scroll_y = self.scroll_vertical_offset;
        let mut nearby: HashSet<u32> = HashSet::new();
        let mut to_render: Vec<u32> = Vec::new();
        let mut closest_page: Option<(u32, f64)> = None;

        for visual in &self.page_visuals {
            let rel_y = visual.top_y - scroll_y;
            let distance = (rel_y - 26.0).abs();
            if closest_page.is_none_or(|(_, best)| distance < best) {
                closest_page = Some((visual.page_index, distance));
            }
            if rel_y < viewport_height + 650.0 && rel_y + visual.display_height > -650.0 {
                nearby.insert(visual.page_index);
                if !visual.has_image {
                    to_render.push(visual.page_index);
                }
            }
        }

        if let Some((idx, _)) = closest_page {
            tab.pdf_current_page = idx + 1;
            self.toolbar.page_box_text = tab.pdf_current_page.to_string();
        }

        let current_zero = tab.pdf_current_page.saturating_sub(1);
        to_render.sort_by_key(|&idx| (idx as i64 - current_zero as i64).abs());

        let scale_milli = (raster_scale.max(1.0) * 1000.0).round() as u32;
        for &idx in &to_render {
            let dims = self
                .page_dimensions
                .get(idx as usize)
                .copied()
                .unwrap_or_default();
            let px_w = (dims.width * tab.pdf_zoom * raster_scale.max(1.0) * 1.05)
                .round()
                .clamp(320.0, 3200.0) as u32;
            let px_h = ((px_w as f64) * (dims.height / dims.width.max(1.0))).round() as u32;
            tab.pdf_page_images.insert(
                idx,
                PdfPageImage {
                    width: px_w,
                    height: px_h.max(1),
                    raster_scale_milli: scale_milli,
                    data_uri: format!("vibe-pdf://page/{}/{}x{}", idx + 1, px_w, px_h.max(1)),
                },
            );
            if let Some(vis) = self.page_visuals.get_mut(idx as usize) {
                vis.has_image = true;
                vis.placeholder_visibility = Visibility::Collapsed;
            }
        }

        self.trim_pdf_page_cache(tab, &nearby);
        to_render
    }

    /// Mirrors `TrimPdfPageCache` (L5158-L5178), retaining at most 6 cached pages nearest to current page.
    pub fn trim_pdf_page_cache(&mut self, tab: &mut BrowserTab, nearby_pages: &HashSet<u32>) {
        if tab.pdf_page_images.len() <= Self::CACHE_LIMIT {
            return;
        }
        let current_index = tab.pdf_current_page.saturating_sub(1);
        let mut keep: HashSet<u32> = nearby_pages.clone();
        let mut keys: Vec<u32> = tab.pdf_page_images.keys().copied().collect();
        keys.sort_by_key(|&idx| (idx as i64 - current_index as i64).abs());
        for idx in keys {
            if keep.len() >= Self::CACHE_LIMIT {
                break;
            }
            keep.insert(idx);
        }
        let to_evict: Vec<u32> = tab
            .pdf_page_images
            .keys()
            .copied()
            .filter(|k| !keep.contains(k))
            .collect();
        for idx in to_evict {
            tab.pdf_page_images.remove(&idx);
            if let Some(vis) = self.page_visuals.get_mut(idx as usize) {
                vis.has_image = false;
                vis.placeholder_visibility = Visibility::Visible;
            }
        }
    }

    /// Mirrors `SetPdfZoom(BrowserTab tab, double zoom, bool fitWidth)` (L5180-L5190).
    pub fn set_pdf_zoom(
        &mut self,
        tab: &mut BrowserTab,
        zoom: f64,
        fit_width: bool,
        raster_scale: f64,
    ) {
        if tab.pdf_document.is_none() {
            return;
        }
        tab.pdf_current_page = tab.pdf_current_page.max(1);
        tab.pdf_zoom = zoom.clamp(Self::MIN_PDF_ZOOM, Self::MAX_PDF_ZOOM);
        tab.pdf_fit_width = fit_width;
        self.zoom_mode = if fit_width {
            PdfZoomMode::FitWidth
        } else if (tab.pdf_zoom - 1.0).abs() < 0.001 {
            PdfZoomMode::ActualSize
        } else {
            PdfZoomMode::Custom
        };
        tab.pdf_page_images.clear();
        tab.pdf_vertical_offset = 0.0;
        self.scroll_vertical_offset = 0.0;
        self.build_pdf_pages(tab, raster_scale);
    }

    /// Mirrors `UpdatePdfToolbar(BrowserTab tab)` (L5192-L5202).
    pub fn update_toolbar(&mut self, tab: &BrowserTab) {
        self.toolbar.title_text = if tab.title.trim().is_empty() {
            "PDF document".to_string()
        } else {
            tab.title.clone()
        };
        self.toolbar.page_box_text = tab.pdf_current_page.max(1).to_string();
        self.toolbar.page_count_text = format!(
            "/ {}",
            tab.pdf_document.as_ref().map(|d| d.page_count).unwrap_or(0)
        );
        self.toolbar.zoom_text = format!("{}%", (tab.pdf_zoom * 100.0).round() as i32);
        self.toolbar.fit_button_active = tab.pdf_fit_width;
        self.toolbar.fit_button_color = if tab.pdf_fit_width {
            RgbaColor::rgb(64, 156, 255)
        } else {
            RgbaColor::rgb(255, 255, 255)
        };
        self.toolbar.two_page_spread = self.layout_mode == PdfLayoutMode::TwoPageSpread;
    }

    /// Mirrors `GoToPdfPage(BrowserTab tab, uint pageNumber)` (L5204-L5220).
    pub fn go_to_page(&mut self, tab: &mut BrowserTab, page_number: u32) {
        let Some(ref doc) = tab.pdf_document else {
            return;
        };
        if doc.page_count == 0 {
            return;
        }
        let clamped = page_number.clamp(1, doc.page_count);
        tab.pdf_current_page = clamped;
        self.toolbar.page_box_text = clamped.to_string();
        if let Some(vis) = self.page_visuals.get((clamped - 1) as usize) {
            self.scroll_vertical_offset = vis.top_y;
            tab.pdf_vertical_offset = vis.top_y;
        }
    }

    /// Mirrors `PdfPreviousPage_Click` (L5243).
    pub fn previous_page(&mut self, tab: &mut BrowserTab) {
        let step = if self.layout_mode == PdfLayoutMode::TwoPageSpread {
            2
        } else {
            1
        };
        let target = tab.pdf_current_page.saturating_sub(step).max(1);
        self.go_to_page(tab, target);
    }

    /// Mirrors `PdfNextPage_Click` (L5244).
    pub fn next_page(&mut self, tab: &mut BrowserTab) {
        let step = if self.layout_mode == PdfLayoutMode::TwoPageSpread {
            2
        } else {
            1
        };
        self.go_to_page(tab, tab.pdf_current_page.saturating_add(step));
    }

    /// Mirrors `PdfPageBox_KeyDown` on Enter (L5245-L5251).
    pub fn submit_page_box(&mut self, tab: &mut BrowserTab, input: &str) {
        if let Ok(page) = input.trim().parse::<u32>() {
            self.go_to_page(tab, page);
        } else {
            self.update_toolbar(tab);
        }
    }

    /// Mirrors `PdfZoomIn_Click` (L5253).
    pub fn zoom_in(&mut self, tab: &mut BrowserTab, raster_scale: f64) {
        if tab.is_pdf_view {
            let next = tab.pdf_zoom + 0.1;
            self.set_pdf_zoom(tab, next, false, raster_scale);
        }
    }

    /// Mirrors `PdfZoomOut_Click` (L5252).
    pub fn zoom_out(&mut self, tab: &mut BrowserTab, raster_scale: f64) {
        if tab.is_pdf_view {
            let next = tab.pdf_zoom - 0.1;
            self.set_pdf_zoom(tab, next, false, raster_scale);
        }
    }

    /// Mirrors `PdfActualSize_Click` (L5254).
    pub fn actual_size(&mut self, tab: &mut BrowserTab, raster_scale: f64) {
        if tab.is_pdf_view {
            self.set_pdf_zoom(tab, 1.0, false, raster_scale);
        }
    }

    /// Mirrors `PdfFit_Click` (L5255-L5260).
    pub fn toggle_fit_width(&mut self, tab: &mut BrowserTab, surface_width: f64, raster_scale: f64) {
        if !tab.is_pdf_view {
            return;
        }
        if tab.pdf_fit_width {
            self.set_pdf_zoom(tab, 1.0, false, raster_scale);
        } else {
            let fit = self.calculate_fit_zoom(tab, surface_width);
            self.set_pdf_zoom(tab, fit, true, raster_scale);
        }
    }

    /// Fits the entire page into the viewport.
    pub fn fit_page(
        &mut self,
        tab: &mut BrowserTab,
        surface_width: f64,
        surface_height: f64,
        raster_scale: f64,
    ) {
        if !tab.is_pdf_view {
            return;
        }
        let fit = self.calculate_fit_page_zoom(tab, surface_width, surface_height);
        self.set_pdf_zoom(tab, fit, false, raster_scale);
        self.zoom_mode = PdfZoomMode::FitPage;
    }

    /// Mirrors `RotatePdf(int amount)` (L5261-L5271).
    pub fn rotate(&mut self, tab: &mut BrowserTab, delta_degrees: i32, surface_width: f64, raster_scale: f64) {
        if !tab.is_pdf_view || tab.pdf_document.is_none() {
            return;
        }
        tab.pdf_rotation = (tab.pdf_rotation + delta_degrees).rem_euclid(360);
        if tab.pdf_fit_width {
            tab.pdf_zoom = self.calculate_fit_zoom(tab, surface_width);
        }
        tab.pdf_vertical_offset = 0.0;
        self.scroll_vertical_offset = 0.0;
        self.build_pdf_pages(tab, raster_scale);
        self.update_toolbar(tab);
    }

    /// Toggles between single-page continuous and two-page spread layout.
    pub fn toggle_two_page_spread(
        &mut self,
        tab: &mut BrowserTab,
        surface_width: f64,
        raster_scale: f64,
    ) {
        self.layout_mode = match self.layout_mode {
            PdfLayoutMode::SinglePage => PdfLayoutMode::TwoPageSpread,
            PdfLayoutMode::TwoPageSpread => PdfLayoutMode::SinglePage,
        };
        if tab.pdf_fit_width {
            tab.pdf_zoom = self.calculate_fit_zoom(tab, surface_width);
        }
        self.build_pdf_pages(tab, raster_scale);
    }

    /// Sets the document Table of Contents outline.
    pub fn set_toc(&mut self, entries: Vec<PdfTocEntry>) {
        self.toc = entries;
    }

    /// Jumps to a Table of Contents entry by index.
    pub fn jump_to_toc_entry(&mut self, tab: &mut BrowserTab, entry_index: usize) -> bool {
        let Some(entry) = self.toc.get(entry_index).cloned() else {
            return false;
        };
        self.go_to_page(tab, entry.page_number);
        true
    }

    /// Searches extracted PDF page text across all pages.
    pub fn search_in_pdf(&mut self, tab: &mut BrowserTab, query: &str) -> usize {
        self.search_query = query.to_string();
        self.search_matches.clear();
        self.active_search_index = None;
        if query.trim().is_empty() {
            return 0;
        }
        let needle = query.to_lowercase();
        for (&page_number, text) in &self.page_texts {
            let lower = text.to_lowercase();
            let mut cursor = 0;
            while let Some(rel) = lower[cursor..].find(&needle) {
                let pos = cursor + rel;
                let snippet_end = (pos + needle.len() + 32).min(text.len());
                let snippet_start = pos.saturating_sub(16);
                let snippet = text
                    .get(snippet_start..snippet_end)
                    .unwrap_or(query)
                    .trim()
                    .to_string();
                self.search_matches.push(PdfSearchMatch {
                    page_number,
                    offset: pos,
                    snippet,
                });
                cursor = pos + needle.len().max(1);
            }
        }
        if !self.search_matches.is_empty() {
            self.active_search_index = Some(0);
            let page = self.search_matches[0].page_number;
            self.go_to_page(tab, page);
        }
        self.search_matches.len()
    }

    /// Cycles to the next or previous PDF search match and scrolls to its page.
    pub fn step_pdf_search(&mut self, tab: &mut BrowserTab, backwards: bool) -> Option<&PdfSearchMatch> {
        let len = self.search_matches.len();
        if len == 0 {
            return None;
        }
        let next = match (self.active_search_index, backwards) {
            (None, false) => 0,
            (None, true) => len - 1,
            (Some(i), false) => (i + 1) % len,
            (Some(i), true) => (i + len - 1) % len,
        };
        self.active_search_index = Some(next);
        let page = self.search_matches[next].page_number;
        self.go_to_page(tab, page);
        self.search_matches.get(next)
    }

    /// Mirrors `PdfSave_Click` (L5273-L5288), recording the saved PDF with `DownloadCoordinator`.
    pub fn save_pdf_as(
        &self,
        tab: &BrowserTab,
        destination: StorageFileRef,
        coordinator: &DownloadCoordinator,
    ) -> Result<DownloadItem, &'static str> {
        if tab.pdf_file.is_none() {
            return Err("The PDF could not be saved.");
        }
        Ok(coordinator.record_completed_file(destination, tab.pdf_source_address.as_deref()))
    }

    /// Mirrors `PdfPrint_Click` (L5290-L5300).
    pub fn request_print(&self, tab: &BrowserTab) -> Result<StorageFileRef, &'static str> {
        tab.pdf_file
            .clone()
            .ok_or("No installed app can print this PDF.")
    }

    /// Shows the PDF toolbar and resets the auto-hide idle timer on pointer movement.
    pub fn on_pointer_activity(&mut self) {
        if self.surface_visible {
            self.toolbar.visible = true;
            self.toolbar.idle_ms = 0;
        }
    }

    /// Advances the toolbar auto-hide timer (matching `docs/screenshots/pdf-reader.png` overlay behavior).
    pub fn tick_toolbar_autohide(&mut self, elapsed_ms: u64) {
        if !self.surface_visible || !self.toolbar.auto_hide_enabled || self.toolbar.toc_open {
            return;
        }
        self.toolbar.idle_ms = self.toolbar.idle_ms.saturating_add(elapsed_ms);
        if self.toolbar.idle_ms >= self.toolbar.auto_hide_delay_ms {
            self.toolbar.visible = false;
        }
    }
}

// =============================================================================
// 8. F12 DevTools Integration Hooks (wired to `crate::devtools::EdgeDevTools`)
// =============================================================================

/// Wires browser UI actions (F12, Inspect Element, View Source, Network Capture, Console)
/// to `crate::devtools::EdgeDevTools`.
#[derive(Default)]
pub struct DevToolsIntegrationHooks {
    pub session: DevToolsSession,
    pub attached_tab_id: Option<Guid>,
}

impl DevToolsIntegrationHooks {
    pub fn new() -> Self {
        Self::default()
    }

    /// Toggles the F12 DevTools panel for `tab_id`.
    pub fn toggle_f12(&mut self, tab_id: Guid) -> bool {
        self.attached_tab_id = Some(tab_id);
        self.session.toggle_open()
    }

    /// Opens DevTools to the Elements panel and selects the matching DOM node (Inspect Element).
    pub fn inspect_element(&mut self, tab_id: Guid, selector: &str) -> Option<u64> {
        self.attached_tab_id = Some(tab_id);
        self.session.is_open = true;
        self.session.select_panel(DevToolsPanel::Elements);
        let node_id = self.session.elements.query_selector_all(selector).into_iter().next();
        self.session.elements.selected_node_id = node_id;
        node_id
    }

    /// Opens DevTools to the Sources panel and registers the page HTML/script source (View Source).
    pub fn view_source(&mut self, tab_id: Guid, url: impl Into<String>, source_text: impl Into<String>) -> String {
        self.attached_tab_id = Some(tab_id);
        self.session.is_open = true;
        self.session.select_panel(DevToolsPanel::Sources);
        let id = Guid::new_v4().to_hyphenated();
        self.session.scripts.push(ScriptSource {
            id: id.clone(),
            url: url.into(),
            source_text: source_text.into(),
            is_wasm: false,
        });
        id
    }

    /// Captures a Stomp-proxied or direct HTTP exchange into the DevTools Network waterfall.
    pub fn capture_stomp_exchange(
        &mut self,
        request: &StompRequest,
        response: &StompResponse,
        resource_type: impl Into<String>,
        timing: NetworkTiming,
        started_at_ms: i64,
    ) -> String {
        let id = Guid::new_v4().to_hyphenated();
        let record = NetworkRecord {
            id: id.clone(),
            method: request.method.clone(),
            url: response.final_url.clone(),
            resource_type: resource_type.into(),
            status: response.status,
            response_bytes: response.body.len() as u64,
            request_headers: request.headers.clone(),
            response_headers: response.headers.clone(),
            timing,
            started_at_ms,
            proxied_via_stomp: true,
        };
        self.session.record_network(record);
        id
    }

    /// Evaluates a Console expression through `runtime` and logs the result.
    pub fn eval_console(
        &mut self,
        runtime: &mut dyn JsRuntimeBridge,
        expression: &str,
        timestamp_ms: i64,
    ) -> JsEvalResult {
        self.session.is_open = true;
        self.session.select_panel(DevToolsPanel::Console);
        self.session.eval_console(runtime, expression, timestamp_ms)
    }

    /// Notifies DevTools that the attached tab started a new navigation.
    pub fn on_tab_navigated(&mut self, tab_id: Guid, url: &str, timestamp_ms: i64) {
        if self.attached_tab_id == Some(tab_id) {
            self.session.on_navigation_started();
            self.session.log_console(
                ConsoleLevel::Info,
                format!("Navigated to {url}"),
                "navigation",
                timestamp_ms,
            );
        }
    }
}

// =============================================================================
// Unit Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::devtools::BuiltinJsBridge;
    use crate::services::{
        BackgroundTransferStatus, InMemoryDownloadTransport, InMemoryFutureAccessRegistry,
        InMemoryStorageBackend,
    };
    use crate::util::FixedClock;

    fn make_store_and_coordinator(
        now_secs: i64,
    ) -> (
        Arc<BrowserDataStore>,
        Arc<InMemoryDownloadTransport>,
        Arc<InMemoryFutureAccessRegistry>,
        DownloadCoordinator,
    ) {
        let backend = Arc::new(InMemoryStorageBackend::new());
        let clock = Arc::new(FixedClock::new_seconds(now_secs));
        let store = Arc::new(BrowserDataStore::with_backend_and_clock(
            backend,
            clock.clone(),
        ));
        let transport = Arc::new(InMemoryDownloadTransport::new());
        let fal = Arc::new(InMemoryFutureAccessRegistry::new());
        let coordinator = DownloadCoordinator::new(
            store.clone(),
            transport.clone(),
            fal.clone(),
            clock,
        );
        coordinator.initialize();
        (store, transport, fal, coordinator)
    }

    #[test]
    fn omnibox_scoring_ranking_and_selection() {
        let (store, _, _, _) = make_store_and_coordinator(1_700_000_000);
        let mut tab1 = BrowserTab::new();
        tab1.title = "Rust Documentation".to_string();
        tab1.address = "https://doc.rust-lang.org/".to_string();
        let mut tab2 = BrowserTab::new();
        tab2.title = "Current".to_string();
        tab2.address = "https://example.com".to_string();

        let favorites = vec![BrowserItem::new("Rust Lang", "https://www.rust-lang.org")];
        let mut history = vec![BrowserItem::new(
            "Rust Playground",
            "https://play.rust-lang.org/",
        )];

        assert!(score_omnibox_match("rust", "Rust Lang", "https://www.rust-lang.org") > 0);
        assert_eq!(score_omnibox_match("python", "Rust Lang", "https://www.rust-lang.org"), -1);
        assert!(looks_like_direct_address_input("example.com"));
        assert!(looks_like_direct_address_input("localhost:8080"));
        assert!(!looks_like_direct_address_input("rust lang"));
        assert_eq!(display_omnibox_address("https://example.com/"), "example.com");

        let mut omnibox = OmniboxController::default();
        omnibox.refresh_suggestions(
            "rust",
            &[tab1.clone(), tab2.clone()],
            Some(tab2.id),
            false,
            &favorites,
            &history,
            &store,
        );
        assert!(omnibox.is_open);
        // Non-direct query places search suggestion first, then open tab, favorite, history.
        assert_eq!(omnibox.suggestions[0].kind, "search");
        assert_eq!(omnibox.suggestions[1].kind, "tab");
        assert_eq!(omnibox.suggestions[2].kind, "favorite");
        assert_eq!(omnibox.suggestions[3].kind, "history");

        let moved = omnibox.move_selection(1).unwrap().clone();
        assert_eq!(moved.kind, "tab");
        let activation = omnibox.activate_suggestion(&moved, false, &[tab1.clone(), tab2], false);
        assert_eq!(activation, OmniboxActivation::SwitchToTab(tab1.id));

        // Delete history suggestion
        let hist_sugg = OmniboxSuggestion {
            address: "https://play.rust-lang.org/".to_string(),
            can_delete: true,
            ..Default::default()
        };
        store.save_history(&history);
        let status = omnibox.delete_history_suggestion(&hist_sugg, &mut history, &store);
        assert_eq!(status, Some("Removed from history."));
        assert!(history.is_empty());
    }

    #[test]
    fn security_and_favorite_flyouts() {
        let (store, _, _, _) = make_store_and_coordinator(1_700_000_000);
        let mut tab = BrowserTab::new();
        tab.title = "Example Site".to_string();
        tab.address = "https://example.com/article".to_string();
        tab.last_navigation_succeeded = true;

        let sec = SecurityFlyoutState::populate_for_tab(Some(&tab));
        assert_eq!(sec.heading, "Connection is secure");
        assert_eq!(sec.icon_color, EDGE_SECURE_LOCK_GREEN);

        let mut fav_flyout = FavoriteFlyoutState::default();
        let mut favorites = Vec::new();
        let mut reading_list = Vec::new();
        assert!(fav_flyout.opening(Some(&tab), &mut favorites, &mut reading_list, &store));
        assert_eq!(fav_flyout.heading, "Save this page");
        assert_eq!(fav_flyout.primary_button_label, "Add");

        fav_flyout.location_folder = "FavoritesBar".to_string();
        assert_eq!(
            fav_flyout.save_favorite(Some(&tab), &mut favorites, &store),
            Some("Added to favorites.")
        );
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].folder, "FavoritesBar");

        assert_eq!(
            fav_flyout.toggle_reading_list(Some(&tab), &mut reading_list, &store),
            Some("Added to reading list.")
        );
        assert_eq!(reading_list.len(), 1);

        assert_eq!(
            fav_flyout.remove_favorite(Some(&tab), &mut favorites, &store),
            Some("Removed from favorites.")
        );
        assert!(favorites.is_empty());
    }

    #[test]
    fn hub_favorites_reading_history_downloads_and_pin() {
        let now = 1_700_000_000;
        let (store, transport, _, coordinator) = make_store_and_coordinator(now);
        let mut hub = HubController::default();

        // Favorites CRUD + folders + import/export
        hub.upsert_favorite("Rust", "https://rust-lang.org", "FavoritesBar", "", &store);
        hub.upsert_favorite("Docs", "https://docs.rs", "Dev", "", &store);
        assert_eq!(hub.favorites_bar_items().len(), 1);
        assert!(hub.favorite_folders().contains(&"Dev".to_string()));
        let exported_html = hub.export_favorites_html();
        assert!(exported_html.contains("https://rust-lang.org"));
        let exported_json = hub.export_favorites_json().unwrap();
        hub.delete_favorite("https://docs.rs", &store);
        assert_eq!(hub.favorites.len(), 1);
        assert_eq!(hub.import_favorites_json(&exported_json, &store).unwrap(), 2);
        assert_eq!(hub.favorites.len(), 2);

        // Reading list add/filter/remove
        hub.add_to_reading_list(
            BrowserItem::new("WASM Guide", "https://webassembly.org/guide"),
            &store,
        );
        assert_eq!(hub.filter_reading_list("wasm").len(), 1);
        assert_eq!(hub.filter_reading_list("nonexistent").len(), 0);
        hub.remove_from_reading_list("https://webassembly.org/guide", &store);
        assert!(hub.reading_list.is_empty());

        // History grouped by date + search + clear
        hub.history = vec![
            BrowserItem {
                title: "Today News".to_string(),
                url: "https://news.example/today".to_string(),
                added: now - 60,
                ..Default::default()
            },
            BrowserItem {
                title: "Yesterday Post".to_string(),
                url: "https://blog.example/yesterday".to_string(),
                added: now - 86_400,
                ..Default::default()
            },
            BrowserItem {
                title: "Archive Page".to_string(),
                url: "https://archive.example/old".to_string(),
                added: now - 86_400 * 30,
                ..Default::default()
            },
        ];
        store.save_history(&hub.history);
        let groups = hub.history_grouped_by_date(now, "");
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0].label, "Today");
        assert_eq!(groups[1].label, "Yesterday");
        assert_eq!(groups[2].label, "Older");
        assert_eq!(hub.history_grouped_by_date(now, "yesterday").len(), 1);

        // Downloads wired to DownloadCoordinator
        let dest = coordinator.create_default_destination("vibeos.iso");
        let item = coordinator
            .enqueue("https://cdn.example/vibeos.iso", dest)
            .unwrap();
        let op_guid = Guid::try_parse(&item.operation_id).unwrap();
        transport.set_progress(
            op_guid,
            512,
            1024,
            BackgroundTransferStatus::Running,
            None,
        );
        coordinator.refresh();
        hub.open_hub(HubSection::Downloads, &store, 1280.0, 800.0);
        hub.sync_downloads_from_coordinator(&coordinator, true);
        assert_eq!(hub.active_downloads.len(), 1);
        assert!(hub.download_shelf.visible);
        assert!(hub.download_shelf.progress_visible);

        // Pin / unpin Hub
        assert!(hub.toggle_pin(1280.0).is_none());
        assert!(hub.pinned);
        assert!(!hub.light_dismiss_enabled);
        assert!(hub.side_pane.docked_width >= 480.0);
        // Narrow window auto-unpins on reposition
        hub.position_side_pane(640.0, 800.0);
        assert!(!hub.pinned);
    }

    #[test]
    fn reading_view_themes_and_read_aloud() {
        let html = "<html><head><title>Ignored</title></head><body>\
            <nav>Menu link</nav>\
            <article><h1>Understanding Legacy Edge</h1>\
            <p>Microsoft EdgeHTML introduced a distraction-free Reading View with customizable themes and typography for long-form articles.</p>\
            <blockquote>Clean typography makes reading on desktop and tablet screens comfortable.</blockquote>\
            </article><footer>Copyright</footer></body></html>";

        let content = extract_reading_content_from_html(html, "Fallback").unwrap();
        assert_eq!(content.title, "Understanding Legacy Edge");
        assert!(content.blocks.len() >= 2);

        let mut tab = BrowserTab::new();
        tab.address = "https://example.com/edge-reading".to_string();
        assert!(is_reading_view_eligible(&tab, Some(&content)));

        let mut rv = ReadingViewController::default();
        rv.set_theme(ReadingTheme::Dark);
        rv.set_font_size(ReadingFontSize::Large);
        rv.set_font_style(ReadingFontStyle::SansSerif);

        let mut read_aloud = ReadAloudController::default();
        let entered = rv.toggle_reading_view(&mut tab, Some(&content), &mut read_aloud);
        match entered {
            ReadingViewAction::EnterWithHtml { title, html } => {
                assert_eq!(title, "Understanding Legacy Edge");
                assert!(html.contains("#1e1e1e"));
                assert!(html.contains("24px"));
                assert!(html.contains("'Segoe UI'"));
            }
            other => panic!("expected EnterWithHtml, got {other:?}"),
        }
        assert!(tab.is_reading_view);

        // Read Aloud playback & segmentation
        let script = read_aloud.start(&tab, None, Some(&content)).unwrap();
        assert!(script.contains("legacy-edge-speaking"));
        assert!(read_aloud.visible);
        assert!(read_aloud.is_playing);
        assert_eq!(read_aloud.play_pause_glyph, "\u{E769}");
        read_aloud.play_pause();
        assert!(!read_aloud.is_playing);
        read_aloud.set_rate(1.5);
        assert_eq!(read_aloud.rate_label, "1.5\u{00D7}");

        // Exit Reading View restores original URL
        let exited = rv.toggle_reading_view(&mut tab, Some(&content), &mut read_aloud);
        assert_eq!(
            exited,
            ReadingViewAction::ExitToOriginal("https://example.com/edge-reading".to_string())
        );
        assert!(!tab.is_reading_view);
    }

    #[test]
    fn find_on_page_and_zoom_controls() {
        let mut tab = BrowserTab::new();
        tab.address = "https://docs.example.com/page".to_string();

        let mut find = FindOnPageController::default();
        assert!(find.open(Some(&tab)).is_ok());
        let doc = "Edge browser and edgeHTML render EDGE pages.";
        let res = find.search_text("edge", Some(tab.id), doc);
        assert_eq!(res.count, 3);
        assert_eq!(res.index, 1);
        assert_eq!(find.status_text, "1 of 3");

        let next = find.step(false);
        assert_eq!(next.index, 2);
        let prev = find.step(true);
        assert_eq!(prev.index, 1);

        find.set_case_sensitive(true, Some(tab.id), Some(doc));
        assert_eq!(find.match_count, 1);
        assert_eq!(find.status_text, "1 of 1");

        assert_eq!(
            try_parse_find_result("2000|3|1"),
            Some(FindMatchResult {
                count: 2000,
                index: 3,
                truncated: true
            })
        );
        assert!(build_find_initialization_script("edge", true).contains(",true)"));
        assert!(build_find_navigation_script(true).ends_with("(-1)"));

        // Zoom + per-host zoom
        let mut zoom = ZoomController::default();
        assert_eq!(zoom.zoom_in(&mut tab), 110.0);
        assert_eq!(zoom.effective_zoom_for_url("https://docs.example.com/other"), 110.0);
        assert_eq!(zoom.step_preset_up(&mut tab), 125.0);
        assert_eq!(zoom.step_preset_down(&mut tab), 110.0);
        assert_eq!(zoom.reset_zoom(&mut tab), 100.0);
        assert_eq!(zoom.effective_zoom_for_url("https://docs.example.com/other"), 100.0);
        assert_eq!(
            ZoomController::build_apply_zoom_script(125.0),
            "document.documentElement.style.zoom='125%'; 'ok'"
        );
    }

    #[test]
    fn pdf_reader_navigation_zoom_rotation_spread_toc_search_and_autohide() {
        let (store, _, _, coordinator) = make_store_and_coordinator(1_700_000_000);
        let mut tab = BrowserTab::new();
        let file = StorageFileRef {
            name: "spec.pdf".to_string(),
            path: "C:/Docs/spec.pdf".to_string(),
            content_type: "application/pdf".to_string(),
        };
        let doc = PdfDocumentMeta {
            page_count: 10,
            is_password_protected: false,
        };
        let dims = vec![PdfPageDimensions::default(); 10];

        assert!(looks_like_pdf(Some("https://example.com/spec.pdf?dl=1"), None));
        assert!(looks_like_pdf(None, Some("application/pdf")));

        let mut pdf = PdfViewerController::default();
        pdf.open_local_pdf(&mut tab, file, doc, dims, 1000.0, 1.0);
        assert!(tab.is_pdf_view);
        assert!(pdf.surface_visible);
        assert_eq!(pdf.toolbar.toolbar_bg, EDGE_PDF_TOOLBAR_BG);
        assert_eq!(pdf.toolbar.canvas_bg, EDGE_PDF_CANVAS_BG);
        assert_eq!(pdf.toolbar.page_count_text, "/ 10");

        // Navigation & page box
        pdf.next_page(&mut tab);
        assert_eq!(tab.pdf_current_page, 2);
        pdf.submit_page_box(&mut tab, "5");
        assert_eq!(tab.pdf_current_page, 5);
        pdf.previous_page(&mut tab);
        assert_eq!(tab.pdf_current_page, 4);

        // Zoom, fit-page, rotation, two-page spread
        pdf.zoom_in(&mut tab, 1.0);
        assert!(!tab.pdf_fit_width);
        pdf.actual_size(&mut tab, 1.0);
        assert_eq!(pdf.toolbar.zoom_text, "100%");
        pdf.fit_page(&mut tab, 1000.0, 800.0, 1.0);
        assert_eq!(pdf.zoom_mode, PdfZoomMode::FitPage);
        pdf.rotate(&mut tab, 90, 1000.0, 1.0);
        assert_eq!(tab.pdf_rotation, 90);
        pdf.toggle_two_page_spread(&mut tab, 1000.0, 1.0);
        assert_eq!(pdf.layout_mode, PdfLayoutMode::TwoPageSpread);

        // TOC & Search in PDF
        pdf.set_toc(vec![PdfTocEntry {
            title: "Chapter 3".to_string(),
            page_number: 7,
            depth: 0,
        }]);
        assert!(pdf.jump_to_toc_entry(&mut tab, 0));
        assert_eq!(tab.pdf_current_page, 7);

        pdf.page_texts
            .insert(3, "Introduction to EdgeHTML PDF rendering".to_string());
        pdf.page_texts
            .insert(8, "Appendix: PDF toolbar colors".to_string());
        assert_eq!(pdf.search_in_pdf(&mut tab, "pdf"), 2);
        assert_eq!(tab.pdf_current_page, 3);
        let second = pdf.step_pdf_search(&mut tab, false).unwrap();
        assert_eq!(second.page_number, 8);

        // Save As & Print
        let saved = pdf
            .save_pdf_as(
                &tab,
                StorageFileRef {
                    name: "spec-copy.pdf".to_string(),
                    path: "Downloads/spec-copy.pdf".to_string(),
                    content_type: "application/pdf".to_string(),
                },
                &coordinator,
            )
            .unwrap();
        assert_eq!(saved.state, LegacyDownloadState::Completed);
        assert!(pdf.request_print(&tab).is_ok());

        // Toolbar auto-hide
        pdf.on_pointer_activity();
        assert!(pdf.toolbar.visible);
        pdf.tick_toolbar_autohide(3000);
        assert!(!pdf.toolbar.visible);
        pdf.on_pointer_activity();
        assert!(pdf.toolbar.visible);

        // Page cache trimming to <= 6 across scrolled pages
        for page in [1u32, 3, 5, 7, 9, 10] {
            pdf.go_to_page(&mut tab, page);
            pdf.render_visible_pages(&mut tab, 800.0, 1.0);
        }
        assert!(tab.pdf_page_images.len() <= PdfViewerController::CACHE_LIMIT);
        let _ = store;
    }

    #[test]
    fn devtools_hooks_f12_inspect_source_network_and_console() {
        let tab = BrowserTab::new();
        let mut hooks = DevToolsIntegrationHooks::new();

        assert!(hooks.toggle_f12(tab.id));
        assert!(hooks.session.is_open);

        let root = hooks.session.elements.add_node(None, "html", None);
        let btn = hooks
            .session
            .elements
            .add_node(Some(root), "button", Some("Go".to_string()));
        hooks.session.elements.set_attribute(btn, "id", "go-btn");

        let inspected = hooks.inspect_element(tab.id, "#go-btn");
        assert_eq!(inspected, Some(btn));
        assert_eq!(hooks.session.active_panel, DevToolsPanel::Elements);

        let src_id = hooks.view_source(tab.id, "https://example.com", "<html><body>Hi</body></html>");
        assert!(!src_id.is_empty());
        assert_eq!(hooks.session.active_panel, DevToolsPanel::Sources);
        assert_eq!(hooks.session.scripts.len(), 1);

        let req = StompRequest::get("https://example.com/api/data");
        let resp = StompResponse {
            status: 200,
            headers: BTreeMap::new(),
            body: b"{\"ok\":true}".to_vec(),
            final_url: "https://example.com/api/data".to_string(),
            set_cookies: Vec::new(),
            redirect_chain: Vec::new(),
        };
        hooks.capture_stomp_exchange(&req, &resp, "fetch", NetworkTiming::default(), 100);
        assert_eq!(hooks.session.network_records.len(), 1);
        assert!(hooks.session.network_records[0].proxied_via_stomp);

        let mut js = BuiltinJsBridge::default();
        let eval = hooks.eval_console(&mut js, "20 + 22", 200);
        assert!(eval.ok);
        assert_eq!(eval.value_json, "42");
    }
}
