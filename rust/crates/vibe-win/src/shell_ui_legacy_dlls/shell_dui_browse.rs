//! Zero-dependency Rust implementations of legacy Windows shell, DirectUI,
//! browser frame, and shell extension DLLs:
//! - `shdocvw.dll`, `browseui.dll`, `explorerframe.dll` (`ShDocVwBrowseUi`)
//! - `dui70.dll`, `duser.dll` (`DirectUiEngine`)
//! - `ntshrui.dll`, `thumbcache.dll`, `themeui.dll`, `stobject.dll`, `actxprxy.dll` (`ShellExtensionsHost`)

use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// shdocvw.dll + browseui.dll + explorerframe.dll
// ---------------------------------------------------------------------------

/// `READYSTATE` values exposed by `IWebBrowser2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum ReadyState {
    Uninitialized = 0,
    Loading = 1,
    Loaded = 2,
    Interactive = 3,
    Complete = 4,
}

/// Entry stored by `IUrlHistoryStg2` (`shdocvw.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UrlHistoryEntry {
    pub url: String,
    pub title: String,
    pub visit_count: u32,
    pub last_visited_filetime: u64,
    pub flags: u32,
}

/// Navigation state for `IWebBrowser2` (`shdocvw.dll`).
#[derive(Debug, Clone)]
pub struct WebBrowser2State {
    pub location_url: String,
    pub location_name: String,
    pub home_url: String,
    pub ready_state: ReadyState,
    pub busy: bool,
    pub offline: bool,
    pub silent: bool,
    pub address_bar: bool,
    pub status_bar: bool,
    pub theater_mode: bool,
    back_stack: Vec<(String, String)>,
    forward_stack: Vec<(String, String)>,
}

impl Default for WebBrowser2State {
    fn default() -> Self {
        Self {
            location_url: String::new(),
            location_name: String::new(),
            home_url: "about:blank".to_string(),
            ready_state: ReadyState::Uninitialized,
            busy: false,
            offline: false,
            silent: false,
            address_bar: true,
            status_bar: true,
            theater_mode: false,
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
        }
    }
}

/// `AUTOCOMPLETEOPTIONS` flags for `IAutoComplete2` (`browseui.dll`).
pub mod aco_flags {
    pub const ACO_NONE: u32 = 0x0000;
    pub const ACO_AUTOSUGGEST: u32 = 0x0001;
    pub const ACO_AUTOAPPEND: u32 = 0x0002;
    pub const ACO_SEARCH: u32 = 0x0004;
    pub const ACO_FILTERPREFIXES: u32 = 0x0008;
    pub const ACO_USETAB: u32 = 0x0010;
    pub const ACO_UPDOWNKEYDROPSLIST: u32 = 0x0020;
    pub const ACO_RTLREADING: u32 = 0x0040;
}

/// Result of an `IAutoComplete2` prefix completion query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoCompleteResult {
    pub suggestions: Vec<String>,
    pub append_suffix: Option<String>,
}

/// `IAutoComplete2` engine (`browseui.dll`).
#[derive(Debug, Clone)]
pub struct AutoComplete2 {
    pub enabled: bool,
    pub options: u32,
    sources: Vec<String>,
}

impl Default for AutoComplete2 {
    fn default() -> Self {
        Self {
            enabled: true,
            options: aco_flags::ACO_AUTOSUGGEST | aco_flags::ACO_AUTOAPPEND,
            sources: Vec::new(),
        }
    }
}

impl AutoComplete2 {
    pub fn set_options(&mut self, options: u32) {
        self.options = options;
    }

    pub fn add_source(&mut self, candidate: impl Into<String>) {
        let s = candidate.into();
        if !self.sources.iter().any(|existing| existing == &s) {
            self.sources.push(s);
        }
    }

    pub fn clear_sources(&mut self) {
        self.sources.clear();
    }

    /// Computes prefix-matched suggestions and optional auto-append suffix.
    /// When `ACO_FILTERPREFIXES` is set, common URL prefixes (`http://`, `https://`, `www.`)
    /// are ignored if the typed prefix does not include them.
    pub fn complete_prefix(&self, prefix: &str, extra_candidates: &[&str]) -> AutoCompleteResult {
        if !self.enabled || prefix.is_empty() {
            return AutoCompleteResult {
                suggestions: Vec::new(),
                append_suffix: None,
            };
        }

        let lower_prefix = prefix.to_ascii_lowercase();
        let filter_prefixes = (self.options & aco_flags::ACO_FILTERPREFIXES) != 0;
        let mut matches: Vec<String> = Vec::new();

        let all_iter = self
            .sources
            .iter()
            .map(String::as_str)
            .chain(extra_candidates.iter().copied());

        for candidate in all_iter {
            let lower_cand = candidate.to_ascii_lowercase();
            let direct_match = lower_cand.starts_with(&lower_prefix);
            let stripped_match = if !direct_match && filter_prefixes {
                strip_url_scheme_prefix(&lower_cand)
                    .map(|rest| rest.starts_with(&lower_prefix))
                    .unwrap_or(false)
            } else {
                false
            };

            if (direct_match || stripped_match) && !matches.iter().any(|m| m == candidate) {
                matches.push(candidate.to_string());
            }
        }

        matches.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));

        let append_suffix = if (self.options & aco_flags::ACO_AUTOAPPEND) != 0 {
            matches.first().and_then(|first| {
                let lower_first = first.to_ascii_lowercase();
                if lower_first.starts_with(&lower_prefix) && first.len() > prefix.len() {
                    Some(first[prefix.len()..].to_string())
                } else {
                    None
                }
            })
        } else {
            None
        };

        let suggestions = if (self.options & aco_flags::ACO_AUTOSUGGEST) != 0 {
            matches
        } else {
            Vec::new()
        };

        AutoCompleteResult {
            suggestions,
            append_suffix,
        }
    }
}

fn strip_url_scheme_prefix(lower_url: &str) -> Option<&str> {
    let rest = lower_url
        .strip_prefix("https://")
        .or_else(|| lower_url.strip_prefix("http://"))
        .or_else(|| lower_url.strip_prefix("ftp://"))?;
    Some(rest.strip_prefix("www.").unwrap_or(rest))
}

/// `PROGDLG_*` flags for `IProgressDialog`.
pub mod progdlg_flags {
    pub const PROGDLG_NORMAL: u32 = 0x0000_0000;
    pub const PROGDLG_MODAL: u32 = 0x0000_0001;
    pub const PROGDLG_AUTOTIME: u32 = 0x0000_0002;
    pub const PROGDLG_NOTIME: u32 = 0x0000_0004;
    pub const PROGDLG_NOMINIMIZE: u32 = 0x0000_0008;
    pub const PROGDLG_NOPROGRESSBAR: u32 = 0x0000_0010;
    pub const PROGDLG_MARQUEEPROGRESS: u32 = 0x0000_0020;
    pub const PROGDLG_NOCANCEL: u32 = 0x0000_0040;
}

