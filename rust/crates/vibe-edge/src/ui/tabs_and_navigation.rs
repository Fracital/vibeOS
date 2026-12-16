//! Faithful 1:1 port of `LegacyEdge/MainPage.xaml.cs` (lines 1-2500), plus
//! complete tab lifecycle (create, close, reopen closed, duplicate, pin, mute,
//! InPrivate, switch, reorder, drag/detach, Set Tabs Aside, tab preview strip),
//! omnibox URL resolution & autocomplete ranking, WebView recovery, page scroll
//! bar & context menu, and Stomp proxy URL routing via `crate::stomp_bridge`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::models::browser_tab::PreviewBitmap;
use crate::models::{
    BrowserItem, BrowserTab, DownloadItem, LegacyDownloadState, OmniboxSuggestion, StorageFileRef,
};
use crate::services::{BrowserDataStore, WebErrorStatus};
use crate::stomp_bridge::StompConfig;
use crate::theme::{EDGE_BLUE, RgbaColor, ThemeMode};
use crate::ui::layout::{LayoutVisibilityState, Thickness, glyphs, metrics};
use crate::util::{Guid, extract_uri_host, extract_uri_scheme};

/// Shared multi-window session table mirroring `MainPage.SessionAddressesByView` (L126-L127).
#[derive(Debug, Default)]
pub struct SessionRegistry {
    by_view: Mutex<BTreeMap<i32, Vec<String>>>,
}

impl SessionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update_view(&self, view_id: i32, addresses: Vec<String>) {
        if let Ok(mut guard) = self.by_view.lock() {
            if addresses.is_empty() {
                guard.remove(&view_id);
            } else {
                guard.insert(view_id, addresses);
            }
        }
    }

    pub fn remove_view(&self, view_id: i32) -> bool {
        if let Ok(mut guard) = self.by_view.lock() {
            guard.remove(&view_id);
            return guard.values().any(|items| !items.is_empty());
        }
        false
    }

    pub fn combined_addresses(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        if let Ok(guard) = self.by_view.lock() {
            for items in guard.values() {
                for item in items {
                    let key = item.to_ascii_lowercase();
                    if seen.insert(key) {
                        out.push(item.clone());
                        if out.len() >= BrowserDataStore::SESSION_LIMIT {
                            return out;
                        }
                    }
                }
            }
        }
        out
    }
}

// =============================================================================
// Helper Models from MainPage.xaml.cs L49-L93
// =============================================================================

/// Mirrors `MainPage.WindowLaunchOptions` (L49-L54).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct WindowLaunchOptions {
    pub address: Option<String>,
    pub is_private: bool,
    pub file: Option<StorageFileRef>,
}

/// Mirrors `MainPage.ReadingBlock` (L56-L63).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ReadingBlock {
    pub kind: String,
    pub text: String,
    pub url: String,
    pub alt: String,
    pub speech_index: i32,
}

/// Mirrors `MainPage.ReadingContent` (L65-L70).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ReadingContent {
    pub title: String,
    pub byline: String,
    pub blocks: Vec<ReadingBlock>,
}

/// Mirrors `MainPage.SpeechSegment` (L72-L76).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct SpeechSegment {
    pub text: String,
    pub element_index: i32,
}

/// Mirrors `MainPage.TabPreviewCaptureTarget` (L78-L83).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TabPreviewCaptureTarget {
    pub tab_id: Guid,
    pub has_image: bool,
    pub show_fallback: bool,
}

/// Mirrors `MainPage.PdfPageVisual` (L85-L92).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfPageVisual {
    pub page_index: u32,
    pub rendered: bool,
    pub placeholder_text: String,
}

// =============================================================================
// Per-Tab WebView State & Navigation History
// =============================================================================

/// Deterministic backing state for a tab's WebView / Stomp iframe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WebViewState {
    pub view_id: u64,
    pub is_javascript_enabled: bool,
    pub is_indexed_db_enabled: bool,
    pub requested_theme: ThemeMode,
    pub default_background_color: RgbaColor,
    pub visible: bool,
    pub attached_to_host: bool,
    pub contains_full_screen_element: bool,
    pub document_title: String,
    pub current_url: String,
    pub proxied_url: Option<String>,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub last_html_string: Option<String>,
    pub context_hook_installed: bool,
    pub stopped: bool,
}

impl WebViewState {
    pub fn new(view_id: u64, dark_theme: bool) -> Self {
        Self {
            view_id,
            is_javascript_enabled: true,
            is_indexed_db_enabled: true,
            requested_theme: if dark_theme {
                ThemeMode::Dark
            } else {
                ThemeMode::Light
            },
            default_background_color: if dark_theme {
                RgbaColor::rgb(31, 31, 31)
            } else {
                RgbaColor::rgb(255, 255, 255)
            },
            visible: false,
            attached_to_host: false,
            contains_full_screen_element: false,
            document_title: String::new(),
            current_url: String::new(),
            proxied_url: None,
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            last_html_string: None,
            context_hook_installed: false,
            stopped: false,
        }
    }

    pub fn can_go_back(&self) -> bool {
        !self.back_stack.is_empty()
    }

    pub fn can_go_forward(&self) -> bool {
        !self.forward_stack.is_empty()
    }

    pub fn navigate(&mut self, url: String, proxied_url: Option<String>) {
        if !self.current_url.is_empty() && !self.current_url.eq_ignore_ascii_case(&url) {
            self.back_stack.push(self.current_url.clone());
        }
        self.forward_stack.clear();
        self.current_url = url;
        self.proxied_url = proxied_url;
        self.last_html_string = None;
        self.stopped = false;
    }

    pub fn navigate_to_string(&mut self, html: String) {
        self.last_html_string = Some(html);
        self.proxied_url = None;
        self.stopped = false;
    }

    pub fn go_back(&mut self) -> Option<String> {
        let prev = self.back_stack.pop()?;
        if !self.current_url.is_empty() {
            self.forward_stack.push(self.current_url.clone());
        }
        self.current_url = prev.clone();
        self.stopped = false;
        Some(prev)
    }

    pub fn go_forward(&mut self) -> Option<String> {
        let next = self.forward_stack.pop()?;
        if !self.current_url.is_empty() {
            self.back_stack.push(self.current_url.clone());
        }
        self.current_url = next.clone();
        self.stopped = false;
        Some(next)
    }

    pub fn stop(&mut self) {
        self.stopped = true;
    }
}

// =============================================================================
// Visual / Chrome State Snapshots
// =============================================================================

/// Exact title bar palette computed by `ApplyTitleBarTheme` (L327-L358).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TitleBarThemeColors {
    pub requested_dark: bool,
    pub title_background: RgbaColor,
    pub preview_background: RgbaColor,
    pub preview_empty_foreground: RgbaColor,
    pub foreground: RgbaColor,
    pub inactive_foreground: RgbaColor,
    pub hover_background: RgbaColor,
    pub pressed_background: RgbaColor,
}

/// Rendered tab strip item descriptor computed by `RebuildTabs` (L974-L1145).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TabHeaderSpec {
    pub tab_id: Guid,
    pub width: f64,
    pub height: f64,
    pub is_active: bool,
    pub is_pinned: bool,
    pub is_private: bool,
    pub is_muted: bool,
    pub title_display: String,
    pub tooltip: String,
    pub automation_name: String,
    pub fallback_glyph: String,
    pub icon_url: Option<String>,
    pub show_close_button: bool,
    pub background: RgbaColor,
    pub hover_background: RgbaColor,
    pub text_color: RgbaColor,
    pub border_color: RgbaColor,
    pub drop_cue_side: Option<DropCueSide>,
}

/// Visual drop insertion cue side for tab drag reorder (L1308-L1310).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DropCueSide {
    Left,
    Right,
}

/// Rendered Favorites bar button descriptor computed by `RebuildFavoritesBar` (L2214-L2310).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FavoritesBarItemSpec {
    pub title: String,
    pub url: String,
    pub icon_url: Option<String>,
    pub automation_name: String,
    pub tooltip: String,
    pub width: f64,
    pub height: f64,
}

/// State of the integrated vertical `PageScrollBar` (L1797-L1941).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PageScrollBarState {
    pub visible: bool,
    pub enabled: bool,
    pub column_width: f64,
    pub minimum: f64,
    pub maximum: f64,
    pub viewport_size: f64,
    pub small_change: f64,
    pub large_change: f64,
    pub value: f64,
    pub thumb_tracking: bool,
}

impl Default for PageScrollBarState {
    fn default() -> Self {
        Self {
            visible: false,
            enabled: false,
            column_width: 0.0,
            minimum: 0.0,
            maximum: 0.0,
            viewport_size: 0.0,
            small_change: 40.0,
            large_change: 40.0,
            value: 0.0,
            thumb_tracking: false,
        }
    }
}

/// Complete toolbar & window chrome snapshot updated by `UpdateChrome` (L2164-L2198).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChromeState {
    pub back_enabled: bool,
    pub forward_enabled: bool,
    pub refresh_glyph: String,
    pub loading_progress_visible: bool,
    pub address_box_text: String,
    pub address_box_focused: bool,
    pub address_box_foreground: RgbaColor,
    pub address_box_placeholder_foreground: RgbaColor,
    pub security_glyph: String,
    pub security_enabled: bool,
    pub reading_view_enabled: bool,
    pub reading_view_active: bool,
    pub favorite_glyph: String,
    pub favorite_is_saved: bool,
    pub favorite_enabled: bool,
    pub zoom_label: String,
    pub window_title: String,
    pub title_bar_colors: TitleBarThemeColors,
    pub set_aside_width: f64,
    pub set_aside_controls_visible: bool,
    pub tab_preview_scroller_margin: Thickness,
    pub tab_preview_empty_margin: Thickness,
    pub tab_preview_bar_visible: bool,
    pub favorites_bar_visible: bool,
    pub home_button_visible: bool,
    pub find_bar_visible: bool,
    pub find_count_text: String,
    pub note_surface_visible: bool,
    pub pdf_surface_visible: bool,
    pub read_aloud_bar_visible: bool,
    pub side_pane_open: bool,
    pub active_hub: String,
    pub omnibox_popup_open: bool,
    pub omnibox_selected_index: isize,
    pub is_full_screen: bool,
    pub page_scrollbar: PageScrollBarState,
    pub status_message: Option<String>,
}

/// Tab drag-reorder state machine mirroring L155-L172 & L1162-L1470.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct TabDragState {
    pub pointer_id: Option<u32>,
    pub tab_id: Option<Guid>,
    pub suppress_tap_for: Option<Guid>,
    pub press_content_x: f64,
    pub press_y: f64,
    pub last_scroller_x: f64,
    pub last_y: f64,
    pub translate_x: f64,
    pub target_index: isize,
    pub scroll_direction: i32,
    pub structure_version: i32,
    pub active: bool,
    pub rebuild_deferred: bool,
    pub cue_tab_id: Option<Guid>,
    pub cue_side: Option<DropCueSide>,
    pub scroller_horizontal_offset: f64,
    pub scroller_scrollable_width: f64,
    pub scroller_actual_width: f64,
    pub scroller_actual_height: f64,
}

/// Context menu item descriptor for `BuildPageContextMenu` (L2005-L2076) and
/// `BuildTabContextMenu` (L3563-L3590).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextMenuItem {
    pub id: String,
    pub text: String,
    pub enabled: bool,
    pub is_separator: bool,
}

impl ContextMenuItem {
    pub fn action(id: impl Into<String>, text: impl Into<String>, enabled: bool) -> Self {
        Self {
            id: id.into(),
            text: text.into(),
            enabled,
            is_separator: false,
        }
    }

    pub fn separator() -> Self {
        Self {
            id: String::new(),
            text: String::new(),
            enabled: false,
            is_separator: true,
        }
    }
}

/// Page context data captured from the injected JS `contextmenu` hook (L1974-L1983).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PageContextSnapshot {
    pub tab_id: Option<Guid>,
    pub link_url: String,
    pub image_url: String,
    pub selected_text: String,
    pub is_editable: bool,
    pub client_x: f64,
    pub client_y: f64,
}

/// Address bar key event mirroring `AddressBox_KeyDown` (L2361-L2419).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum OmniboxKey {
    Down,
    Up,
    Escape,
    Delete,
    Enter,
}

/// Inspectable side-effect emitted by `TabsAndNavigationController` so native
/// hosts, WASM shells, and unit tests can drive real I/O or assert behavior.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum UiEffect {
    NavigateWebView {
        tab_id: Guid,
        url: String,
        #[serde(rename = "transport_url")]
        stomp_url: Option<String>,
    },
    RenderStartPage {
        tab_id: Guid,
        is_private: bool,
    },
    OpenStoredFile {
        tab_id: Guid,
        token: String,
    },
    OpenLocalFile {
        tab_id: Guid,
        file: StorageFileRef,
    },
    OpenPdf {
        tab_id: Guid,
        url: String,
    },
    ViewSource {
        tab_id: Guid,
        url: String,
    },
    DownloadUri {
        url: String,
    },
    OpenNewWindow {
        address: Option<String>,
        is_private: bool,
        file: Option<StorageFileRef>,
    },
    PromptPermission {
        tab_id: Guid,
        host: String,
        permission: String,
    },
    PromptExternalProtocol {
        source_label: String,
        scheme: String,
        uri: String,
    },
    PromptLongRunningScript {
        tab_id: Guid,
    },
    OpenHub {
        section: String,
    },
    FocusAddressBar,
    FocusCurrentContent,
    CopyToClipboard {
        text: String,
    },
    ScrollWebView {
        tab_id: Guid,
        offset_y: f64,
    },
}

/// Complete state & logic controller for `MainPage.xaml.cs` lines 1-2500.
pub struct TabsAndNavigationController {
    pub store: BrowserDataStore,
    pub session_registry: Arc<SessionRegistry>,
    pub stomp: StompConfig,
    pub view_id: i32,
    pub is_main_view: bool,

    pub tabs: Vec<BrowserTab>,
    pub webviews: BTreeMap<u64, WebViewState>,
    next_view_id: u64,
    pub retired_webviews: Vec<u64>,
    pub closed_tabs: Vec<String>,
    pub current_tab_id: Option<Guid>,

    pub favorites: Vec<BrowserItem>,
    pub reading_list: Vec<BrowserItem>,
    pub history: Vec<BrowserItem>,
    pub downloads: Vec<DownloadItem>,
    pub active_downloads: Vec<DownloadItem>,
    pub past_downloads: Vec<DownloadItem>,
    pub books: Vec<BrowserItem>,
    pub set_aside_tabs: Vec<BrowserItem>,
    pub omnibox_suggestions: Vec<OmniboxSuggestion>,

    pub find_highlighted_tabs: HashSet<Guid>,
    pub source_document_addresses: HashMap<u64, String>,
    pub tab_headers: Vec<TabHeaderSpec>,
    pub favorites_bar_items: Vec<FavoritesBarItemSpec>,

    pub capturing_view_id: Option<u64>,
    pub page_unload_pending: bool,
    pub page_lifecycle_generation: i32,
    pub deferred_tab_switch: Option<Guid>,
    pub deferred_tab_close: Option<Guid>,

    pub tab_structure_version: i32,
    pub tab_tap_suppression_generation: i32,
    pub tab_deferred_rebuild_generation: i32,
    pub tab_drag: TabDragState,

    pub activation_address: Option<String>,
    pub activation_file: Option<StorageFileRef>,
    pub activation_private: bool,
    pub has_window_launch_options: bool,
    pub window_is_private: bool,

    pub hub_expanded: bool,
    pub hub_pinned: bool,
    pub initialized: bool,
    pub dialog_open: bool,
    pub more_menu_open: bool,
    pub recovering_webview_process: bool,

    pub viewport_width: f64,
    pub viewport_height: f64,
    pub caption_buttons_width: f64,

    pub tab_preview_generation: i32,
    pub find_generation: i32,
    pub find_query: String,
    pub find_match_count: i32,
    pub find_match_index: i32,
    pub find_match_count_truncated: bool,

    pub read_aloud_tab_id: Option<Guid>,
    pub omnibox_editing: bool,
    pub suppress_omnibox_text_changed: bool,
    pub omnibox_original_text: String,
    pub omnibox_typed_text: String,

    pub page_context: PageContextSnapshot,
    pub chrome: ChromeState,
    pub pending_effects: Vec<UiEffect>,
}

