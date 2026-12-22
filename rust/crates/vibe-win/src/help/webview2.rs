//! Microsoft Edge WebView2 host controller (`WebView2Host`, `CoreWebView2Environment`,
//! `CoreWebView2Controller`, `CoreWebView2`, `CoreWebView2Settings`) with navigation
//! lifecycle event queue, bidirectional message bridge, document-created script registry,
//! and virtual host name to folder mapping.

use std::collections::{BTreeMap, VecDeque};

use super::HelpError;

/// Default simulated Microsoft Edge WebView2 Runtime version.
pub const WEBVIEW2_RUNTIME_VERSION: &str = "132.0.2957.127";
/// Microsoft Edge WebView2 Runtime client GUID.
pub const WEBVIEW2_CLIENT_GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
/// Display name registered under EdgeUpdate Clients.
pub const WEBVIEW2_RUNTIME_NAME: &str = "Microsoft Edge WebView2 Runtime";
/// Default installation path for registry discovery.
pub const WEBVIEW2_RUNTIME_LOCATION: &str =
    r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\132.0.2957.127";
/// Default Edge WebView2 user-agent string.
pub const COREWEBVIEW2_DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 Edg/132.0.2957.127";

/// Registry entry describing WebView2 Runtime availability (matches `WebView2Loader.dll` probing).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebView2RegistryEntry {
    pub root: &'static str,
    pub sub_key: String,
    pub pv: String,
    pub name: String,
    pub location: String,
}

/// Rectangle in host client coordinates (pixels).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WebView2Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl WebView2Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

/// ARGB color used for `DefaultBackgroundColor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WebView2Color {
    pub a: u8,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Default for WebView2Color {
    fn default() -> Self {
        Self {
            a: 255,
            r: 255,
            g: 255,
            b: 255,
        }
    }
}

/// `COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND` for virtual host folder mappings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum HostResourceAccessKind {
    Deny = 0,
    Allow = 1,
    DenyCors = 2,
}

/// Mapping from a synthetic host name (e.g. `appassets.example`) to a local folder path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualHostMapping {
    pub host_name: String,
    pub folder_path: String,
    pub access_kind: HostResourceAccessKind,
}

/// `COREWEBVIEW2_WEB_RESOURCE_CONTEXT` values for resource request filtering.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum WebResourceContext {
    All = 0,
    Document = 1,
    Stylesheet = 2,
    Image = 3,
    Media = 4,
    Font = 5,
    Script = 6,
    XmlHttpRequest = 7,
    Fetch = 8,
    Other = 16,
}

/// Registered `AddWebResourceRequestedFilter` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebResourceFilter {
    pub uri_pattern: String,
    pub resource_context: WebResourceContext,
}

/// A message exchanged across the host/page `window.chrome.webview` bridge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebMessage {
    pub payload: String,
    pub is_json: bool,
    pub source: String,
}

/// Script registered via `AddScriptToExecuteOnDocumentCreated`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentCreatedScript {
    pub id: String,
    pub script: String,
}

/// Queued WebView2 navigation and bridge events delivered to the host application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavigationEvent {
    NavigationStarting {
        navigation_id: u64,
        uri: String,
        is_user_initiated: bool,
        is_redirected: bool,
    },
    ContentLoading {
        navigation_id: u64,
        is_error_page: bool,
    },
    SourceChanged {
        is_new_document: bool,
    },
    HistoryChanged,
    DomContentLoaded {
        navigation_id: u64,
    },
    NavigationCompleted {
        navigation_id: u64,
        is_success: bool,
        http_status_code: u16,
    },
    DocumentTitleChanged {
        title: String,
    },
    WebMessageReceived(WebMessage),
    NewWindowRequested {
        uri: String,
        is_user_initiated: bool,
    },
    WindowCloseRequested,
}

/// `ICoreWebView2Settings` (v1 through v9) configuration state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreWebView2Settings {
    pub is_script_enabled: bool,
    pub is_web_message_enabled: bool,
    pub are_default_script_dialogs_enabled: bool,
    pub is_status_bar_enabled: bool,
    pub are_dev_tools_enabled: bool,
    pub are_default_context_menus_enabled: bool,
    pub are_host_objects_allowed: bool,
    pub is_zoom_control_enabled: bool,
    pub is_built_in_error_page_enabled: bool,
    pub user_agent: String,
    pub are_browser_accelerator_keys_enabled: bool,
    pub is_password_autosave_enabled: bool,
    pub is_general_autofill_enabled: bool,
    pub is_pinch_zoom_enabled: bool,
    pub is_swipe_navigation_enabled: bool,
}