/// `IProgressDialog` state (`browseui.dll`).
#[derive(Debug, Clone, Default)]
pub struct ProgressDialog {
    pub title: String,
    pub lines: [String; 3],
    pub cancel_message: String,
    pub completed: u64,
    pub total: u64,
    pub flags: u32,
    pub running: bool,
    pub cancelled: bool,
    pub start_tick_ms: u64,
}

impl ProgressDialog {
    pub fn start(&mut self, flags: u32, now_ms: u64) {
        self.flags = flags;
        self.running = true;
        self.cancelled = false;
        self.start_tick_ms = now_ms;
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    pub fn set_title(&mut self, title: impl Into<String>) {
        self.title = title.into();
    }

    /// Sets line 1, 2, or 3 (1-based, matching `IProgressDialog::SetLine`).
    pub fn set_line(&mut self, line_num: u32, text: impl Into<String>) -> bool {
        if (1..=3).contains(&line_num) {
            self.lines[(line_num - 1) as usize] = text.into();
            true
        } else {
            false
        }
    }

    pub fn set_cancel_msg(&mut self, msg: impl Into<String>) {
        self.cancel_message = msg.into();
    }

    pub fn set_progress64(&mut self, completed: u64, total: u64) {
        self.completed = completed;
        self.total = total;
    }

    pub fn request_cancel(&mut self) {
        if (self.flags & progdlg_flags::PROGDLG_NOCANCEL) == 0 {
            self.cancelled = true;
        }
    }

    pub fn has_user_cancelled(&self) -> bool {
        self.cancelled
    }

    pub fn percent_complete(&self) -> u32 {
        if self.total == 0 {
            return 0;
        }
        ((self.completed.min(self.total) * 100) / self.total) as u32
    }

    pub fn estimated_remaining_ms(&self, now_ms: u64) -> Option<u64> {
        if !self.running || self.completed == 0 || self.completed >= self.total {
            return None;
        }
        let elapsed = now_ms.saturating_sub(self.start_tick_ms);
        if elapsed == 0 {
            return None;
        }
        let remaining_work = self.total - self.completed;
        Some((elapsed.saturating_mul(remaining_work)) / self.completed)
    }
}

/// Tree node for `INameSpaceTreeControl` (`explorerframe.dll`).
#[derive(Debug, Clone)]
pub struct NameSpaceTreeNode {
    pub id: u32,
    pub parent_id: Option<u32>,
    pub display_name: String,
    pub parsing_name: String,
    pub expanded: bool,
    pub state_flags: u32,
    pub children: Vec<u32>,
}

/// `INameSpaceTreeControl` Explorer navigation pane (`explorerframe.dll`).
#[derive(Debug, Clone, Default)]
pub struct NameSpaceTreeControl {
    next_id: u32,
    roots: Vec<u32>,
    nodes: BTreeMap<u32, NameSpaceTreeNode>,
    selected_id: Option<u32>,
}

impl NameSpaceTreeControl {
    pub fn insert_root(
        &mut self,
        display_name: impl Into<String>,
        parsing_name: impl Into<String>,
        expanded: bool,
    ) -> u32 {
        let id = self.alloc_id();
        self.nodes.insert(
            id,
            NameSpaceTreeNode {
                id,
                parent_id: None,
                display_name: display_name.into(),
                parsing_name: parsing_name.into(),
                expanded,
                state_flags: 0,
                children: Vec::new(),
            },
        );
        self.roots.push(id);
        id
    }

    pub fn append_item(
        &mut self,
        parent_id: u32,
        display_name: impl Into<String>,
        parsing_name: impl Into<String>,
    ) -> Option<u32> {
        if !self.nodes.contains_key(&parent_id) {
            return None;
        }
        let id = self.alloc_id();
        self.nodes.insert(
            id,
            NameSpaceTreeNode {
                id,
                parent_id: Some(parent_id),
                display_name: display_name.into(),
                parsing_name: parsing_name.into(),
                expanded: false,
                state_flags: 0,
                children: Vec::new(),
            },
        );
        if let Some(parent) = self.nodes.get_mut(&parent_id) {
            parent.children.push(id);
        }
        Some(id)
    }

    pub fn set_expanded(&mut self, id: u32, expanded: bool) -> bool {
        if let Some(node) = self.nodes.get_mut(&id) {
            node.expanded = expanded;
            true
        } else {
            false
        }
    }

    pub fn select_item(&mut self, id: u32) -> bool {
        if self.nodes.contains_key(&id) {
            self.selected_id = Some(id);
            true
        } else {
            false
        }
    }

    pub fn selected_item(&self) -> Option<&NameSpaceTreeNode> {
        self.selected_id.and_then(|id| self.nodes.get(&id))
    }

    pub fn get_node(&self, id: u32) -> Option<&NameSpaceTreeNode> {
        self.nodes.get(&id)
    }

    /// Returns visible nodes in pre-order DFS traversal with indentation depth.
    pub fn visible_rows(&self) -> Vec<(u32, usize)> {
        let mut out = Vec::new();
        for &root in &self.roots {
            self.collect_visible(root, 0, &mut out);
        }
        out
    }

    fn collect_visible(&self, id: u32, depth: usize, out: &mut Vec<(u32, usize)>) {
        if let Some(node) = self.nodes.get(&id) {
            out.push((id, depth));
            if node.expanded {
                for &child in &node.children {
                    self.collect_visible(child, depth + 1, out);
                }
            }
        }
    }

    fn alloc_id(&mut self) -> u32 {
        self.next_id += 1;
        self.next_id
    }
}

/// Combined state for `shdocvw.dll`, `browseui.dll`, and `explorerframe.dll`.
#[derive(Debug, Clone)]
pub struct ShDocVwBrowseUi {
    history: BTreeMap<String, UrlHistoryEntry>,
    mru: VecDeque<String>,
    mru_capacity: usize,
    pub browser: WebBrowser2State,
    pub autocomplete: AutoComplete2,
    pub progress_dialog: ProgressDialog,
    pub nav_tree: NameSpaceTreeControl,
}

impl Default for ShDocVwBrowseUi {
    fn default() -> Self {
        Self::new(25)
    }
}

impl ShDocVwBrowseUi {
    pub fn new(mru_capacity: usize) -> Self {
        Self {
            history: BTreeMap::new(),
            mru: VecDeque::new(),
            mru_capacity: mru_capacity.max(1),
            browser: WebBrowser2State::default(),
            autocomplete: AutoComplete2::default(),
            progress_dialog: ProgressDialog::default(),
            nav_tree: NameSpaceTreeControl::default(),
        }
    }