impl Default for TabsAndNavigationController {
    fn default() -> Self {
        Self::new(
            BrowserDataStore::new_in_memory(),
            Arc::new(SessionRegistry::new()),
            StompConfig::default(),
            1,
            true,
        )
    }
}

impl TabsAndNavigationController {
    /// Mirrors `MainPage()` constructor (L251-L282).
    pub fn new(
        store: BrowserDataStore,
        session_registry: Arc<SessionRegistry>,
        stomp: StompConfig,
        view_id: i32,
        is_main_view: bool,
    ) -> Self {
        let dark = store.app_theme() == "Dark";
        let title_bar_colors = compute_title_bar_theme(dark, false);
        let chrome = ChromeState {
            back_enabled: false,
            forward_enabled: false,
            refresh_glyph: glyphs::REFRESH.to_string(),
            loading_progress_visible: false,
            address_box_text: String::new(),
            address_box_focused: false,
            address_box_foreground: if dark {
                RgbaColor::rgb(255, 255, 255)
            } else {
                RgbaColor::rgb(27, 27, 27)
            },
            address_box_placeholder_foreground: if dark {
                RgbaColor::rgb(190, 190, 190)
            } else {
                RgbaColor::rgb(102, 102, 102)
            },
            security_glyph: glyphs::LOCK.to_string(),
            security_enabled: false,
            reading_view_enabled: false,
            reading_view_active: false,
            favorite_glyph: glyphs::FAVORITE_OUTLINE.to_string(),
            favorite_is_saved: false,
            favorite_enabled: false,
            zoom_label: "100%".to_string(),
            window_title: "New tab".to_string(),
            title_bar_colors,
            set_aside_width: metrics::SET_ASIDE_CONTROLS_WIDTH,
            set_aside_controls_visible: true,
            tab_preview_scroller_margin: Thickness::new(80.0, 8.0, 8.0, 8.0),
            tab_preview_empty_margin: Thickness::new(98.0, 0.0, 0.0, 0.0),
            tab_preview_bar_visible: false,
            favorites_bar_visible: false,
            home_button_visible: true,
            find_bar_visible: false,
            find_count_text: "0 of 0".to_string(),
            note_surface_visible: false,
            pdf_surface_visible: false,
            read_aloud_bar_visible: false,
            side_pane_open: false,
            active_hub: "favorites".to_string(),
            omnibox_popup_open: false,
            omnibox_selected_index: -1,
            is_full_screen: false,
            page_scrollbar: PageScrollBarState::default(),
            status_message: None,
        };

        let mut controller = Self {
            store,
            session_registry,
            stomp,
            view_id,
            is_main_view,
            tabs: Vec::new(),
            webviews: BTreeMap::new(),
            next_view_id: 1,
            retired_webviews: Vec::new(),
            closed_tabs: Vec::new(),
            current_tab_id: None,
            favorites: Vec::new(),
            reading_list: Vec::new(),
            history: Vec::new(),
            downloads: Vec::new(),
            active_downloads: Vec::new(),
            past_downloads: Vec::new(),
            books: Vec::new(),
            set_aside_tabs: Vec::new(),
            omnibox_suggestions: Vec::new(),
            find_highlighted_tabs: HashSet::new(),
            source_document_addresses: HashMap::new(),
            tab_headers: Vec::new(),
            favorites_bar_items: Vec::new(),
            capturing_view_id: None,
            page_unload_pending: false,
            page_lifecycle_generation: 0,
            deferred_tab_switch: None,
            deferred_tab_close: None,
            tab_structure_version: 0,
            tab_tap_suppression_generation: 0,
            tab_deferred_rebuild_generation: 0,
            tab_drag: TabDragState::default(),
            activation_address: None,
            activation_file: None,
            activation_private: false,
            has_window_launch_options: false,
            window_is_private: false,
            hub_expanded: true,
            hub_pinned: false,
            initialized: false,
            dialog_open: false,
            more_menu_open: false,
            recovering_webview_process: false,
            viewport_width: 1280.0,
            viewport_height: 720.0,
            caption_buttons_width: metrics::DEFAULT_CAPTION_BUTTONS_WIDTH,
            tab_preview_generation: 0,
            find_generation: 0,
            find_query: String::new(),
            find_match_count: 0,
            find_match_index: 0,
            find_match_count_truncated: false,
            read_aloud_tab_id: None,
            omnibox_editing: false,
            suppress_omnibox_text_changed: false,
            omnibox_original_text: String::new(),
            omnibox_typed_text: String::new(),
            page_context: PageContextSnapshot::default(),
            chrome,
            pending_effects: Vec::new(),
        };
        controller.apply_theme(false);
        controller
    }

    pub fn is_dark_theme(&self) -> bool {
        self.store.app_theme() == "Dark"
    }

    pub fn theme_mode(&self) -> ThemeMode {
        if self.is_dark_theme() {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        }
    }

    pub fn current_tab(&self) -> Option<&BrowserTab> {
        let id = self.current_tab_id?;
        self.tabs.iter().find(|t| t.id == id)
    }

    pub fn current_tab_mut(&mut self) -> Option<&mut BrowserTab> {
        let id = self.current_tab_id?;
        self.tabs.iter_mut().find(|t| t.id == id)
    }

    pub fn tab_by_id(&self, id: Guid) -> Option<&BrowserTab> {
        self.tabs.iter().find(|t| t.id == id)
    }