impl Default for CoreWebView2Settings {
    fn default() -> Self {
        Self {
            is_script_enabled: true,
            is_web_message_enabled: true,
            are_default_script_dialogs_enabled: true,
            is_status_bar_enabled: true,
            are_dev_tools_enabled: true,
            are_default_context_menus_enabled: true,
            are_host_objects_allowed: true,
            is_zoom_control_enabled: true,
            is_built_in_error_page_enabled: true,
            user_agent: COREWEBVIEW2_DEFAULT_USER_AGENT.to_string(),
            are_browser_accelerator_keys_enabled: true,
            is_password_autosave_enabled: false,
            is_general_autofill_enabled: true,
            is_pinch_zoom_enabled: true,
            is_swipe_navigation_enabled: true,
        }
    }
}

/// `ICoreWebView2` instance managing navigation, history, scripts, virtual hosts, and messaging.
#[derive(Debug, Clone)]
pub struct CoreWebView2 {
    browser_process_id: u32,
    settings: CoreWebView2Settings,
    source: String,
    document_title: String,
    current_html: Option<String>,
    history: Vec<String>,
    history_index: Option<usize>,
    next_navigation_id: u64,
    next_script_id: u64,
    document_scripts: Vec<DocumentCreatedScript>,
    virtual_hosts: BTreeMap<String, VirtualHostMapping>,
    resource_filters: Vec<WebResourceFilter>,
    outbound_messages: VecDeque<WebMessage>,
    event_queue: VecDeque<NavigationEvent>,
    is_muted: bool,
    is_suspended: bool,
}

impl CoreWebView2 {
    pub fn new(browser_process_id: u32) -> Self {
        Self {
            browser_process_id,
            settings: CoreWebView2Settings::default(),
            source: "about:blank".to_string(),
            document_title: String::new(),
            current_html: None,
            history: Vec::new(),
            history_index: None,
            next_navigation_id: 1,
            next_script_id: 1,
            document_scripts: Vec::new(),
            virtual_hosts: BTreeMap::new(),
            resource_filters: Vec::new(),
            outbound_messages: VecDeque::new(),
            event_queue: VecDeque::new(),
            is_muted: false,
            is_suspended: false,
        }
    }

    pub fn browser_process_id(&self) -> u32 {
        self.browser_process_id
    }

    pub fn settings(&self) -> &CoreWebView2Settings {
        &self.settings
    }