    pub fn add_url_history(
        &mut self,
        url: impl Into<String>,
        title: impl Into<String>,
        filetime: u64,
        flags: u32,
    ) {
        let url_str = url.into();
        let title_str = title.into();
        let entry = self
            .history
            .entry(url_str.clone())
            .or_insert_with(|| UrlHistoryEntry {
                url: url_str.clone(),
                title: title_str.clone(),
                visit_count: 0,
                last_visited_filetime: filetime,
                flags,
            });
        entry.visit_count = entry.visit_count.saturating_add(1);
        entry.title = title_str;
        entry.last_visited_filetime = filetime;
        entry.flags = flags;
        self.push_mru(url_str);
    }

    pub fn query_url(&self, url: &str) -> Option<&UrlHistoryEntry> {
        self.history.get(url)
    }

    pub fn delete_url(&mut self, url: &str) -> bool {
        self.mru.retain(|item| item != url);
        self.history.remove(url).is_some()
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
        self.mru.clear();
    }

    pub fn push_mru(&mut self, item: impl Into<String>) {
        let s = item.into();
        self.mru.retain(|existing| existing != &s);
        self.mru.push_front(s);
        while self.mru.len() > self.mru_capacity {
            self.mru.pop_back();
        }
    }

    pub fn mru_list(&self) -> Vec<&str> {
        self.mru.iter().map(String::as_str).collect()
    }

    pub fn navigate(&mut self, url: impl Into<String>, title: impl Into<String>, filetime: u64) {
        let url_str = url.into();
        let title_str = title.into();
        if !self.browser.location_url.is_empty() {
            self.browser
                .back_stack
                .push((self.browser.location_url.clone(), self.browser.location_name.clone()));
            self.browser.forward_stack.clear();
        }
        self.browser.busy = true;
        self.browser.ready_state = ReadyState::Loading;
        self.browser.location_url = url_str.clone();
        self.browser.location_name = title_str.clone();
        self.browser.ready_state = ReadyState::Complete;
        self.browser.busy = false;
        self.add_url_history(url_str, title_str, filetime, 0);
    }

    pub fn go_back(&mut self) -> bool {
        if let Some((prev_url, prev_title)) = self.browser.back_stack.pop() {
            self.browser
                .forward_stack
                .push((self.browser.location_url.clone(), self.browser.location_name.clone()));
            self.browser.location_url = prev_url;
            self.browser.location_name = prev_title;
            self.browser.ready_state = ReadyState::Complete;
            true
        } else {
            false
        }
    }

    pub fn go_forward(&mut self) -> bool {
        if let Some((next_url, next_title)) = self.browser.forward_stack.pop() {
            self.browser
                .back_stack
                .push((self.browser.location_url.clone(), self.browser.location_name.clone()));
            self.browser.location_url = next_url;
            self.browser.location_name = next_title;
            self.browser.ready_state = ReadyState::Complete;
            true
        } else {
            false
        }
    }

    pub fn can_go_back(&self) -> bool {
        !self.browser.back_stack.is_empty()
    }

    pub fn can_go_forward(&self) -> bool {
        !self.browser.forward_stack.is_empty()
    }