    pub fn tab_index(&self, id: Guid) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == id)
    }

    pub fn take_effects(&mut self) -> Vec<UiEffect> {
        std::mem::take(&mut self.pending_effects)
    }

    /// Computes a `LayoutVisibilityState` snapshot for `MainPageLayout::compute_rects`.
    pub fn layout_visibility(&self) -> LayoutVisibilityState {
        let pinned_tab_count = self.tabs.iter().filter(|t| t.is_pinned).count();
        let regular_tab_count = self.tabs.len().saturating_sub(pinned_tab_count);
        LayoutVisibilityState {
            is_private_window: self.window_is_private,
            is_full_screen: self.chrome.is_full_screen,
            show_tab_previews: self.chrome.tab_preview_bar_visible,
            show_home_button: self.chrome.home_button_visible,
            show_favorites_bar: self.chrome.favorites_bar_visible,
            show_find_bar: self.chrome.find_bar_visible,
            show_note_bar: self.chrome.note_surface_visible,
            show_read_aloud_bar: self.chrome.read_aloud_bar_visible,
            show_pdf_bar: self.chrome.pdf_surface_visible,
            show_download_shelf: false,
            show_page_scrollbar: self.chrome.page_scrollbar.visible,
            show_omnibox_popup: self.chrome.omnibox_popup_open,
            omnibox_item_count: self.omnibox_suggestions.len(),
            show_side_pane: self.chrome.side_pane_open,
            side_pane_is_settings: false,
            hub_expanded: self.hub_expanded,
            show_legacy_support: self.store.show_legacy_support_notice(),
            caption_buttons_width: self.caption_buttons_width,
            pinned_tab_count,
            regular_tab_count,
        }
    }

    // =========================================================================
    // Theme & Window Lifecycle (L284-L586)
    // =========================================================================

    /// Mirrors `ApplyTheme(bool refreshStartPages)` (L284-L310).
    pub fn apply_theme(&mut self, refresh_start_pages: bool) {
        let dark = self.is_dark_theme();
        let element_theme = if dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        };
        let webview_bg = if dark {
            RgbaColor::rgb(31, 31, 31)
        } else {
            RgbaColor::rgb(255, 255, 255)
        };
        self.update_address_box_focus_colors(self.chrome.address_box_focused);
        let is_private = self.current_tab().is_some_and(|t| t.is_private);
        self.apply_title_bar_theme(is_private);

        for view in self.webviews.values_mut() {
            view.requested_theme = element_theme;
            view.default_background_color = webview_bg;
        }

        if self.current_tab_id.is_some() {
            self.update_chrome();
        }
        self.rebuild_tabs();
        self.rebuild_favorites_bar();

        if !refresh_start_pages {
            return;
        }
        let start_tabs: Vec<(Guid, bool)> = self
            .tabs
            .iter()
            .filter(|t| {
                t.view_id.is_some()
                    && !t.is_pdf_view
                    && t.local_file.is_none()
                    && t.address.trim().is_empty()
            })
            .map(|t| (t.id, t.is_private))
            .collect();
        for (tab_id, tab_private) in start_tabs {
            self.pending_effects.push(UiEffect::RenderStartPage {
                tab_id,
                is_private: tab_private,
            });
        }
    }

    /// Mirrors `UpdateCaptionButtonsWidth` (L317-L325).
    pub fn update_caption_buttons_width(&mut self, system_overlay_right_inset: f64) {
        let mut measured = system_overlay_right_inset;
        if measured <= 0.0 && !self.chrome.is_full_screen {
            measured = metrics::DEFAULT_CAPTION_BUTTONS_WIDTH;
        }
        self.caption_buttons_width = measured.max(0.0);
        if self.initialized {
            self.rebuild_tabs();
        }
    }

    /// Mirrors `ApplyTitleBarTheme(bool isPrivate)` (L327-L358).
    pub fn apply_title_bar_theme(&mut self, is_private: bool) {
        self.chrome.title_bar_colors = compute_title_bar_theme(self.is_dark_theme(), is_private);
    }

    /// Mirrors `ApplyWindowPrivacyChrome()` (L360-L370).
    pub fn apply_window_privacy_chrome(&mut self) {
        let set_aside_width = if self.window_is_private {
            0.0
        } else {
            metrics::SET_ASIDE_CONTROLS_WIDTH
        };
        self.chrome.set_aside_width = set_aside_width;
        self.chrome.set_aside_controls_visible = !self.window_is_private;
        self.chrome.tab_preview_scroller_margin = Thickness::new(set_aside_width, 8.0, 8.0, 8.0);
        self.chrome.tab_preview_empty_margin =
            Thickness::new(set_aside_width + 18.0, 0.0, 0.0, 0.0);
        self.apply_title_bar_theme(self.window_is_private);
    }

    /// Mirrors `OnNavigatedTo(NavigationEventArgs)` (L372-L391).
    pub fn on_navigated_to(&mut self, options: WindowLaunchOptions) {
        self.activation_address = options.address;
        self.activation_private = options.is_private;
        self.window_is_private = options.is_private;
        self.activation_file = options.file;
        self.has_window_launch_options = true;
    }

    /// Mirrors `Page_Loaded` (L393-L474).
    pub fn page_loaded(&mut self) {
        self.page_unload_pending = false;
        self.page_lifecycle_generation += 1;
        if self.initialized {
            return;
        }
        self.initialized = true;
        self.apply_window_privacy_chrome();

        self.favorites = self.store.load_favorites();
        self.reading_list = self.store.load_reading_list();
        self.history = self.store.load_history();
        self.set_aside_tabs = self.store.load_set_aside_tabs();

        self.store.recover_home_button_after_chrome_fix();
        self.chrome.favorites_bar_visible = self.store.show_favorites_bar();
        self.chrome.home_button_visible = self.store.show_home_button();
        self.rebuild_favorites_bar();

        if let Some(file) = self.activation_file.take() {
            let is_priv = self.activation_private;
            self.activation_private = false;
            self.has_window_launch_options = false;
            let tab_id = self.create_tab(None, true, is_priv, false);
            self.pending_effects
                .push(UiEffect::OpenLocalFile { tab_id, file });
            return;
        }

        if self.has_window_launch_options {
            let addr = self.activation_address.take();
            let is_priv = self.activation_private;
            self.activation_private = false;
            self.has_window_launch_options = false;
            self.create_tab(addr.as_deref(), true, is_priv, true);
            return;
        }

        if let Some(addr) = self.activation_address.take()
            && !addr.trim().is_empty()
        {
            self.create_tab(Some(&addr), true, false, true);
            return;
        }

        let startup_mode = self.store.startup_mode();
        let session = if startup_mode == "PreviousPages" {
            self.store.load_session()
        } else {
            Vec::new()
        };
        if !session.is_empty() {
            for address in &session {
                self.create_tab(Some(address), false, false, true);
            }
            if let Some(first_id) = self.tabs.first().map(|t| t.id) {
                self.switch_tab(first_id);
            }
        } else if startup_mode == "SpecificPage" {
            let page = self.store.startup_page();
            self.create_tab(Some(&page), true, false, true);
        } else {
            self.create_tab(None, true, false, true);
        }
    }

    /// Mirrors `Page_Unloaded` (L476-L483).
    pub fn page_unloaded(&mut self) {
        if !self.initialized {
            return;
        }
        self.page_unload_pending = true;
        self.page_lifecycle_generation += 1;
        if self.capturing_view_id.is_some() {
            return;
        }
        self.complete_page_unload();
    }

    /// Mirrors `CompletePageUnload` (L485-L507).
    pub fn complete_page_unload(&mut self) {
        if !self.initialized || self.capturing_view_id.is_some() {
            return;
        }
        self.end_tab_pointer_gesture(false, true, true, false);
        self.read_aloud_tab_id = None;
        self.chrome.read_aloud_bar_visible = false;
        self.save_session();
        self.unregister_session_snapshot();
        self.initialized = false;
        self.tab_preview_generation += 1;
        self.find_generation += 1;
        self.page_context.tab_id = None;
        let ids: Vec<Guid> = self.tabs.iter().map(|t| t.id).collect();
        for id in ids {
            self.retire_webview(id);
        }
        self.tabs.clear();
        self.tab_structure_version += 1;
        self.current_tab_id = None;
        self.page_unload_pending = false;
    }

    /// Mirrors `Page_SizeChanged` (L557-L564).
    pub fn page_size_changed(&mut self, width: f64, height: f64) {
        self.viewport_width = width.max(0.0);
        self.viewport_height = height.max(0.0);
        self.rebuild_tabs();
    }

    /// Mirrors `OpenExternalAddress` (L566-L575).
    pub fn open_external_address(&mut self, address: &str) {
        if !self.initialized {
            self.activation_address = Some(address.to_string());
        } else {
            self.create_tab(Some(address), true, false, true);
        }
    }

    /// Mirrors `OpenExternalFile` (L577-L586).
    pub fn open_external_file(&mut self, file: StorageFileRef) {
        if !self.initialized {
            self.activation_file = Some(file);
        } else {
            let tab_id = self.create_tab(None, true, false, false);
            self.pending_effects
                .push(UiEffect::OpenLocalFile { tab_id, file });
        }
    }

    // =========================================================================
    // Session Persistence (L588-L635)
    // =========================================================================

    /// Mirrors `SaveSession` (L588-L592).
    pub fn save_session(&self) {
        self.update_session_snapshot();
        let allow_empty = self.is_main_view && self.tabs.iter().any(|t| !t.is_private);
        self.save_combined_session(allow_empty);
    }

    /// Mirrors `CurrentSessionAddresses` (L594-L599).
    pub fn current_session_addresses(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for tab in &self.tabs {
            if tab.is_private {
                continue;
            }
            let entry = if let Some(token) = tab.local_file_token.as_deref()
                && !token.trim().is_empty()
            {
                format!("legacyedge-file:{token}")
            } else if !tab.address.trim().is_empty() {
                tab.address.clone()
            } else {
                continue;
            };
            if seen.insert(entry.to_ascii_lowercase()) {
                out.push(entry);
                if out.len() >= BrowserDataStore::SESSION_LIMIT {
                    break;
                }
            }
        }
        out
    }

    /// Mirrors `UpdateSessionSnapshot` (L601-L609).
    pub fn update_session_snapshot(&self) {
        let addresses = self.current_session_addresses();
        self.session_registry.update_view(self.view_id, addresses);
    }

    fn save_combined_session(&self, allow_empty: bool) {
        let addresses = self.session_registry.combined_addresses();
        if !addresses.is_empty() || allow_empty {
            self.store.save_session(&addresses);
        }
    }

    /// Mirrors `UnregisterSessionSnapshot` (L626-L635).
    pub fn unregister_session_snapshot(&self) {
        if self.session_registry.remove_view(self.view_id) {
            self.save_combined_session(false);
        }
    }

    // =========================================================================
    // Tab Lifecycle & WebView Management (L637-L973)
    // =========================================================================

    /// Mirrors `CreateConfiguredWebView` (L637-L660).
    pub fn create_configured_webview(&mut self) -> u64 {
        let id = self.next_view_id;
        self.next_view_id = self.next_view_id.wrapping_add(1);
        let state = WebViewState::new(id, self.is_dark_theme());
        self.webviews.insert(id, state);
        id
    }

    /// Mirrors `CreateTab(address, switchTo, isPrivate, showStartPage)` (L662-L693).
    pub fn create_tab(
        &mut self,
        address: Option<&str>,
        switch_to: bool,
        is_private: bool,
        show_start_page: bool,
    ) -> Guid {
        let view_id = self.create_configured_webview();
        let mut tab = BrowserTab::new();
        tab.view_id = Some(view_id);
        tab.is_private = self.window_is_private || is_private;
        let tab_id = tab.id;
        self.tabs.push(tab);
        self.tab_structure_version += 1;

        let activated = switch_to && self.switch_tab(tab_id);
        if !switch_to {
            self.rebuild_tabs();
        }

        if let Some(addr) = address.filter(|s| !s.trim().is_empty()) {
            if activated {
                self.navigate(tab_id, addr);
            } else {
                let normalized = self.normalize_address(addr);
                let title = host_label(&normalized);
                if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                    t.pending_address = Some(addr.to_string());
                    t.address = normalized;
                    t.title = title;
                }
            }
        } else if show_start_page {
            if activated {
                self.show_start_page(tab_id);
            } else if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                t.pending_address = Some("about:blank".to_string());
            }
        }

        self.update_session_snapshot();
        tab_id
    }

    /// Mirrors `ShowStartPage(BrowserTab)` (L695-L704).
    pub fn show_start_page(&mut self, tab_id: Guid) {
        let Some((view_id, is_private)) = self.tabs.iter_mut().find(|t| t.id == tab_id).map(|t| {
            t.clear_pdf_state();
            t.clear_local_file_state();
            t.title = if t.is_private {
                "InPrivate".to_string()
            } else {
                "New tab".to_string()
            };
            t.address.clear();
            (t.view_id, t.is_private)
        }) else {
            return;
        };
        if let Some(vid) = view_id
            && let Some(view) = self.webviews.get_mut(&vid)
        {
            view.navigate_to_string(format!(
                "<!-- start-page private={is_private} -->"
            ));
        }
        self.pending_effects.push(UiEffect::RenderStartPage {
            tab_id,
            is_private,
        });
        self.update_session_snapshot();
        self.update_chrome();
    }

    /// Mirrors `SwitchTab(BrowserTab)` (L706-L774).
    pub fn switch_tab(&mut self, tab_id: Guid) -> bool {
        if !self.tabs.iter().any(|t| t.id == tab_id) {
            return false;
        }
        if let Some(cap_id) = self.capturing_view_id
            && self.current_tab_id != Some(tab_id)
            && self.current_tab().and_then(|t| t.view_id) == Some(cap_id)
        {
            self.deferred_tab_switch = Some(tab_id);
            return false;
        }

        let previous_id = self.current_tab_id;
        let changed_tab = previous_id != Some(tab_id);
        if changed_tab {
            self.cancel_page_scroll_interaction();
            self.find_generation += 1;
            self.find_query.clear();
            self.find_match_count = 0;
            self.find_match_index = 0;
            self.find_match_count_truncated = false;
            self.chrome.find_count_text = "0 of 0".to_string();
        }

        self.close_omnibox_popup(false, true);
        if self.chrome.note_surface_visible {
            self.chrome.note_surface_visible = false;
        }
        if self.read_aloud_tab_id.is_some() && self.read_aloud_tab_id != Some(tab_id) {
            self.read_aloud_tab_id = None;
            self.chrome.read_aloud_bar_visible = false;
        }

        // Detach dormant WebViews.
        let target_view = self.tab_by_id(tab_id).and_then(|t| t.view_id);
        for (vid, view) in &mut self.webviews {
            if Some(*vid) != target_view && view.attached_to_host {
                view.visible = false;
                view.attached_to_host = false;
            }
        }

        self.current_tab_id = Some(tab_id);

        // Ensure the tab has a live WebView.
        let (is_pdf, pending_address) = {
            let needs_view = self.tab_by_id(tab_id).is_some_and(|t| t.view_id.is_none());
            if needs_view {
                let new_vid = self.create_configured_webview();
                if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                    tab.view_id = Some(new_vid);
                    tab.view_generation += 1;
                }
            }
            let clear_find_before_reveal = changed_tab
                && !self.chrome.find_bar_visible
                && self.find_highlighted_tabs.contains(&tab_id)
                && self
                    .tab_by_id(tab_id)
                    .is_some_and(|t| !t.is_pdf_view && t.pending_address.as_deref().unwrap_or("").trim().is_empty());

            let tab = self.tabs.iter_mut().find(|t| t.id == tab_id).unwrap();
            let vid = tab.view_id;
            let is_pdf = tab.is_pdf_view;
            let pending = tab.pending_address.take();
            if let Some(vid) = vid
                && let Some(view) = self.webviews.get_mut(&vid)
            {
                if is_pdf {
                    view.visible = false;
                    view.attached_to_host = false;
                } else {
                    view.attached_to_host = true;
                    view.visible = !clear_find_before_reveal;
                }
            }
            (is_pdf, pending)
        };

        self.chrome.pdf_surface_visible = is_pdf;
        self.apply_cached_page_scroll_metrics(tab_id);
        self.update_chrome();
        self.rebuild_tabs();

        if let Some(pending) = pending_address
            && !pending.trim().is_empty()
        {
            if self
                .normalize_address(&pending)
                .eq_ignore_ascii_case("about:blank")
            {
                self.show_start_page(tab_id);
            } else {
                self.navigate(tab_id, &pending);
            }
        }
        true
    }

    /// Mirrors `CloseTab(BrowserTab, bool rememberClosed)` (L776-L809).
    pub fn close_tab(&mut self, tab_id: Guid, remember_closed: bool) {
        let Some(index) = self.tab_index(tab_id) else {
            return;
        };
        if let Some(cap_id) = self.capturing_view_id
            && self.tabs[index].view_id == Some(cap_id)
        {
            self.deferred_tab_close = Some(tab_id);
            return;
        }

        if self.read_aloud_tab_id == Some(tab_id) {
            self.read_aloud_tab_id = None;
            self.chrome.read_aloud_bar_visible = false;
        }
        if self.current_tab_id == Some(tab_id) {
            self.chrome.note_surface_visible = false;
            if self.tabs[index].is_pdf_view {
                self.chrome.pdf_surface_visible = false;
            }
        }

        let tab_snapshot = &self.tabs[index];
        if remember_closed && !tab_snapshot.is_private {
            if let Some(token) = tab_snapshot.local_file_token.as_deref()
                && !token.trim().is_empty()
            {
                self.closed_tabs.push(format!("legacyedge-file:{token}"));
            } else if !tab_snapshot.address.trim().is_empty() {
                self.closed_tabs.push(tab_snapshot.address.clone());
            }
        }

        self.retire_webview(tab_id);
        self.tabs.remove(index);
        self.tab_structure_version += 1;
        self.update_session_snapshot();

        if self.tabs.is_empty() {
            self.current_tab_id = None;
            self.create_tab(None, true, false, true);
            return;
        }

        if self.current_tab_id == Some(tab_id) {
            let next_idx = index.min(self.tabs.len() - 1);
            let next_id = self.tabs[next_idx].id;
            self.switch_tab(next_id);
        } else {
            self.rebuild_tabs();
        }
    }

    /// Mirrors `ReopenClosedTab()` (L3651-L3654).
    pub fn reopen_closed_tab(&mut self) -> Option<Guid> {
        let addr = self.closed_tabs.pop()?;
        Some(self.create_tab(Some(&addr), true, false, true))
    }

    /// Mirrors `DuplicateTab(BrowserTab)` (L3592-L3605).
    pub fn duplicate_tab(&mut self, tab_id: Guid) -> Option<Guid> {
        let tab = self.tab_by_id(tab_id)?.clone();
        if let Some(token) = tab.local_file_token.as_deref()
            && !token.trim().is_empty()
        {
            let dup = self.create_tab(None, true, tab.is_private, false);
            self.pending_effects.push(UiEffect::OpenStoredFile {
                tab_id: dup,
                token: token.to_string(),
            });
            return Some(dup);
        }
        let address = if tab.is_reading_view {
            tab.original_address.as_deref()
        } else if !tab.address.trim().is_empty() {
            Some(tab.address.as_str())
        } else {
            None
        };
        let dup = self.create_tab(address, true, tab.is_private, true);
        if let Some(dup_tab) = self.tabs.iter_mut().find(|t| t.id == dup) {
            dup_tab.zoom_percent = tab.zoom_percent;
        }
        self.update_chrome();
        Some(dup)
    }

    /// Mirrors `ReloadTab(BrowserTab)` (L3607-L3614).
    pub fn reload_tab(&mut self, tab_id: Guid) {
        let Some(tab) = self.tab_by_id(tab_id).cloned() else {
            return;
        };
        if tab.is_pdf_view {
            if let Some(file) = tab.local_file {
                self.pending_effects
                    .push(UiEffect::OpenLocalFile { tab_id, file });
            } else if let Some(src) = tab.pdf_source_address {
                self.pending_effects
                    .push(UiEffect::OpenPdf { tab_id, url: src });
            }
        } else if let Some(file) = tab.local_file {
            self.pending_effects
                .push(UiEffect::OpenLocalFile { tab_id, file });
        } else if !tab.address.trim().is_empty() {
            let stomp_url = self.resolve_stomp_url(&tab.address);
            self.pending_effects.push(UiEffect::NavigateWebView {
                tab_id,
                url: tab.address,
                stomp_url,
            });
        }
    }

    /// Mirrors `TogglePinnedTab(BrowserTab)` (L3616-L3626).
    pub fn toggle_pinned_tab(&mut self, tab_id: Guid) -> bool {
        let Some(idx) = self.tab_index(tab_id) else {
            return false;
        };
        let mut tab = self.tabs.remove(idx);
        tab.is_pinned = !tab.is_pinned;
        let is_pinned = tab.is_pinned;
        let insertion_index = self.tabs.iter().take_while(|c| c.is_pinned).count();
        self.tabs.insert(insertion_index, tab);
        self.tab_structure_version += 1;
        self.rebuild_tabs();
        self.update_session_snapshot();
        is_pinned
    }

    /// vibeOS extension: toggles audio mute state on a tab.
    pub fn toggle_muted_tab(&mut self, tab_id: Guid) -> bool {
        let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return false;
        };
        tab.is_muted = !tab.is_muted;
        let muted = tab.is_muted;
        self.rebuild_tabs();
        muted
    }

    /// Mirrors `CloseOtherTabs(BrowserTab)` (L3636-L3641).
    pub fn close_other_tabs(&mut self, keep_id: Guid) {
        if self.tab_index(keep_id).is_none() {
            return;
        }
        let to_close: Vec<Guid> = self
            .tabs
            .iter()
            .filter(|t| t.id != keep_id)
            .map(|t| t.id)
            .collect();
        for id in to_close {
            self.close_tab(id, true);
        }
        self.switch_tab(keep_id);
    }

    /// Mirrors `CloseTabsToRight(BrowserTab)` (L3643-L3649).
    pub fn close_tabs_to_right(&mut self, tab_id: Guid) {
        let Some(idx) = self.tab_index(tab_id) else {
            return;
        };
        let to_close: Vec<Guid> = self.tabs.iter().skip(idx + 1).map(|t| t.id).collect();
        for id in to_close {
            self.close_tab(id, true);
        }
        self.switch_tab(tab_id);
    }

    /// Mirrors `MoveTabToNewWindowAsync` (L3628-L3634).
    pub fn detach_tab_for_new_window(&mut self, tab_id: Guid) -> Option<WindowLaunchOptions> {
        if self.tabs.len() <= 1 {
            return None;
        }
        let tab = self.tab_by_id(tab_id)?.clone();
        let address = if tab.is_reading_view {
            tab.original_address
        } else if !tab.address.trim().is_empty() {
            Some(tab.address)
        } else {
            None
        };
        let options = WindowLaunchOptions {
            address: address.clone(),
            is_private: tab.is_private,
            file: tab.local_file.clone(),
        };
        self.pending_effects.push(UiEffect::OpenNewWindow {
            address,
            is_private: tab.is_private,
            file: tab.local_file,
        });
        self.close_tab(tab_id, false);
        Some(options)
    }

    /// Mirrors `CycleTab(int direction)` (L7405-L7410).
    pub fn cycle_tab(&mut self, direction: isize) {
        if self.tabs.len() < 2 {
            return;
        }
        let Some(current) = self.current_tab_id.and_then(|id| self.tab_index(id)) else {
            return;
        };
        let len = self.tabs.len() as isize;
        let next = ((current as isize + direction).rem_euclid(len)) as usize;
        let next_id = self.tabs[next].id;
        self.switch_tab(next_id);
    }

    /// Mirrors `ActivateNumberedTab(int index)` (L7412-L7417).
    pub fn activate_numbered_tab(&mut self, mut index: usize) {
        if self.tabs.is_empty() {
            return;
        }
        if index == 8 {
            index = self.tabs.len() - 1;
        }
        if let Some(tab) = self.tabs.get(index) {
            let id = tab.id;
            self.switch_tab(id);
        }
    }

    // =========================================================================
    // Set Tabs Aside & Tab Previews (L3261-L3315)
    // =========================================================================

    /// Mirrors `ShowSetAsideTabs_Click` (L3261-L3269).
    pub fn show_set_aside_tabs(&mut self) {
        if self.window_is_private {
            self.show_transient_status("Tabs set aside isn't available in an InPrivate window.");
            return;
        }
        self.chrome.active_hub = "setaside".to_string();
        self.chrome.side_pane_open = true;
        self.set_aside_tabs = self.store.load_set_aside_tabs();
        self.pending_effects.push(UiEffect::OpenHub {
            section: "setaside".to_string(),
        });
    }

    /// Mirrors `SetTabsAside_Click` (L3271-L3305).
    pub fn set_tabs_aside(&mut self) -> usize {
        if self.window_is_private {
            self.show_transient_status("Tabs set aside isn't available in an InPrivate window.");
            return 0;
        }
        if self.tabs.is_empty() {
            return 0;
        }
        if self.capturing_view_id.is_some() {
            self.show_transient_status(
                "Finish the current page capture, then set the tabs aside.",
            );
            return 0;
        }

        let batch: Vec<BrowserItem> = self
            .tabs
            .iter()
            .filter(|t| !t.is_private)
            .map(|tab| {
                let title = if tab.title.trim().is_empty() {
                    "New tab".to_string()
                } else {
                    tab.title.clone()
                };
                let url = if let Some(token) = tab.local_file_token.as_deref()
                    && !token.trim().is_empty()
                {
                    format!("legacyedge-file:{token}")
                } else if tab.address.trim().is_empty() {
                    "about:blank".to_string()
                } else {
                    tab.address.clone()
                };
                let mut item = BrowserItem::new(title, url);
                if let Some(icon) = &tab.icon_url {
                    item.icon_url = icon.clone();
                }
                item
            })
            .collect();
        let count = batch.len();
        self.set_aside_tabs = self.store.add_set_aside_tabs(batch);

        self.tab_preview_generation += 1;
        self.find_generation += 1;
        self.read_aloud_tab_id = None;
        self.chrome.read_aloud_bar_visible = false;
        self.page_context.tab_id = None;

        let ids: Vec<Guid> = self.tabs.iter().map(|t| t.id).collect();
        for id in ids {
            self.retire_webview(id);
        }
        self.tabs.clear();
        self.tab_structure_version += 1;
        self.current_tab_id = None;
        self.create_tab(None, true, false, true);
        self.show_transient_status("Tabs set aside.");
        count
    }

    /// Restores a single set-aside tab into a new tab and removes it from the aside store.
    pub fn restore_set_aside_tab(&mut self, item: &BrowserItem) -> Guid {
        self.set_aside_tabs = self.store.remove_set_aside_tab(item);
        let addr = if item.url.eq_ignore_ascii_case("about:blank") {
            None
        } else {
            Some(item.url.as_str())
        };
        self.create_tab(addr, true, false, true)
    }

    /// Restores all set-aside tabs into the current window and clears the aside collection.
    pub fn restore_all_set_aside_tabs(&mut self) -> Vec<Guid> {
        let items = self.store.load_set_aside_tabs();
        if items.is_empty() {
            return Vec::new();
        }
        self.store.clear_set_aside_tabs();
        self.set_aside_tabs.clear();
        let mut created = Vec::with_capacity(items.len());
        for (i, item) in items.iter().enumerate() {
            let addr = if item.url.eq_ignore_ascii_case("about:blank") {
                None
            } else {
                Some(item.url.as_str())
            };
            let id = self.create_tab(addr, i == 0, false, true);
            created.push(id);
        }
        created
    }

    /// Toggles the tab preview strip (`ShowTabs_Click`, L3307).
    pub fn toggle_tab_previews(&mut self) -> bool {
        self.chrome.tab_preview_bar_visible = !self.chrome.tab_preview_bar_visible;
        if self.chrome.tab_preview_bar_visible {
            self.tab_preview_generation += 1;
        }
        self.chrome.tab_preview_bar_visible
    }

    pub fn hide_tab_previews(&mut self) {
        self.chrome.tab_preview_bar_visible = false;
    }

    /// Stores a captured thumbnail bitmap on a tab.
    pub fn capture_tab_preview(&mut self, tab_id: Guid, preview: PreviewBitmap) -> bool {
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            tab.preview_image = Some(preview);
            true
        } else {
            false
        }
    }

    // =========================================================================
    // WebView Retirement, Capture Guard & Process Loss Recovery (L811-L973)
    // =========================================================================

    /// Mirrors `RetireWebView(BrowserTab)` (L833-L847).
    pub fn retire_webview(&mut self, tab_id: Guid) {
        self.find_highlighted_tabs.remove(&tab_id);
        let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        let Some(vid) = tab.view_id.take() else {
            return;
        };
        tab.view_generation += 1;
        if self.page_context.tab_id == Some(tab_id) {
            self.page_context.tab_id = None;
        }
        self.source_document_addresses.remove(&vid);
        if let Some(view) = self.webviews.get_mut(&vid) {
            view.visible = false;
            view.attached_to_host = false;
            view.stop();
        }
        self.retired_webviews.push(vid);
    }

    /// Mirrors `IsLiveWebView(tab, view, generation)` (L863-L867).
    pub fn is_live_webview(&self, tab_id: Guid, view_id: u64, generation: i32) -> bool {
        self.initialized
            && !self.page_unload_pending
            && self.tab_by_id(tab_id).is_some_and(|t| {
                t.view_generation == generation && t.view_id == Some(view_id)
            })
    }

    /// Mirrors `IsPageOperationLive(lifecycleGeneration)` (L869-L872).
    pub fn is_page_operation_live(&self, lifecycle_generation: i32) -> bool {
        self.initialized
            && !self.page_unload_pending
            && lifecycle_generation == self.page_lifecycle_generation
    }

    /// Mirrors `TryBeginWebViewCapture` (L874-L879).
    pub fn try_begin_webview_capture(&mut self, view_id: u64) -> bool {
        if !self.initialized || self.page_unload_pending || self.capturing_view_id.is_some() {
            return false;
        }
        self.capturing_view_id = Some(view_id);
        true
    }

    /// Mirrors `EndWebViewCapture` (L881-L908).
    pub fn end_webview_capture(&mut self, view_id: u64) {
        if self.capturing_view_id != Some(view_id) {
            return;
        }
        self.capturing_view_id = None;
        let deferred_close = self.deferred_tab_close.take();
        let deferred_switch = self.deferred_tab_switch.take();
        if self.page_unload_pending {
            self.complete_page_unload();
            return;
        }
        if let Some(close_id) = deferred_close
            && self.tab_index(close_id).is_some()
        {
            self.close_tab(close_id, true);
        } else if let Some(switch_id) = deferred_switch
            && self.tab_index(switch_id).is_some()
        {
            self.switch_tab(switch_id);
        }
    }

    /// Mirrors `WebView_SeparateProcessLost` (L910-L932).
    pub fn webview_separate_process_lost(&mut self, lost_view_id: u64) {
        if self.recovering_webview_process || self.find_tab_by_view(lost_view_id).is_none() {
            return;
        }
        self.recovering_webview_process = true;
        if self.read_aloud_tab_id.is_some() {
            self.read_aloud_tab_id = None;
            self.chrome.read_aloud_bar_visible = false;
        }
        if self.chrome.is_full_screen {
            self.chrome.is_full_screen = false;
        }

        let tab_ids: Vec<Guid> = self.tabs.iter().map(|t| t.id).collect();
        for id in &tab_ids {
            self.replace_lost_webview(*id);
        }
        for id in &tab_ids {
            self.restore_tab_after_webview_loss(*id);
        }
        self.update_chrome();
        self.rebuild_tabs();
        self.show_transient_status("Web content stopped unexpectedly. Your tabs were reloaded.");
        self.recovering_webview_process = false;
    }

    fn replace_lost_webview(&mut self, tab_id: Guid) {
        if self.tab_by_id(tab_id).and_then(|t| t.view_id).is_none() {
            return;
        }
        self.retire_webview(tab_id);
        let replacement_id = self.create_configured_webview();
        let is_current = self.current_tab_id == Some(tab_id);
        let is_pdf = if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            tab.view_id = Some(replacement_id);
            tab.is_loading = false;
            tab.preview_image = None;
            if tab.is_pdf_view {
                tab.pdf_return_needs_reload = true;
            }
            tab.is_pdf_view
        } else {
            false
        };
        if let Some(view) = self.webviews.get_mut(&replacement_id) {
            view.visible = is_current && !is_pdf;
            view.attached_to_host = is_current && !is_pdf;
        }
    }

    fn restore_tab_after_webview_loss(&mut self, tab_id: Guid) {
        let Some(tab) = self.tab_by_id(tab_id).cloned() else {
            return;
        };
        if tab.is_pdf_view {
            return;
        }
        if let Some(file) = tab.local_file {
            self.pending_effects
                .push(UiEffect::OpenLocalFile { tab_id, file });
            return;
        }
        let address = if tab.is_reading_view {
            tab.original_address.clone().unwrap_or_default()
        } else {
            tab.address.clone()
        };
        if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            t.is_reading_view = false;
            t.original_address = None;
        }
        if address.trim().is_empty() || address.eq_ignore_ascii_case("about:blank") {
            self.show_start_page(tab_id);
            return;
        }
        self.navigate(tab_id, &address);
    }

    pub fn find_tab_by_view(&self, view_id: u64) -> Option<Guid> {
        self.tabs
            .iter()
            .find(|t| t.view_id == Some(view_id))
            .map(|t| t.id)
    }

    // =========================================================================
    // Tab Strip Rebuild & Drag Reorder (L974-L1470)
    // =========================================================================

    /// Mirrors `RebuildTabs()` (L974-L1145).
    pub fn rebuild_tabs(&mut self) {
        if self.tab_drag.pointer_id.is_some() {
            if self.tab_structure_version == self.tab_drag.structure_version {
                self.tab_drag.rebuild_deferred = true;
                return;
            }
            self.end_tab_pointer_gesture(false, true, true, false);
        }

        self.tab_drag.rebuild_deferred = false;
        self.tab_deferred_rebuild_generation += 1;
        self.tab_headers.clear();

        let dark = self.is_dark_theme();
        let set_aside_w = if self.window_is_private {
            0.0
        } else {
            metrics::SET_ASIDE_CONTROLS_WIDTH
        };
        let available = (self.viewport_width
            - set_aside_w
            - 40.0
            - 40.0
            - self.caption_buttons_width
            - 80.0)
            .max(metrics::TAB_MIN_WIDTH);
        let pinned_count = self.tabs.iter().filter(|t| t.is_pinned).count();
        let regular_count = self.tabs.len().saturating_sub(pinned_count);
        let regular_available =
            (available - (pinned_count as f64 * metrics::PINNED_TAB_WIDTH)).max(metrics::TAB_MIN_WIDTH);
        let tab_width = (regular_available / regular_count.max(1) as f64)
            .clamp(metrics::TAB_MIN_WIDTH, metrics::TAB_MAX_WIDTH);

        let active_bg = if dark {
            RgbaColor::rgb(23, 23, 23)
        } else {
            RgbaColor::rgb(242, 242, 242)
        };
        let border_color = if dark {
            RgbaColor::rgba(255, 255, 255, 90)
        } else {
            RgbaColor::rgba(0, 0, 0, 65)
        };
        let chrome_text = if dark {
            RgbaColor::rgb(255, 255, 255)
        } else {
            RgbaColor::rgb(27, 27, 27)
        };
        let hover_bg = if dark {
            RgbaColor::rgb(51, 51, 51)
        } else {
            RgbaColor::rgb(218, 218, 218)
        };

        for tab in &self.tabs {
            let is_active = self.current_tab_id == Some(tab.id);
            let inactive_private = tab.is_private && !is_active;
            let text_color = if inactive_private {
                RgbaColor::rgb(255, 255, 255)
            } else {
                chrome_text
            };
            let title_base = if tab.title.is_empty() {
                "New tab"
            } else {
                tab.title.as_str()
            };
            let title_display = if tab.is_private {
                format!("InPrivate  {title_base}")
            } else {
                title_base.to_string()
            };
            let tooltip = if tab.address.trim().is_empty() {
                title_base.to_string()
            } else {
                tab.address.clone()
            };
            let automation_name = if is_active {
                format!("Selected tab, {title_base}")
            } else {
                format!("Tab, {title_base}")
            };
            let item_hover = if tab.is_private && !dark {
                RgbaColor::rgb(103, 72, 123)
            } else {
                hover_bg
            };
            let drop_cue_side = if self.tab_drag.cue_tab_id == Some(tab.id) {
                self.tab_drag.cue_side
            } else {
                None
            };

            self.tab_headers.push(TabHeaderSpec {
                tab_id: tab.id,
                width: if tab.is_pinned {
                    metrics::PINNED_TAB_WIDTH
                } else {
                    tab_width
                },
                height: metrics::TITLE_BAR_HEIGHT,
                is_active,
                is_pinned: tab.is_pinned,
                is_private: tab.is_private,
                is_muted: tab.is_muted,
                title_display,
                tooltip,
                automation_name,
                fallback_glyph: if tab.is_pdf_view {
                    glyphs::PDF_DOC.to_string()
                } else {
                    glyphs::GLOBE.to_string()
                },
                icon_url: tab.icon_url.clone(),
                show_close_button: !tab.is_pinned,
                background: if is_active {
                    active_bg
                } else {
                    RgbaColor::rgba(0, 0, 0, 0)
                },
                hover_background: item_hover,
                text_color,
                border_color,
                drop_cue_side,
            });
        }
    }

    /// Mirrors `TabHeader_Tapped` (L1147-L1160).
    pub fn tab_header_tapped(&mut self, tab_id: Guid) {
        if self.tab_drag.suppress_tap_for == Some(tab_id) {
            self.tab_drag.suppress_tap_for = None;
            self.tab_tap_suppression_generation += 1;
            return;
        }
        self.switch_tab(tab_id);
    }

    /// Mirrors `TabHeader_PointerPressed` (L1162-L1202).
    #[allow(clippy::too_many_arguments)]
    pub fn tab_header_pointer_pressed(
        &mut self,
        tab_id: Guid,
        pointer_id: u32,
        is_middle_button: bool,
        is_left_button: bool,
        inside_close_button: bool,
        scroller_x: f64,
        scroller_y: f64,
    ) -> bool {
        let Some(idx) = self.tab_index(tab_id) else {
            return false;
        };
        if is_middle_button {
            if self.tab_drag.pointer_id.is_none() {
                self.close_tab(tab_id, true);
                return true;
            }
            return false;
        }
        if self.tab_drag.pointer_id.is_some() || !is_left_button || inside_close_button {
            return false;
        }
        self.tab_drag.pointer_id = Some(pointer_id);
        self.tab_drag.tab_id = Some(tab_id);
        self.tab_drag.press_content_x = self.tab_drag.scroller_horizontal_offset + scroller_x;
        self.tab_drag.press_y = scroller_y;
        self.tab_drag.last_scroller_x = scroller_x;
        self.tab_drag.last_y = scroller_y;
        self.tab_drag.target_index = idx as isize;
        self.tab_drag.structure_version = self.tab_structure_version;
        self.tab_drag.active = false;
        true
    }

    /// Mirrors `TabHeader_PointerMoved` (L1204-L1235).
    pub fn tab_header_pointer_moved(
        &mut self,
        pointer_id: u32,
        is_left_button_pressed: bool,
        scroller_x: f64,
        scroller_y: f64,
    ) -> bool {
        if self.tab_drag.pointer_id != Some(pointer_id) {
            return false;
        }
        if !is_left_button_pressed {
            self.end_tab_pointer_gesture(false, self.tab_drag.active, true, true);
            return false;
        }
        self.tab_drag.last_scroller_x = scroller_x;
        self.tab_drag.last_y = scroller_y;
        let content_x = self.tab_drag.scroller_horizontal_offset + scroller_x;
        if !self.tab_drag.active
            && (content_x - self.tab_drag.press_content_x).abs() < 8.0
            && (scroller_y - self.tab_drag.press_y).abs() < 8.0
        {
            return false;
        }
        if !self.tab_drag.active {
            self.tab_drag.active = true;
        }
        if !self.update_tab_drag_from_last_pointer() {
            self.end_tab_pointer_gesture(false, true, true, true);
            return false;
        }
        true
    }

    /// Mirrors `TabHeader_PointerReleased` (L1237-L1256).
    pub fn tab_header_pointer_released(
        &mut self,
        pointer_id: u32,
        scroller_x: f64,
        scroller_y: f64,
    ) -> bool {
        if self.tab_drag.pointer_id != Some(pointer_id) {
            return false;
        }
        let was_drag = self.tab_drag.active;
        if was_drag {
            self.tab_drag.last_scroller_x = scroller_x;
            self.tab_drag.last_y = scroller_y;
            if !self.update_tab_drag_from_last_pointer() {
                self.end_tab_pointer_gesture(false, true, true, true);
                return true;
            }
        }
        self.end_tab_pointer_gesture(was_drag, was_drag, true, true);
        was_drag
    }

    /// Mirrors `TabHeader_PointerCanceled` / `PointerCaptureLost` (L1258-L1268).
    pub fn tab_header_pointer_canceled(&mut self, pointer_id: u32) {
        if self.tab_drag.pointer_id != Some(pointer_id) {
            return;
        }
        self.end_tab_pointer_gesture(false, true, false, true);
    }

    fn update_tab_drag_from_last_pointer(&mut self) -> bool {
        let Some(drag_tab_id) = self.tab_drag.tab_id else {
            return false;
        };
        if !self.tab_drag.active
            || self.tab_structure_version != self.tab_drag.structure_version
            || self.tab_index(drag_tab_id).is_none()
        {
            return false;
        }

        let content_x = self.tab_drag.scroller_horizontal_offset + self.tab_drag.last_scroller_x;
        self.tab_drag.translate_x = content_x - self.tab_drag.press_content_x;
        self.tab_drag.cue_tab_id = None;
        self.tab_drag.cue_side = None;

        let pinned = self.tab_by_id(drag_tab_id).is_some_and(|t| t.is_pinned);
        let mut cursor_x = 0.0;
        let mut peers: Vec<(Guid, f64, f64)> = Vec::new();
        for header in &self.tab_headers {
            if header.tab_id != drag_tab_id && header.is_pinned == pinned {
                peers.push((header.tab_id, cursor_x, header.width));
            }
            cursor_x += header.width;
        }

        let mut slot = 0usize;
        for &(_, origin_x, width) in &peers {
            if content_x > origin_x + (width / 2.0) {
                slot += 1;
            }
        }

        let group_start = if pinned {
            0
        } else {
            self.tabs.iter().filter(|t| t.is_pinned).count()
        };
        self.tab_drag.target_index = (group_start + slot) as isize;
        if !peers.is_empty() {
            let (cue_id, side) = if slot < peers.len() {
                (peers[slot].0, DropCueSide::Left)
            } else {
                (peers[peers.len() - 1].0, DropCueSide::Right)
            };
            self.tab_drag.cue_tab_id = Some(cue_id);
            self.tab_drag.cue_side = Some(side);
        }

        self.update_tab_drag_auto_scroll_direction();
        true
    }

    fn update_tab_drag_auto_scroll_direction(&mut self) {
        let mut direction = 0;
        if self.tab_drag.active
            && self.tab_drag.scroller_scrollable_width > 0.0
            && self.tab_drag.last_y >= -20.0
            && self.tab_drag.last_y <= self.tab_drag.scroller_actual_height + 20.0
        {
            if self.tab_drag.last_scroller_x < 28.0 && self.tab_drag.scroller_horizontal_offset > 0.5
            {
                direction = -1;
            } else if self.tab_drag.last_scroller_x > self.tab_drag.scroller_actual_width - 28.0
                && self.tab_drag.scroller_horizontal_offset
                    < self.tab_drag.scroller_scrollable_width - 0.5
            {
                direction = 1;
            }
        }
        self.tab_drag.scroll_direction = direction;
    }

    /// Mirrors `TabDragAutoScrollTimer_Tick` (L1333-L1353).
    pub fn tab_drag_auto_scroll_tick(&mut self) {
        if !self.tab_drag.active
            || self.tab_drag.scroll_direction == 0
            || self.tab_structure_version != self.tab_drag.structure_version
        {
            if self.tab_drag.pointer_id.is_some()
                && self.tab_structure_version != self.tab_drag.structure_version
            {
                self.end_tab_pointer_gesture(false, true, true, true);
            }
            return;
        }
        let next = (self.tab_drag.scroller_horizontal_offset
            + (self.tab_drag.scroll_direction as f64 * 12.0))
            .clamp(0.0, self.tab_drag.scroller_scrollable_width);
        if (next - self.tab_drag.scroller_horizontal_offset).abs() < 0.5 {
            self.tab_drag.scroll_direction = 0;
            return;
        }
        self.tab_drag.scroller_horizontal_offset = next;
        let _ = self.update_tab_drag_from_last_pointer();
    }

    /// Mirrors `EndTabPointerGesture` (L1361-L1420).
    pub fn end_tab_pointer_gesture(
        &mut self,
        commit: bool,
        consume_tap: bool,
        _release_capture: bool,
        allow_rebuild: bool,
    ) {
        if self.tab_drag.pointer_id.is_none() {
            if !allow_rebuild {
                self.tab_drag.rebuild_deferred = false;
                self.tab_deferred_rebuild_generation += 1;
            }
            return;
        }

        let tab_id = self.tab_drag.tab_id;
        let target_index = self.tab_drag.target_index;
        let structure_version = self.tab_drag.structure_version;
        let was_drag = self.tab_drag.active;

        self.tab_drag.scroll_direction = 0;
        self.tab_drag.cue_tab_id = None;
        self.tab_drag.cue_side = None;
        self.tab_drag.pointer_id = None;
        self.tab_drag.tab_id = None;
        self.tab_drag.translate_x = 0.0;
        self.tab_drag.target_index = -1;
        self.tab_drag.active = false;

        if consume_tap && let Some(id) = tab_id {
            self.tab_drag.suppress_tap_for = Some(id);
            self.tab_tap_suppression_generation += 1;
        }

        if !allow_rebuild {
            self.tab_drag.rebuild_deferred = false;
            self.tab_deferred_rebuild_generation += 1;
            return;
        }

        if commit
            && was_drag
            && let Some(id) = tab_id
            && structure_version == self.tab_structure_version
            && self.tab_index(id).is_some()
        {
            self.commit_tab_reorder(id, target_index);
            return;
        }

        if was_drag || self.tab_drag.rebuild_deferred {
            self.rebuild_tabs();
        }
    }

    /// Mirrors `CommitTabReorder(BrowserTab, int finalIndex)` (L1422-L1440).
    pub fn commit_tab_reorder(&mut self, tab_id: Guid, final_index: isize) {
        if let Some(old_index) = self.tab_index(tab_id) {
            let is_pinned = self.tabs[old_index].is_pinned;
            let pinned_count = self.tabs.iter().filter(|c| c.is_pinned).count();
            let minimum = if is_pinned { 0 } else { pinned_count };
            let maximum = if is_pinned {
                pinned_count.saturating_sub(1)
            } else {
                self.tabs.len().saturating_sub(1)
            };
            let clamped = final_index.clamp(minimum as isize, maximum as isize) as usize;
            if clamped != old_index {
                let tab = self.tabs.remove(old_index);
                self.tabs.insert(clamped, tab);
                self.tab_structure_version += 1;
                self.update_session_snapshot();
            }
        }
        self.rebuild_tabs();
    }

    // =========================================================================
    // Navigation & Stomp Proxy Routing (L1472-L1776)
    // =========================================================================

    /// Routes `http://` and `https://` URLs through `StompConfig::encode_url`,
    /// leaving internal `about:`, `edge:`, `view-source:`, and `legacyedge-file:`
    /// schemes direct.
    pub fn resolve_stomp_url(&self, normalized_url: &str) -> Option<String> {
        if is_web_address(normalized_url) {
            Some(self.stomp.encode_url(normalized_url))
        } else {
            None
        }
    }

    /// Mirrors `Navigate(BrowserTab, string input)` (L1472-L1521).
    pub fn navigate(&mut self, tab_id: Guid, input: &str) {
        if self.tab_index(tab_id).is_none() {
            return;
        }
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            tab.navigation_generation += 1;
            if tab.is_reading_view {
                tab.is_reading_view = false;
                tab.original_address = None;
            }
        }
        self.close_omnibox_popup(false, true);

        let requested = input.trim();
        if let Some(token) = strip_prefix_ignore_ascii_case(requested, "legacyedge-file:") {
            self.pending_effects.push(UiEffect::OpenStoredFile {
                tab_id,
                token: token.to_string(),
            });
            return;
        }

        let normalized = self.normalize_address(requested);
        if normalized.eq_ignore_ascii_case("about:blank")
            || normalized.eq_ignore_ascii_case("edge://newtab")
            || normalized.eq_ignore_ascii_case("about:start")
        {
            self.show_start_page(tab_id);
            return;
        }

        if let Some(source_target) = strip_prefix_ignore_ascii_case(&normalized, "view-source:") {
            self.pending_effects.push(UiEffect::ViewSource {
                tab_id,
                url: source_target.to_string(),
            });
            return;
        }

        if looks_like_pdf(&normalized, None) {
            if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                tab.clear_local_file_state();
            }
            self.pending_effects.push(UiEffect::OpenPdf {
                tab_id,
                url: normalized,
            });
            return;
        }

        let view_id = if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            tab.clear_pdf_state();
            tab.clear_local_file_state();
            tab.view_id
        } else {
            None
        };

        let stomp_url = self.resolve_stomp_url(&normalized);
        if let Some(vid) = view_id
            && let Some(view) = self.webviews.get_mut(&vid)
        {
            view.navigate(normalized.clone(), stomp_url.clone());
        }
        self.pending_effects.push(UiEffect::NavigateWebView {
            tab_id,
            url: normalized,
            stomp_url,
        });
    }

    /// Mirrors `NormalizeAddress(string input)` (L1523-L1536), extended with
    /// `edge:` internal scheme support.
    pub fn normalize_address(&self, input: &str) -> String {
        let value = input.trim();
        if value.is_empty() {
            return "about:blank".to_string();
        }
        if strip_prefix_ignore_ascii_case(value, "view-source:").is_some() {
            return value.to_string();
        }
        if let Some(scheme) = extract_uri_scheme(value)
            && (value.contains("://")
                || matches!(
                    scheme.as_str(),
                    "about" | "edge" | "mailto" | "tel" | "data" | "javascript"
                ))
        {
            return value.to_string();
        }
        if !value.contains(' ')
            && (value.contains('.')
                || value.len() >= 9 && value[..9].eq_ignore_ascii_case("localhost"))
        {
            return format!("http://{value}");
        }
        let template = self.store.search_template();
        let encoded = percent_encode_query(value);
        if template.contains("{0}") {
            template.replace("{0}", &encoded)
        } else {
            format!("{template}{encoded}")
        }
    }

    /// Mirrors `WebView_NavigationStarting` (L1538-L1590).
    pub fn webview_navigation_starting(&mut self, view_id: u64, uri: Option<&str>) {
        let Some(tab_id) = self.find_tab_by_view(view_id) else {
            return;
        };
        if self.read_aloud_tab_id == Some(tab_id) && self.chrome.read_aloud_bar_visible {
            self.read_aloud_tab_id = None;
            self.chrome.read_aloud_bar_visible = false;
        }
        self.find_highlighted_tabs.remove(&tab_id);
        if self.current_tab_id == Some(tab_id) && self.chrome.find_bar_visible {
            self.find_generation += 1;
            self.find_query.clear();
            self.find_match_count = 0;
            self.find_match_index = 0;
            self.find_match_count_truncated = false;
            self.chrome.find_count_text = "0 of 0".to_string();
        }

        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            tab.navigation_generation += 1;
            tab.preview_image = None;
            tab.is_loading = true;
            tab.last_navigation_succeeded = false;
            tab.has_page_scroll_metrics = false;
            tab.page_scroll_bar_visible = false;

            if let Some(raw_uri) = uri {
                if tab.local_file.is_some() {
                    tab.clear_local_file_state();
                }
                if tab.is_reading_view {
                    tab.is_reading_view = false;
                    tab.original_address = None;
                }
                let is_source_doc = extract_uri_scheme(raw_uri)
                    .is_some_and(|s| s == "ms-local-stream")
                    && self.source_document_addresses.contains_key(&view_id);
                let next_address = if is_source_doc {
                    self.source_document_addresses
                        .get(&view_id)
                        .cloned()
                        .unwrap_or_else(|| raw_uri.to_string())
                } else {
                    self.source_document_addresses.remove(&view_id);
                    raw_uri.to_string()
                };
                if !tab.address.eq_ignore_ascii_case(&next_address) {
                    tab.previous_address = Some(tab.address.clone());
                    tab.previous_title = Some(tab.title.clone());
                }
                tab.address = next_address;
            }
        }

        self.update_session_snapshot();
        if self.current_tab_id == Some(tab_id) {
            self.cancel_page_scroll_interaction();
            self.hide_page_scroll_bar();
            self.update_chrome();
        }
        self.rebuild_tabs();
    }

    /// Mirrors `WebView_NavigationCompleted` (L1592-L1634).
    pub fn webview_navigation_completed(
        &mut self,
        view_id: u64,
        is_success: bool,
        document_title: Option<&str>,
        icon_url: Option<&str>,
        error_status: Option<WebErrorStatus>,
    ) {
        let Some(tab_id) = self.find_tab_by_view(view_id) else {
            return;
        };
        let mut record_history_entry: Option<(String, String, Option<String>)> = None;

        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            tab.is_loading = false;
            tab.last_navigation_succeeded = is_success;
            if is_success {
                let resolved_title = document_title
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| tab.local_file.as_ref().map(|f| f.name.clone()))
                    .unwrap_or_else(|| host_label(&tab.address));
                tab.title = resolved_title;
                tab.icon_url = icon_url
                    .map(str::to_string)
                    .or_else(|| default_favicon_for(&tab.address));
                if let Some(view) = self.webviews.get_mut(&view_id) {
                    view.document_title = tab.title.clone();
                    view.context_hook_installed = true;
                }
                if !tab.is_private && !tab.is_reading_view && is_web_address(&tab.address) {
                    record_history_entry =
                        Some((tab.title.clone(), tab.address.clone(), tab.icon_url.clone()));
                }
            } else {
                tab.title = "Page unavailable".to_string();
                tab.has_page_scroll_metrics = true;
                tab.page_scroll_bar_visible = false;
                tab.page_scroll_maximum = 0.0;
                tab.page_scroll_viewport = 0.0;
                tab.page_scroll_offset = 0.0;
            }
        }

        if let Some((title, url, icon)) = record_history_entry {
            self.add_history(&title, &url, icon.as_deref());
        } else if !is_success {
            if self.current_tab_id == Some(tab_id) {
                self.hide_page_scroll_bar();
            }
            let status_label = error_status
                .map(|s| format!("{s:?}"))
                .unwrap_or_else(|| "Unknown".to_string());
            self.show_transient_status(&format!("This page could not be loaded: {status_label}"));
        }

        if self.current_tab_id == Some(tab_id) {
            self.update_chrome();
        }
        self.rebuild_tabs();
    }

    /// Mirrors `WebView_NewWindowRequested` (L1654-L1659).
    pub fn webview_new_window_requested(&mut self, view_id: u64, uri: Option<&str>) -> Guid {
        let parent_private = self
            .find_tab_by_view(view_id)
            .and_then(|id| self.tab_by_id(id))
            .is_some_and(|t| t.is_private);
        self.create_tab(uri, true, parent_private, true)
    }

    /// Mirrors `WebView_PermissionRequested` (L1661-L1681).
    pub fn webview_permission_requested(&mut self, view_id: u64, uri: Option<&str>, permission: &str) {
        let Some(tab_id) = self.find_tab_by_view(view_id) else {
            return;
        };
        let host = uri
            .and_then(extract_uri_host)
            .unwrap_or_else(|| "This site".to_string());
        self.pending_effects.push(UiEffect::PromptPermission {
            tab_id,
            host,
            permission: permission.to_string(),
        });
    }

    /// Mirrors `WebView_UnsupportedUriSchemeIdentified` (L1683-L1726).
    pub fn webview_unsupported_uri_scheme_identified(&mut self, view_id: u64, uri: &str) {
        let scheme = extract_uri_scheme(uri).unwrap_or_default();
        if scheme == "legacyedge"
            && extract_uri_host(uri).is_some_and(|h| h == "newtab")
        {
            if let Some(tab_id) = self.find_tab_by_view(view_id)
                && self.tab_by_id(tab_id).is_some_and(|t| !t.is_private)
            {
                let mode = uri
                    .split("://newtab")
                    .nth(1)
                    .unwrap_or("")
                    .trim_matches('/');
                if matches!(mode, "TopSitesAndSuggestedContent" | "TopSites" | "Blank") {
                    self.store.set_new_tab_mode(mode);
                    self.show_start_page(tab_id);
                    let msg = match mode {
                        "Blank" => "New tabs will be blank.",
                        "TopSites" => "New tabs will show top sites.",
                        _ => "New tabs will show top sites and suggested content.",
                    };
                    self.show_transient_status(msg);
                }
            }
            return;
        }

        if matches!(
            scheme.as_str(),
            "file" | "javascript" | "data" | "about" | "ms-appx" | "ms-appdata" | "ms-settings" | "legacyedge"
        ) {
            self.show_transient_status("This page isn't allowed to open that protocol.");
            return;
        }

        let source_label = self
            .find_tab_by_view(view_id)
            .and_then(|id| self.tab_by_id(id))
            .and_then(|t| extract_uri_host(&t.address))
            .unwrap_or_else(|| "This page".to_string());
        self.pending_effects.push(UiEffect::PromptExternalProtocol {
            source_label,
            scheme,
            uri: uri.to_string(),
        });
    }

    /// Mirrors `WebView_UnviewableContentIdentified` (L1728-L1735).
    pub fn webview_unviewable_content_identified(
        &mut self,
        view_id: u64,
        uri: &str,
        media_type: Option<&str>,
    ) {
        if let Some(tab_id) = self.find_tab_by_view(view_id)
            && looks_like_pdf(uri, media_type)
        {
            self.pending_effects.push(UiEffect::OpenPdf {
                tab_id,
                url: uri.to_string(),
            });
            return;
        }
        self.pending_effects.push(UiEffect::DownloadUri {
            url: uri.to_string(),
        });
    }

    /// Mirrors `WebView_ContainsFullScreenElementChanged` (L1737-L1751).
    pub fn webview_contains_full_screen_element_changed(
        &mut self,
        view_id: u64,
        contains_full_screen: bool,
    ) {
        if let Some(view) = self.webviews.get_mut(&view_id) {
            view.contains_full_screen_element = contains_full_screen;
        }
        let Some(tab_id) = self.find_tab_by_view(view_id) else {
            return;
        };
        if self.current_tab_id != Some(tab_id) {
            return;
        }
        if contains_full_screen {
            self.hide_page_scroll_bar();
            self.chrome.is_full_screen = true;
        } else {
            self.chrome.is_full_screen = false;
            self.apply_cached_page_scroll_metrics(tab_id);
        }
    }

    /// Mirrors `WebView_LongRunningScriptDetected` (L1753-L1768).
    pub fn webview_long_running_script_detected(&mut self, view_id: u64, elapsed_seconds: f64) {
        if elapsed_seconds < 10.0 {
            return;
        }
        if let Some(tab_id) = self.find_tab_by_view(view_id) {
            self.pending_effects
                .push(UiEffect::PromptLongRunningScript { tab_id });
        }
    }

    // =========================================================================
    // Page ScrollBar & Context Menu (L1797-L2162)
    // =========================================================================

    /// Mirrors `ApplyPageScrollMetrics` (L1797-L1843).
    pub fn apply_page_scroll_metrics(
        &mut self,
        tab_id: Guid,
        scroll_bar_visible: bool,
        maximum: f64,
        viewport: f64,
        offset: f64,
    ) {
        let maximum = maximum.max(0.0);
        let viewport = viewport.max(0.0);
        let offset = offset.clamp(0.0, maximum);
        let Some((is_pdf, view_id)) = self.tabs.iter_mut().find(|t| t.id == tab_id).map(|t| {
            t.has_page_scroll_metrics = true;
            t.page_scroll_bar_visible = scroll_bar_visible;
            t.page_scroll_maximum = maximum;
            t.page_scroll_viewport = viewport;
            t.page_scroll_offset = offset;
            (t.is_pdf_view, t.view_id)
        }) else {
            return;
        };

        let view_active = view_id.and_then(|vid| self.webviews.get(&vid)).is_some_and(|v| {
            v.visible && v.attached_to_host && !v.contains_full_screen_element
        });
        if self.current_tab_id != Some(tab_id) || is_pdf || !view_active {
            if self.current_tab_id == Some(tab_id) {
                self.hide_page_scroll_bar();
            }
            return;
        }
        if !scroll_bar_visible || viewport < 1.0 {
            self.hide_page_scroll_bar();
            return;
        }

        self.chrome.page_scrollbar.visible = true;
        self.chrome.page_scrollbar.column_width = metrics::PAGE_SCROLLBAR_WIDTH;
        self.chrome.page_scrollbar.enabled = maximum >= 1.0;
        self.chrome.page_scrollbar.minimum = 0.0;
        self.chrome.page_scrollbar.maximum = maximum;
        self.chrome.page_scrollbar.viewport_size = viewport;
        self.chrome.page_scrollbar.large_change = (viewport * 0.9).max(40.0);
        if !self.chrome.page_scrollbar.thumb_tracking {
            self.chrome.page_scrollbar.value = offset;
        }
    }

    /// Mirrors `HidePageScrollBar` (L1845-L1854).
    pub fn hide_page_scroll_bar(&mut self) {
        self.cancel_page_scroll_interaction();
        self.chrome.page_scrollbar.visible = false;
        self.chrome.page_scrollbar.column_width = 0.0;
    }

    /// Mirrors `ApplyCachedPageScrollMetrics` (L1856-L1865).
    pub fn apply_cached_page_scroll_metrics(&mut self, tab_id: Guid) {
        if let Some(tab) = self.tab_by_id(tab_id)
            && !tab.is_pdf_view
            && tab.has_page_scroll_metrics
        {
            self.apply_page_scroll_metrics(
                tab_id,
                tab.page_scroll_bar_visible,
                tab.page_scroll_maximum,
                tab.page_scroll_viewport,
                tab.page_scroll_offset,
            );
            return;
        }
        self.hide_page_scroll_bar();
    }

    /// Mirrors `PageScrollBar_PointerWheelChanged` (L1874-L1884).
    pub fn page_scroll_bar_pointer_wheel(&mut self, mouse_wheel_delta: i32) -> bool {
        if mouse_wheel_delta == 0 || !self.chrome.page_scrollbar.visible {
            return false;
        }
        let notches = mouse_wheel_delta as f64 / 120.0;
        let sb = &mut self.chrome.page_scrollbar;
        let target = (sb.value - notches * sb.small_change * 3.0).clamp(sb.minimum, sb.maximum);
        sb.value = target;
        self.queue_page_scroll_request(target);
        true
    }

    /// Mirrors `QueuePageScrollRequest` (L1886-L1899).
    pub fn queue_page_scroll_request(&mut self, value: f64) {
        let Some(tab_id) = self.current_tab_id else {
            return;
        };
        let clamped = value.clamp(
            self.chrome.page_scrollbar.minimum,
            self.chrome.page_scrollbar.maximum,
        );
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
            if tab.is_pdf_view || tab.is_loading {
                return;
            }
            tab.page_scroll_offset = clamped;
        }
        self.pending_effects.push(UiEffect::ScrollWebView {
            tab_id,
            offset_y: clamped,
        });
    }

    pub fn cancel_page_scroll_interaction(&mut self) {
        self.chrome.page_scrollbar.thumb_tracking = false;
    }

    /// Mirrors `BuildPageContextMenu(WebView)` (L2005-L2064).
    pub fn build_page_context_menu(&self, can_paste: bool) -> Vec<ContextMenuItem> {
        let mut items = Vec::new();
        let has_selection = !self.page_context.selected_text.trim().is_empty();
        if self.page_context.is_editable {
            items.push(ContextMenuItem::action("undo", "Undo", true));
            items.push(ContextMenuItem::action("cut", "Cut", has_selection));
            items.push(ContextMenuItem::action("copy", "Copy", has_selection));
            items.push(ContextMenuItem::action("paste", "Paste", can_paste));
            items.push(ContextMenuItem::action("delete", "Delete", has_selection));
            items.push(ContextMenuItem::action("select_all", "Select all", true));
            items.push(ContextMenuItem::separator());
        }

        if is_web_address(&self.page_context.link_url) {
            items.push(ContextMenuItem::action(
                "open_link_tab",
                "Open link in new tab",
                true,
            ));
            items.push(ContextMenuItem::action(
                "open_link_window",
                "Open link in new window",
                true,
            ));
            items.push(ContextMenuItem::action(
                "open_link_private",
                "Open link in new InPrivate window",
                true,
            ));
            items.push(ContextMenuItem::action(
                "save_link",
                "Save link as",
                true,
            ));
            items.push(ContextMenuItem::action("copy_link", "Copy link", true));
            items.push(ContextMenuItem::separator());
        }

        if is_web_address(&self.page_context.image_url) {
            items.push(ContextMenuItem::action(
                "open_image",
                "Open picture in new tab",
                true,
            ));
            items.push(ContextMenuItem::action(
                "save_image",
                "Save picture as",
                true,
            ));
            items.push(ContextMenuItem::action(
                "copy_image",
                "Copy picture address",
                true,
            ));
            items.push(ContextMenuItem::separator());
        }

        if has_selection {
            let collapsed = self
                .page_context
                .selected_text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let preview = if collapsed.chars().count() > 34 {
                let prefix: String = collapsed.chars().take(34).collect();
                format!("{prefix}...")
            } else {
                collapsed
            };
            if !self.page_context.is_editable {
                items.push(ContextMenuItem::action("copy", "Copy", true));
            }
            items.push(ContextMenuItem::action(
                "search_selection",
                format!("Search the web for \"{preview}\""),
                true,
            ));
            items.push(ContextMenuItem::action(
                "read_aloud_selection",
                "Read aloud selection",
                true,
            ));
            items.push(ContextMenuItem::separator());
        }

        let context_tab = self
            .page_context
            .tab_id
            .and_then(|id| self.tab_by_id(id))
            .or_else(|| self.current_tab());
        let (can_back, can_forward, is_web) = context_tab
            .map(|t| {
                let v = t.view_id.and_then(|vid| self.webviews.get(&vid));
                (
                    v.is_some_and(|w| w.can_go_back()),
                    v.is_some_and(|w| w.can_go_forward()),
                    is_web_address(&t.address),
                )
            })
            .unwrap_or((false, false, false));

        items.push(ContextMenuItem::action("back", "Back", can_back));
        items.push(ContextMenuItem::action("forward", "Forward", can_forward));
        items.push(ContextMenuItem::action("refresh", "Refresh", true));
        items.push(ContextMenuItem::separator());
        items.push(ContextMenuItem::action(
            "save_page",
            "Save page as",
            is_web,
        ));
        items.push(ContextMenuItem::action("print", "Print", true));
        items.push(ContextMenuItem::action("read_aloud", "Read aloud", true));
        if !self.page_context.is_editable {
            items.push(ContextMenuItem::action("select_all", "Select all", true));
        }
        items.push(ContextMenuItem::action(
            "view_source",
            "View source",
            is_web,
        ));
        items
    }

    /// Mirrors `BuildTabContextMenu(BrowserTab)` (L3563-L3578), plus Mute/Unmute.
    pub fn build_tab_context_menu(&self, tab_id: Guid) -> Vec<ContextMenuItem> {
        let idx = self.tab_index(tab_id);
        let exists = idx.is_some();
        let tab = idx.map(|i| &self.tabs[i]);
        let pinned_label = if tab.is_some_and(|t| t.is_pinned) {
            "Unpin tab"
        } else {
            "Pin tab"
        };
        let mute_label = if tab.is_some_and(|t| t.is_muted) {
            "Unmute tab"
        } else {
            "Mute tab"
        };
        let has_right = idx.is_some_and(|i| i + 1 < self.tabs.len());

        vec![
            ContextMenuItem::action("reload_tab", "Reload tab", exists),
            ContextMenuItem::action("duplicate_tab", "Duplicate tab", exists),
            ContextMenuItem::action("pin_tab", pinned_label, exists),
            ContextMenuItem::action("mute_tab", mute_label, exists),
            ContextMenuItem::action(
                "move_tab_window",
                "Move tab to new window",
                self.tabs.len() > 1,
            ),
            ContextMenuItem::separator(),
            ContextMenuItem::action("close_tab", "Close tab", exists),
            ContextMenuItem::action(
                "close_other_tabs",
                "Close other tabs",
                self.tabs.len() > 1,
            ),
            ContextMenuItem::action("close_tabs_right", "Close tabs to the right", has_right),
            ContextMenuItem::separator(),
            ContextMenuItem::action(
                "reopen_closed_tab",
                "Reopen closed tab",
                !self.closed_tabs.is_empty(),
            ),
        ]
    }

    // =========================================================================
    // Chrome Sync, History & Favorites Bar (L2164-L2359)
    // =========================================================================

    /// Mirrors `UpdateChrome()` (L2164-L2198).
    pub fn update_chrome(&mut self) {
        let Some(tab) = self.current_tab().cloned() else {
            return;
        };
        let view = tab.view_id.and_then(|vid| self.webviews.get(&vid));
        let is_pdf = tab.is_pdf_view;
        self.chrome.back_enabled = is_pdf || view.is_some_and(|v| v.can_go_back());
        self.chrome.forward_enabled = !is_pdf && view.is_some_and(|v| v.can_go_forward());
        self.chrome.refresh_glyph = if tab.is_loading && !is_pdf {
            glyphs::STOP.to_string()
        } else {
            glyphs::REFRESH.to_string()
        };
        self.chrome.loading_progress_visible = tab.is_loading;
        if !self.omnibox_editing {
            self.set_address_box_text(&tab.address);
        }

        if tab.local_file.is_some() {
            self.chrome.security_glyph = glyphs::LOCAL_FILE.to_string();
        } else {
            let is_https = extract_uri_scheme(&tab.address).is_some_and(|s| s == "https");
            self.chrome.security_glyph = if is_https && tab.last_navigation_succeeded {
                glyphs::LOCK.to_string()
            } else if is_https {
                glyphs::INFO.to_string()
            } else {
                glyphs::WARNING.to_string()
            };
        }

        let web_addr = is_web_address(&tab.address);
        let is_fav = self.is_favorite(&tab.address);
        self.chrome.reading_view_active = tab.is_reading_view;
        self.chrome.reading_view_enabled = !is_pdf && web_addr;
        self.chrome.favorite_is_saved = is_fav;
        self.chrome.favorite_glyph = if is_fav {
            glyphs::FAVORITE_SOLID.to_string()
        } else {
            glyphs::FAVORITE_OUTLINE.to_string()
        };
        self.chrome.security_enabled = tab.local_file.is_some() || !tab.address.trim().is_empty();
        self.chrome.favorite_enabled = web_addr;
        self.chrome.zoom_label = if is_pdf {
            format!("{}%", (tab.pdf_zoom * 100.0).round() as i32)
        } else {
            format!("{}%", tab.zoom_percent as i32)
        };
        self.apply_title_bar_theme(tab.is_private);
        let title_base = if tab.title.is_empty() {
            "New tab"
        } else {
            tab.title.as_str()
        };
        self.chrome.window_title = if tab.is_private {
            format!("{title_base} - InPrivate")
        } else {
            title_base.to_string()
        };
    }

    /// Mirrors `AddHistory(title, url, iconUrl)` (L2200-L2203).
    pub fn add_history(&mut self, title: &str, url: &str, icon_url: Option<&str>) {
        self.history = self.store.record_history(title, url, icon_url.unwrap_or(""));
    }

    /// Mirrors `IsFavorite(string address)` (L2212).
    pub fn is_favorite(&self, address: &str) -> bool {
        !address.trim().is_empty()
            && self
                .favorites
                .iter()
                .any(|item| item.url.eq_ignore_ascii_case(address))
    }

    /// Mirrors `RebuildFavoritesBar()` (L2214-L2310).
    pub fn rebuild_favorites_bar(&mut self) {
        self.favorites_bar_items.clear();
        for fav in &self.favorites {
            if !fav.folder.trim().is_empty() && !fav.folder.eq_ignore_ascii_case("FavoritesBar") {
                continue;
            }
            let mut title = if fav.title.trim().is_empty() {
                host_label(&fav.url)
            } else {
                fav.title.trim().to_string()
            };
            if title.trim().is_empty() || title.eq_ignore_ascii_case("New tab") {
                title = "Favorite".to_string();
            }
            let tooltip = if fav.url.trim().is_empty() {
                title.clone()
            } else {
                fav.url.clone()
            };
            self.favorites_bar_items.push(FavoritesBarItemSpec {
                automation_name: format!("Open favorite {title}"),
                title,
                url: fav.url.clone(),
                icon_url: if is_web_address(&fav.icon_url) {
                    Some(fav.icon_url.clone())
                } else {
                    None
                },
                tooltip,
                width: metrics::FAVORITES_ITEM_WIDTH,
                height: metrics::FAVORITES_BAR_HEIGHT,
            });
        }
    }

    /// Mirrors `NewTab_Click` (L2312-L2317).
    pub fn new_tab_click(&mut self) -> Guid {
        self.more_menu_open = false;
        let id = self.create_tab(None, true, false, true);
        self.focus_address_bar();
        id
    }

    /// Mirrors `Back_Click` (L2318-L2345).
    pub fn back_click(&mut self) {
        let Some(tab_id) = self.current_tab_id else {
            return;
        };
        let Some(tab) = self.tab_by_id(tab_id).cloned() else {
            return;
        };
        if tab.is_pdf_view {
            let return_addr = tab.pdf_return_address.clone();
            let return_to_start = return_addr.as_deref().unwrap_or("").trim().is_empty();
            let reload_return = tab.pdf_return_needs_reload;
            let was_local = tab.local_file_token.as_deref().is_some_and(|s| !s.trim().is_empty());
            if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                t.clear_pdf_state();
                if was_local {
                    t.clear_local_file_state();
                }
            }
            self.chrome.pdf_surface_visible = false;
            if return_to_start {
                self.show_start_page(tab_id);
                return;
            }
            if reload_return && let Some(addr) = return_addr {
                self.navigate(tab_id, &addr);
                return;
            }
            if let Some(vid) = tab.view_id
                && let Some(view) = self.webviews.get_mut(&vid)
            {
                view.visible = true;
            }
            self.update_chrome();
            self.rebuild_tabs();
            self.update_session_snapshot();
            return;
        }
        if let Some(vid) = tab.view_id
            && let Some(prev_url) = self.webviews.get_mut(&vid).and_then(|v| v.go_back())
        {
            let stomp_url = self.resolve_stomp_url(&prev_url);
            if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                t.address = prev_url.clone();
            }
            self.pending_effects.push(UiEffect::NavigateWebView {
                tab_id,
                url: prev_url,
                stomp_url,
            });
            self.update_chrome();
        }
    }

    /// Mirrors `Forward_Click` (L2346).
    pub fn forward_click(&mut self) {
        let Some(tab_id) = self.current_tab_id else {
            return;
        };
        let Some(tab) = self.tab_by_id(tab_id).cloned() else {
            return;
        };
        if tab.is_pdf_view {
            return;
        }
        if let Some(vid) = tab.view_id
            && let Some(next_url) = self.webviews.get_mut(&vid).and_then(|v| v.go_forward())
        {
            let stomp_url = self.resolve_stomp_url(&next_url);
            if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                t.address = next_url.clone();
            }
            self.pending_effects.push(UiEffect::NavigateWebView {
                tab_id,
                url: next_url,
                stomp_url,
            });
            self.update_chrome();
        }
    }

    /// Mirrors `Home_Click` (L2347).
    pub fn home_click(&mut self) {
        if let Some(tab_id) = self.current_tab_id {
            let home = self.store.home_page();
            self.navigate(tab_id, &home);
        }
    }

    /// Mirrors `Refresh_Click` (L2348-L2359).
    pub fn refresh_click(&mut self) {
        let Some(tab_id) = self.current_tab_id else {
            return;
        };
        let Some(tab) = self.tab_by_id(tab_id).cloned() else {
            return;
        };
        if tab.is_pdf_view {
            if !tab.is_loading {
                self.reload_tab(tab_id);
            }
        } else if tab.local_file.is_some() && !tab.is_loading {
            self.reload_tab(tab_id);
        } else if tab.is_loading {
            if let Some(vid) = tab.view_id
                && let Some(view) = self.webviews.get_mut(&vid)
            {
                view.stop();
            }
            if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                t.is_loading = false;
            }
            self.update_chrome();
        } else {
            self.reload_tab(tab_id);
        }
    }

    // =========================================================================
    // Omnibox & Autocomplete Ranking (L2361-L2650)
    // =========================================================================

    fn set_address_box_text(&mut self, text: &str) {
        self.suppress_omnibox_text_changed = true;
        self.chrome.address_box_text = text.to_string();
        self.suppress_omnibox_text_changed = false;
    }

    /// Mirrors `AddressBox_GotFocus` (L2421-L2430).
    pub fn address_box_got_focus(&mut self) {
        if self.chrome.side_pane_open && !self.hub_pinned {
            self.chrome.side_pane_open = false;
        }
        self.update_address_box_focus_colors(true);
        self.omnibox_editing = true;
        self.omnibox_original_text = self
            .current_tab()
            .map(|t| t.address.clone())
            .unwrap_or_default();
        self.omnibox_typed_text = self.chrome.address_box_text.clone();
        let current = self.chrome.address_box_text.clone();
        self.refresh_omnibox_suggestions(&current);
    }

    /// Mirrors `FocusAddressBar()` (L2432-L2440).
    pub fn focus_address_bar(&mut self) {
        self.pending_effects.push(UiEffect::FocusAddressBar);
        self.address_box_got_focus();
    }

    /// Mirrors `AddressBox_TextChanged` (L2442-L2447).
    pub fn address_box_text_changed(&mut self, new_text: &str) {
        self.chrome.address_box_text = new_text.to_string();
        if self.suppress_omnibox_text_changed || !self.omnibox_editing {
            return;
        }
        self.omnibox_typed_text = new_text.to_string();
        self.refresh_omnibox_suggestions(new_text);
    }

    /// Mirrors `AddressBox_LostFocus` (L2449-L2456).
    pub fn address_box_lost_focus(&mut self) {
        self.close_omnibox_popup(true, true);
        self.update_address_box_focus_colors(false);
    }

    /// Mirrors `UpdateAddressBoxFocusColors` (L2458-L2468).
    pub fn update_address_box_focus_colors(&mut self, focused: bool) {
        self.chrome.address_box_focused = focused;
        let dark = self.is_dark_theme();
        let dark_focused = dark && focused;
        self.chrome.address_box_foreground = if dark_focused || !dark {
            RgbaColor::rgb(27, 27, 27)
        } else {
            RgbaColor::rgb(255, 255, 255)
        };
        self.chrome.address_box_placeholder_foreground = if dark_focused {
            RgbaColor::rgb(95, 95, 95)
        } else if dark {
            RgbaColor::rgb(190, 190, 190)
        } else {
            RgbaColor::rgb(102, 102, 102)
        };
    }

    /// Mirrors `AddressBox_KeyDown` (L2361-L2419).
    pub fn address_box_key_down(
        &mut self,
        key: OmniboxKey,
        ctrl: bool,
        shift: bool,
        alt: bool,
    ) -> bool {
        match key {
            OmniboxKey::Down => {
                self.move_omnibox_selection(1);
                true
            }
            OmniboxKey::Up => {
                self.move_omnibox_selection(-1);
                true
            }
            OmniboxKey::Escape => {
                if self.chrome.omnibox_popup_open {
                    self.dismiss_omnibox_selection_preview();
                } else {
                    self.close_omnibox_popup(true, true);
                    self.pending_effects.push(UiEffect::FocusCurrentContent);
                }
                true
            }
            OmniboxKey::Delete => {
                if shift
                    && let Some(selected) = self.selected_omnibox_suggestion().cloned()
                    && selected.can_delete
                {
                    self.delete_history_suggestion(&selected);
                    return true;
                }
                false
            }
            OmniboxKey::Enter => {
                if !ctrl
                    && let Some(selected) = self.selected_omnibox_suggestion().cloned()
                {
                    self.activate_omnibox_suggestion(&selected);
                    return true;
                }
                let mut value = self.chrome.address_box_text.clone();
                if ctrl
                    && !value.trim().is_empty()
                    && !value.contains([' ', '/', ':', '.'])
                {
                    value = format!("www.{}.com", value.trim());
                }
                self.close_omnibox_popup(false, true);
                let is_priv = self.current_tab().is_some_and(|t| t.is_private);
                if alt {
                    self.create_tab(Some(&value), true, is_priv, true);
                } else if let Some(tab_id) = self.current_tab_id {
                    self.navigate(tab_id, &value);
                }
                self.pending_effects.push(UiEffect::FocusCurrentContent);
                true
            }
        }
    }

    pub fn selected_omnibox_suggestion(&self) -> Option<&OmniboxSuggestion> {
        let idx = self.chrome.omnibox_selected_index;
        if idx < 0 {
            None
        } else {
            self.omnibox_suggestions.get(idx as usize)
        }
    }

    pub fn move_omnibox_selection(&mut self, delta: isize) {
        let count = self.omnibox_suggestions.len() as isize;
        if count == 0 {
            self.chrome.omnibox_selected_index = -1;
            return;
        }
        let next = if self.chrome.omnibox_selected_index < 0 {
            if delta > 0 { 0 } else { count - 1 }
        } else {
            (self.chrome.omnibox_selected_index + delta).rem_euclid(count)
        };
        self.chrome.omnibox_selected_index = next;
        if let Some(item) = self.omnibox_suggestions.get(next as usize) {
            let preview = if item.kind == "search" {
                item.title.clone()
            } else {
                item.address.clone()
            };
            self.set_address_box_text(&preview);
        }
    }

    pub fn dismiss_omnibox_selection_preview(&mut self) {
        self.chrome.omnibox_popup_open = false;
        self.chrome.omnibox_selected_index = -1;
        let typed = self.omnibox_typed_text.clone();
        self.set_address_box_text(&typed);
    }

    pub fn close_omnibox_popup(&mut self, restore_address: bool, end_editing: bool) {
        self.chrome.omnibox_popup_open = false;
        self.chrome.omnibox_selected_index = -1;
        self.omnibox_suggestions.clear();
        if end_editing {
            self.omnibox_editing = false;
        }
        if restore_address {
            let addr = self
                .current_tab()
                .map(|t| t.address.clone())
                .unwrap_or_else(|| self.omnibox_original_text.clone());
            self.set_address_box_text(&addr);
        }
    }

    pub fn activate_omnibox_suggestion(&mut self, suggestion: &OmniboxSuggestion) {
        self.close_omnibox_popup(false, true);
        if suggestion.kind == "tab"
            && suggestion.tab_id != Guid::EMPTY
            && self.switch_tab(suggestion.tab_id)
        {
            self.pending_effects.push(UiEffect::FocusCurrentContent);
            return;
        }
        if let Some(tab_id) = self.current_tab_id {
            self.navigate(tab_id, &suggestion.address);
        }
        self.pending_effects.push(UiEffect::FocusCurrentContent);
    }

    pub fn delete_history_suggestion(&mut self, suggestion: &OmniboxSuggestion) {
        self.history = self
            .store
            .remove_history_urls(std::slice::from_ref(&suggestion.address));
        let typed = self.omnibox_typed_text.clone();
        self.refresh_omnibox_suggestions(&typed);
    }

    /// Mirrors `RefreshOmniboxSuggestions(string input)` (L2480-L2616).
    pub fn refresh_omnibox_suggestions(&mut self, input: &str) {
        if !self.omnibox_editing {
            self.omnibox_suggestions.clear();
            self.chrome.omnibox_popup_open = false;
            self.chrome.omnibox_selected_index = -1;
            return;
        }

        let query = input.trim();
        let mut candidates: Vec<OmniboxSuggestion> = Vec::new();
        let current_private = self.current_tab().is_some_and(|t| t.is_private);

        // 1. Open tabs (rank 30000+).
        for (index, tab) in self.tabs.iter().enumerate() {
            if Some(tab.id) == self.current_tab_id
                || tab.is_private != current_private
                || tab.address.trim().is_empty()
            {
                continue;
            }
            let score = score_omnibox_match(query, &tab.title, &tab.address);
            if score < 0 {
                continue;
            }
            let label = if tab.title.trim().is_empty() {
                host_label(&tab.address)
            } else {
                tab.title.clone()
            };
            candidates.push(OmniboxSuggestion {
                title: display_omnibox_address(&tab.address),
                detail: format!("Open tab - {}", tab.address),
                address: tab.address.clone(),
                glyph: glyphs::OPEN_TAB.to_string(),
                kind: "tab".to_string(),
                action_label: format!("{label} - Switch to tab"),
                tab_id: tab.id,
                rank: 30_000 + score - index as i32,
                can_delete: false,
            });
        }

        // 2. Favorites (rank 20000+).
        for (index, favorite) in self.favorites.iter().enumerate() {
            if favorite.url.trim().is_empty() {
                continue;
            }
            let score = score_omnibox_match(query, &favorite.title, &favorite.url);
            if score < 0 {
                continue;
            }
            candidates.push(OmniboxSuggestion {
                title: display_omnibox_address(&favorite.url),
                detail: format!("Favorite - {}", favorite.url),
                address: favorite.url.clone(),
                glyph: glyphs::FAVORITE_OUTLINE.to_string(),
                kind: "favorite".to_string(),
                action_label: if favorite.title.trim().is_empty() {
                    "Favorite".to_string()
                } else {
                    favorite.title.clone()
                },
                tab_id: Guid::EMPTY,
                rank: 20_000 + score - index as i32,
                can_delete: false,
            });
        }

        // 3. History (rank 10000+, skipped in InPrivate).
        if !current_private {
            for (index, item) in self.history.iter().enumerate() {
                if item.url.trim().is_empty() {
                    continue;
                }
                let score = score_omnibox_match(query, &item.title, &item.url);
                if score < 0 {
                    continue;
                }
                candidates.push(OmniboxSuggestion {
                    title: display_omnibox_address(&item.url),
                    detail: format!("History - {}", item.url),
                    address: item.url.clone(),
                    glyph: glyphs::HISTORY.to_string(),
                    kind: "history".to_string(),
                    action_label: if item.title.trim().is_empty() {
                        "History".to_string()
                    } else {
                        item.title.clone()
                    },
                    tab_id: Guid::EMPTY,
                    rank: 10_000 + score - index as i32,
                    can_delete: true,
                });
            }
        }

        // 4. Direct website input (rank 29000).
        let is_direct_input = looks_like_direct_address_input(query);
        if is_direct_input {
            let target = self.normalize_address(query);
            candidates.push(OmniboxSuggestion {
                title: query.to_string(),
                detail: target.clone(),
                address: target,
                glyph: glyphs::GLOBE.to_string(),
                kind: "website".to_string(),
                action_label: "Go to website".to_string(),
                tab_id: Guid::EMPTY,
                rank: 29_000,
                can_delete: false,
            });
        }

        candidates.sort_by(|a, b| {
            b.rank
                .cmp(&a.rank)
                .then_with(|| a.title.to_ascii_lowercase().cmp(&b.title.to_ascii_lowercase()))
        });

        let has_search_action = !query.is_empty() && self.store.show_search_suggestions();
        let search_action = if has_search_action {
            let template = self.store.search_template();
            let provider = search_provider_from_template(&template);
            let encoded = percent_encode_query(query);
            let search_url = if template.contains("{0}") {
                template.replace("{0}", &encoded)
            } else {
                format!("{template}{encoded}")
            };
            Some(OmniboxSuggestion {
                title: query.to_string(),
                detail: format!("Search the web for \"{query}\""),
                address: search_url,
                glyph: glyphs::SEARCH.to_string(),
                kind: "search".to_string(),
                action_label: format!("{provider} search"),
                tab_id: Guid::EMPTY,
                rank: 0,
                can_delete: false,
            })
        } else {
            None
        };

        self.omnibox_suggestions.clear();
        if let Some(ref sa) = search_action
            && !is_direct_input
        {
            self.omnibox_suggestions.push(sa.clone());
        }

        let result_limit = if has_search_action { 7 } else { 8 };
        let mut used_addresses: HashSet<String> = HashSet::new();
        let mut local_count = 0usize;
        for candidate in candidates {
            let key = omnibox_address_key(&candidate.address);
            if !key.is_empty() && !used_addresses.insert(key) {
                continue;
            }
            self.omnibox_suggestions.push(candidate);
            local_count += 1;
            if local_count >= result_limit {
                break;
            }
        }
        if let Some(sa) = search_action
            && is_direct_input
        {
            self.omnibox_suggestions.push(sa);
        }

        self.chrome.omnibox_selected_index = if !query.is_empty() && !self.omnibox_suggestions.is_empty()
        {
            0
        } else {
            -1
        };
        self.chrome.omnibox_popup_open = !self.omnibox_suggestions.is_empty();
    }

    pub fn show_transient_status(&mut self, message: &str) {
        self.chrome.status_message = Some(message.to_string());
    }

    pub fn clear_transient_status(&mut self) {
        self.chrome.status_message = None;
    }

    /// Updates download lists from `DownloadCoordinator` snapshots (L408, L539).
    pub fn apply_download_snapshots(&mut self, snapshots: Vec<DownloadItem>) {
        self.downloads = snapshots.clone();
        self.active_downloads = snapshots
            .iter()
            .filter(|d| d.is_active())
            .cloned()
            .collect();
        self.past_downloads = snapshots
            .into_iter()
            .filter(|d| !d.is_active() && d.state != LegacyDownloadState::Running)
            .collect();
    }
}