    pub fn settings_mut(&mut self) -> &mut CoreWebView2Settings {
        &mut self.settings
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn document_title(&self) -> &str {
        &self.document_title
    }

    pub fn current_html(&self) -> Option<&str> {
        self.current_html.as_deref()
    }

    pub fn can_go_back(&self) -> bool {
        matches!(self.history_index, Some(idx) if idx > 0)
    }

    pub fn can_go_forward(&self) -> bool {
        matches!(self.history_index, Some(idx) if idx + 1 < self.history.len())
    }

    pub fn is_muted(&self) -> bool {
        self.is_muted
    }

    pub fn set_muted(&mut self, muted: bool) {
        self.is_muted = muted;
    }

    pub fn is_suspended(&self) -> bool {
        self.is_suspended
    }

    pub fn try_suspend(&mut self) -> bool {
        self.is_suspended = true;
        true
    }

    pub fn resume(&mut self) {
        self.is_suspended = false;
    }

    /// Navigate to a URL (`http://`, `https://`, `about:`, `file://`, `data:`, or virtual host).
    pub fn navigate(&mut self, uri: &str) -> Result<u64, HelpError> {
        let trimmed = uri.trim();
        if trimmed.is_empty() || !is_supported_uri_scheme(trimmed) {
            return Err(HelpError::InvalidArgument(format!(
                "invalid WebView2 navigation URI: {uri}"
            )));
        }

        let nav_id = self.alloc_navigation_id();
        self.event_queue.push_back(NavigationEvent::NavigationStarting {
            navigation_id: nav_id,
            uri: trimmed.to_string(),
            is_user_initiated: false,
            is_redirected: false,
        });

        self.current_html = None;
        self.source = trimmed.to_string();
        self.push_history(trimmed.to_string());

        self.event_queue.push_back(NavigationEvent::ContentLoading {
            navigation_id: nav_id,
            is_error_page: false,
        });
        self.event_queue.push_back(NavigationEvent::SourceChanged {
            is_new_document: true,
        });
        self.event_queue.push_back(NavigationEvent::HistoryChanged);
        self.event_queue
            .push_back(NavigationEvent::DomContentLoaded {
                navigation_id: nav_id,
            });
        self.event_queue
            .push_back(NavigationEvent::NavigationCompleted {
                navigation_id: nav_id,
                is_success: true,
                http_status_code: 200,
            });

        Ok(nav_id)
    }

    /// Load an inline HTML document directly (`ICoreWebView2::NavigateToString`).
    pub fn navigate_to_string(&mut self, html: &str) -> u64 {
        let nav_id = self.alloc_navigation_id();
        self.event_queue.push_back(NavigationEvent::NavigationStarting {
            navigation_id: nav_id,
            uri: "about:blank".to_string(),
            is_user_initiated: false,
            is_redirected: false,
        });

        self.source = "about:blank".to_string();
        self.current_html = Some(html.to_string());
        self.push_history("about:blank".to_string());

        self.event_queue.push_back(NavigationEvent::ContentLoading {
            navigation_id: nav_id,
            is_error_page: false,
        });
        self.event_queue.push_back(NavigationEvent::SourceChanged {
            is_new_document: true,
        });
        self.event_queue.push_back(NavigationEvent::HistoryChanged);

        if let Some(title) = extract_html_title(html) {
            if title != self.document_title {
                self.document_title = title.clone();
                self.event_queue
                    .push_back(NavigationEvent::DocumentTitleChanged { title });
            }
        }

        self.event_queue
            .push_back(NavigationEvent::DomContentLoaded {
                navigation_id: nav_id,
            });
        self.event_queue
            .push_back(NavigationEvent::NavigationCompleted {
                navigation_id: nav_id,
                is_success: true,
                http_status_code: 200,
            });

        nav_id
    }

    /// Navigate backward in history if possible.
    pub fn go_back(&mut self) -> Option<u64> {
        let idx = self.history_index?;
        if idx == 0 {
            return None;
        }
        let new_idx = idx - 1;
        self.history_index = Some(new_idx);
        let uri = self.history[new_idx].clone();
        Some(self.emit_history_navigation(uri))
    }

    /// Navigate forward in history if possible.
    pub fn go_forward(&mut self) -> Option<u64> {
        let idx = self.history_index?;
        if idx + 1 >= self.history.len() {
            return None;
        }
        let new_idx = idx + 1;
        self.history_index = Some(new_idx);
        let uri = self.history[new_idx].clone();
        Some(self.emit_history_navigation(uri))
    }

    /// Reload the current document.
    pub fn reload(&mut self) -> u64 {
        let uri = self.source.clone();
        self.emit_history_navigation(uri)
    }

    /// Post a JSON message from host to page (`ICoreWebView2::PostWebMessageAsJson`).
    pub fn post_web_message_as_json(&mut self, json: &str) -> Result<(), HelpError> {
        if !self.settings.is_web_message_enabled {
            return Err(HelpError::Disabled("IsWebMessageEnabled"));
        }
        let trimmed = json.trim();
        if trimmed.is_empty() || !looks_like_json_value(trimmed) {
            return Err(HelpError::InvalidArgument(format!(
                "invalid JSON payload for PostWebMessageAsJson: {json}"
            )));
        }
        self.outbound_messages.push_back(WebMessage {
            payload: trimmed.to_string(),
            is_json: true,
            source: self.source.clone(),
        });
        Ok(())
    }

    /// Post a plain string message from host to page (`ICoreWebView2::PostWebMessageAsString`).
    pub fn post_web_message_as_string(&mut self, text: &str) -> Result<(), HelpError> {
        if !self.settings.is_web_message_enabled {
            return Err(HelpError::Disabled("IsWebMessageEnabled"));
        }
        self.outbound_messages.push_back(WebMessage {
            payload: text.to_string(),
            is_json: false,
            source: self.source.clone(),
        });
        Ok(())
    }

    /// Deliver a message sent by page JavaScript (`window.chrome.webview.postMessage(...)`)
    /// into the host event queue.
    pub fn receive_web_message_from_page(
        &mut self,
        payload: &str,
        is_json: bool,
    ) -> Result<(), HelpError> {
        if !self.settings.is_web_message_enabled {
            return Err(HelpError::Disabled("IsWebMessageEnabled"));
        }
        self.event_queue
            .push_back(NavigationEvent::WebMessageReceived(WebMessage {
                payload: payload.to_string(),
                is_json,
                source: self.source.clone(),
            }));
        Ok(())
    }

    /// Drain all pending host-to-page messages queued via `post_web_message_*`.
    pub fn take_outbound_messages(&mut self) -> Vec<WebMessage> {
        self.outbound_messages.drain(..).collect()
    }

    /// Register a JavaScript snippet to execute on every new document creation.
    pub fn add_script_to_execute_on_document_created(&mut self, script: &str) -> String {
        let id = format!("script-{}", self.next_script_id);
        self.next_script_id += 1;
        self.document_scripts.push(DocumentCreatedScript {
            id: id.clone(),
            script: script.to_string(),
        });
        id
    }

    /// Remove a previously registered document-created script by ID.
    pub fn remove_script_to_execute_on_document_created(&mut self, script_id: &str) -> bool {
        let before = self.document_scripts.len();
        self.document_scripts.retain(|s| s.id != script_id);
        self.document_scripts.len() < before
    }

    /// List all active document-created scripts in registration order.
    pub fn document_created_scripts(&self) -> &[DocumentCreatedScript] {
        &self.document_scripts
    }

    /// Map a virtual host name to a local folder (`ICoreWebView2_3::SetVirtualHostNameToFolderMapping`).
    pub fn set_virtual_host_name_to_folder_mapping(
        &mut self,
        host_name: &str,
        folder_path: &str,
        access_kind: HostResourceAccessKind,
    ) -> Result<(), HelpError> {
        let host = host_name.trim().to_ascii_lowercase();
        let folder = folder_path.trim();
        if host.is_empty() || host.contains('/') || host.contains('\\') || host.contains(' ') {
            return Err(HelpError::InvalidArgument(format!(
                "invalid virtual host name: {host_name}"
            )));
        }
        if folder.is_empty() {
            return Err(HelpError::InvalidArgument(
                "virtual host folder_path cannot be empty".into(),
            ));
        }
        self.virtual_hosts.insert(
            host.clone(),
            VirtualHostMapping {
                host_name: host,
                folder_path: folder.to_string(),
                access_kind,
            },
        );
        Ok(())
    }

    /// Remove a virtual host mapping by host name.
    pub fn clear_virtual_host_name_to_folder_mapping(&mut self, host_name: &str) -> bool {
        let key = host_name.trim().to_ascii_lowercase();
        self.virtual_hosts.remove(&key).is_some()
    }

    /// Resolve a URI against registered virtual host mappings, returning `(mapping, relative_path)`.
    /// Rejects `..` path traversal segments.
    pub fn resolve_virtual_host_uri(&self, uri: &str) -> Option<(VirtualHostMapping, String)> {
        let rest = uri
            .strip_prefix("https://")
            .or_else(|| uri.strip_prefix("http://"))?;
        let (host_port, path_and_query) = match rest.find('/') {
            Some(idx) => (&rest[..idx], &rest[idx + 1..]),
            None => (rest, ""),
        };
        let host = host_port
            .split(':')
            .next()
            .unwrap_or(host_port)
            .to_ascii_lowercase();
        let mapping = self.virtual_hosts.get(&host)?.clone();

        let path_only = path_and_query
            .split(['?', '#'])
            .next()
            .unwrap_or(path_and_query);
        let rel = if path_only.is_empty() {
            "index.html".to_string()
        } else {
            let mut clean_parts = Vec::new();
            for seg in path_only.split('/') {
                if seg.is_empty() || seg == "." {
                    continue;
                }
                if seg == ".." {
                    return None;
                }
                clean_parts.push(seg);
            }
            if clean_parts.is_empty() {
                "index.html".to_string()
            } else {
                clean_parts.join("/")
            }
        };
        Some((mapping, rel))
    }

    /// Register a `WebResourceRequested` URI filter.
    pub fn add_web_resource_requested_filter(
        &mut self,
        uri_pattern: &str,
        resource_context: WebResourceContext,
    ) {
        self.resource_filters.push(WebResourceFilter {
            uri_pattern: uri_pattern.to_string(),
            resource_context,
        });
    }

    /// Remove a matching `WebResourceRequested` URI filter.
    pub fn remove_web_resource_requested_filter(
        &mut self,
        uri_pattern: &str,
        resource_context: WebResourceContext,
    ) -> bool {
        let before = self.resource_filters.len();
        self.resource_filters
            .retain(|f| !(f.uri_pattern == uri_pattern && f.resource_context == resource_context));
        self.resource_filters.len() < before
    }

    /// Inspect queued navigation/bridge events without consuming them.
    pub fn events(&self) -> &VecDeque<NavigationEvent> {
        &self.event_queue
    }

    /// Drain all queued navigation/bridge events in FIFO order.
    pub fn drain_events(&mut self) -> Vec<NavigationEvent> {
        self.event_queue.drain(..).collect()
    }

    fn alloc_navigation_id(&mut self) -> u64 {
        let id = self.next_navigation_id;
        self.next_navigation_id += 1;
        id
    }

    fn push_history(&mut self, uri: String) {
        if let Some(idx) = self.history_index {
            self.history.truncate(idx + 1);
        }
        self.history.push(uri);
        self.history_index = Some(self.history.len() - 1);
    }

    fn emit_history_navigation(&mut self, uri: String) -> u64 {
        let nav_id = self.alloc_navigation_id();
        self.source = uri.clone();
        self.event_queue.push_back(NavigationEvent::NavigationStarting {
            navigation_id: nav_id,
            uri,
            is_user_initiated: false,
            is_redirected: false,
        });
        self.event_queue.push_back(NavigationEvent::ContentLoading {
            navigation_id: nav_id,
            is_error_page: false,
        });
        self.event_queue.push_back(NavigationEvent::SourceChanged {
            is_new_document: true,
        });
        self.event_queue.push_back(NavigationEvent::HistoryChanged);
        self.event_queue
            .push_back(NavigationEvent::DomContentLoaded {
                navigation_id: nav_id,
            });
        self.event_queue
            .push_back(NavigationEvent::NavigationCompleted {
                navigation_id: nav_id,
                is_success: true,
                http_status_code: 200,
            });
        nav_id
    }
}

/// `ICoreWebView2Controller` owning window placement, visibility, zoom, and its `CoreWebView2`.
#[derive(Debug, Clone)]
pub struct CoreWebView2Controller {
    pub id: u32,
    pub parent_hwnd: u64,
    pub is_visible: bool,
    pub bounds: WebView2Rect,
    pub zoom_factor: f64,
    pub rasterization_scale: f64,
    pub default_background_color: WebView2Color,
    pub allow_external_drop: bool,
    pub is_closed: bool,
    webview: CoreWebView2,
}

impl CoreWebView2Controller {
    pub fn new(id: u32, parent_hwnd: u64, bounds: WebView2Rect, browser_process_id: u32) -> Self {
        Self {
            id,
            parent_hwnd,
            is_visible: true,
            bounds,
            zoom_factor: 1.0,
            rasterization_scale: 1.0,
            default_background_color: WebView2Color::default(),
            allow_external_drop: true,
            is_closed: false,
            webview: CoreWebView2::new(browser_process_id),
        }
    }