    /// Runs `IAutoComplete2` prefix completion across both explicit sources and URL history.
    pub fn autocomplete_url(&self, prefix: &str) -> AutoCompleteResult {
        let history_urls: Vec<&str> = self.history.keys().map(String::as_str).collect();
        self.autocomplete.complete_prefix(prefix, &history_urls)
    }
}

// ---------------------------------------------------------------------------
// dui70.dll + duser.dll (DirectUI XML layout engine & DUser gadgets)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DuiRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl DuiRect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(&self) -> i32 {
        self.x.saturating_add(self.width)
    }

    pub const fn bottom(&self) -> i32 {
        self.y.saturating_add(self.height)
    }

    pub const fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub fn union(&self, other: Self) -> Self {
        if self.width <= 0 || self.height <= 0 {
            return other;
        }
        if other.width <= 0 || other.height <= 0 {
            return *self;
        }
        let x0 = self.x.min(other.x);
        let y0 = self.y.min(other.y);
        let x1 = self.right().max(other.right());
        let y1 = self.bottom().max(other.bottom());
        Self::new(x0, y0, x1 - x0, y1 - y0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DuiLayoutKind {
    #[default]
    None,
    BorderLayout,
    FlowLayout {
        vertical: bool,
        wrap: bool,
        spacing: i32,
    },
    FillLayout,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BorderDock {
    Left,
    Top,
    Right,
    Bottom,
    #[default]
    Client,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DuiPropertyValue {
    Int(i32),
    Bool(bool),
    Str(String),
    Color(u32),
    Rect([i32; 4]),
}

/// Style rule parsed from a `<style resid="...">` block in DirectUI XML.
#[derive(Debug, Clone)]
pub struct DuiStyleRule {
    pub sheet_id: String,
    pub selector_tag: String,
    pub selector_id: Option<String>,
    pub selector_class: Option<String>,
    pub properties: BTreeMap<String, DuiPropertyValue>,
}

/// Element node in a `dui70.dll` DirectUI tree.
#[derive(Debug, Clone)]
pub struct DuiElement {
    pub id: u32,
    pub resid: String,
    pub atom_id: String,
    pub tag: String,
    pub class_name: String,
    pub layout: DuiLayoutKind,
    pub layout_pos: BorderDock,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub padding: [i32; 4],
    pub margin: [i32; 4],
    pub visible: bool,
    pub enabled: bool,
    pub content: String,
    pub props: BTreeMap<String, DuiPropertyValue>,
    pub bounds: DuiRect,
    pub parent: Option<u32>,
    pub children: Vec<u32>,
}

/// Gadget handle managed by `duser.dll`.
#[derive(Debug, Clone)]
pub struct DUserGadget {
    pub hgad: u32,
    pub element_id: u32,
    pub bounds: DuiRect,
    pub z_order: i32,
    pub visible: bool,
    pub hit_testable: bool,
    pub dirty: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DuiParseError {
    pub message: String,
    pub offset: usize,
}

/// Parser for DirectUI XML (`DUIXmlParser` in `dui70.dll`).
pub struct DuiXmlParser;

impl DuiXmlParser {
    /// Parses a DirectUI XML document into a `DirectUiEngine` tree and stylesheets.
    pub fn parse(xml: &str) -> Result<DirectUiEngine, DuiParseError> {
        let mut engine = DirectUiEngine::default();
        let bytes = xml.as_bytes();
        let mut pos = 0usize;
        let mut elem_stack: Vec<u32> = Vec::new();
        let mut in_stylesheets = false;
        let mut active_sheet_id: Option<String> = None;

        while pos < bytes.len() {
            skip_ws(bytes, &mut pos);
            if pos >= bytes.len() {
                break;
            }
            if bytes[pos] != b'<' {
                let start = pos;
                while pos < bytes.len() && bytes[pos] != b'<' {
                    pos += 1;
                }
                let text = xml[start..pos].trim();
                if !text.is_empty()
                    && let Some(&top_id) = elem_stack.last()
                    && let Some(el) = engine.elements.get_mut(&top_id)
                    && el.content.is_empty()
                {
                    el.content = text.to_string();
                }
                continue;
            }

            if xml[pos..].starts_with("<!--") {
                if let Some(end_rel) = xml[pos + 4..].find("-->") {
                    pos += 4 + end_rel + 3;
                    continue;
                } else {
                    return Err(DuiParseError {
                        message: "unterminated XML comment".to_string(),
                        offset: pos,
                    });
                }
            }

            if xml[pos..].starts_with("<?") {
                if let Some(end_rel) = xml[pos + 2..].find("?>") {
                    pos += 2 + end_rel + 2;
                    continue;
                } else {
                    return Err(DuiParseError {
                        message: "unterminated XML processing instruction".to_string(),
                        offset: pos,
                    });
                }
            }

            pos += 1; // skip '<'
            skip_ws(bytes, &mut pos);
            if pos >= bytes.len() {
                return Err(DuiParseError {
                    message: "unexpected EOF after '<'".to_string(),
                    offset: pos,
                });
            }

            // Closing tag
            if bytes[pos] == b'/' {
                pos += 1;
                let tag_name = read_ident(xml, &mut pos).to_ascii_lowercase();
                skip_ws(bytes, &mut pos);
                if pos >= bytes.len() || bytes[pos] != b'>' {
                    return Err(DuiParseError {
                        message: format!("expected '>' closing </{tag_name}>"),
                        offset: pos,
                    });
                }
                pos += 1;
                if tag_name == "stylesheets" {
                    in_stylesheets = false;
                } else if tag_name == "style" && in_stylesheets {
                    active_sheet_id = None;
                } else if tag_name != "duixml" {
                    elem_stack.pop();
                }
                continue;
            }

            // Opening or self-closing tag
            let tag_name = read_ident(xml, &mut pos).to_ascii_lowercase();
            if tag_name.is_empty() {
                return Err(DuiParseError {
                    message: "empty tag name".to_string(),
                    offset: pos,
                });
            }

            let mut attrs: BTreeMap<String, String> = BTreeMap::new();
            let mut self_closing = false;

            loop {
                skip_ws(bytes, &mut pos);
                if pos >= bytes.len() {
                    return Err(DuiParseError {
                        message: format!("unterminated tag <{tag_name}>"),
                        offset: pos,
                    });
                }
                if bytes[pos] == b'/' {
                    pos += 1;
                    if pos >= bytes.len() || bytes[pos] != b'>' {
                        return Err(DuiParseError {
                            message: "expected '>' after '/'".to_string(),
                            offset: pos,
                        });
                    }
                    pos += 1;
                    self_closing = true;
                    break;
                }
                if bytes[pos] == b'>' {
                    pos += 1;
                    break;
                }

                let attr_name = read_ident(xml, &mut pos).to_ascii_lowercase();
                if attr_name.is_empty() {
                    return Err(DuiParseError {
                        message: format!("invalid attribute in <{tag_name}>"),
                        offset: pos,
                    });
                }
                skip_ws(bytes, &mut pos);
                if pos >= bytes.len() || bytes[pos] != b'=' {
                    return Err(DuiParseError {
                        message: format!("expected '=' after attribute {attr_name}"),
                        offset: pos,
                    });
                }
                pos += 1;
                skip_ws(bytes, &mut pos);
                if pos >= bytes.len() || (bytes[pos] != b'"' && bytes[pos] != b'\'') {
                    return Err(DuiParseError {
                        message: format!("expected quoted value for {attr_name}"),
                        offset: pos,
                    });
                }
                let quote = bytes[pos];
                pos += 1;
                let val_start = pos;
                while pos < bytes.len() && bytes[pos] != quote {
                    pos += 1;
                }
                if pos >= bytes.len() {
                    return Err(DuiParseError {
                        message: format!("unterminated attribute value for {attr_name}"),
                        offset: val_start,
                    });
                }
                let val = xml[val_start..pos].to_string();
                pos += 1; // closing quote
                attrs.insert(attr_name, val);
            }

            if tag_name == "duixml" {
                continue;
            }
            if tag_name == "stylesheets" {
                if !self_closing {
                    in_stylesheets = true;
                }
                continue;
            }
            if in_stylesheets {
                if tag_name == "style" {
                    if !self_closing {
                        active_sheet_id =
                            Some(attrs.get("resid").cloned().unwrap_or_else(|| "default".to_string()));
                    }
                    continue;
                }
                if let Some(sheet_id) = active_sheet_id.clone() {
                    let selector_id = attrs.get("id").map(|v| strip_atom(v));
                    let selector_class = attrs.get("class").cloned();
                    let mut properties = BTreeMap::new();
                    for (k, v) in &attrs {
                        if k == "id" || k == "class" {
                            continue;
                        }
                        properties.insert(k.clone(), parse_dui_prop_value(k, v));
                    }
                    engine.style_rules.push(DuiStyleRule {
                        sheet_id,
                        selector_tag: tag_name,
                        selector_id,
                        selector_class,
                        properties,
                    });
                }
                continue;
            }

            let parent_id = elem_stack.last().copied();
            let elem_id = engine.create_element_from_attrs(&tag_name, &attrs, parent_id);
            if !self_closing {
                elem_stack.push(elem_id);
            }
        }

        engine.apply_stylesheets();
        engine.sync_gadgets_from_tree();
        Ok(engine)
    }
}

/// Runtime engine combining `dui70.dll` (DirectUI layout & property sheets) and `duser.dll` (gadgets).
#[derive(Debug, Clone, Default)]
pub struct DirectUiEngine {
    next_elem_id: u32,
    next_gad_id: u32,
    pub roots: Vec<u32>,
    pub elements: BTreeMap<u32, DuiElement>,
    pub style_rules: Vec<DuiStyleRule>,
    pub gadgets: BTreeMap<u32, DUserGadget>,
    dirty_rect: Option<DuiRect>,
}

impl DirectUiEngine {
    fn create_element_from_attrs(
        &mut self,
        tag: &str,
        attrs: &BTreeMap<String, String>,
        parent: Option<u32>,
    ) -> u32 {
        self.next_elem_id += 1;
        let id = self.next_elem_id;

        let resid = attrs.get("resid").cloned().unwrap_or_default();
        let atom_id = attrs
            .get("id")
            .map(|v| strip_atom(v))
            .unwrap_or_default();
        let class_name = attrs.get("class").cloned().unwrap_or_default();
        let layout = attrs
            .get("layout")
            .map(|v| parse_layout(v))
            .unwrap_or(DuiLayoutKind::None);
        let layout_pos = attrs
            .get("layoutpos")
            .map(|v| parse_border_dock(v))
            .unwrap_or(BorderDock::Client);
        let width = attrs.get("width").and_then(|v| parse_rp_int(v));
        let height = attrs.get("height").and_then(|v| parse_rp_int(v));
        let padding = attrs
            .get("padding")
            .and_then(|v| parse_rect_4(v))
            .unwrap_or([0, 0, 0, 0]);
        let margin = attrs
            .get("margin")
            .and_then(|v| parse_rect_4(v))
            .unwrap_or([0, 0, 0, 0]);
        let visible = attrs
            .get("visible")
            .map(|v| !v.eq_ignore_ascii_case("false"))
            .unwrap_or(true);
        let enabled = attrs
            .get("enabled")
            .map(|v| !v.eq_ignore_ascii_case("false"))
            .unwrap_or(true);
        let content = attrs.get("content").cloned().unwrap_or_default();

        let mut props = BTreeMap::new();
        for (k, v) in attrs {
            props.insert(k.clone(), parse_dui_prop_value(k, v));
        }

        let elem = DuiElement {
            id,
            resid,
            atom_id,
            tag: tag.to_string(),
            class_name,
            layout,
            layout_pos,
            width,
            height,
            padding,
            margin,
            visible,
            enabled,
            content,
            props,
            bounds: DuiRect::default(),
            parent,
            children: Vec::new(),
        };

        self.elements.insert(id, elem);
        if let Some(pid) = parent {
            if let Some(p) = self.elements.get_mut(&pid) {
                p.children.push(id);
            }
        } else {
            self.roots.push(id);
        }
        id
    }

    /// Applies matching stylesheet rules to all elements without overwriting inline attributes.
    pub fn apply_stylesheets(&mut self) {
        let rules = self.style_rules.clone();
        for elem in self.elements.values_mut() {
            for rule in &rules {
                let tag_matches =
                    rule.selector_tag == "*" || rule.selector_tag.eq_ignore_ascii_case(&elem.tag);
                let id_matches = match &rule.selector_id {
                    Some(req) => req == &elem.atom_id,
                    None => true,
                };
                let class_matches = match &rule.selector_class {
                    Some(req) => req == &elem.class_name,
                    None => true,
                };
                if tag_matches && id_matches && class_matches {
                    for (k, v) in &rule.properties {
                        elem.props.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                    if elem.width.is_none()
                        && let Some(DuiPropertyValue::Int(w)) = rule.properties.get("width")
                    {
                        elem.width = Some(*w);
                    }
                    if elem.height.is_none()
                        && let Some(DuiPropertyValue::Int(h)) = rule.properties.get("height")
                    {
                        elem.height = Some(*h);
                    }
                }
            }
        }
    }

    pub fn find_by_atom_id(&self, atom_id: &str) -> Option<&DuiElement> {
        self.elements.values().find(|e| e.atom_id == atom_id)
    }

    /// Computes layout bounds for `root_id` and all descendants inside `viewport`,
    /// then synchronizes `DUser` gadget rectangles.
    pub fn compute_layout(&mut self, root_id: u32, viewport: DuiRect) {
        self.layout_subtree(root_id, viewport);
        self.sync_gadgets_from_tree();
    }

    fn layout_subtree(&mut self, elem_id: u32, rect: DuiRect) {
        let (layout, padding, children, visible) = match self.elements.get_mut(&elem_id) {
            Some(el) => {
                el.bounds = rect;
                (el.layout, el.padding, el.children.clone(), el.visible)
            }
            None => return,
        };

        if !visible || children.is_empty() {
            return;
        }

        let content_rect = DuiRect::new(
            rect.x + padding[0],
            rect.y + padding[1],
            (rect.width - padding[0] - padding[2]).max(0),
            (rect.height - padding[1] - padding[3]).max(0),
        );

        match layout {
            DuiLayoutKind::FillLayout => {
                for child_id in children {
                    self.layout_subtree(child_id, content_rect);
                }
            }
            DuiLayoutKind::BorderLayout => {
                let mut rem = content_rect;
                let mut client_children = Vec::new();
                for child_id in children {
                    let (vis, dock, cw, ch) = match self.elements.get(&child_id) {
                        Some(c) => (c.visible, c.layout_pos, c.width, c.height),
                        None => continue,
                    };
                    if !vis {
                        continue;
                    }
                    match dock {
                        BorderDock::Top => {
                            let h = ch.unwrap_or(28).min(rem.height).max(0);
                            let r = DuiRect::new(rem.x, rem.y, rem.width, h);
                            rem.y += h;
                            rem.height -= h;
                            self.layout_subtree(child_id, r);
                        }
                        BorderDock::Bottom => {
                            let h = ch.unwrap_or(28).min(rem.height).max(0);
                            let r = DuiRect::new(rem.x, rem.bottom() - h, rem.width, h);
                            rem.height -= h;
                            self.layout_subtree(child_id, r);
                        }
                        BorderDock::Left => {
                            let w = cw.unwrap_or(160).min(rem.width).max(0);
                            let r = DuiRect::new(rem.x, rem.y, w, rem.height);
                            rem.x += w;
                            rem.width -= w;
                            self.layout_subtree(child_id, r);
                        }
                        BorderDock::Right => {
                            let w = cw.unwrap_or(160).min(rem.width).max(0);
                            let r = DuiRect::new(rem.right() - w, rem.y, w, rem.height);
                            rem.width -= w;
                            self.layout_subtree(child_id, r);
                        }
                        BorderDock::Client => {
                            client_children.push(child_id);
                        }
                    }
                }
                for child_id in client_children {
                    self.layout_subtree(child_id, rem);
                }
            }
            DuiLayoutKind::FlowLayout {
                vertical,
                wrap,
                spacing,
            } => {
                let mut cx = content_rect.x;
                let mut cy = content_rect.y;
                let mut line_extent = 0i32;

                for child_id in children {
                    let (vis, cw, ch) = match self.elements.get(&child_id) {
                        Some(c) => (c.visible, c.width.unwrap_or(80), c.height.unwrap_or(24)),
                        None => continue,
                    };
                    if !vis {
                        continue;
                    }
                    if vertical {
                        if wrap && cy + ch > content_rect.bottom() && cy > content_rect.y {
                            cy = content_rect.y;
                            cx += line_extent + spacing;
                            line_extent = 0;
                        }
                        let r = DuiRect::new(cx, cy, cw, ch);
                        self.layout_subtree(child_id, r);
                        cy += ch + spacing;
                        line_extent = line_extent.max(cw);
                    } else {
                        if wrap && cx + cw > content_rect.right() && cx > content_rect.x {
                            cx = content_rect.x;
                            cy += line_extent + spacing;
                            line_extent = 0;
                        }
                        let r = DuiRect::new(cx, cy, cw, ch);
                        self.layout_subtree(child_id, r);
                        cx += cw + spacing;
                        line_extent = line_extent.max(ch);
                    }
                }
            }
            DuiLayoutKind::None => {
                for child_id in children {
                    let (cw, ch) = match self.elements.get(&child_id) {
                        Some(c) => (c.width.unwrap_or(content_rect.width), c.height.unwrap_or(content_rect.height)),
                        None => continue,
                    };
                    self.layout_subtree(child_id, DuiRect::new(content_rect.x, content_rect.y, cw, ch));
                }
            }
        }
    }

    /// Rebuilds/updates `duser.dll` gadgets from the DirectUI element tree in paint z-order.
    pub fn sync_gadgets_from_tree(&mut self) {
        let mut order: Vec<u32> = Vec::new();
        let roots = self.roots.clone();
        for r in roots {
            self.collect_preorder(r, &mut order);
        }

        let mut elem_to_hgad: BTreeMap<u32, u32> = self
            .gadgets
            .values()
            .map(|g| (g.element_id, g.hgad))
            .collect();

        let mut new_gadgets = BTreeMap::new();
        for (idx, elem_id) in order.into_iter().enumerate() {
            if let Some(el) = self.elements.get(&elem_id) {
                let hgad = match elem_to_hgad.remove(&elem_id) {
                    Some(existing) => existing,
                    None => {
                        self.next_gad_id += 1;
                        self.next_gad_id
                    }
                };
                new_gadgets.insert(
                    hgad,
                    DUserGadget {
                        hgad,
                        element_id: elem_id,
                        bounds: el.bounds,
                        z_order: idx as i32,
                        visible: el.visible,
                        hit_testable: el.enabled,
                        dirty: false,
                    },
                );
            }
        }
        self.gadgets = new_gadgets;
    }

    fn collect_preorder(&self, elem_id: u32, out: &mut Vec<u32>) {
        out.push(elem_id);
        if let Some(el) = self.elements.get(&elem_id) {
            for &c in &el.children {
                self.collect_preorder(c, out);
            }
        }
    }

    /// Hit-tests `(px, py)` against `duser.dll` gadgets, returning the topmost (highest z-order) match.
    pub fn hit_test_gadget(&self, px: i32, py: i32) -> Option<&DUserGadget> {
        self.gadgets
            .values()
            .filter(|g| g.visible && g.hit_testable && g.bounds.contains(px, py))
            .max_by_key(|g| g.z_order)
    }

    /// Marks a gadget dirty and unions its bounds into the pending invalidation rect.
    pub fn invalidate_gadget(&mut self, hgad: u32) -> bool {
        if let Some(g) = self.gadgets.get_mut(&hgad) {
            g.dirty = true;
            let b = g.bounds;
            self.dirty_rect = Some(match self.dirty_rect {
                Some(prev) => prev.union(b),
                None => b,
            });
            true
        } else {
            false
        }
    }

    pub fn take_dirty_rect(&mut self) -> Option<DuiRect> {
        for g in self.gadgets.values_mut() {
            g.dirty = false;
        }
        self.dirty_rect.take()
    }
}

fn skip_ws(bytes: &[u8], pos: &mut usize) {
    while *pos < bytes.len() && bytes[*pos].is_ascii_whitespace() {
        *pos += 1;
    }
}

fn read_ident<'a>(xml: &'a str, pos: &mut usize) -> &'a str {
    let bytes = xml.as_bytes();
    let start = *pos;
    while *pos < bytes.len()
        && (bytes[*pos].is_ascii_alphanumeric()
            || bytes[*pos] == b'_'
            || bytes[*pos] == b'-'
            || bytes[*pos] == b':')
    {
        *pos += 1;
    }
    &xml[start..*pos]
}

fn strip_atom(v: &str) -> String {
    let trimmed = v.trim();
    if let Some(inner) = trimmed
        .strip_prefix("atom(")
        .and_then(|s| s.strip_suffix(')'))
    {
        inner.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_rp_int(v: &str) -> Option<i32> {
    let s = v.trim().trim_end_matches("rp").trim_end_matches("px");
    s.parse::<i32>().ok()
}

fn parse_rect_4(v: &str) -> Option<[i32; 4]> {
    let inner = v
        .trim()
        .strip_prefix("rect(")
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(v.trim());
    let parts: Vec<i32> = inner.split(',').filter_map(parse_rp_int).collect();
    if parts.len() == 4 {
        Some([parts[0], parts[1], parts[2], parts[3]])
    } else {
        None
    }
}

fn parse_layout(v: &str) -> DuiLayoutKind {
    let lower = v.trim().to_ascii_lowercase();
    if lower.starts_with("borderlayout") {
        DuiLayoutKind::BorderLayout
    } else if lower.starts_with("filllayout") {
        DuiLayoutKind::FillLayout
    } else if lower.starts_with("flowlayout") {
        let inner = lower
            .strip_prefix("flowlayout(")
            .and_then(|s| s.strip_suffix(')'))
            .unwrap_or("");
        let nums: Vec<i32> = inner
            .split(',')
            .filter_map(|p| p.trim().parse::<i32>().ok())
            .collect();
        // DirectUI flowlayout(wrap, halign, valign, spacing) or (vertical, wrap, spacing)
        let wrap = nums.first().copied().unwrap_or(1) != 0;
        let vertical = nums.get(1).copied().unwrap_or(0) == 1 && nums.len() <= 3;
        let spacing = nums.last().copied().unwrap_or(4).max(0);
        DuiLayoutKind::FlowLayout {
            vertical,
            wrap,
            spacing,
        }
    } else {
        DuiLayoutKind::None
    }
}

fn parse_border_dock(v: &str) -> BorderDock {
    match v.trim().to_ascii_lowercase().as_str() {
        "left" => BorderDock::Left,
        "top" => BorderDock::Top,
        "right" => BorderDock::Right,
        "bottom" => BorderDock::Bottom,
        _ => BorderDock::Client,
    }
}

fn parse_dui_prop_value(key: &str, v: &str) -> DuiPropertyValue {
    if let Some(rect) = parse_rect_4(v) {
        return DuiPropertyValue::Rect(rect);
    }
    if v.eq_ignore_ascii_case("true") {
        return DuiPropertyValue::Bool(true);
    }
    if v.eq_ignore_ascii_case("false") {
        return DuiPropertyValue::Bool(false);
    }
    if (key == "background" || key == "foreground")
        && let Some(argb) = parse_argb_color(v)
    {
        return DuiPropertyValue::Color(argb);
    }
    if let Some(n) = parse_rp_int(v) {
        return DuiPropertyValue::Int(n);
    }
    DuiPropertyValue::Str(v.to_string())
}

fn parse_argb_color(v: &str) -> Option<u32> {
    let lower = v.trim().to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("argb(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let p: Vec<u32> = inner
            .split(',')
            .filter_map(|x| x.trim().parse::<u32>().ok())
            .collect();
        if p.len() == 4 {
            return Some((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]);
        }
    }
    if let Some(inner) = lower
        .strip_prefix("rgb(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let p: Vec<u32> = inner
            .split(',')
            .filter_map(|x| x.trim().parse::<u32>().ok())
            .collect();
        if p.len() == 3 {
            return Some(0xFF00_0000 | (p[0] << 16) | (p[1] << 8) | p[2]);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// ntshrui.dll + thumbcache.dll + themeui.dll + stobject.dll + actxprxy.dll
// ---------------------------------------------------------------------------

/// SMB share access masks for `ntshrui.dll`.
pub mod share_access {
    pub const READ: u32 = 0x0001;
    pub const CHANGE: u32 = 0x0002;
    pub const FULL: u32 = 0x0004;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareAce {
    pub principal: String,
    pub mask: u32,
    pub allow: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmbShare {
    pub share_name: String,
    pub local_path: String,
    pub remark: String,
    pub max_users: u32,
    pub acl: Vec<ShareAce>,
}

/// Folder sharing ACL and SMB share state (`ntshrui.dll`).
#[derive(Debug, Clone, Default)]
pub struct NtShrUiState {
    shares: BTreeMap<String, SmbShare>,
}

impl NtShrUiState {
    pub fn share_folder(
        &mut self,
        share_name: impl Into<String>,
        local_path: impl Into<String>,
        remark: impl Into<String>,
        acl: Vec<ShareAce>,
    ) {
        let name = share_name.into();
        let key = name.to_ascii_lowercase();
        self.shares.insert(
            key,
            SmbShare {
                share_name: name,
                local_path: local_path.into(),
                remark: remark.into(),
                max_users: u32::MAX,
                acl,
            },
        );
    }

    pub fn unshare_folder(&mut self, share_name: &str) -> bool {
        self.shares.remove(&share_name.to_ascii_lowercase()).is_some()
    }

    pub fn is_path_shared(&self, local_path: &str) -> bool {
        self.shares
            .values()
            .any(|s| s.local_path.eq_ignore_ascii_case(local_path))
    }

    /// Evaluates Windows share ACL order: explicit Deny ACEs override Allow ACEs.
    pub fn check_access(&self, share_name: &str, principal: &str, desired_mask: u32) -> bool {
        let share = match self.shares.get(&share_name.to_ascii_lowercase()) {
            Some(s) => s,
            None => return false,
        };
        let mut allowed = 0u32;
        let mut denied = 0u32;
        for ace in &share.acl {
            if ace.principal.eq_ignore_ascii_case(principal)
                || ace.principal.eq_ignore_ascii_case("Everyone")
            {
                let effective = if (ace.mask & share_access::FULL) != 0 {
                    share_access::READ | share_access::CHANGE | share_access::FULL
                } else {
                    ace.mask
                };
                if ace.allow {
                    allowed |= effective;
                } else {
                    denied |= effective;
                }
            }
        }
        (allowed & !denied & desired_mask) == desired_mask
    }

    pub fn list_shares(&self) -> Vec<&SmbShare> {
        self.shares.values().collect()
    }
}

/// `WTS_FLAGS` for `IThumbnailCache::GetThumbnail` (`thumbcache.dll`).
pub mod wts_flags {
    pub const WTS_EXTRACT: u32 = 0x0000;
    pub const WTS_INCACHEONLY: u32 = 0x0001;
    pub const WTS_FASTEXTRACT: u32 = 0x0002;
    pub const WTS_FORCEEXTRACTION: u32 = 0x0010;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ThumbnailKey {
    pub item_hash: u64,
    pub size_px: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbnailEntry {
    pub width: u32,
    pub height: u32,
    pub bgra_pixels: Vec<u8>,
    pub cache_id: u64,
}

/// LRU thumbnail cache (`IThumbnailCache` in `thumbcache.dll`).
#[derive(Debug, Clone)]
pub struct ThumbnailCache {
    max_bytes: usize,
    current_bytes: usize,
    next_cache_id: u64,
    entries: BTreeMap<ThumbnailKey, ThumbnailEntry>,
    lru_order: VecDeque<ThumbnailKey>,
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
}

impl ThumbnailCache {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes: max_bytes.max(64),
            current_bytes: 0,
            next_cache_id: 1,
            entries: BTreeMap::new(),
            lru_order: VecDeque::new(),
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }

    pub fn put_thumbnail(
        &mut self,
        key: ThumbnailKey,
        width: u32,
        height: u32,
        bgra_pixels: Vec<u8>,
    ) -> u64 {
        if let Some(old) = self.entries.remove(&key) {
            self.current_bytes = self.current_bytes.saturating_sub(old.bgra_pixels.len());
            self.lru_order.retain(|k| k != &key);
        }

        let needed = bgra_pixels.len();
        while self.current_bytes + needed > self.max_bytes {
            let Some(victim) = self.lru_order.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&victim) {
                self.current_bytes = self.current_bytes.saturating_sub(removed.bgra_pixels.len());
                self.evictions += 1;
            }
        }

        let cache_id = self.next_cache_id;
        self.next_cache_id += 1;
        self.current_bytes += needed;
        self.entries.insert(
            key,
            ThumbnailEntry {
                width,
                height,
                bgra_pixels,
                cache_id,
            },
        );
        self.lru_order.push_back(key);
        cache_id
    }

    pub fn get_thumbnail(&mut self, key: ThumbnailKey, flags: u32) -> Option<ThumbnailEntry> {
        if (flags & wts_flags::WTS_FORCEEXTRACTION) != 0 {
            self.misses += 1;
            return None;
        }
        if let Some(entry) = self.entries.get(&key).cloned() {
            self.hits += 1;
            self.lru_order.retain(|k| k != &key);
            self.lru_order.push_back(key);
            Some(entry)
        } else {
            self.misses += 1;
            None
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn current_bytes(&self) -> usize {
        self.current_bytes
    }
}

/// Parsed Windows `.theme` file (`themeui.dll`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ThemeFile {
    pub display_name: String,
    pub wallpaper: String,
    pub tile_wallpaper: bool,
    pub wallpaper_style: u32,
    pub visual_style_path: String,
    pub color_style: String,
    pub size_name: String,
    pub colorization_color: Option<u32>,
    pub sound_scheme: String,
    pub system_colors: BTreeMap<String, (u8, u8, u8)>,
    pub sections: BTreeMap<String, BTreeMap<String, String>>,
}

impl ThemeFile {
    /// Parses a Windows `.theme` INI document.
    pub fn parse(content: &str) -> Self {
        let mut theme = Self::default();
        let mut current_section = String::new();

        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                current_section = line[1..line.len() - 1].trim().to_string();
                theme
                    .sections
                    .entry(current_section.clone())
                    .or_default();
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                let key = k.trim();
                let val = v.trim();
                theme
                    .sections
                    .entry(current_section.clone())
                    .or_default()
                    .insert(key.to_string(), val.to_string());

                if current_section.eq_ignore_ascii_case("Theme")
                    && key.eq_ignore_ascii_case("DisplayName")
                {
                    theme.display_name = val.to_string();
                } else if current_section.eq_ignore_ascii_case(r"Control Panel\Desktop") {
                    if key.eq_ignore_ascii_case("Wallpaper") {
                        theme.wallpaper = val.to_string();
                    } else if key.eq_ignore_ascii_case("TileWallpaper") {
                        theme.tile_wallpaper = val == "1";
                    } else if key.eq_ignore_ascii_case("WallpaperStyle") {
                        theme.wallpaper_style = val.parse().unwrap_or(0);
                    }
                } else if current_section.eq_ignore_ascii_case("VisualStyles") {
                    if key.eq_ignore_ascii_case("Path") {
                        theme.visual_style_path = val.to_string();
                    } else if key.eq_ignore_ascii_case("ColorStyle") {
                        theme.color_style = val.to_string();
                    } else if key.eq_ignore_ascii_case("Size") {
                        theme.size_name = val.to_string();
                    } else if key.eq_ignore_ascii_case("ColorizationColor") {
                        let hex = val
                            .strip_prefix("0X")
                            .or_else(|| val.strip_prefix("0x"))
                            .unwrap_or(val);
                        theme.colorization_color = u32::from_str_radix(hex, 16).ok();
                    }
                } else if current_section.eq_ignore_ascii_case(r"Control Panel\Colors") {
                    let parts: Vec<u8> = val
                        .split_whitespace()
                        .filter_map(|p| p.parse::<u8>().ok())
                        .collect();
                    if parts.len() == 3 {
                        theme
                            .system_colors
                            .insert(key.to_string(), (parts[0], parts[1], parts[2]));
                    }
                } else if current_section.eq_ignore_ascii_case("Sounds")
                    && key.eq_ignore_ascii_case("SchemeName")
                {
                    theme.sound_scheme = val.to_string();
                }
            }
        }

        theme
    }
}

/// System tray service object (`stobject.dll`: power, volume, network, hotplug).
#[derive(Debug, Clone)]
pub struct SysTrayObject {
    pub service_flags: u32,
    pub ac_online: bool,
    pub battery_percent: u8,
    pub charging: bool,
    pub master_volume: u8,
    pub muted: bool,
    pub network_connected: bool,
    pub adapter_name: String,
    pub removable_drives: Vec<String>,
}

impl Default for SysTrayObject {
    fn default() -> Self {
        Self {
            service_flags: 0x0F,
            ac_online: true,
            battery_percent: 100,
            charging: false,
            master_volume: 75,
            muted: false,
            network_connected: true,
            adapter_name: "Ethernet".to_string(),
            removable_drives: Vec::new(),
        }
    }
}

impl SysTrayObject {
    pub fn set_volume(&mut self, percent: u8) {
        self.master_volume = percent.min(100);
    }

    pub fn toggle_mute(&mut self) -> bool {
        self.muted = !self.muted;
        self.muted
    }

    pub fn eject_drive(&mut self, drive: &str) -> bool {
        let before = self.removable_drives.len();
        self.removable_drives
            .retain(|d| !d.eq_ignore_ascii_case(drive));
        self.removable_drives.len() != before
    }
}

/// ActiveX / OLE COM interface proxy-stub entry (`actxprxy.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActXProxyStubEntry {
    pub iid: String,
    pub interface_name: String,
    pub method_count: u16,
    pub base_iid: String,
}

/// ActiveX interface proxy registry (`actxprxy.dll`).
#[derive(Debug, Clone)]
pub struct ActXProxyRegistry {
    interfaces: BTreeMap<String, ActXProxyStubEntry>,
}

impl Default for ActXProxyRegistry {
    fn default() -> Self {
        let mut reg = Self {
            interfaces: BTreeMap::new(),
        };
        reg.register(
            "{D30C1661-CDAF-11D0-8A3E-00C04FC9E26E}",
            "IWebBrowser2",
            52,
            "{EAB22AC1-30C1-11CF-A7EB-0000C05BAE0B}",
        );
        reg.register(
            "{6D5140C1-7436-11CE-8034-00AA006009FA}",
            "IServiceProvider",
            4,
            "{00000000-0000-0000-C000-000000000046}",
        );
        reg.register(
            "{EAC04BC0-3791-11D2-BB95-0060977B464C}",
            "IAutoComplete2",
            7,
            "{00BB2762-6A77-11D0-A535-00C04FD7D062}",
        );
        reg.register(
            "{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}",
            "IPropertyStore",
            8,
            "{00000000-0000-0000-C000-000000000046}",
        );
        reg
    }
}

impl ActXProxyRegistry {
    pub fn register(
        &mut self,
        iid: impl Into<String>,
        interface_name: impl Into<String>,
        method_count: u16,
        base_iid: impl Into<String>,
    ) {
        let iid_str = iid.into().to_ascii_uppercase();
        self.interfaces.insert(
            iid_str.clone(),
            ActXProxyStubEntry {
                iid: iid_str,
                interface_name: interface_name.into(),
                method_count,
                base_iid: base_iid.into().to_ascii_uppercase(),
            },
        );
    }

    pub fn lookup_iid(&self, iid: &str) -> Option<&ActXProxyStubEntry> {
        self.interfaces.get(&iid.to_ascii_uppercase())
    }
}

/// Combined host for `ntshrui.dll`, `thumbcache.dll`, `themeui.dll`, `stobject.dll`, and `actxprxy.dll`.
#[derive(Debug, Clone)]
pub struct ShellExtensionsHost {
    pub ntshrui: NtShrUiState,
    pub thumbcache: ThumbnailCache,
    pub active_theme: ThemeFile,
    pub stobject: SysTrayObject,
    pub actxprxy: ActXProxyRegistry,
}

impl Default for ShellExtensionsHost {
    fn default() -> Self {
        Self {
            ntshrui: NtShrUiState::default(),
            thumbcache: ThumbnailCache::new(4 * 1024 * 1024),
            active_theme: ThemeFile::default(),
            stobject: SysTrayObject::default(),
            actxprxy: ActXProxyRegistry::default(),
        }
    }
}