// =============================================================================
// Pure Helper Functions (1:1 ports of MainPage.xaml.cs static methods)
// =============================================================================

/// Exact title bar colors from `ApplyTitleBarTheme` (L327-L358).
pub fn compute_title_bar_theme(dark: bool, is_private: bool) -> TitleBarThemeColors {
    let title_bg = if is_private {
        if dark {
            RgbaColor::rgb(55, 35, 70)
        } else {
            RgbaColor::rgb(82, 48, 107)
        }
    } else if dark {
        RgbaColor::rgb(31, 31, 31)
    } else {
        RgbaColor::rgb(204, 204, 204)
    };
    let preview_bg = if is_private {
        if dark {
            RgbaColor::rgb(48, 31, 61)
        } else {
            RgbaColor::rgb(70, 40, 91)
        }
    } else {
        title_bg
    };
    let light_fg = dark || is_private;
    let foreground = if light_fg {
        RgbaColor::rgb(255, 255, 255)
    } else {
        RgbaColor::rgb(0, 0, 0)
    };
    let inactive_foreground = if light_fg {
        RgbaColor::rgba(255, 255, 255, 180)
    } else {
        RgbaColor::rgba(0, 0, 0, 150)
    };
    let hover_background = if is_private {
        if dark {
            RgbaColor::rgb(76, 49, 94)
        } else {
            RgbaColor::rgb(103, 72, 123)
        }
    } else if dark {
        RgbaColor::rgb(65, 65, 65)
    } else {
        RgbaColor::rgb(225, 225, 225)
    };
    let pressed_background = if dark {
        RgbaColor::rgb(80, 80, 80)
    } else {
        RgbaColor::rgb(184, 184, 184)
    };
    let preview_empty_foreground = if light_fg {
        RgbaColor::rgba(255, 255, 255, 220)
    } else {
        RgbaColor::rgb(90, 90, 90)
    };
    let _ = EDGE_BLUE;

    TitleBarThemeColors {
        requested_dark: light_fg,
        title_background: title_bg,
        preview_background: preview_bg,
        preview_empty_foreground,
        foreground,
        inactive_foreground,
        hover_background,
        pressed_background,
    }
}