    pub fn set_bounds_and_zoom_factor(&mut self, bounds: WebView2Rect, zoom_factor: f64) {
        self.bounds = bounds;
        if zoom_factor.is_finite() && zoom_factor > 0.0 {
            self.zoom_factor = zoom_factor;
        }
    }

    pub fn close(&mut self) {
        self.is_closed = true;
        self.is_visible = false;
    }

    pub fn core_webview2(&self) -> &CoreWebView2 {
        &self.webview
    }

    pub fn core_webview2_mut(&mut self) -> &mut CoreWebView2 {
        &mut self.webview
    }
}

/// `ICoreWebView2Environment` managing browser process metadata and controllers.
#[derive(Debug, Clone)]
pub struct CoreWebView2Environment {
    pub id: u32,
    pub browser_version: String,
    pub user_data_folder: String,
    pub browser_process_id: u32,
    pub additional_browser_arguments: String,
    pub stomp_bridge: Option<StompWebViewBridge>,
    next_controller_id: u32,
    controllers: BTreeMap<u32, CoreWebView2Controller>,
}

impl CoreWebView2Environment {
    pub fn new(
        id: u32,
        browser_version: impl Into<String>,
        user_data_folder: impl Into<String>,
        browser_process_id: u32,
    ) -> Self {
        Self {
            id,
            browser_version: browser_version.into(),
            user_data_folder: user_data_folder.into(),
            browser_process_id,
            additional_browser_arguments: String::new(),
            stomp_bridge: None,
            next_controller_id: 1,
            controllers: BTreeMap::new(),
        }
    }

