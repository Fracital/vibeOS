//! Unified `LegacyEdgeApp` facade combining all `vibe-edge` subsystems behind a
//! clean JSON command/state API for native hosts and `wasm32` (`src/dom/legacyEdge.ts`).
//!
//! Pure Rust (`#![forbid(unsafe_code)]`), dual-target `x86_64` and `wasm32-unknown-unknown`.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::devtools::{BuiltinJsBridge, DevToolsPanel, EdgeDevTools};
use crate::models::{BrowserItem, BrowserTab, DownloadItem, OmniboxSuggestion, StorageFileRef};
use crate::models::browser_tab::PdfDocumentMeta;
use crate::services::{
    BrowserDataStore, DownloadCoordinator, InMemoryDownloadTransport,
    InMemoryFutureAccessRegistry, InMemoryStorageBackend,
};
use crate::stomp_bridge::StompConfig;
use crate::theme::{EdgePalette, ThemeMode};
use crate::ui::hub_reading_pdf::{
    FindOnPageController, HubController, HubSection, PdfPageDimensions, PdfViewerController,
    ReadAloudController, ReadingFontSize, ReadingFontStyle, ReadingTheme, ReadingViewController,
    ReadingViewOptions, ZoomController,
};
use crate::ui::layout::{ChromeRects, LayoutVisibilityState, MainPageLayout, Rect};
use crate::ui::notes_print_settings::{
    AboutEdgeInfo, AcceleratorAction, AcceleratorContext, AcceleratorModifiers,
    AdaptiveChromeState, ClearBrowsingDataSelection, DialogResult, DialogSpec, DownloadPromptState,
    EscapeAction, EscapeContext, FullScreenState, NotesPrintSettingsController, PrintController,
    PrintJobSettings, SettingsPaneState, SettingsPatch, SettingsSection, StartPageData,
    TransientStatusState, WebNoteSaveTarget, WebNoteState, WebNoteStrokePoint, WebNoteTool,
    build_share_payload, build_source_viewer_document, build_start_page_data,
    build_start_page_html, compute_cycle_tab_index, dispatch_accelerator_key, resolve_escape_action,
    resolve_numbered_tab_index,
};
use crate::ui::tabs_and_navigation::{
    ChromeState, FavoritesBarItemSpec, SessionRegistry, TabHeaderSpec, TabsAndNavigationController,
    UiEffect,
};
use crate::util::{Clock, Guid, SystemClock};

/// Tagged JSON commands accepted by [`LegacyEdgeApp::dispatch_json`].
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum EdgeCommand {
    // Tabs & Navigation
    NewTab {
        #[serde(default)]
        url: Option<String>,
        #[serde(default = "default_true")]
        activate: bool,
    },
    CloseTab {
        #[serde(default)]
        tab_id: Option<String>,
    },
    SwitchTab {
        tab_id: String,
    },
    ReopenClosedTab,
    DuplicateTab {
        #[serde(default)]
        tab_id: Option<String>,
    },
    PinTab {
        #[serde(default)]
        tab_id: Option<String>,
    },
    MuteTab {
        #[serde(default)]
        tab_id: Option<String>,
    },
    SetTabsAside,
    RestoreAsideTab {
        url: String,
    },
    RestoreAllAsideTabs,
    ToggleTabPreviews,
    Navigate {
        input: String,
        #[serde(default)]
        tab_id: Option<String>,
    },
    NavigationCompleted {
        #[serde(default)]
        tab_id: Option<String>,
        url: String,
        title: String,
        #[serde(default = "default_true")]
        success: bool,
    },
    Back,
    Forward,
    Refresh,
    Home,
    FocusAddressBar,
    OmniboxInput {
        text: String,
    },
    OmniboxSubmit {
        text: String,
    },
    NewWindow {
        #[serde(default)]
        url: Option<String>,
    },
    NewPrivateWindow,

    // Hub, Favorites, Reading List, History, Downloads
    OpenHub {
        section: String,
    },
    ToggleHub,
    CloseSidePane,
    PinHub {
        pinned: bool,
    },
    ExpandHub {
        expanded: bool,
    },
    AddFavorite {
        title: String,
        url: String,
        #[serde(default)]
        folder: Option<String>,
    },
    RemoveFavorite {
        url: String,
    },
    ToggleReadingList {
        title: String,
        url: String,
    },
    ClearHistory,
    StartDownload {
        url: String,
        #[serde(default)]
        use_default_destination: bool,
    },
    DownloadPromptSize {
        url: String,
        bytes: u64,
    },
    DownloadPromptAction {
        action: String, // "open" | "save" | "save_as" | "cancel"
    },
    PauseDownload {
        id: String,
    },
    ResumeDownload {
        id: String,
    },
    CancelDownload {
        id: String,
    },
    RemoveDownload {
        id: String,
    },
    DismissDownloadShelf,

    // Reading View & Read Aloud
    ToggleReadingView {
        #[serde(default)]
        html: Option<String>,
    },
    SetReadingOptions {
        #[serde(default)]
        theme: Option<ReadingTheme>,
        #[serde(default)]
        font_size: Option<ReadingFontSize>,
        #[serde(default)]
        font_style: Option<ReadingFontStyle>,
    },
    StartReadAloud {
        #[serde(default)]
        text: Option<String>,
    },
    ReadAloudPlayPause,
    ReadAloudNext,
    ReadAloudPrev,
    StopReadAloud,

    // PDF Viewer
    OpenPdf {
        file_name: String,
        path: String,
        #[serde(default = "default_one")]
        page_count: u32,
    },
    PdfGoToPage {
        page: u32,
    },
    PdfNextPage,
    PdfPrevPage,
    PdfZoomIn,
    PdfZoomOut,
    PdfFitWidth,
    PdfFitPage,
    PdfRotate {
        delta_degrees: i32,
    },
    PdfToggleSpread,
    PdfSearch {
        query: String,
    },
    ClosePdf,

    // Find & Zoom
    OpenFind,
    CloseFind,
    FindQuery {
        query: String,
        #[serde(default)]
        page_text: Option<String>,
        #[serde(default)]
        case_sensitive: Option<bool>,
    },
    FindStep {
        #[serde(default)]
        backwards: bool,
    },
    ZoomIn,
    ZoomOut,
    ZoomReset,
    SetZoom {
        percent: f64,
    },

    // Web Notes
    EnterWebNote,
    SetWebNoteTool {
        tool: WebNoteTool,
    },
    SetWebNoteColor {
        color: String,
    },
    SetWebNoteSize {
        size: f64,
    },
    AddWebNoteStroke {
        points: Vec<WebNoteStrokePoint>,
    },
    EraseWebNoteAt {
        x: f64,
        y: f64,
        #[serde(default = "default_eraser_radius")]
        radius: f64,
    },
    AddWebNoteTypedNote {
        x: f64,
        y: f64,
        text: String,
    },
    SetWebNoteClip {
        rect: Option<Rect>,
    },
    UndoWebNote,
    ClearWebNote,
    SaveWebNote {
        target: WebNoteSaveTarget,
    },
    ExitWebNote,

    // Print, Full Screen, View Source, Share
    OpenPrint,
    UpdatePrintSettings {
        settings: PrintJobSettings,
    },
    DispatchPrint,
    ClosePrint,
    ToggleFullScreen,
    ViewSource {
        #[serde(default)]
        source_html: Option<String>,
    },
    ShareCurrentTab,

    // Settings, Theme & Clear Data
    OpenSettings {
        #[serde(default)]
        section: Option<String>,
    },
    SelectSettingsSection {
        section: String,
    },
    UpdateSettings {
        patch: SettingsPatch,
    },
    SetTheme {
        theme: String,
    },
    ToggleFavoritesBar,
    ToggleHomeButton,
    PromptClearBrowsingData,
    ClearBrowsingData {
        #[serde(default)]
        selection: Option<ClearBrowsingDataSelection>,
    },
    OpenAbout,

    // Dialogs, Keyboard, Window, DevTools, Start Page
    ResolveDialog {
        result: DialogResult,
    },
    KeyShortcut {
        key: String,
        #[serde(default)]
        ctrl: bool,
        #[serde(default)]
        shift: bool,
        #[serde(default)]
        alt: bool,
    },
    Resize {
        width: f64,
        height: f64,
    },
    #[serde(rename = "devtools_toggle")]
    DevToolsToggle,
    #[serde(rename = "devtools_select_panel")]
    DevToolsSelectPanel {
        panel: DevToolsPanel,
    },
    #[serde(rename = "devtools_eval")]
    DevToolsEval {
        expression: String,
    },
    GetStartPageHtml,
    GetSnapshot,
}