/// Mirrors `IsWebAddress(string value)` (L7462).
pub fn is_web_address(value: &str) -> bool {
    matches!(
        extract_uri_scheme(value).as_deref(),
        Some("http" | "https")
    ) && value.contains("://")
}

/// Mirrors `HostLabel(string value)` (L7463).
pub fn host_label(value: &str) -> String {
    extract_uri_host(value).unwrap_or_else(|| "New tab".to_string())
}

/// Mirrors `LooksLikePdf(Uri, mediaType)` (L4621-L4626).
pub fn looks_like_pdf(url: &str, media_type: Option<&str>) -> bool {
    if let Some(mt) = media_type
        && mt.to_ascii_lowercase().contains("pdf")
    {
        return true;
    }
    let path_only = url.split(['?', '#']).next().unwrap_or("");
    path_only.to_ascii_lowercase().ends_with(".pdf")
}

/// Mirrors `ScoreOmniboxMatch(query, title, address)` (L2618-L2645).
pub fn score_omnibox_match(query: &str, title: &str, address: &str) -> i32 {
    if query.is_empty() {
        return 0;
    }
    let searchable = format!("{} {}", title.to_ascii_lowercase(), address.to_ascii_lowercase());
    let query_lower = query.to_ascii_lowercase();
    for token in query_lower.split_whitespace() {
        if !searchable.contains(token) {
            return -1;
        }
    }

    let addr_lower = address.to_ascii_lowercase();
    let title_lower = title.to_ascii_lowercase();
    let mut score = 0;

    if addr_lower == query_lower {
        score += 1600;
    } else if addr_lower.starts_with(&query_lower) {
        score += 900;
    } else if addr_lower.contains(&query_lower) {
        score += 450;
    }

    if title_lower == query_lower {
        score += 1400;
    } else if title_lower.starts_with(&query_lower) {
        score += 800;
    } else if title_lower.contains(&query_lower) {
        score += 350;
    }

    if let Some(host) = extract_uri_host(address) {
        if host == query_lower {
            score += 1200;
        } else if host.starts_with(&query_lower) {
            score += 700;
        }
    }
    score
}