    pub fn create_controller(&mut self, parent_hwnd: u64, bounds: WebView2Rect) -> u32 {
        let id = self.next_controller_id;
        self.next_controller_id += 1;
        let ctrl = CoreWebView2Controller::new(id, parent_hwnd, bounds, self.browser_process_id);
        self.controllers.insert(id, ctrl);
        id
    }

    pub fn controller(&self, id: u32) -> Option<&CoreWebView2Controller> {
        self.controllers.get(&id)
    }

    pub fn controller_mut(&mut self, id: u32) -> Option<&mut CoreWebView2Controller> {
        self.controllers.get_mut(&id)
    }

    pub fn close_controller(&mut self, id: u32) -> bool {
        if let Some(ctrl) = self.controllers.get_mut(&id) {
            ctrl.close();
            true
        } else {
            false
        }
    }
}

/// Top-level WebView2 runtime host managing environments and runtime version discovery.
#[derive(Debug, Clone)]
pub struct WebView2Host {
    browser_version: String,
    next_env_id: u32,
    next_pid: u32,
    environments: BTreeMap<u32, CoreWebView2Environment>,
}

impl Default for WebView2Host {
    fn default() -> Self {
        Self::new()
    }
}

impl WebView2Host {
    pub fn new() -> Self {
        Self {
            browser_version: WEBVIEW2_RUNTIME_VERSION.to_string(),
            next_env_id: 1,
            next_pid: 4200,
            environments: BTreeMap::new(),
        }
    }