fn default_true() -> bool {
    true
}

fn default_one() -> u32 {
    1
}

fn default_eraser_radius() -> f64 {
    12.0
}

/// JSON response returned by [`LegacyEdgeApp::dispatch_json`].
#[derive(Debug, Clone, Serialize)]
pub struct EdgeDispatchResponse {
    pub ok: bool,
    pub error: Option<String>,
    pub effects: Vec<UiEffect>,
    pub data: Option<Value>,
    pub snapshot: EdgeAppSnapshot,
}

/// Serializable state snapshot consumed by `src/dom/legacyEdge.ts` and tests.
#[derive(Debug, Clone, Serialize)]
pub struct EdgeAppSnapshot {
    pub theme: ThemeMode,
    pub palette: EdgePalette,
    pub window_width: f64,
    pub window_height: f64,
    pub is_private: bool,
    pub current_tab_id: Option<String>,
    pub current_tab: Option<BrowserTab>,
    pub tabs: Vec<BrowserTab>,
    pub tab_headers: Vec<TabHeaderSpec>,
    pub favorites_bar_items: Vec<FavoritesBarItemSpec>,
    pub chrome: ChromeState,
    pub chrome_rects: ChromeRects,
    pub omnibox_suggestions: Vec<OmniboxSuggestion>,
    pub hub_open: bool,
    pub hub_section: HubSection,
    pub hub_pinned: bool,
    pub hub_expanded: bool,
    pub favorites: Vec<BrowserItem>,
    pub reading_list: Vec<BrowserItem>,
    pub history: Vec<BrowserItem>,
    pub downloads: Vec<DownloadItem>,
    pub set_aside_tabs: Vec<BrowserItem>,
    pub reading_view_active: bool,
    pub reading_options: ReadingViewOptions,
    pub read_aloud_visible: bool,
    pub read_aloud_playing: bool,
    pub pdf_active: bool,
    pub pdf_current_page: u32,
    pub pdf_page_count: u32,
    pub pdf_zoom: f64,
    pub find_open: bool,
    pub find_query: String,
    pub find_match_index: usize,
    pub find_match_count: usize,
    pub web_note: WebNoteState,
    pub print: PrintController,
    pub full_screen: FullScreenState,
    pub settings: SettingsPaneState,
    pub adaptive_chrome: AdaptiveChromeState,
    pub download_prompt: DownloadPromptState,
    pub active_dialog: Option<DialogSpec>,
    pub transient_status: TransientStatusState,
    pub devtools_open: bool,
    pub devtools_panel: DevToolsPanel,
    pub start_page: StartPageData,
    pub about: AboutEdgeInfo,
    #[serde(rename = "transport_config")]
    pub stomp_config: StompConfig,
}

/// Unified Legacy Edge application engine.
pub struct LegacyEdgeApp {
    pub store: Arc<BrowserDataStore>,
    pub downloads: DownloadCoordinator,
    pub tabs: TabsAndNavigationController,
    pub hub: HubController,
    pub reading: ReadingViewController,
    pub read_aloud: ReadAloudController,
    pub pdf: PdfViewerController,
    pub find: FindOnPageController,
    pub zoom: ZoomController,
    pub nps: NotesPrintSettingsController,
    pub stomp_config: StompConfig,
    pub devtools: EdgeDevTools,
    pub theme: ThemeMode,
    pub layout: MainPageLayout,
    pub window_width: f64,
    pub window_height: f64,
}

impl Default for LegacyEdgeApp {
    fn default() -> Self {
        Self::new()
    }
}

impl LegacyEdgeApp {
    /// Creates a new in-memory `LegacyEdgeApp` instance with a default initial tab.
    pub fn new() -> Self {
        let backend: Arc<dyn crate::services::StorageBackend> =
            Arc::new(InMemoryStorageBackend::new());
        let clock: Arc<dyn Clock> = Arc::new(SystemClock);
        let store = Arc::new(BrowserDataStore::with_backend_and_clock(
            Arc::clone(&backend),
            Arc::clone(&clock),
        ));
        let tabs_store = BrowserDataStore::with_backend_and_clock(
            Arc::clone(&backend),
            Arc::clone(&clock),
        );
        let stomp_config = StompConfig::default();
        let downloads = DownloadCoordinator::new(
            Arc::clone(&store),
            Arc::new(InMemoryDownloadTransport::new()),
            Arc::new(InMemoryFutureAccessRegistry::new()),
            Arc::clone(&clock),
        );
        let mut tabs = TabsAndNavigationController::new(
            tabs_store,
            Arc::new(SessionRegistry::new()),
            stomp_config.clone(),
            1,
            true,
        );
        tabs.initialized = true;
        tabs.create_tab(None, true, false, false);

        let mut hub = HubController {
            favorites: store.load_favorites(),
            reading_list: store.load_reading_list(),
            history: store.load_history(),
            set_aside_tabs: store.load_set_aside_tabs(),
            ..HubController::default()
        };
        hub.update_presentation();
        let nps = NotesPrintSettingsController::new(&store);
        let theme = nps.settings.theme_mode();

        Self {
            store,
            downloads,
            tabs,
            hub,
            reading: ReadingViewController::default(),
            read_aloud: ReadAloudController::default(),
            pdf: PdfViewerController::default(),
            find: FindOnPageController::default(),
            zoom: ZoomController::default(),
            nps,
            stomp_config,
            devtools: EdgeDevTools::new(),
            theme,
            layout: MainPageLayout::default(),
            window_width: 1280.0,
            window_height: 800.0,
        }
    }