/// Mirrors `LooksLikeDirectAddressInput(string input)` (L2647).
pub fn looks_like_direct_address_input(input: &str) -> bool {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.contains(' ') {
        return false;
    }
    if strip_prefix_ignore_ascii_case(trimmed, "view-source:").is_some()
        || strip_prefix_ignore_ascii_case(trimmed, "about:").is_some()
        || strip_prefix_ignore_ascii_case(trimmed, "edge:").is_some()
    {
        return true;
    }
    if trimmed.contains("://") && extract_uri_scheme(trimmed).is_some() {
        return true;
    }
    trimmed.contains('.')
        || (trimmed.len() >= 9 && trimmed[..9].eq_ignore_ascii_case("localhost"))
}

pub fn display_omnibox_address(address: &str) -> String {
    let trimmed = address.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    without_scheme.trim_end_matches('/').to_string()
}

fn omnibox_address_key(address: &str) -> String {
    address.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub fn search_provider_from_template(template: &str) -> &'static str {
    let lower = template.to_ascii_lowercase();
    if lower.contains("google.") {
        "Google"
    } else if lower.contains("duckduckgo.") {
        "DuckDuckGo"
    } else if lower.contains("bing.") {
        "Bing"
    } else {
        "Web"
    }
}

fn default_favicon_for(address: &str) -> Option<String> {
    if !is_web_address(address) {
        return None;
    }
    let scheme = extract_uri_scheme(address)?;
    let host = extract_uri_host(address)?;
    Some(format!("{scheme}://{host}/favicon.ico"))
}