    pub fn with_version(mut self, version: impl Into<String>) -> Self {
        self.browser_version = version.into();
        self
    }

    pub fn available_browser_version_string(&self) -> &str {
        &self.browser_version
    }

    /// Return the standard HKLM / WOW6432Node / HKCU EdgeUpdate registry entries.
    pub fn registry_entries(&self) -> Vec<WebView2RegistryEntry> {
        let version = self.browser_version.clone();
        let location = format!(
            r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\{}",
            self.browser_version
        );
        vec![
            WebView2RegistryEntry {
                root: "HKLM",
                sub_key: format!(r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT_GUID}"),
                pv: version.clone(),
                name: WEBVIEW2_RUNTIME_NAME.to_string(),
                location: location.clone(),
            },
            WebView2RegistryEntry {
                root: "HKLM",
                sub_key: format!(
                    r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT_GUID}"
                ),
                pv: version.clone(),
                name: WEBVIEW2_RUNTIME_NAME.to_string(),
                location: location.clone(),
            },
            WebView2RegistryEntry {
                root: "HKCU",
                sub_key: format!(r"Software\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT_GUID}"),
                pv: version,
                name: WEBVIEW2_RUNTIME_NAME.to_string(),
                location,
            },
        ]
    }

    pub fn create_environment(&mut self, user_data_folder: impl Into<String>) -> u32 {
        let id = self.next_env_id;
        self.next_env_id += 1;
        let pid = self.next_pid;
        self.next_pid += 4;
        let env =
            CoreWebView2Environment::new(id, self.browser_version.clone(), user_data_folder, pid);
        self.environments.insert(id, env);
        id
    }

    pub fn environment(&self, id: u32) -> Option<&CoreWebView2Environment> {
        self.environments.get(&id)
    }

    pub fn environment_mut(&mut self, id: u32) -> Option<&mut CoreWebView2Environment> {
        self.environments.get_mut(&id)
    }

    /// `WebView2Loader.dll!GetAvailableCoreWebView2BrowserVersionString`.
    /// Returns the installed/backed runtime version string, or validates an explicit
    /// `browser_executable_folder` override when supplied.
    pub fn get_available_core_webview2_browser_version_string(
        &self,
        browser_executable_folder: Option<&str>,
    ) -> Result<String, HelpError> {
        if let Some(folder) = browser_executable_folder {
            let trimmed = folder.trim();
            if !trimmed.is_empty() && trimmed.eq_ignore_ascii_case("missing") {
                return Err(HelpError::NotFound(trimmed.to_string()));
            }
        }
        Ok(self.browser_version.clone())
    }

