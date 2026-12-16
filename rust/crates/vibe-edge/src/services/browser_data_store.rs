//! Faithful 1:1 port of `LegacyEdge/Services/BrowserDataStore.cs` (lines 1-546).

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::models::{BrowserItem, DownloadItem, LegacyDownloadState};
use crate::util::{Clock, Guid, SystemClock};

/// Typed setting value mirroring UWP `ApplicationData.Current.LocalSettings.Values`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SettingValue {
    String(String),
    Bool(bool),
}

/// Abstract persistence backend for `BrowserDataStore`, mirroring UWP
/// `LocalSettings` + `LocalFolder` (`.json`, `.tmp`, `.bak`, `< 6000`-byte fallback).
///
/// Works identically on native `x86_64` and `wasm32-unknown-unknown`.
pub trait StorageBackend: Send + Sync {
    fn get_setting(&self, key: &str) -> Option<SettingValue>;
    fn set_setting(&self, key: &str, value: SettingValue);
    fn remove_setting(&self, key: &str);

    fn read_json_file(&self, key: &str) -> Option<String>;
    fn write_json_file(&self, key: &str, json: &str) -> Result<(), String>;
    fn remove_json_file(&self, key: &str);
}

/// Thread-safe in-memory storage backend (default for tests, WASM, and ephemeral sessions).
#[derive(Debug, Default)]
pub struct InMemoryStorageBackend {
    inner: Mutex<InMemoryStorageState>,
}

#[derive(Debug, Default)]
struct InMemoryStorageState {
    settings: BTreeMap<String, SettingValue>,
    files: BTreeMap<String, String>,
    fail_file_writes: bool,
}

impl InMemoryStorageBackend {
    pub fn new() -> Self {
        Self::default()
    }

    /// Simulates a `LocalFolder` write failure so tests can exercise the
    /// `< 6000`-byte `LocalSettings` fallback (L486-L495).
    pub fn set_fail_file_writes(&self, fail: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.fail_file_writes = fail;
        }
    }

    /// Directly injects a raw JSON string for testing legacy migration or recovery.
    pub fn insert_raw_json(&self, key: &str, json: impl Into<String>) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.files.insert(key.to_string(), json.into());
        }
    }
}

impl StorageBackend for InMemoryStorageBackend {
    fn get_setting(&self, key: &str) -> Option<SettingValue> {
        self.inner.lock().ok()?.settings.get(key).cloned()
    }

    fn set_setting(&self, key: &str, value: SettingValue) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.settings.insert(key.to_string(), value);
        }
    }

    fn remove_setting(&self, key: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.settings.remove(key);
        }
    }

    fn read_json_file(&self, key: &str) -> Option<String> {
        self.inner.lock().ok()?.files.get(key).cloned()
    }

    fn write_json_file(&self, key: &str, json: &str) -> Result<(), String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "storage lock poisoned".to_string())?;
        if guard.fail_file_writes {
            return Err("simulated file write failure".to_string());
        }
        guard.files.insert(key.to_string(), json.to_string());
        Ok(())
    }

    fn remove_json_file(&self, key: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.files.remove(key);
        }
    }
}

/// Native filesystem-backed storage mirroring `WriteJsonCore` / `ReadJson` `.tmp` + `.bak`
/// atomic replacement and recovery (L446-L541).
#[cfg(not(target_arch = "wasm32"))]
#[derive(Debug)]
pub struct LocalFolderStorageBackend {
    root: std::path::PathBuf,
    settings: Mutex<BTreeMap<String, SettingValue>>,
}

#[cfg(not(target_arch = "wasm32"))]
impl LocalFolderStorageBackend {
    pub fn new(root: impl Into<std::path::PathBuf>) -> Self {
        let root = root.into();
        let _ = std::fs::create_dir_all(&root);
        Self {
            root,
            settings: Mutex::new(BTreeMap::new()),
        }
    }