/// Mirrors `EscapeJavaScript(string value)` (L7464).
pub fn escape_javascript(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace('\r', "\\r")
        .replace('\n', "\\n")
        .replace("</", "<\\/")
}

/// RFC 3986 query percent-encoding matching `Uri.EscapeDataString`.
pub fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3 / 2);
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

fn strip_prefix_ignore_ascii_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn loaded_controller() -> TabsAndNavigationController {
        let mut ctrl = TabsAndNavigationController::default();
        ctrl.page_loaded();
        ctrl.take_effects();
        ctrl
    }

    #[test]
    fn tab_lifecycle_create_switch_close_reopen_duplicate_pin_mute() {
        let mut ctrl = loaded_controller();
        assert_eq!(ctrl.tabs.len(), 1);
        let first_id = ctrl.tabs[0].id;

        let second_id = ctrl.create_tab(Some("https://example.com/docs"), true, false, true);
        let second_view = ctrl.tab_by_id(second_id).unwrap().view_id.unwrap();
        ctrl.webview_navigation_starting(second_view, Some("https://example.com/docs"));
        ctrl.webview_navigation_completed(
            second_view,
            true,
            Some("Example Docs"),
            None,
            None,
        );
        assert_eq!(ctrl.current_tab_id, Some(second_id));
        assert_eq!(ctrl.tab_by_id(second_id).unwrap().title, "Example Docs");

        // Pin moves tab to the pinned prefix partition.
        assert!(ctrl.toggle_pinned_tab(second_id));
        assert_eq!(ctrl.tabs[0].id, second_id);
        assert!(ctrl.tabs[0].is_pinned);

        // Mute toggles without disturbing order.
        assert!(ctrl.toggle_muted_tab(second_id));
        assert!(ctrl.tab_by_id(second_id).unwrap().is_muted);

        // Duplicate preserves address and zoom.
        ctrl.tabs[0].zoom_percent = 125.0;
        let dup_id = ctrl.duplicate_tab(second_id).expect("duplicate");
        assert_eq!(ctrl.tab_by_id(dup_id).unwrap().zoom_percent, 125.0);

        // Close remembers URL and Ctrl+Shift+T reopens it.
        ctrl.close_tab(second_id, true);
        assert_eq!(ctrl.closed_tabs.last().map(String::as_str), Some("https://example.com/docs"));
        let reopened = ctrl.reopen_closed_tab().expect("reopen");
        assert!(ctrl.tab_by_id(reopened).is_some());

        // Close other tabs keeps only the target tab.
        ctrl.close_other_tabs(first_id);
        assert_eq!(ctrl.tabs.len(), 1);
        assert_eq!(ctrl.current_tab_id, Some(first_id));
    }

    #[test]
    fn tab_drag_reorder_respects_pinned_partition_and_threshold() {
        let mut ctrl = loaded_controller();
        let t1 = ctrl.tabs[0].id;
        let t2 = ctrl.create_tab(Some("https://a.example"), false, false, true);
        let t3 = ctrl.create_tab(Some("https://b.example"), false, false, true);
        ctrl.rebuild_tabs();

        // Press t1 and drag right past t2 and t3.
        assert!(ctrl.tab_header_pointer_pressed(t1, 1, false, true, false, 20.0, 10.0));
        // Movement < 8px does not activate drag.
        assert!(!ctrl.tab_header_pointer_moved(1, true, 24.0, 10.0));
        assert!(!ctrl.tab_drag.active);

        // Movement >= 8px activates drag past all peers.
        assert!(ctrl.tab_header_pointer_moved(1, true, 650.0, 10.0));
        assert!(ctrl.tab_drag.active);
        assert!(ctrl.tab_header_pointer_released(1, 650.0, 10.0));

        assert_eq!(ctrl.tabs[0].id, t2);
        assert_eq!(ctrl.tabs[1].id, t3);
        assert_eq!(ctrl.tabs[2].id, t1);
    }

    #[test]
    fn set_tabs_aside_and_restore_roundtrip() {
        let mut ctrl = loaded_controller();
        let t1 = ctrl.tabs[0].id;
        let v1 = ctrl.tab_by_id(t1).unwrap().view_id.unwrap();
        ctrl.webview_navigation_starting(v1, Some("https://en.wikipedia.org/wiki/Rust"));
        ctrl.webview_navigation_completed(v1, true, Some("Rust"), None, None);

        let t2 = ctrl.create_tab(Some("https://example.org"), true, false, true);
        let v2 = ctrl.tab_by_id(t2).unwrap().view_id.unwrap();
        ctrl.webview_navigation_starting(v2, Some("https://example.org"));
        ctrl.webview_navigation_completed(v2, true, Some("Example"), None, None);

        let count = ctrl.set_tabs_aside();
        assert_eq!(count, 2);
        assert_eq!(ctrl.tabs.len(), 1);
        assert_eq!(ctrl.tabs[0].address, "");
        assert_eq!(ctrl.set_aside_tabs.len(), 2);

        let restored = ctrl.restore_all_set_aside_tabs();
        assert_eq!(restored.len(), 2);
        assert!(ctrl.set_aside_tabs.is_empty());
    }

    #[test]
    fn tab_previews_toggle_and_capture() {
        let mut ctrl = loaded_controller();
        let t1 = ctrl.tabs[0].id;
        assert!(ctrl.toggle_tab_previews());
        assert!(ctrl.chrome.tab_preview_bar_visible);
        assert!(ctrl.capture_tab_preview(
            t1,
            PreviewBitmap {
                width: 240,
                height: 120,
                data_uri: "data:image/png;base64,AAAA".to_string(),
            }
        ));
        assert!(ctrl.tab_by_id(t1).unwrap().preview_image.is_some());
        ctrl.hide_tab_previews();
        assert!(!ctrl.chrome.tab_preview_bar_visible);
    }

    #[test]
    fn omnibox_url_normalization_stomp_routing_and_suggestions() {
        let mut ctrl = loaded_controller();
        assert_eq!(ctrl.normalize_address(""), "about:blank");
        assert_eq!(ctrl.normalize_address("example.com"), "http://example.com");
        assert_eq!(ctrl.normalize_address("localhost:4321"), "http://localhost:4321");
        assert_eq!(ctrl.normalize_address("edge://settings"), "edge://settings");
        assert_eq!(
            ctrl.normalize_address("rust wasm"),
            "https://www.bing.com/search?q=rust%20wasm"
        );

        // Stomp proxy encoding applies to http/https only.
        let stomp_url = ctrl
            .resolve_stomp_url("https://example.com/page")
            .expect("web URL must route via Stomp");
        assert!(stomp_url.starts_with("/scripts/stomp/service/"));
        assert_eq!(
            ctrl.stomp.decode_url(&stomp_url).as_deref(),
            Some("https://example.com/page")
        );
        assert!(ctrl.resolve_stomp_url("about:blank").is_none());
        assert!(ctrl.resolve_stomp_url("edge://settings").is_none());

        // Seed favorites and history, then query omnibox.
        let mut fav = BrowserItem::new("Rust Lang", "https://www.rust-lang.org/");
        fav.folder = "FavoritesBar".to_string();
        ctrl.favorites = ctrl.store.upsert_favorite(fav);
        ctrl.add_history("Rust Book", "https://doc.rust-lang.org/book/", None);

        ctrl.focus_address_bar();
        ctrl.address_box_text_changed("rust");
        assert!(ctrl.chrome.omnibox_popup_open);
        assert!(!ctrl.omnibox_suggestions.is_empty());
        assert_eq!(ctrl.omnibox_suggestions[0].kind, "search");
        assert!(
            ctrl.omnibox_suggestions
                .iter()
                .any(|s| s.kind == "favorite" && s.address.contains("rust-lang.org"))
        );

        // Ctrl+Enter expands bare token to www.<token>.com.
        ctrl.address_box_text_changed("example");
        ctrl.take_effects();
        assert!(ctrl.address_box_key_down(OmniboxKey::Enter, true, false, false));
        let effects = ctrl.take_effects();
        assert!(effects.iter().any(|e| matches!(
            e,
            UiEffect::NavigateWebView { url, stomp_url: Some(_), .. }
            if url == "http://www.example.com"
        )));
    }

    #[test]
    fn navigation_back_forward_and_webview_process_loss_recovery() {
        let mut ctrl = loaded_controller();
        let tab_id = ctrl.tabs[0].id;
        let view_id = ctrl.tabs[0].view_id.unwrap();

        ctrl.navigate(tab_id, "https://one.example");
        ctrl.webview_navigation_starting(view_id, Some("https://one.example"));
        ctrl.webview_navigation_completed(view_id, true, Some("One"), None, None);

        ctrl.navigate(tab_id, "https://two.example");
        ctrl.webview_navigation_starting(view_id, Some("https://two.example"));
        ctrl.webview_navigation_completed(view_id, true, Some("Two"), None, None);

        assert!(ctrl.chrome.back_enabled);
        assert!(!ctrl.chrome.forward_enabled);

        ctrl.back_click();
        assert_eq!(ctrl.tab_by_id(tab_id).unwrap().address, "https://one.example");
        assert!(ctrl.chrome.forward_enabled);

        ctrl.forward_click();
        assert_eq!(ctrl.tab_by_id(tab_id).unwrap().address, "https://two.example");

        // Simulate WebView process loss and verify recovery replaces view_id and reloads.
        let old_view = ctrl.tab_by_id(tab_id).unwrap().view_id.unwrap();
        ctrl.take_effects();
        ctrl.webview_separate_process_lost(old_view);
        let new_view = ctrl.tab_by_id(tab_id).unwrap().view_id.unwrap();
        assert_ne!(old_view, new_view);
        assert!(ctrl.chrome.status_message.as_deref().unwrap().contains("reloaded"));
    }

    #[test]
    fn inprivate_window_enforces_privacy_chrome_and_blocks_aside_and_history() {
        let mut ctrl = TabsAndNavigationController::default();
        ctrl.on_navigated_to(WindowLaunchOptions {
            address: Some("https://private.example".to_string()),
            is_private: true,
            file: None,
        });
        ctrl.page_loaded();

        assert!(ctrl.window_is_private);
        assert!(!ctrl.chrome.set_aside_controls_visible);
        assert_eq!(ctrl.chrome.set_aside_width, 0.0);
        assert!(ctrl.tabs[0].is_private);
        assert_eq!(ctrl.set_tabs_aside(), 0);

        let vid = ctrl.tabs[0].view_id.unwrap();
        ctrl.webview_navigation_starting(vid, Some("https://private.example"));
        ctrl.webview_navigation_completed(vid, true, Some("Private"), None, None);
        assert!(ctrl.history.is_empty());
        assert!(ctrl.current_session_addresses().is_empty());
    }

    #[test]
    fn page_context_menu_and_scrollbar_metrics_match_upstream() {
        let mut ctrl = loaded_controller();
        let tab_id = ctrl.tabs[0].id;
        ctrl.page_context = PageContextSnapshot {
            tab_id: Some(tab_id),
            link_url: "https://example.com/link".to_string(),
            image_url: "https://example.com/img.png".to_string(),
            selected_text: "hello world from legacy edge".to_string(),
            is_editable: true,
            client_x: 100.0,
            client_y: 120.0,
        };
        let menu = ctrl.build_page_context_menu(true);
        assert!(menu.iter().any(|m| m.text == "Undo" && m.enabled));
        assert!(menu.iter().any(|m| m.text == "Open link in new tab"));
        assert!(menu.iter().any(|m| m.text == "Open picture in new tab"));
        assert!(menu.iter().any(|m| m.text.starts_with("Search the web for")));

        ctrl.apply_page_scroll_metrics(tab_id, true, 1200.0, 600.0, 100.0);
        assert!(ctrl.chrome.page_scrollbar.visible);
        assert_eq!(ctrl.chrome.page_scrollbar.column_width, 16.0);
        assert!(ctrl.page_scroll_bar_pointer_wheel(-120));
        assert_eq!(ctrl.chrome.page_scrollbar.value, 220.0);
    }
}