    /// `WebView2Loader.dll!CreateCoreWebView2EnvironmentWithOptions` wired to the
    /// STomp webview bridge configuration.
    pub fn create_core_webview2_environment_with_options(
        &mut self,
        browser_executable_folder: Option<&str>,
        user_data_folder: Option<&str>,
        stomp_bridge: Option<&StompWebViewBridge>,
        additional_browser_arguments: Option<&str>,
    ) -> Result<u32, HelpError> {
        let _version = self.get_available_core_webview2_browser_version_string(
            browser_executable_folder,
        )?;
        let udf = user_data_folder
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(r"C:\Users\Administrator\AppData\Local\Roblox\WebView2");
        let env_id = self.create_environment(udf);
        if let Some(env) = self.environments.get_mut(&env_id) {
            if let Some(bridge) = stomp_bridge {
                let proxy_arg = format!(
                    "--stomp-bridge={} --wisp-relay={}",
                    bridge.service_worker_scope, bridge.wisp_relay_url
                );
                let combined = match additional_browser_arguments {
                    Some(args) if !args.trim().is_empty() => format!("{args} {proxy_arg}"),
                    _ => proxy_arg,
                };
                env.additional_browser_arguments = combined;
                env.stomp_bridge = Some(bridge.clone());
            } else if let Some(args) = additional_browser_arguments {
                env.additional_browser_arguments = args.to_string();
            }
        }
        Ok(env_id)
    }
}

/// Real STomp webview transport descriptor attached to WebView2 environments created
/// through `WebView2Loader.dll!CreateCoreWebView2EnvironmentWithOptions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StompWebViewBridge {
    pub service_worker_scope: String,
    pub wisp_relay_url: String,
    pub roblox_cookie_sync_enabled: bool,
}

impl Default for StompWebViewBridge {
    fn default() -> Self {
        Self {
            service_worker_scope: "/stomp/".to_string(),
            wisp_relay_url: "wss://wisp.baby/".to_string(),
            roblox_cookie_sync_enabled: true,
        }
    }
}

/// `WebView2Loader.dll!CompareBrowserVersions`.
/// Parses dotted 4-part version strings (`major.minor.build.patch`) and returns
/// `-1`, `0`, or `1` via `*result`.
pub fn compare_browser_versions(version1: &str, version2: &str) -> Result<i32, HelpError> {
    let parse_ver = |s: &str| -> Result<[u64; 4], HelpError> {
        let mut parts = [0u64; 4];
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err(HelpError::InvalidArgument(
                "empty browser version string".to_string(),
            ));
        }
        let mut count = 0usize;
        for seg in trimmed.split('.') {
            if count >= 4 {
                return Err(HelpError::InvalidArgument(format!(
                    "too many components in browser version '{trimmed}'"
                )));
            }
            parts[count] = seg.parse::<u64>().map_err(|_| {
                HelpError::InvalidArgument(format!(
                    "invalid numeric segment '{seg}' in browser version '{trimmed}'"
                ))
            })?;
            count += 1;
        }
        Ok(parts)
    };
    let a = parse_ver(version1)?;
    let b = parse_ver(version2)?;
    Ok(match a.cmp(&b) {
        std::cmp::Ordering::Less => -1,
        std::cmp::Ordering::Equal => 0,
        std::cmp::Ordering::Greater => 1,
    })
}

fn is_supported_uri_scheme(uri: &str) -> bool {
    let lower = uri.to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("about:")
        || lower.starts_with("file://")
        || lower.starts_with("data:")
        || lower.starts_with("edge://")
}