    fn json_path(&self, key: &str) -> std::path::PathBuf {
        self.root.join(format!("{key}.json"))
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl StorageBackend for LocalFolderStorageBackend {
    fn get_setting(&self, key: &str) -> Option<SettingValue> {
        self.settings.lock().ok()?.get(key).cloned()
    }

    fn set_setting(&self, key: &str, value: SettingValue) {
        if let Ok(mut guard) = self.settings.lock() {
            guard.insert(key.to_string(), value);
        }
    }

    fn remove_setting(&self, key: &str) {
        if let Ok(mut guard) = self.settings.lock() {
            guard.remove(key);
        }
    }

    fn read_json_file(&self, key: &str) -> Option<String> {
        let path = self.json_path(key);
        if path.exists() {
            return std::fs::read_to_string(&path).ok();
        }
        for suffix in [".bak", ".tmp"] {
            let recovery = self.root.join(format!("{key}.json{suffix}"));
            if recovery.exists()
                && let Ok(recovered) = std::fs::read_to_string(&recovery)
            {
                let _ = std::fs::copy(&recovery, &path);
                return Some(recovered);
            }
        }
        None
    }

    fn write_json_file(&self, key: &str, json: &str) -> Result<(), String> {
        let path = self.json_path(key);
        let temp_path = self.root.join(format!("{key}.json.tmp"));
        let backup_path = self.root.join(format!("{key}.json.bak"));
        std::fs::write(&temp_path, json).map_err(|e| e.to_string())?;
        if path.exists() {
            let _ = std::fs::copy(&path, &backup_path);
            std::fs::rename(&temp_path, &path).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&backup_path);
        } else {
            std::fs::rename(&temp_path, &path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn remove_json_file(&self, key: &str) {
        let _ = std::fs::remove_file(self.json_path(key));
        let _ = std::fs::remove_file(self.root.join(format!("{key}.json.tmp")));
        let _ = std::fs::remove_file(self.root.join(format!("{key}.json.bak")));
    }
}

/// Complete 1:1 port of `LegacyEdge.Services.BrowserDataStore` (L12-L545).
pub struct BrowserDataStore {
    backend: Arc<dyn StorageBackend>,
    clock: Arc<dyn Clock>,
    storage_sync: Mutex<()>,
}

impl Default for BrowserDataStore {
    fn default() -> Self {
        Self::new_in_memory()
    }
}

impl BrowserDataStore {
    pub const DEFAULT_HOME_PAGE: &'static str = "https://en.wikipedia.org/wiki/Main_Page";
    pub const DEFAULT_SEARCH_TEMPLATE: &'static str = "https://www.bing.com/search?q={0}";
    pub const DEFAULT_NEW_TAB_MODE: &'static str = "TopSitesAndSuggestedContent";
    pub const DEFAULT_APP_THEME: &'static str = "Light";
    pub const CHROME_HOME_RECOVERY_KEY: &'static str = "ChromeStabilityHomeRecoveryV1";
    pub const HISTORY_LIMIT: usize = 250;
    pub const DOWNLOADS_LIMIT: usize = 100;
    pub const SET_ASIDE_LIMIT: usize = 100;
    pub const SESSION_LIMIT: usize = 20;
    pub const HISTORY_DEDUP_WINDOW_SECONDS: i64 = 120;
    pub const SETTINGS_FALLBACK_MAX_BYTES: usize = 6000;

    /// Creates a store backed by an in-memory backend and system clock.
    pub fn new_in_memory() -> Self {
        Self::with_backend_and_clock(
            Arc::new(InMemoryStorageBackend::new()),
            Arc::new(SystemClock),
        )
    }

    /// Creates a store with an explicit backend and clock (for native disk persistence or deterministic tests).
    pub fn with_backend_and_clock(
        backend: Arc<dyn StorageBackend>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            backend,
            clock,
            storage_sync: Mutex::new(()),
        }
    }

    /// Returns a reference to the backing storage.
    pub fn backend(&self) -> &Arc<dyn StorageBackend> {
        &self.backend
    }

    // -------------------------------------------------------------------------
    // Settings properties (L17-L105)
    // -------------------------------------------------------------------------

    pub fn home_page(&self) -> String {
        self.read_string("HomePage", Self::DEFAULT_HOME_PAGE)
    }

    pub fn set_home_page(&self, value: impl Into<String>) {
        self.backend
            .set_setting("HomePage", SettingValue::String(value.into()));
    }

    pub fn startup_page(&self) -> String {
        let fallback = self.home_page();
        self.read_string("StartupPage", &fallback)
    }

    pub fn set_startup_page(&self, value: impl Into<String>) {
        self.backend
            .set_setting("StartupPage", SettingValue::String(value.into()));
    }

    pub fn startup_mode(&self) -> String {
        let fallback = if self.restore_previous_session() {
            "PreviousPages"
        } else {
            "SpecificPage"
        };
        self.read_string("StartupMode", fallback)
    }

    pub fn set_startup_mode(&self, value: impl Into<String>) {
        self.backend
            .set_setting("StartupMode", SettingValue::String(value.into()));
    }

    pub fn search_template(&self) -> String {
        self.read_string("SearchTemplate", Self::DEFAULT_SEARCH_TEMPLATE)
    }

    pub fn set_search_template(&self, value: impl Into<String>) {
        self.backend
            .set_setting("SearchTemplate", SettingValue::String(value.into()));
    }

    pub fn new_tab_mode(&self) -> String {
        self.read_string("NewTabMode", Self::DEFAULT_NEW_TAB_MODE)
    }

    pub fn set_new_tab_mode(&self, value: impl Into<String>) {
        self.backend
            .set_setting("NewTabMode", SettingValue::String(value.into()));
    }

    pub fn app_theme(&self) -> String {
        self.read_string("AppTheme", Self::DEFAULT_APP_THEME)
    }

    pub fn set_app_theme(&self, value: &str) {
        let normalized = if value == "Dark" { "Dark" } else { "Light" };
        self.backend
            .set_setting("AppTheme", SettingValue::String(normalized.to_string()));
    }

    pub fn show_favorites_bar(&self) -> bool {
        self.read_bool("ShowFavoritesBar", false)
    }

    pub fn set_show_favorites_bar(&self, value: bool) {
        self.backend
            .set_setting("ShowFavoritesBar", SettingValue::Bool(value));
    }

    pub fn show_home_button(&self) -> bool {
        self.read_bool("ShowHomeButton", true)
    }

    pub fn set_show_home_button(&self, value: bool) {
        self.backend
            .set_setting("ShowHomeButton", SettingValue::Bool(value));
    }

    /// Mirrors `RecoverHomeButtonAfterChromeFix()` (L65-L75).
    pub fn recover_home_button_after_chrome_fix(&self) {
        if self.read_bool(Self::CHROME_HOME_RECOVERY_KEY, false) {
            return;
        }
        self.backend
            .set_setting("ShowHomeButton", SettingValue::Bool(true));
        self.backend
            .set_setting(Self::CHROME_HOME_RECOVERY_KEY, SettingValue::Bool(true));
    }

    pub fn restore_previous_session(&self) -> bool {
        self.read_bool("RestorePreviousSession", true)
    }

    pub fn set_restore_previous_session(&self, value: bool) {
        self.backend
            .set_setting("RestorePreviousSession", SettingValue::Bool(value));
    }

    pub fn show_legacy_support_notice(&self) -> bool {
        self.read_bool("ShowLegacySupportNotice", true)
    }

    pub fn set_show_legacy_support_notice(&self, value: bool) {
        self.backend
            .set_setting("ShowLegacySupportNotice", SettingValue::Bool(value));
    }

    pub fn show_search_suggestions(&self) -> bool {
        self.read_bool("ShowSearchSuggestions", true)
    }

    pub fn set_show_search_suggestions(&self, value: bool) {
        self.backend
            .set_setting("ShowSearchSuggestions", SettingValue::Bool(value));
    }

    pub fn ask_what_to_do_with_each_download(&self) -> bool {
        self.read_bool("AskWhatToDoWithEachDownload", true)
    }

    pub fn set_ask_what_to_do_with_each_download(&self, value: bool) {
        self.backend
            .set_setting("AskWhatToDoWithEachDownload", SettingValue::Bool(value));
    }

    fn download_records_migrated(&self) -> bool {
        self.read_bool("DownloadRecordsMigrated", false)
    }

    fn set_download_records_migrated(&self, value: bool) {
        self.backend
            .set_setting("DownloadRecordsMigrated", SettingValue::Bool(value));
    }

    // -------------------------------------------------------------------------
    // Collection load/save wrappers (L107-L117)
    // -------------------------------------------------------------------------

    pub fn load_favorites(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        self.load_items_locked("Favorites")
    }

    pub fn save_favorites(&self, items: &[BrowserItem]) {
        let _guard = self.storage_sync.lock().ok();
        self.save_items_locked("Favorites", items);
    }

    pub fn load_reading_list(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        self.load_items_locked("ReadingList")
    }

    pub fn save_reading_list(&self, items: &[BrowserItem]) {
        let _guard = self.storage_sync.lock().ok();
        self.save_items_locked("ReadingList", items);
    }

    pub fn load_history(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        self.load_items_locked("History")
    }

    pub fn save_history(&self, items: &[BrowserItem]) {
        let _guard = self.storage_sync.lock().ok();
        let slice = &items[..items.len().min(Self::HISTORY_LIMIT)];
        self.save_items_locked("History", slice);
    }

    pub fn load_downloads(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        if self.download_records_migrated() {
            Vec::new()
        } else {
            self.load_items_locked("Downloads")
        }
    }

    pub fn save_legacy_downloads(&self, items: &[BrowserItem]) {
        let _guard = self.storage_sync.lock().ok();
        let slice = &items[..items.len().min(Self::DOWNLOADS_LIMIT)];
        self.save_items_locked("Downloads", slice);
    }

    pub fn save_downloads(&self, items: &[DownloadItem]) {
        self.save_download_records(items);
    }

    pub fn load_set_aside_tabs(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        self.load_items_locked("SetAsideTabs")
    }

    pub fn save_set_aside_tabs(&self, items: &[BrowserItem]) {
        let _guard = self.storage_sync.lock().ok();
        let slice = &items[..items.len().min(Self::SET_ASIDE_LIMIT)];
        self.save_items_locked("SetAsideTabs", slice);
    }

    // -------------------------------------------------------------------------
    // Favorites, Reading List, History, Set-Aside mutations (L119-L237)
    // -------------------------------------------------------------------------

    /// Mirrors `UpsertFavorite(BrowserItem value)` (L119-L135).
    pub fn upsert_favorite(&self, value: BrowserItem) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_items_locked("Favorites");
        if let Some(existing) = items
            .iter_mut()
            .find(|item| item.url.eq_ignore_ascii_case(&value.url))
        {
            existing.title = value.title;
            existing.icon_url = value.icon_url;
            existing.folder = value.folder;
        } else {
            items.insert(0, value);
        }
        self.save_items_locked("Favorites", &items);
        items
    }

    /// Mirrors `RemoveFavorite(string url)` (L137-L146).
    pub fn remove_favorite(&self, url: &str) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_items_locked("Favorites");
        items.retain(|item| !item.url.eq_ignore_ascii_case(url));
        self.save_items_locked("Favorites", &items);
        items
    }

    /// Mirrors `SetReadingListItem(BrowserItem value, bool present)` (L148-L158).
    pub fn set_reading_list_item(&self, value: BrowserItem, present: bool) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_items_locked("ReadingList");
        items.retain(|item| !item.url.eq_ignore_ascii_case(&value.url));
        if present {
            items.insert(0, value);
        }
        self.save_items_locked("ReadingList", &items);
        items
    }