    /// Parses and executes a JSON command, returning a serialized [`EdgeDispatchResponse`].
    pub fn dispatch_json(&mut self, cmd_json: &str) -> String {
        let response = match serde_json::from_str::<EdgeCommand>(cmd_json) {
            Ok(cmd) => self.dispatch(cmd),
            Err(err) => EdgeDispatchResponse {
                ok: false,
                error: Some(format!("Invalid command JSON: {err}")),
                effects: Vec::new(),
                data: None,
                snapshot: self.snapshot(),
            },
        };
        serde_json::to_string(&response).unwrap_or_else(|_| "{\"ok\":false}".to_string())
    }

    /// Serializes the current [`EdgeAppSnapshot`] to JSON.
    pub fn snapshot_json(&self) -> String {
        serde_json::to_string(&self.snapshot()).unwrap_or_else(|_| "{}".to_string())
    }

    /// Executes a typed [`EdgeCommand`].
    pub fn dispatch(&mut self, cmd: EdgeCommand) -> EdgeDispatchResponse {
        self.tabs.pending_effects.clear();
        let mut ok = true;
        let mut error: Option<String> = None;
        let mut data: Option<Value> = None;

        match cmd {
            EdgeCommand::NewTab { url, activate } => {
                let id = self.tabs.create_tab(url.as_deref(), activate, false, false);
                data = Some(json!({ "tab_id": id.to_hyphenated() }));
            }
            EdgeCommand::CloseTab { tab_id } => {
                if let Some(id) = self.resolve_tab_id(tab_id.as_deref()) {
                    self.tabs.close_tab(id, true);
                }
            }
            EdgeCommand::SwitchTab { tab_id } => {
                if let Some(id) = Guid::try_parse(&tab_id) {
                    self.tabs.switch_tab(id);
                } else {
                    ok = false;
                    error = Some("Invalid tab_id".to_string());
                }
            }
            EdgeCommand::ReopenClosedTab => {
                if let Some(addr) = self.tabs.closed_tabs.pop() {
                    let id = self.tabs.create_tab(Some(&addr), true, false, false);
                    data = Some(json!({ "tab_id": id.to_hyphenated(), "url": addr }));
                }
            }
            EdgeCommand::DuplicateTab { tab_id } => {
                if let Some(id) = self.resolve_tab_id(tab_id.as_deref()) {
                    let new_id = self.tabs.duplicate_tab(id);
                    data = Some(json!({ "tab_id": new_id.map(|g| g.to_hyphenated()) }));
                }
            }
            EdgeCommand::PinTab { tab_id } => {
                if let Some(id) = self.resolve_tab_id(tab_id.as_deref()) {
                    self.tabs.toggle_pinned_tab(id);
                }
            }
            EdgeCommand::MuteTab { tab_id } => {
                if let Some(id) = self.resolve_tab_id(tab_id.as_deref()) {
                    self.tabs.toggle_muted_tab(id);
                }
            }
            EdgeCommand::SetTabsAside => {
                self.tabs.set_tabs_aside();
                self.sync_hub_from_store();
            }
            EdgeCommand::RestoreAsideTab { url } => {
                if let Some(item) = self
                    .store
                    .load_set_aside_tabs()
                    .into_iter()
                    .find(|i| i.url.eq_ignore_ascii_case(&url))
                {
                    let id = self.tabs.restore_set_aside_tab(&item);
                    self.sync_hub_from_store();
                    data = Some(json!({ "tab_id": id.to_hyphenated() }));
                }
            }
            EdgeCommand::RestoreAllAsideTabs => {
                let ids = self.tabs.restore_all_set_aside_tabs();
                self.sync_hub_from_store();
                data = Some(json!({
                    "tab_ids": ids.into_iter().map(|g| g.to_hyphenated()).collect::<Vec<_>>()
                }));
            }
            EdgeCommand::ToggleTabPreviews => {
                let open = self.tabs.toggle_tab_previews();
                data = Some(json!({ "tab_previews_open": open }));
            }
            EdgeCommand::Navigate { input, tab_id } => {
                if let Some(id) = self.resolve_tab_id(tab_id.as_deref()) {
                    let normalized = self.tabs.normalize_address(&input);
                    let stomp_url = self.tabs.resolve_stomp_url(&normalized);
                    self.tabs.navigate(id, &input);
                    data = Some(json!({ "url": normalized, "transport_url": stomp_url }));
                }
            }
            EdgeCommand::NavigationCompleted {
                tab_id,
                url,
                title,
                success,
            } => {
                if let Some(id) = self.resolve_tab_id(tab_id.as_deref()) {
                    if let Some(tab) = self.tabs.tabs.iter_mut().find(|t| t.id == id)
                        && !url.is_empty()
                    {
                        tab.address = url;
                    }
                    if let Some(view_id) = self
                        .tabs
                        .tabs
                        .iter()
                        .find(|t| t.id == id)
                        .and_then(|t| t.view_id)
                    {
                        self.tabs.webview_navigation_completed(
                            view_id,
                            success,
                            Some(&title),
                            None,
                            None,
                        );
                        self.sync_hub_from_store();
                    }
                }
            }
            EdgeCommand::Back => self.tabs.back_click(),
            EdgeCommand::Forward => self.tabs.forward_click(),
            EdgeCommand::Refresh => self.tabs.refresh_click(),
            EdgeCommand::Home => self.tabs.home_click(),
            EdgeCommand::FocusAddressBar => self.tabs.focus_address_bar(),
            EdgeCommand::OmniboxInput { text } => {
                self.tabs.address_box_got_focus();
                self.tabs.address_box_text_changed(&text);
            }
            EdgeCommand::OmniboxSubmit { text } => {
                self.tabs.close_omnibox_popup(false, true);
                if let Some(id) = self.tabs.current_tab_id {
                    self.tabs.navigate(id, &text);
                }
            }
            EdgeCommand::NewWindow { url } => {
                self.tabs.pending_effects.push(UiEffect::OpenNewWindow {
                    address: url,
                    is_private: false,
                    file: None,
                });
            }
            EdgeCommand::NewPrivateWindow => {
                self.nps.open_inprivate_dialog();
            }

            // Hub, Favorites, Reading List, History, Downloads
            EdgeCommand::OpenHub { section } => {
                self.nps.settings.open = false;
                self.hub.open_hub(
                    HubSection::from_str_name(&section),
                    &self.store,
                    self.window_width,
                    self.window_height,
                );
            }
            EdgeCommand::ToggleHub => {
                self.nps.settings.open = false;
                self.hub
                    .toggle_hub(&self.store, self.window_width, self.window_height);
            }
            EdgeCommand::CloseSidePane => {
                self.hub.close_pane();
                self.nps.settings.open = false;
            }
            EdgeCommand::PinHub { pinned } => {
                self.hub.pinned = pinned;
                self.tabs.hub_pinned = pinned;
                self.nps.update_adaptive_chrome(
                    self.window_width,
                    if pinned { 360.0 } else { 0.0 },
                    self.store.show_home_button(),
                );
            }
            EdgeCommand::ExpandHub { expanded } => {
                self.hub.expanded = expanded;
                self.tabs.hub_expanded = expanded;
            }
            EdgeCommand::AddFavorite { title, url, folder } => {
                self.hub.upsert_favorite(
                    title,
                    url,
                    folder.unwrap_or_else(|| "Favorites bar".to_string()),
                    "",
                    &self.store,
                );
                self.tabs.favorites = self.store.load_favorites();
                self.tabs.rebuild_favorites_bar();
                self.tabs.update_chrome();
            }
            EdgeCommand::RemoveFavorite { url } => {
                self.hub.delete_favorite(&url, &self.store);
                self.tabs.favorites = self.store.load_favorites();
                self.tabs.rebuild_favorites_bar();
                self.tabs.update_chrome();
            }
            EdgeCommand::ToggleReadingList { title, url } => {
                let exists = self
                    .store
                    .load_reading_list()
                    .iter()
                    .any(|i| i.url.eq_ignore_ascii_case(&url));
                let item = BrowserItem {
                    title,
                    url,
                    folder: "Reading list".to_string(),
                    ..BrowserItem::default()
                };
                self.store.set_reading_list_item(item, !exists);
                self.sync_hub_from_store();
                self.tabs.reading_list = self.store.load_reading_list();
            }
            EdgeCommand::ClearHistory => {
                self.store.clear_history();
                self.tabs.history.clear();
                self.sync_hub_from_store();
            }
            EdgeCommand::StartDownload {
                url,
                use_default_destination,
            } => {
                if !use_default_destination && self.store.ask_what_to_do_with_each_download() {
                    if let Err(msg) = self.nps.download_prompt.show_prompt(&url) {
                        ok = false;
                        error = Some(msg.to_string());
                        self.nps.transient_status.show(msg);
                    }
                } else {
                    let name =
                        crate::ui::notes_print_settings::suggested_download_file_name(&url);
                    let file = StorageFileRef {
                        name: name.clone(),
                        path: format!("{}\\{name}", self.nps.settings.advanced.downloads_location),
                        content_type: String::new(),
                    };
                    match self.downloads.enqueue(&url, file) {
                        Ok(item) => {
                            let snaps = self.downloads.get_snapshots();
                            self.tabs.apply_download_snapshots(snaps);
                            data = Some(json!({ "download": item }));
                        }
                        Err(e) => {
                            ok = false;
                            error = Some(e.clone());
                            self.nps.transient_status.show(e);
                        }
                    }
                }
            }
            EdgeCommand::DownloadPromptSize { url, bytes } => {
                self.nps.download_prompt.populate_size(&url, bytes);
            }
            EdgeCommand::DownloadPromptAction { action } => {
                match action.as_str() {
                    "cancel" => self.nps.download_prompt.dismiss(),
                    "open" | "save" | "save_as" => {
                        if let Some(uri) = self.nps.download_prompt.pending_uri.clone() {
                            let name = self.nps.download_prompt.file_name.clone();
                            let file = StorageFileRef {
                                name: name.clone(),
                                path: format!(
                                    "{}\\{name}",
                                    self.nps.settings.advanced.downloads_location
                                ),
                                content_type: String::new(),
                            };
                            match self.downloads.enqueue(&uri, file) {
                                Ok(item) => {
                                    if action == "open" {
                                        self.nps.download_prompt.open_after_download_id =
                                            Some(item.id.clone());
                                    }
                                    self.nps.download_prompt.pending_uri = None;
                                    self.tabs
                                        .apply_download_snapshots(self.downloads.get_snapshots());
                                    data = Some(json!({ "download": item }));
                                }
                                Err(e) => {
                                    ok = false;
                                    error = Some(e.clone());
                                    self.nps.transient_status.show(e);
                                }
                            }
                        }
                    }
                    _ => {
                        ok = false;
                        error = Some(format!("Unknown download prompt action: {action}"));
                    }
                }
            }
            EdgeCommand::PauseDownload { id } => {
                if !self.downloads.pause(&id) {
                    self.nps
                        .transient_status
                        .show("This download could not be paused.");
                }
                self.tabs
                    .apply_download_snapshots(self.downloads.get_snapshots());
            }
            EdgeCommand::ResumeDownload { id } => {
                if !self.downloads.resume(&id) {
                    self.nps
                        .transient_status
                        .show("This download could not be resumed yet.");
                }
                self.tabs
                    .apply_download_snapshots(self.downloads.get_snapshots());
            }
            EdgeCommand::CancelDownload { id } => {
                if !self.downloads.cancel(&id) {
                    self.nps
                        .transient_status
                        .show("This download is no longer active.");
                }
                self.tabs
                    .apply_download_snapshots(self.downloads.get_snapshots());
            }
            EdgeCommand::RemoveDownload { id } => {
                if !self.downloads.remove(&id, false) {
                    self.nps
                        .transient_status
                        .show("Active downloads cannot be removed from the list.");
                }
                self.tabs
                    .apply_download_snapshots(self.downloads.get_snapshots());
            }
            EdgeCommand::DismissDownloadShelf => {
                self.nps.download_prompt.dismiss();
            }

            // Reading View & Read Aloud
            EdgeCommand::ToggleReadingView { html } => {
                if let Some(idx) = self.current_tab_index() {
                    let tab = &mut self.tabs.tabs[idx];
                    let extracted = html.as_deref().and_then(|raw| {
                        crate::ui::hub_reading_pdf::extract_reading_content_from_html(
                            raw,
                            &tab.title,
                        )
                    });
                    let action =
                        self.reading
                            .toggle_reading_view(tab, extracted.as_ref(), &mut self.read_aloud);
                    data = Some(json!({ "reading_action": action }));
                }
            }
            EdgeCommand::SetReadingOptions {
                theme,
                font_size,
                font_style,
            } => {
                if let Some(t) = theme {
                    self.reading.set_theme(t);
                }
                if let Some(s) = font_size {
                    self.reading.set_font_size(s);
                }
                if let Some(f) = font_style {
                    self.reading.set_font_style(f);
                }
            }
            EdgeCommand::StartReadAloud { text } => {
                if let Some(tab) = self.current_tab().cloned() {
                    let body = text.unwrap_or_else(|| tab.title.clone());
                    let blocks = vec![crate::ui::hub_reading_pdf::ReadingBlock {
                        kind: "p".to_string(),
                        text: body,
                        url: String::new(),
                        alt: String::new(),
                        speech_index: 0,
                    }];
                    let content = crate::ui::hub_reading_pdf::ReadingContent {
                        title: tab.title.clone(),
                        byline: String::new(),
                        blocks,
                    };
                    let _ = self.read_aloud.start(&tab, None, Some(&content));
                }
            }
            EdgeCommand::ReadAloudPlayPause => {
                let _ = self.read_aloud.play_pause();
            }
            EdgeCommand::ReadAloudNext => {
                let _ = self.read_aloud.next_segment();
            }
            EdgeCommand::ReadAloudPrev => {
                let _ = self.read_aloud.previous_segment();
            }
            EdgeCommand::StopReadAloud => {
                self.read_aloud.stop(false);
            }

            // PDF Viewer
            EdgeCommand::OpenPdf {
                file_name,
                path,
                page_count,
            } => {
                let count = page_count.max(1);
                let dims: Vec<PdfPageDimensions> = (0..count)
                    .map(|_| PdfPageDimensions {
                        width: 612.0,
                        height: 792.0,
                    })
                    .collect();
                let file = StorageFileRef {
                    name: file_name,
                    path,
                    content_type: "application/pdf".to_string(),
                };
                let doc = PdfDocumentMeta {
                    page_count: count,
                    is_password_protected: false,
                };
                let width = self.window_width;
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.open_local_pdf(
                        &mut self.tabs.tabs[idx],
                        file,
                        doc,
                        dims,
                        width,
                        1.0,
                    );
                }
            }
            EdgeCommand::PdfGoToPage { page } => {
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.go_to_page(&mut self.tabs.tabs[idx], page);
                }
            }
            EdgeCommand::PdfNextPage => {
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.next_page(&mut self.tabs.tabs[idx]);
                }
            }
            EdgeCommand::PdfPrevPage => {
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.previous_page(&mut self.tabs.tabs[idx]);
                }
            }
            EdgeCommand::PdfZoomIn => {
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.zoom_in(&mut self.tabs.tabs[idx], 1.0);
                }
            }
            EdgeCommand::PdfZoomOut => {
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.zoom_out(&mut self.tabs.tabs[idx], 1.0);
                }
            }
            EdgeCommand::PdfFitWidth => {
                let w = self.window_width;
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.toggle_fit_width(&mut self.tabs.tabs[idx], w, 1.0);
                }
            }
            EdgeCommand::PdfFitPage => {
                let (w, h) = (self.window_width, self.window_height);
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.fit_page(&mut self.tabs.tabs[idx], w, h, 1.0);
                }
            }
            EdgeCommand::PdfRotate { delta_degrees } => {
                let w = self.window_width;
                if let Some(idx) = self.current_tab_index() {
                    self.pdf
                        .rotate(&mut self.tabs.tabs[idx], delta_degrees, w, 1.0);
                }
            }
            EdgeCommand::PdfToggleSpread => {
                let w = self.window_width;
                if let Some(idx) = self.current_tab_index() {
                    self.pdf
                        .toggle_two_page_spread(&mut self.tabs.tabs[idx], w, 1.0);
                }
            }
            EdgeCommand::PdfSearch { query } => {
                if let Some(idx) = self.current_tab_index() {
                    let count = self.pdf.search_in_pdf(&mut self.tabs.tabs[idx], &query);
                    data = Some(json!({ "matches": count }));
                }
            }
            EdgeCommand::ClosePdf => {
                if let Some(idx) = self.current_tab_index() {
                    self.pdf.clear_pdf_state(&mut self.tabs.tabs[idx], true);
                }
            }

            // Find & Zoom
            EdgeCommand::OpenFind => {
                let cur = self.current_tab().cloned();
                if let Err(msg) = self.find.open(cur.as_ref()) {
                    ok = false;
                    error = Some(msg.to_string());
                    self.nps.transient_status.show(msg);
                }
            }
            EdgeCommand::CloseFind => {
                self.find.close(self.tabs.current_tab_id);
            }
            EdgeCommand::FindQuery {
                query,
                page_text,
                case_sensitive,
            } => {
                let tab_id = self.tabs.current_tab_id;
                if let Some(cs) = case_sensitive {
                    self.find.case_sensitive = cs;
                }
                let text = page_text.unwrap_or_default();
                let res = self.find.search_text(&query, tab_id, &text);
                data = Some(json!({ "find_result": res }));
            }
            EdgeCommand::FindStep { backwards } => {
                let res = self.find.step(backwards);
                data = Some(json!({ "find_result": res }));
            }
            EdgeCommand::ZoomIn => {
                if let Some(idx) = self.current_tab_index() {
                    let z = self.zoom.zoom_in(&mut self.tabs.tabs[idx]);
                    data = Some(json!({ "zoom_percent": z }));
                }
                self.tabs.update_chrome();
            }
            EdgeCommand::ZoomOut => {
                if let Some(idx) = self.current_tab_index() {
                    let z = self.zoom.zoom_out(&mut self.tabs.tabs[idx]);
                    data = Some(json!({ "zoom_percent": z }));
                }
                self.tabs.update_chrome();
            }
            EdgeCommand::ZoomReset => {
                if let Some(idx) = self.current_tab_index() {
                    let z = self.zoom.reset_zoom(&mut self.tabs.tabs[idx]);
                    data = Some(json!({ "zoom_percent": z }));
                }
                self.tabs.update_chrome();
            }
            EdgeCommand::SetZoom { percent } => {
                if let Some(idx) = self.current_tab_index() {
                    let delta = percent - self.tabs.tabs[idx].zoom_percent;
                    let z = self.zoom.change_zoom(&mut self.tabs.tabs[idx], delta);
                    data = Some(json!({ "zoom_percent": z }));
                }
                self.tabs.update_chrome();
            }

            // Web Notes
            EdgeCommand::EnterWebNote => {
                self.read_aloud.stop(false);
                if let Some(tab) = self.current_tab().cloned() {
                    match self.nps.web_note.enter(&tab, true) {
                        Ok(msg) => self.nps.transient_status.show(msg),
                        Err(msg) => {
                            ok = false;
                            error = Some(msg.to_string());
                            self.nps.transient_status.show(msg);
                        }
                    }
                }
            }
            EdgeCommand::SetWebNoteTool { tool } => self.nps.web_note.set_tool(tool),
            EdgeCommand::SetWebNoteColor { color } => self.nps.web_note.set_color(color),
            EdgeCommand::SetWebNoteSize { size } => self.nps.web_note.set_stroke_size(size),
            EdgeCommand::AddWebNoteStroke { points } => {
                let id = self.nps.web_note.add_stroke(points);
                data = Some(json!({ "stroke_id": id }));
            }
            EdgeCommand::EraseWebNoteAt { x, y, radius } => {
                let erased = self.nps.web_note.erase_at(x, y, radius);
                data = Some(json!({ "erased": erased }));
            }
            EdgeCommand::AddWebNoteTypedNote { x, y, text } => {
                let id = self.nps.web_note.add_typed_note(x, y, text);
                data = Some(json!({ "note_id": id }));
            }
            EdgeCommand::SetWebNoteClip { rect } => self.nps.web_note.set_clip_rect(rect),
            EdgeCommand::UndoWebNote => {
                let undone = self.nps.web_note.undo_stroke();
                data = Some(json!({ "undone": undone }));
            }
            EdgeCommand::ClearWebNote => self.nps.web_note.clear_annotations(),
            EdgeCommand::SaveWebNote { target } => match self.nps.web_note.save(target, &self.store)
            {
                Ok(res) => {
                    self.nps.transient_status.show(&res.status_message);
                    self.sync_hub_from_store();
                    data = Some(json!({ "save_result": res }));
                }
                Err(msg) => {
                    ok = false;
                    error = Some(msg.to_string());
                    self.nps.transient_status.show(msg);
                }
            },
            EdgeCommand::ExitWebNote => self.nps.web_note.exit(),

            // Print, Full Screen, View Source, Share
            EdgeCommand::OpenPrint => {
                if let Some(tab) = self.current_tab().cloned() {
                    match self.nps.print.prepare_preview(&tab, true) {
                        Ok(layout) => data = Some(json!({ "print_layout": layout })),
                        Err(msg) => {
                            ok = false;
                            error = Some(msg.to_string());
                            self.nps.transient_status.show(msg);
                        }
                    }
                }
            }
            EdgeCommand::UpdatePrintSettings { settings } => {
                let layout = self.nps.print.update_settings(settings);
                data = Some(json!({ "print_layout": layout }));
            }
            EdgeCommand::DispatchPrint => match self.nps.print.dispatch_job() {
                Ok(job) => {
                    self.nps.transient_status.show("Sent to printer.");
                    data = Some(json!({ "print_job": job }));
                }
                Err(msg) => {
                    ok = false;
                    error = Some(msg.to_string());
                    self.nps.transient_status.show(msg);
                }
            },
            EdgeCommand::ClosePrint => self.nps.print.close_preview(),
            EdgeCommand::ToggleFullScreen => {
                let active = self.nps.full_screen.toggle();
                if active {
                    self.hub.close_pane();
                    self.nps.settings.open = false;
                    self.tabs.hide_tab_previews();
                }
                data = Some(json!({ "is_full_screen": active }));
            }
            EdgeCommand::ViewSource { source_html } => {
                if let Some(tab) = self.current_tab().cloned() {
                    if tab.is_pdf_view {
                        self.nps
                            .transient_status
                            .show("PDF documents do not have HTML source.");
                    } else {
                        let raw = source_html.unwrap_or_default();
                        let doc = build_source_viewer_document(
                            &tab.address,
                            Some(&tab.title),
                            &raw,
                            "Loaded page DOM",
                        );
                        let id = self.tabs.create_tab(None, true, false, false);
                        if let Some(new_tab) = self.tabs.tabs.iter_mut().find(|t| t.id == id) {
                            new_tab.address = doc.source_address.clone();
                            new_tab.title = doc.title.clone();
                        }
                        self.tabs.update_chrome();
                        self.tabs.rebuild_tabs();
                        data = Some(json!({ "source_document": doc }));
                    }
                }
            }
            EdgeCommand::ShareCurrentTab => {
                if let Some(tab) = self.current_tab() {
                    let payload = build_share_payload(tab);
                    data = Some(json!({ "share_payload": payload }));
                }
            }

            // Settings, Theme & Clear Data
            EdgeCommand::OpenSettings { section } => {
                self.hub.close_pane();
                self.nps.settings.open_from_store(&self.store);
                if let Some(sec) = section {
                    self.nps
                        .settings
                        .select_section(SettingsSection::from_tag(&sec));
                }
            }
            EdgeCommand::SelectSettingsSection { section } => {
                self.nps
                    .settings
                    .select_section(SettingsSection::from_tag(&section));
            }
            EdgeCommand::UpdateSettings { patch } => {
                match self.nps.settings.apply_patch_and_save(patch, &self.store) {
                    Ok(outcome) => {
                        if outcome.theme_changed {
                            self.theme = self.nps.settings.theme_mode();
                        }
                        self.nps.update_adaptive_chrome(
                            self.window_width,
                            if self.hub.pinned { 360.0 } else { 0.0 },
                            self.store.show_home_button(),
                        );
                        self.tabs.update_chrome();
                        data = Some(json!({ "settings_outcome": outcome }));
                    }
                    Err(msg) => {
                        ok = false;
                        error = Some(msg.to_string());
                        self.nps.transient_status.show(msg);
                    }
                }
            }
            EdgeCommand::SetTheme { theme } => {
                let normalized = if theme.eq_ignore_ascii_case("dark") {
                    "Dark"
                } else {
                    "Light"
                };
                self.store.set_app_theme(normalized);
                self.nps.settings.app_theme = normalized.to_string();
                self.theme = self.nps.settings.theme_mode();
            }
            EdgeCommand::ToggleFavoritesBar => {
                let visible = self.nps.toggle_favorites_bar(&self.store);
                self.tabs.update_chrome();
                data = Some(json!({ "show_favorites_bar": visible }));
            }
            EdgeCommand::ToggleHomeButton => {
                let docked = if self.hub.pinned { 360.0 } else { 0.0 };
                self.nps
                    .toggle_home_toolbar(&self.store, self.window_width, docked);
                self.tabs.update_chrome();
            }
            EdgeCommand::PromptClearBrowsingData => {
                self.nps.prompt_clear_browsing_data();
            }
            EdgeCommand::ClearBrowsingData { selection } => {
                self.nps
                    .execute_clear_browsing_data(&self.store, selection);
                self.tabs.history.clear();
                self.sync_hub_from_store();
            }
            EdgeCommand::OpenAbout => {
                self.nps.open_about_dialog();
            }

            // Dialogs, Keyboard, Window, DevTools, Start Page
            EdgeCommand::ResolveDialog { result } => {
                if let Some((kind, res)) = self.nps.dialog.resolve(result)
                    && res == DialogResult::Primary
                {
                    match kind {
                        crate::ui::notes_print_settings::DialogKind::ClearBrowsingData => {
                            self.nps.execute_clear_browsing_data(&self.store, None);
                            self.tabs.history.clear();
                            self.sync_hub_from_store();
                        }
                        crate::ui::notes_print_settings::DialogKind::InPrivateNotice => {
                            self.tabs.pending_effects.push(UiEffect::OpenNewWindow {
                                address: None,
                                is_private: true,
                                file: None,
                            });
                        }
                        _ => {}
                    }
                }
            }
            EdgeCommand::KeyShortcut {
                key,
                ctrl,
                shift,
                alt,
            } => {
                let ctx = AcceleratorContext {
                    is_pdf_view: self.current_tab().is_some_and(|t| t.is_pdf_view),
                    find_bar_visible: self.find.visible,
                    find_query_non_empty: !self.find.query.is_empty(),
                };
                if let Some(action) = dispatch_accelerator_key(
                    &key,
                    AcceleratorModifiers { ctrl, shift, alt },
                    ctx,
                ) {
                    data = Some(json!({ "accelerator": action }));
                    self.execute_accelerator(action);
                }
            }
            EdgeCommand::Resize { width, height } => {
                self.window_width = width.max(320.0);
                self.window_height = height.max(240.0);
                self.tabs.viewport_width = self.window_width;
                self.tabs.viewport_height = self.window_height;
                let docked = if self.hub.pinned { 360.0 } else { 0.0 };
                self.nps.update_adaptive_chrome(
                    self.window_width,
                    docked,
                    self.store.show_home_button(),
                );
            }
            EdgeCommand::DevToolsToggle => {
                let open = self.devtools.toggle_open();
                data = Some(json!({ "devtools_open": open }));
            }
            EdgeCommand::DevToolsSelectPanel { panel } => {
                self.devtools.select_panel(panel);
            }
            EdgeCommand::DevToolsEval { expression } => {
                let mut bridge = BuiltinJsBridge::default();
                let res = self.devtools.eval_console(&mut bridge, &expression, 0);
                data = Some(json!({ "eval_result": res }));
            }
            EdgeCommand::GetStartPageHtml => {
                let start = self.build_start_page_data();
                let html = build_start_page_html(&start);
                data = Some(json!({ "html": html }));
            }
            EdgeCommand::GetSnapshot => {}
        }

        let effects = std::mem::take(&mut self.tabs.pending_effects);
        EdgeDispatchResponse {
            ok,
            error,
            effects,
            data,
            snapshot: self.snapshot(),
        }
    }

    /// Produces a complete serializable snapshot of the application state.
    pub fn snapshot(&self) -> EdgeAppSnapshot {
        let palette = EdgePalette::resolve(self.theme, self.tabs.window_is_private);
        let pinned_tab_count = self.tabs.tabs.iter().filter(|t| t.is_pinned).count();
        let regular_tab_count = self.tabs.tabs.len().saturating_sub(pinned_tab_count);
        let vis = LayoutVisibilityState {
            is_private_window: self.tabs.window_is_private,
            is_full_screen: self.nps.full_screen.is_full_screen,
            show_tab_previews: self.tabs.chrome.tab_preview_bar_visible,
            show_home_button: self.store.show_home_button(),
            show_favorites_bar: self.store.show_favorites_bar(),
            show_find_bar: self.find.visible,
            show_note_bar: self.nps.web_note.active,
            show_read_aloud_bar: self.read_aloud.visible,
            show_pdf_bar: self.current_tab().is_some_and(|t| t.is_pdf_view),
            show_download_shelf: self.nps.download_prompt.shelf_visible,
            show_side_pane: self.hub.is_open || self.nps.settings.open,
            side_pane_is_settings: self.nps.settings.open,
            hub_expanded: self.hub.expanded,
            pinned_tab_count,
            regular_tab_count,
            ..LayoutVisibilityState::default()
        };
        let chrome_rects =
            self.layout
                .compute_rects(self.window_width, self.window_height, &vis);
        let start_page = self.build_start_page_data();
        let current_tab = self.current_tab().cloned();
        let pdf_active = current_tab.as_ref().is_some_and(|t| t.is_pdf_view);

        EdgeAppSnapshot {
            theme: self.theme,
            palette,
            window_width: self.window_width,
            window_height: self.window_height,
            is_private: self.tabs.window_is_private,
            current_tab_id: self.tabs.current_tab_id.map(|g| g.to_hyphenated()),
            current_tab: current_tab.clone(),
            tabs: self.tabs.tabs.clone(),
            tab_headers: self.tabs.tab_headers.clone(),
            favorites_bar_items: self.tabs.favorites_bar_items.clone(),
            chrome: self.tabs.chrome.clone(),
            chrome_rects,
            omnibox_suggestions: self.tabs.omnibox_suggestions.clone(),
            hub_open: self.hub.is_open,
            hub_section: self.hub.active_section,
            hub_pinned: self.hub.pinned,
            hub_expanded: self.hub.expanded,
            favorites: self.store.load_favorites(),
            reading_list: self.store.load_reading_list(),
            history: self.store.load_history(),
            downloads: self.downloads.get_snapshots(),
            set_aside_tabs: self.store.load_set_aside_tabs(),
            reading_view_active: current_tab
                .as_ref()
                .is_some_and(|t| t.is_reading_view),
            reading_options: self.reading.options.clone(),
            read_aloud_visible: self.read_aloud.visible,
            read_aloud_playing: self.read_aloud.is_playing,
            pdf_active,
            pdf_current_page: current_tab.as_ref().map_or(1, |t| t.pdf_current_page),
            pdf_page_count: current_tab
                .as_ref()
                .and_then(|t| t.pdf_document.as_ref())
                .map_or(0, |d| d.page_count),
            pdf_zoom: current_tab.as_ref().map_or(1.0, |t| t.pdf_zoom),
            find_open: self.find.visible,
            find_query: self.find.query.clone(),
            find_match_index: self.find.match_index,
            find_match_count: self.find.match_count,
            web_note: self.nps.web_note.clone(),
            print: self.nps.print.clone(),
            full_screen: self.nps.full_screen.clone(),
            settings: self.nps.settings.clone(),
            adaptive_chrome: self.nps.adaptive_chrome.clone(),
            download_prompt: self.nps.download_prompt.clone(),
            active_dialog: self.nps.dialog.active_dialog.clone(),
            transient_status: self.nps.transient_status.clone(),
            devtools_open: self.devtools.is_open,
            devtools_panel: self.devtools.active_panel,
            start_page,
            about: self.nps.settings.about.clone(),
            stomp_config: self.stomp_config.clone(),
        }
    }

    fn sync_hub_from_store(&mut self) {
        self.hub.favorites = self.store.load_favorites();
        self.hub.reading_list = self.store.load_reading_list();
        self.hub.history = self.store.load_history();
        self.hub.set_aside_tabs = self.store.load_set_aside_tabs();
        self.hub.update_presentation();
    }

    fn build_start_page_data(&self) -> StartPageData {
        build_start_page_data(
            self.tabs.window_is_private,
            self.theme == ThemeMode::Dark,
            &self.store.new_tab_mode(),
            &self.store.search_template(),
            &self.store.load_favorites(),
            &self.store.load_history(),
        )
    }

    fn resolve_tab_id(&self, explicit: Option<&str>) -> Option<Guid> {
        explicit
            .and_then(Guid::try_parse)
            .or(self.tabs.current_tab_id)
    }

    fn current_tab(&self) -> Option<&BrowserTab> {
        let id = self.tabs.current_tab_id?;
        self.tabs.tabs.iter().find(|t| t.id == id)
    }

    fn current_tab_index(&self) -> Option<usize> {
        let id = self.tabs.current_tab_id?;
        self.tabs.tabs.iter().position(|t| t.id == id)
    }

    fn execute_accelerator(&mut self, action: AcceleratorAction) {
        match action {
            AcceleratorAction::ReopenClosedTab => {
                if let Some(addr) = self.tabs.closed_tabs.pop() {
                    self.tabs.create_tab(Some(&addr), true, false, false);
                }
            }
            AcceleratorAction::NewTab => {
                self.tabs.new_tab_click();
            }
            AcceleratorAction::CloseTab => {
                if let Some(id) = self.tabs.current_tab_id {
                    self.tabs.close_tab(id, true);
                }
            }
            AcceleratorAction::FocusAddressBar => self.tabs.focus_address_bar(),
            AcceleratorAction::Refresh => self.tabs.refresh_click(),
            AcceleratorAction::Back => self.tabs.back_click(),
            AcceleratorAction::Forward => self.tabs.forward_click(),
            AcceleratorAction::Home => self.tabs.home_click(),
            AcceleratorAction::OpenFind => {
                let cur = self.current_tab().cloned();
                let _ = self.find.open(cur.as_ref());
            }
            AcceleratorAction::FindNext => {
                let _ = self.find.step(false);
            }
            AcceleratorAction::FindPrevious => {
                let _ = self.find.step(true);
            }
            AcceleratorAction::OpenHistoryHub => {
                self.nps.settings.open = false;
                self.hub.open_hub(
                    HubSection::History,
                    &self.store,
                    self.window_width,
                    self.window_height,
                );
            }
            AcceleratorAction::OpenDownloadsHub => {
                self.nps.settings.open = false;
                self.hub.open_hub(
                    HubSection::Downloads,
                    &self.store,
                    self.window_width,
                    self.window_height,
                );
            }
            AcceleratorAction::Print => {
                if let Some(tab) = self.current_tab().cloned() {
                    let _ = self.nps.print.prepare_preview(&tab, true);
                }
            }
            AcceleratorAction::ZoomIn => {
                if let Some(idx) = self.current_tab_index() {
                    self.zoom.zoom_in(&mut self.tabs.tabs[idx]);
                }
                self.tabs.update_chrome();
            }
            AcceleratorAction::ZoomOut => {
                if let Some(idx) = self.current_tab_index() {
                    self.zoom.zoom_out(&mut self.tabs.tabs[idx]);
                }
                self.tabs.update_chrome();
            }
            AcceleratorAction::ZoomReset => {
                if let Some(idx) = self.current_tab_index() {
                    self.zoom.reset_zoom(&mut self.tabs.tabs[idx]);
                }
                self.tabs.update_chrome();
            }
            AcceleratorAction::ActivateNumberedTab { index } => {
                if let Some(target_idx) = resolve_numbered_tab_index(index, self.tabs.tabs.len()) {
                    let id = self.tabs.tabs[target_idx].id;
                    self.tabs.switch_tab(id);
                }
            }
            AcceleratorAction::CycleTab { direction } => {
                if let Some(cur_id) = self.tabs.current_tab_id
                    && let Some(cur_idx) = self.tabs.tabs.iter().position(|t| t.id == cur_id)
                    && let Some(next_idx) =
                        compute_cycle_tab_index(cur_idx, self.tabs.tabs.len(), direction)
                {
                    let id = self.tabs.tabs[next_idx].id;
                    self.tabs.switch_tab(id);
                }
            }
            AcceleratorAction::ToggleFullScreen => {
                self.nps.full_screen.toggle();
            }
            AcceleratorAction::ToggleDevTools => {
                self.devtools.toggle_open();
            }
            AcceleratorAction::ClearBrowsingData => {
                self.nps.prompt_clear_browsing_data();
            }
            AcceleratorAction::NewPrivateWindow => {
                self.nps.open_inprivate_dialog();
            }
            AcceleratorAction::Escape => {
                let ctx = EscapeContext {
                    tab_drag_active: self.tabs.tab_drag.pointer_id.is_some(),
                    omnibox_popup_open: self.tabs.chrome.omnibox_popup_open,
                    omnibox_editing: self.tabs.omnibox_editing,
                    read_aloud_visible: self.read_aloud.visible,
                    web_note_active: self.nps.web_note.active,
                    find_bar_visible: self.find.visible,
                    side_pane_open: self.hub.is_open || self.nps.settings.open,
                    tab_previews_visible: self.tabs.chrome.tab_preview_bar_visible,
                    is_full_screen: self.nps.full_screen.is_full_screen,
                    current_tab_loading: self.current_tab().is_some_and(|t| t.is_loading),
                };
                match resolve_escape_action(ctx) {
                    EscapeAction::DismissOmniboxPreview => {
                        self.tabs.dismiss_omnibox_selection_preview();
                    }
                    EscapeAction::CloseOmniboxAndFocusContent => {
                        self.tabs.close_omnibox_popup(true, true);
                    }
                    EscapeAction::StopReadAloud => self.read_aloud.stop(false),
                    EscapeAction::ExitWebNote => self.nps.web_note.exit(),
                    EscapeAction::CloseFindBar => self.find.close(self.tabs.current_tab_id),
                    EscapeAction::CloseSidePane => {
                        self.hub.close_pane();
                        self.nps.settings.open = false;
                    }
                    EscapeAction::HideTabPreviews => self.tabs.hide_tab_previews(),
                    EscapeAction::ExitFullScreen => self.nps.full_screen.exit(),
                    EscapeAction::CancelTabDrag | EscapeAction::StopLoading | EscapeAction::None => {}
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_edge_app_json_roundtrip_tabs_settings_notes_print_devtools() {
        let mut app = LegacyEdgeApp::new();
        let snap0: Value = serde_json::from_str(&app.snapshot_json()).unwrap();
        assert_eq!(snap0["tabs"].as_array().unwrap().len(), 1);
        assert_eq!(snap0["theme"], "Light");

        // Navigate & switch theme
        let nav_res: Value = serde_json::from_str(
            &app.dispatch_json(r#"{"cmd":"navigate","input":"example.com"}"#),
        )
        .unwrap();
        assert_eq!(nav_res["ok"], true);
        assert_eq!(nav_res["data"]["url"], "http://example.com");

        let done_res: Value = serde_json::from_str(
            &app.dispatch_json(
                r#"{"cmd":"navigation_completed","url":"http://example.com","title":"Example Domain","success":true}"#,
            ),
        )
        .unwrap();
        assert_eq!(done_res["ok"], true);

        let theme_res: Value = serde_json::from_str(
            &app.dispatch_json(r#"{"cmd":"set_theme","theme":"Dark"}"#),
        )
        .unwrap();
        assert_eq!(theme_res["ok"], true);
        assert_eq!(theme_res["snapshot"]["theme"], "Dark");

        // Web Note enter -> draw -> save -> exit
        let wn_res: Value =
            serde_json::from_str(&app.dispatch_json(r#"{"cmd":"enter_web_note"}"#)).unwrap();
        assert_eq!(wn_res["snapshot"]["web_note"]["active"], true);
        let stroke_res: Value = serde_json::from_str(
            &app.dispatch_json(
                r#"{"cmd":"add_web_note_stroke","points":[{"x":1,"y":2,"pressure":0.5}]}"#,
            ),
        )
        .unwrap();
        assert_eq!(stroke_res["data"]["stroke_id"], 1);
        let exit_res: Value =
            serde_json::from_str(&app.dispatch_json(r#"{"cmd":"exit_web_note"}"#)).unwrap();
        assert_eq!(exit_res["snapshot"]["web_note"]["active"], false);

        // Print preview -> dispatch
        let pr_res: Value =
            serde_json::from_str(&app.dispatch_json(r#"{"cmd":"open_print"}"#)).unwrap();
        assert_eq!(pr_res["snapshot"]["print"]["preview_open"], true);
        let job_res: Value =
            serde_json::from_str(&app.dispatch_json(r#"{"cmd":"dispatch_print"}"#)).unwrap();
        assert_eq!(job_res["data"]["print_job"]["job_id"], 1);

        // DevTools toggle & eval
        let dt_res: Value =
            serde_json::from_str(&app.dispatch_json(r#"{"cmd":"devtools_toggle"}"#)).unwrap();
        assert_eq!(dt_res["snapshot"]["devtools_open"], true);
        let eval_res: Value = serde_json::from_str(
            &app.dispatch_json(r#"{"cmd":"devtools_eval","expression":"1 + 2"}"#),
        )
        .unwrap();
        assert_eq!(eval_res["ok"], true);

        // Start page HTML
        let start_res: Value =
            serde_json::from_str(&app.dispatch_json(r#"{"cmd":"get_start_page_html"}"#)).unwrap();
        assert!(start_res["data"]["html"]
            .as_str()
            .unwrap()
            .contains("Where to next?"));
    }
}