fn looks_like_json_value(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() {
        return false;
    }
    match b[0] {
        b'{' => b.last() == Some(&b'}'),
        b'[' => b.last() == Some(&b']'),
        b'"' => b.len() >= 2 && b.last() == Some(&b'"'),
        b'-' | b'0'..=b'9' => true,
        _ => matches!(s, "true" | "false" | "null"),
    }
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start_tag = lower.find("<title")?;
    let content_start = start_tag + lower[start_tag..].find('>')? + 1;
    let rel_end = lower[content_start..].find("</title>")?;
    let raw = html[content_start..content_start + rel_end].trim();
    if raw.is_empty() {
        None
    } else {
        Some(raw.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_environment_controller_navigation_and_history_lifecycle() {
        let mut host = WebView2Host::new();
        assert_eq!(
            host.available_browser_version_string(),
            WEBVIEW2_RUNTIME_VERSION
        );
        assert_eq!(host.registry_entries().len(), 3);

        let env_id = host.create_environment(r"C:\Users\vida\AppData\Local\App\EBWebView");
        let env = host.environment_mut(env_id).unwrap();
        let ctrl_id = env.create_controller(0x10020, WebView2Rect::new(0, 0, 1024, 768));
        let ctrl = env.controller_mut(ctrl_id).unwrap();
        assert_eq!(ctrl.bounds.width(), 1024);
        assert_eq!(ctrl.bounds.height(), 768);

        let wv = ctrl.core_webview2_mut();
        let nav1 = wv.navigate("https://example.com/start").unwrap();
        assert_eq!(nav1, 1);
        assert_eq!(wv.source(), "https://example.com/start");
        assert!(!wv.can_go_back());

        let events = wv.drain_events();
        assert_eq!(events.len(), 6);
        assert!(matches!(
            &events[0],
            NavigationEvent::NavigationStarting { navigation_id: 1, uri, .. } if uri == "https://example.com/start"
        ));
        assert!(matches!(
            &events[5],
            NavigationEvent::NavigationCompleted {
                navigation_id: 1,
                is_success: true,
                http_status_code: 200
            }
        ));

        let nav2 = wv.navigate_to_string("<html><head><title>Help View</title></head><body>Hi</body></html>");
        assert_eq!(nav2, 2);
        assert_eq!(wv.document_title(), "Help View");
        assert!(wv.can_go_back());
        assert!(!wv.can_go_forward());

        assert!(wv.go_back().is_some());
        assert_eq!(wv.source(), "https://example.com/start");
        assert!(wv.can_go_forward());
        assert!(wv.go_forward().is_some());
        assert_eq!(wv.source(), "about:blank");
    }

    #[test]
    fn webview2_messaging_settings_scripts_and_virtual_hosts() {
        let mut wv = CoreWebView2::new(4200);
        wv.navigate("https://appassets.example/index.html").unwrap();
        wv.drain_events();

        // Scripts on document created
        let s1 = wv.add_script_to_execute_on_document_created("window.__host = true;");
        let s2 = wv.add_script_to_execute_on_document_created("console.log('ready');");
        assert_eq!(wv.document_created_scripts().len(), 2);
        assert!(wv.remove_script_to_execute_on_document_created(&s1));
        assert_eq!(wv.document_created_scripts().len(), 1);
        assert_eq!(wv.document_created_scripts()[0].id, s2);

        // Virtual host mapping and traversal guard
        wv.set_virtual_host_name_to_folder_mapping(
            "AppAssets.Example",
            r"C:\App\assets",
            HostResourceAccessKind::Allow,
        )
        .unwrap();
        let (mapping, rel) = wv
            .resolve_virtual_host_uri("https://appassets.example/js/main.js?v=1")
            .unwrap();
        assert_eq!(mapping.folder_path, r"C:\App\assets");
        assert_eq!(mapping.access_kind, HostResourceAccessKind::Allow);
        assert_eq!(rel, "js/main.js");
        assert!(
            wv.resolve_virtual_host_uri("https://appassets.example/../../secret.txt")
                .is_none()
        );

        // Bidirectional message bridge
        wv.post_web_message_as_json(r#"{"cmd":"ping"}"#).unwrap();
        wv.post_web_message_as_string("hello").unwrap();
        let outbound = wv.take_outbound_messages();
        assert_eq!(outbound.len(), 2);
        assert!(outbound[0].is_json);
        assert_eq!(outbound[1].payload, "hello");

        wv.receive_web_message_from_page(r#"{"cmd":"pong"}"#, true)
            .unwrap();
        let evs = wv.drain_events();
        assert!(matches!(
            &evs[0],
            NavigationEvent::WebMessageReceived(msg) if msg.is_json && msg.payload == r#"{"cmd":"pong"}"#
        ));

        // Disabling web messages in settings blocks both directions
        wv.settings_mut().is_web_message_enabled = false;
        assert!(matches!(
            wv.post_web_message_as_string("blocked"),
            Err(HelpError::Disabled("IsWebMessageEnabled"))
        ));
        assert!(matches!(
            wv.receive_web_message_from_page("blocked", false),
            Err(HelpError::Disabled("IsWebMessageEnabled"))
        ));
    }
}