    /// Mirrors `RecordHistory(string title, string url, string iconUrl)` (L160-L179).
    pub fn record_history(&self, title: &str, url: &str, icon_url: &str) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_items_locked("History");
        let now = self.clock.now_unix_seconds();
        let dedup = items.first().is_some_and(|head| {
            head.url.eq_ignore_ascii_case(url)
                && (now - head.added) < Self::HISTORY_DEDUP_WINDOW_SECONDS
        });
        if dedup {
            if let Some(head) = items.first_mut() {
                head.title = title.to_string();
                head.icon_url = icon_url.to_string();
            }
        } else {
            items.insert(
                0,
                BrowserItem {
                    title: title.to_string(),
                    url: url.to_string(),
                    icon_url: icon_url.to_string(),
                    token: String::new(),
                    folder: String::new(),
                    added: now,
                },
            );
        }
        if items.len() > Self::HISTORY_LIMIT {
            items.truncate(Self::HISTORY_LIMIT);
        }
        self.save_items_locked("History", &items);
        items
    }

    /// Mirrors `RemoveHistoryUrls(IEnumerable<string> urls)` (L181-L191).
    pub fn remove_history_urls(&self, urls: &[String]) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let keys: HashSet<String> = urls.iter().map(|u| u.to_ascii_lowercase()).collect();
        let mut items = self.load_items_locked("History");
        items.retain(|item| !keys.contains(&item.url.to_ascii_lowercase()));
        self.save_items_locked("History", &items);
        items
    }

    /// Mirrors `ClearHistory()` (L193-L201).
    pub fn clear_history(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let items = Vec::new();
        self.save_items_locked("History", &items);
        items
    }

    /// Mirrors `AddSetAsideTabs(IEnumerable<BrowserItem> values)` (L203-L213).
    pub fn add_set_aside_tabs(&self, values: Vec<BrowserItem>) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_items_locked("SetAsideTabs");
        let mut combined = values;
        combined.append(&mut items);
        if combined.len() > Self::SET_ASIDE_LIMIT {
            combined.truncate(Self::SET_ASIDE_LIMIT);
        }
        self.save_items_locked("SetAsideTabs", &combined);
        combined
    }

    /// Mirrors `RemoveSetAsideTab(BrowserItem value)` (L215-L227).
    pub fn remove_set_aside_tab(&self, value: &BrowserItem) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_items_locked("SetAsideTabs");
        if let Some(pos) = items.iter().position(|item| {
            item.url.eq_ignore_ascii_case(&value.url)
                && item.title == value.title
                && item.added == value.added
        }) {
            items.remove(pos);
        }
        self.save_items_locked("SetAsideTabs", &items);
        items
    }

    /// Mirrors `ClearSetAsideTabs()` (L229-L237).
    pub fn clear_set_aside_tabs(&self) -> Vec<BrowserItem> {
        let _guard = self.storage_sync.lock().ok();
        let items = Vec::new();
        self.save_items_locked("SetAsideTabs", &items);
        items
    }

    /// Returns top sites ranked by visit frequency in history (most visited first, then newest).
    pub fn top_sites(&self, max_count: usize) -> Vec<BrowserItem> {
        let history = self.load_history();
        let mut counts: BTreeMap<String, (usize, BrowserItem)> = BTreeMap::new();
        for item in history {
            if item.url.trim().is_empty() {
                continue;
            }
            let key = item.url.to_ascii_lowercase();
            counts
                .entry(key)
                .and_modify(|(c, latest)| {
                    *c += 1;
                    if item.added > latest.added {
                        *latest = item.clone();
                    }
                })
                .or_insert((1, item));
        }
        let mut ranked: Vec<(usize, BrowserItem)> = counts.into_values().collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.added.cmp(&a.1.added)));
        ranked.into_iter().take(max_count).map(|(_, i)| i).collect()
    }

    // -------------------------------------------------------------------------
    // Download records + one-time legacy migration (L239-L379)
    // -------------------------------------------------------------------------

    /// Mirrors `LoadDownloadRecords()` (L239-L275).
    pub fn load_download_records(&self) -> Vec<DownloadItem> {
        let _guard = self.storage_sync.lock().ok();
        self.load_download_records_locked()
    }

    fn load_download_records_locked(&self) -> Vec<DownloadItem> {
        let mut result = self.parse_download_records(&self.read_json_locked("DownloadRecords"));

        if !self.download_records_migrated() {
            if result.is_empty() {
                for legacy in self.load_items_locked("Downloads") {
                    result.push(DownloadItem {
                        id: Guid::new_v4().to_hyphenated(),
                        title: legacy.title,
                        source_url: legacy.url,
                        file_token: legacy.token,
                        file_path: String::new(),
                        operation_id: String::new(),
                        added: legacy.added,
                        completed_at: Some(legacy.added),
                        state: LegacyDownloadState::Completed,
                        bytes_received: 0,
                        total_bytes: 0,
                        error_message: None,
                    });
                }
            }
            self.save_download_records_locked(&result);
            self.remove_json_locked("Downloads");
        }

        Self::normalize_download_records(&result)
    }

    /// Mirrors `SaveDownloadRecords(IEnumerable<DownloadItem> items)` (L277-L300).
    pub fn save_download_records(&self, items: &[DownloadItem]) {
        let _guard = self.storage_sync.lock().ok();
        self.save_download_records_locked(items);
    }

    fn save_download_records_locked(&self, items: &[DownloadItem]) {
        let mut arr = Vec::new();
        for item in Self::normalize_download_records(items) {
            let mut obj = Map::new();
            let id = if item.id.is_empty() {
                Guid::new_v4().to_hyphenated()
            } else {
                item.id.clone()
            };
            let title = if item.title.is_empty() {
                "download".to_string()
            } else {
                item.title.clone()
            };
            obj.insert("id".to_string(), Value::String(id));
            obj.insert("title".to_string(), Value::String(title));
            obj.insert("url".to_string(), Value::String(item.source_url));
            obj.insert("token".to_string(), Value::String(item.file_token));
            obj.insert("path".to_string(), Value::String(item.file_path));
            obj.insert("operation".to_string(), Value::String(item.operation_id));
            obj.insert(
                "state".to_string(),
                Value::String(item.state.as_str().to_string()),
            );
            obj.insert("received".to_string(), Value::from(item.bytes_received));
            obj.insert("total".to_string(), Value::from(item.total_bytes));
            obj.insert(
                "error".to_string(),
                Value::String(item.error_message.unwrap_or_default()),
            );
            obj.insert("added".to_string(), Value::from(item.added));
            obj.insert(
                "completed".to_string(),
                Value::from(item.completed_at.unwrap_or(0)),
            );
            arr.push(Value::Object(obj));
        }
        let json = serde_json::to_string(&Value::Array(arr)).unwrap_or_else(|_| "[]".to_string());
        self.write_json_locked("DownloadRecords", &json);
        self.set_download_records_migrated(true);
    }

    /// Mirrors `UpsertDownloadRecord(DownloadItem record)` (L302-L313).
    pub fn upsert_download_record(&self, record: DownloadItem) {
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_download_records_locked();
        items.retain(|item| item.id != record.id);
        items.insert(0, record);
        self.save_download_records_locked(&items);
    }

    /// Mirrors `RemoveDownloadRecord(string id)` (L315-L324).
    pub fn remove_download_record(&self, id: &str) {
        if id.trim().is_empty() {
            return;
        }
        let _guard = self.storage_sync.lock().ok();
        let mut items = self.load_download_records_locked();
        items.retain(|item| item.id != id);
        self.save_download_records_locked(&items);
    }

    /// Mirrors `ReplaceDownloadRecords(IEnumerable<DownloadItem> items)` (L326-L327).
    pub fn replace_download_records(&self, items: &[DownloadItem]) {
        self.save_download_records(items);
    }

    /// Mirrors `ParseDownloadRecords(string json)` (L329-L362).
    pub fn parse_download_records(&self, json: &str) -> Vec<DownloadItem> {
        let mut result = Vec::new();
        let Ok(Value::Array(array)) = serde_json::from_str::<Value>(json) else {
            return result;
        };
        for value in array {
            let Some(obj) = value.as_object() else {
                continue;
            };
            let state_name = json_str(obj, "state", LegacyDownloadState::Completed.as_str());
            let state = state_name
                .parse::<LegacyDownloadState>()
                .unwrap_or(LegacyDownloadState::Failed);
            let added_seconds = json_i64(obj, "added", 0);
            let completed_seconds = json_i64(obj, "completed", 0);
            let err_str = json_str(obj, "error", "");
            result.push(DownloadItem {
                id: json_str(obj, "id", &Guid::new_v4().to_hyphenated()),
                title: json_str(obj, "title", "download"),
                source_url: json_str(obj, "url", ""),
                file_token: json_str(obj, "token", ""),
                file_path: json_str(obj, "path", ""),
                operation_id: json_str(obj, "operation", ""),
                state,
                bytes_received: json_u64(obj, "received", 0),
                total_bytes: json_u64(obj, "total", 0),
                error_message: if err_str.is_empty() {
                    None
                } else {
                    Some(err_str)
                },
                added: if added_seconds > 0 {
                    added_seconds
                } else {
                    self.clock.now_unix_seconds()
                },
                completed_at: if completed_seconds > 0 {
                    Some(completed_seconds)
                } else {
                    None
                },
            });
        }
        result
    }

    /// Mirrors `NormalizeDownloadRecords(IEnumerable<DownloadItem> items)` (L364-L379).
    pub fn normalize_download_records(items: &[DownloadItem]) -> Vec<DownloadItem> {
        let mut by_id: BTreeMap<String, DownloadItem> = BTreeMap::new();
        for item in items {
            by_id
                .entry(item.id.clone())
                .and_modify(|existing| {
                    if item.added > existing.added {
                        *existing = item.clone();
                    }
                })
                .or_insert_with(|| item.clone());
        }

        let mut active = Vec::new();
        let mut terminal = Vec::new();
        for item in by_id.into_values() {
            if item.is_active() {
                active.push(item);
            } else {
                terminal.push(item);
            }
        }

        terminal.sort_by(|a, b| {
            let ka = a.completed_at.unwrap_or(a.added);
            let kb = b.completed_at.unwrap_or(b.added);
            kb.cmp(&ka)
        });
        terminal.truncate(Self::DOWNLOADS_LIMIT);

        let mut combined = active;
        combined.extend(terminal);
        combined.sort_by_key(|a| std::cmp::Reverse(a.added));
        combined
    }

    // -------------------------------------------------------------------------
    // Session & ClearBrowsingData (L381-L400)
    // -------------------------------------------------------------------------

    /// Mirrors `LoadSession()` (L381-L386).
    pub fn load_session(&self) -> Vec<String> {
        let _guard = self.storage_sync.lock().ok();
        let raw = self.read_json_locked("Session");
        let Ok(Value::Array(array)) = serde_json::from_str::<Value>(&raw) else {
            return Vec::new();
        };
        array
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .filter(|s| !s.trim().is_empty())
            .collect()
    }

    /// Mirrors `SaveSession(IEnumerable<string> addresses)` (L388-L394).
    pub fn save_session(&self, addresses: &[String]) {
        let _guard = self.storage_sync.lock().ok();
        let arr: Vec<Value> = addresses
            .iter()
            .filter(|s| !s.trim().is_empty())
            .take(Self::SESSION_LIMIT)
            .map(|s| Value::String(s.clone()))
            .collect();
        let json = serde_json::to_string(&Value::Array(arr)).unwrap_or_else(|_| "[]".to_string());
        self.write_json_locked("Session", &json);
    }

    /// Mirrors `ClearBrowsingData()` (L396-L400).
    pub fn clear_browsing_data(&self) {
        let _guard = self.storage_sync.lock().ok();
        self.remove_json_locked("History");
        self.remove_json_locked("Session");
    }

    // -------------------------------------------------------------------------
    // Internal JSON load/save helpers (L402-L545)
    // -------------------------------------------------------------------------

    fn load_items_locked(&self, key: &str) -> Vec<BrowserItem> {
        let mut result = Vec::new();
        let raw = self.read_json_locked(key);
        let Ok(Value::Array(array)) = serde_json::from_str::<Value>(&raw) else {
            return result;
        };
        let default_folder = if key == "Favorites" {
            "FavoritesBar"
        } else {
            ""
        };
        for value in array {
            let Some(obj) = value.as_object() else {
                continue;
            };
            result.push(BrowserItem {
                title: json_str(obj, "title", "Untitled"),
                url: json_str(obj, "url", ""),
                icon_url: json_str(obj, "icon", ""),
                token: json_str(obj, "token", ""),
                folder: json_str(obj, "folder", default_folder),
                added: json_i64(obj, "added", 0),
            });
        }
        result
    }

    fn save_items_locked(&self, key: &str, items: &[BrowserItem]) {
        let mut arr = Vec::with_capacity(items.len());
        for item in items {
            let mut obj = Map::new();
            let title = if item.title.is_empty() {
                "Untitled"
            } else {
                item.title.as_str()
            };
            obj.insert("title".to_string(), Value::String(title.to_string()));
            obj.insert("url".to_string(), Value::String(item.url.clone()));
            obj.insert("icon".to_string(), Value::String(item.icon_url.clone()));
            obj.insert("token".to_string(), Value::String(item.token.clone()));
            obj.insert("folder".to_string(), Value::String(item.folder.clone()));
            obj.insert("added".to_string(), Value::from(item.added));
            arr.push(Value::Object(obj));
        }
        let json = serde_json::to_string(&Value::Array(arr)).unwrap_or_else(|_| "[]".to_string());
        self.write_json_locked(key, &json);
    }

    fn read_json_locked(&self, key: &str) -> String {
        if let Some(content) = self.backend.read_json_file(key) {
            return content;
        }
        let legacy = self.read_string(key, "");
        if !legacy.trim().is_empty() {
            if self.backend.write_json_file(key, &legacy).is_ok() {
                self.backend.remove_setting(key);
            }
            return legacy;
        }
        String::new()
    }

    fn write_json_locked(&self, key: &str, json: &str) {
        if self.backend.write_json_file(key, json).is_ok() {
            self.backend.remove_setting(key);
        } else if json.len() < Self::SETTINGS_FALLBACK_MAX_BYTES {
            self.backend
                .set_setting(key, SettingValue::String(json.to_string()));
        }
    }

    fn remove_json_locked(&self, key: &str) {
        self.backend.remove_json_file(key);
        self.backend.remove_setting(key);
    }

    fn read_string(&self, key: &str, fallback: &str) -> String {
        match self.backend.get_setting(key) {
            Some(SettingValue::String(s)) => s,
            _ => fallback.to_string(),
        }
    }

    fn read_bool(&self, key: &str, fallback: bool) -> bool {
        match self.backend.get_setting(key) {
            Some(SettingValue::Bool(b)) => b,
            _ => fallback,
        }
    }
}

fn json_str(obj: &Map<String, Value>, key: &str, fallback: &str) -> String {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| fallback.to_string())
}

fn json_i64(obj: &Map<String, Value>, key: &str, fallback: i64) -> i64 {
    obj.get(key)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(fallback)
}

fn json_u64(obj: &Map<String, Value>, key: &str, fallback: u64) -> u64 {
    obj.get(key)
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_f64().map(|f| f.max(0.0) as u64))
        })
        .unwrap_or(fallback)
}
