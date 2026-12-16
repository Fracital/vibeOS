//! Browser engine state machine, TravelLog history, URL resolver, Favorites,
//! and HTML-to-styled-blocks parser.
//!
//! Grounded in NT 5.1 `shell/shdocvw/tlog.cpp` (`CTravelLog`),
//! `shell/shdocvw/basesb.cpp` (`CBaseBrowser2`), `shell/shdocvw/dochost.cpp`,
//! and `shell/iexplore/mainloop.cpp`.
//!
//! PORT-REF: shdocvw.dll:tlog.cpp:CTravelLog::AddEntry
//! PORT-REF: shdocvw.dll:tlog.cpp:CTravelLog::Travel
//! PORT-REF: shdocvw.dll:tlog.cpp:CTravelLog::CanInvoke
//! PORT-REF: shdocvw.dll:basesb.cpp:CBaseBrowser2::_NavigateToPidl
//! PORT-REF: iexplore.exe:mainloop.cpp:IEWinMain

use super::{
    BrowserEdition, URLZONE_INTERNET, URLZONE_INTRANET, URLZONE_LOCAL_MACHINE, URLZONE_TRUSTED,
    URLZONE_UNTRUSTED,
};

/// NT 5.1 URL security zone (`URLZONE_*` from `urlmon.h` / `shdocvw`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SecurityZone {
    LocalMachine,
    Intranet,
    Trusted,
    Internet,
    Untrusted,
}

impl SecurityZone {
    pub const fn zone_id(self) -> u32 {
        match self {
            Self::LocalMachine => URLZONE_LOCAL_MACHINE,
            Self::Intranet => URLZONE_INTRANET,
            Self::Trusted => URLZONE_TRUSTED,
            Self::Internet => URLZONE_INTERNET,
            Self::Untrusted => URLZONE_UNTRUSTED,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::LocalMachine => "My Computer",
            Self::Intranet => "Local intranet",
            Self::Trusted => "Trusted sites",
            Self::Internet => "Internet",
            Self::Untrusted => "Restricted sites",
        }
    }
}

/// Classification produced by [`resolve_url`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UrlKind {
    AboutBlank,
    AboutHome,
    Http,
    Https,
    LocalFile,
    SearchQuery,
}

/// Normalized URL target with security zone and optional local filesystem path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedUrl {
    pub kind: UrlKind,
    pub normalized: String,
    pub display_url: String,
    pub zone: SecurityZone,
    pub is_https: bool,
    pub local_path: Option<String>,
}

fn is_local_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "localhost"
        || lower.starts_with("localhost:")
        || lower == "127.0.0.1"
        || lower.starts_with("127.0.0.1:")
        || lower == "::1"
        || lower.starts_with("[::1]")
}

fn extract_host(url_without_scheme: &str) -> &str {
    url_without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
}

fn looks_like_windows_path(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn normalize_windows_path(raw: &str) -> String {
    let stripped = raw
        .strip_prefix("file:///")
        .or_else(|| raw.strip_prefix("file://"))
        .unwrap_or(raw);
    let trimmed = stripped.trim_start_matches('/');
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if ch == '\\' {
            out.push('/');
        } else {
            out.push(ch);
        }
    }
    out
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            other => {
                const HEX: &[u8; 16] = b"0123456789ABCDEF";
                out.push('%');
                out.push(HEX[(other >> 4) as usize] as char);
                out.push(HEX[(other & 0x0F) as usize] as char);
            }
        }
    }
    out
}

/// Resolve user address bar input into a normalized URL, security zone, and kind.
pub fn resolve_url(input: &str, edition: BrowserEdition) -> ResolvedUrl {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return ResolvedUrl {
            kind: UrlKind::AboutBlank,
            normalized: "about:blank".to_string(),
            display_url: "about:blank".to_string(),
            zone: SecurityZone::LocalMachine,
            is_https: false,
            local_path: None,
        };
    }

    if trimmed.eq_ignore_ascii_case("about:home")
        || trimmed.eq_ignore_ascii_case("about:start")
        || trimmed.eq_ignore_ascii_case("edge://newtab")
    {
        let normalized = if edition.is_edge() {
            "edge://newtab".to_string()
        } else {
            "about:home".to_string()
        };
        return ResolvedUrl {
            kind: UrlKind::AboutHome,
            normalized: normalized.clone(),
            display_url: normalized,
            zone: SecurityZone::LocalMachine,
            is_https: false,
            local_path: None,
        };
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("file://") || looks_like_windows_path(trimmed) {
        let local = normalize_windows_path(trimmed);
        let normalized = format!("file:///{local}");
        return ResolvedUrl {
            kind: UrlKind::LocalFile,
            normalized: normalized.clone(),
            display_url: normalized,
            zone: SecurityZone::LocalMachine,
            is_https: false,
            local_path: Some(local),
        };
    }

    if lower.starts_with("https://") {
        let rest = &trimmed[8..];
        let host = extract_host(rest);
        let zone = if is_local_host(host) {
            SecurityZone::Intranet
        } else {
            SecurityZone::Internet
        };
        return ResolvedUrl {
            kind: UrlKind::Https,
            normalized: trimmed.to_string(),
            display_url: trimmed.to_string(),
            zone,
            is_https: true,
            local_path: None,
        };
    }

    if lower.starts_with("http://") {
        let rest = &trimmed[7..];
        let host = extract_host(rest);
        let zone = if is_local_host(host) {
            SecurityZone::Intranet
        } else {
            SecurityZone::Internet
        };
        return ResolvedUrl {
            kind: UrlKind::Http,
            normalized: trimmed.to_string(),
            display_url: trimmed.to_string(),
            zone,
            is_https: false,
            local_path: None,
        };
    }

    let has_whitespace = trimmed.chars().any(char::is_whitespace);
    let host_candidate = extract_host(trimmed);
    let looks_like_host = !has_whitespace
        && (is_local_host(host_candidate)
            || (host_candidate.contains('.')
                && !host_candidate.starts_with('.')
                && !host_candidate.ends_with('.')));

    if looks_like_host {
        let use_https = edition.prefers_https() && !is_local_host(host_candidate);
        let scheme = if use_https { "https://" } else { "http://" };
        let normalized = format!("{scheme}{trimmed}");
        let zone = if is_local_host(host_candidate) {
            SecurityZone::Intranet
        } else {
            SecurityZone::Internet
        };
        return ResolvedUrl {
            kind: if use_https {
                UrlKind::Https
            } else {
                UrlKind::Http
            },
            normalized: normalized.clone(),
            display_url: normalized,
            zone,
            is_https: use_https,
            local_path: None,
        };
    }

    let encoded = percent_encode_query(trimmed);
    let (search_url, is_https) = if edition.prefers_https() {
        (format!("https://www.bing.com/search?q={encoded}"), true)
    } else {
        (format!("http://search.msn.com/results.aspx?q={encoded}"), false)
    };
    ResolvedUrl {
        kind: UrlKind::SearchQuery,
        normalized: search_url.clone(),
        display_url: search_url,
        zone: SecurityZone::Internet,
        is_https,
        local_path: None,
    }
}

/// Resolve a link `href` against the current document URL.
pub fn resolve_relative_url(base_url: &str, href: &str) -> String {
    let trimmed = href.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("file://")
        || lower.starts_with("about:")
        || lower.starts_with("edge://")
    {
        return trimmed.to_string();
    }
    if let Some(scheme_pos) = base_url.find("://") {
        let after_scheme = &base_url[scheme_pos + 3..];
        let origin_end = after_scheme
            .find('/')
            .map(|i| scheme_pos + 3 + i)
            .unwrap_or(base_url.len());
        let origin = &base_url[..origin_end];
        if trimmed.starts_with('/') {
            return format!("{origin}{trimmed}");
        }
        let dir_end = base_url[origin_end..]
            .rfind('/')
            .map(|i| origin_end + i + 1)
            .unwrap_or(origin_end);
        if dir_end == origin_end {
            return format!("{origin}/{trimmed}");
        }
        return format!("{}{}", &base_url[..dir_end], trimmed);
    }
    trimmed.to_string()
}

/// Inline formatting flags on a text span.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InlineStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub code: bool,
}

/// Styled run of text inside a parsed document block.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineSpan {
    pub text: String,
    pub style: InlineStyle,
    pub href: Option<String>,
}

/// Structural block element produced by [`parse_html`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockKind {
    Heading1,
    Heading2,
    Heading3,
    Paragraph,
    ListItem,
    Preformatted,
    HorizontalRule,
}

/// A single styled block ready for viewport layout and rendering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyledBlock {
    pub kind: BlockKind,
    pub spans: Vec<InlineSpan>,
}

/// Parsed HTML or plain-text document.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParsedDocument {
    pub title: String,
    pub blocks: Vec<StyledBlock>,
    pub links: Vec<String>,
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" | "#39" | "#x27" => Some('\''),
                "nbsp" => Some(' '),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = false;
    for ch in input.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out
}

fn extract_attr(tag_body: &str, attr_name: &str) -> Option<String> {
    let lower = tag_body.to_ascii_lowercase();
    let needle = format!("{attr_name}=");
    let pos = lower.find(&needle)?;
    let val_start = pos + needle.len();
    let rest = tag_body[val_start..].trim_start();
    if let Some(quoted) = rest.strip_prefix('"') {
        let end = quoted.find('"').unwrap_or(quoted.len());
        Some(decode_html_entities(&quoted[..end]))
    } else if let Some(quoted) = rest.strip_prefix('\'') {
        let end = quoted.find('\'').unwrap_or(quoted.len());
        Some(decode_html_entities(&quoted[..end]))
    } else {
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .unwrap_or(rest.len());
        Some(decode_html_entities(&rest[..end]))
    }
}

fn flush_block(blocks: &mut Vec<StyledBlock>, kind: BlockKind, spans: &mut Vec<InlineSpan>) {
    if spans.is_empty() {
        return;
    }
    let has_visible = spans.iter().any(|s| !s.text.trim().is_empty());
    if !has_visible && kind != BlockKind::Preformatted {
        spans.clear();
        return;
    }
    if kind != BlockKind::Preformatted {
        if let Some(first) = spans.first_mut() {
            first.text = first.text.trim_start().to_string();
        }
        if let Some(last) = spans.last_mut() {
            last.text = last.text.trim_end().to_string();
        }
        spans.retain(|s| !s.text.is_empty());
    }
    if !spans.is_empty() {
        blocks.push(StyledBlock {
            kind,
            spans: std::mem::take(spans),
        });
    }
}

/// Parse HTML into styled blocks (`<h1>`-`<h3>`, `<p>`, `<a>`, `<ul>`/`<li>`,
/// `<pre>`, `<b>`/`<i>`, `<hr>`, `<title>`). Plain text without tags is wrapped
/// as a preformatted text block.
pub fn parse_html(input: &str) -> ParsedDocument {
    if !input.contains('<') {
        let trimmed = input.trim();
        let blocks = if trimmed.is_empty() {
            Vec::new()
        } else {
            vec![StyledBlock {
                kind: BlockKind::Preformatted,
                spans: vec![InlineSpan {
                    text: input.to_string(),
                    style: InlineStyle {
                        code: true,
                        ..InlineStyle::default()
                    },
                    href: None,
                }],
            }]
        };
        return ParsedDocument {
            title: String::new(),
            blocks,
            links: Vec::new(),
        };
    }

    let mut title = String::new();
    let mut blocks = Vec::new();
    let mut links = Vec::new();
    let mut cur_kind = BlockKind::Paragraph;
    let mut cur_spans: Vec<InlineSpan> = Vec::new();

    let mut in_title = false;
    let mut skip_tag: Option<&'static str> = None;
    let mut bold_depth: u32 = 0;
    let mut italic_depth: u32 = 0;
    let mut code_depth: u32 = 0;
    let mut pre_depth: u32 = 0;
    let mut active_href: Option<String> = None;

    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let Some(rel_end) = input[i..].find('>') else {
                break;
            };
            let raw_tag = input[i + 1..i + rel_end].trim();
            i += rel_end + 1;

            if raw_tag.is_empty() || raw_tag.starts_with('!') || raw_tag.starts_with('?') {
                continue;
            }

            let is_closing = raw_tag.starts_with('/');
            let body = raw_tag.trim_start_matches('/').trim_end_matches('/').trim();
            let name_end = body
                .find(|c: char| c.is_whitespace() || c == '/')
                .unwrap_or(body.len());
            let tag_name = body[..name_end].to_ascii_lowercase();

            if let Some(skip) = skip_tag {
                if is_closing && tag_name == skip {
                    skip_tag = None;
                }
                continue;
            }

            if !is_closing && (tag_name == "script" || tag_name == "style") {
                skip_tag = Some(if tag_name == "script" {
                    "script"
                } else {
                    "style"
                });
                continue;
            }

            match tag_name.as_str() {
                "title" => {
                    in_title = !is_closing;
                }
                "h1" | "h2" | "h3" => {
                    flush_block(&mut blocks, cur_kind, &mut cur_spans);
                    cur_kind = if is_closing {
                        BlockKind::Paragraph
                    } else if tag_name == "h1" {
                        BlockKind::Heading1
                    } else if tag_name == "h2" {
                        BlockKind::Heading2
                    } else {
                        BlockKind::Heading3
                    };
                }
                "p" | "div" | "ul" | "ol" => {
                    flush_block(&mut blocks, cur_kind, &mut cur_spans);
                    cur_kind = BlockKind::Paragraph;
                }
                "li" => {
                    flush_block(&mut blocks, cur_kind, &mut cur_spans);
                    cur_kind = if is_closing {
                        BlockKind::Paragraph
                    } else {
                        BlockKind::ListItem
                    };
                }
                "pre" => {
                    flush_block(&mut blocks, cur_kind, &mut cur_spans);
                    if is_closing {
                        pre_depth = pre_depth.saturating_sub(1);
                        cur_kind = BlockKind::Paragraph;
                    } else {
                        pre_depth += 1;
                        cur_kind = BlockKind::Preformatted;
                    }
                }
                "hr" => {
                    flush_block(&mut blocks, cur_kind, &mut cur_spans);
                    blocks.push(StyledBlock {
                        kind: BlockKind::HorizontalRule,
                        spans: Vec::new(),
                    });
                    cur_kind = BlockKind::Paragraph;
                }
                "br" => {
                    flush_block(&mut blocks, cur_kind, &mut cur_spans);
                }
                "b" | "strong" => {
                    if is_closing {
                        bold_depth = bold_depth.saturating_sub(1);
                    } else {
                        bold_depth += 1;
                    }
                }
                "i" | "em" => {
                    if is_closing {
                        italic_depth = italic_depth.saturating_sub(1);
                    } else {
                        italic_depth += 1;
                    }
                }
                "code" => {
                    if is_closing {
                        code_depth = code_depth.saturating_sub(1);
                    } else {
                        code_depth += 1;
                    }
                }
                "a" => {
                    if is_closing {
                        active_href = None;
                    } else if let Some(href) = extract_attr(body, "href") {
                        links.push(href.clone());
                        active_href = Some(href);
                    }
                }
                _ => {}
            }
        } else {
            let next_tag = input[i..].find('<').map(|o| i + o).unwrap_or(bytes.len());
            let chunk = &input[i..next_tag];
            i = next_tag;

            if skip_tag.is_some() {
                continue;
            }
            let decoded = decode_html_entities(chunk);
            if in_title {
                title.push_str(decoded.trim());
                continue;
            }
            let text = if pre_depth > 0 {
                decoded
            } else {
                collapse_whitespace(&decoded)
            };
            if text.is_empty() || (pre_depth == 0 && cur_spans.is_empty() && text.trim().is_empty())
            {
                continue;
            }

            let style = InlineStyle {
                bold: bold_depth > 0
                    || matches!(
                        cur_kind,
                        BlockKind::Heading1 | BlockKind::Heading2 | BlockKind::Heading3
                    ),
                italic: italic_depth > 0,
                underline: active_href.is_some(),
                code: code_depth > 0 || pre_depth > 0,
            };
            cur_spans.push(InlineSpan {
                text,
                style,
                href: active_href.clone(),
            });
        }
    }

    flush_block(&mut blocks, cur_kind, &mut cur_spans);
    ParsedDocument {
        title,
        blocks,
        links,
    }
}

/// Entry in a tab's Back/Forward travel log (`CTravelEntry` in `tlog.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryEntry {
    pub url: String,
    pub title: String,
    pub html: String,
    pub zone: SecurityZone,
    pub is_https: bool,
}

/// Saved favorite / bookmark item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FavoriteItem {
    pub title: String,
    pub url: String,
}

/// Per-tab navigation and document state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserTab {
    pub id: u32,
    pub url: String,
    pub address_input: String,
    pub title: String,
    pub status_text: String,
    pub zone: SecurityZone,
    pub is_https: bool,
    pub loading: bool,
    pub document: ParsedDocument,
    pub history: Vec<HistoryEntry>,
    pub history_index: usize,
    pub scroll_y: i32,
}

impl BrowserTab {
    pub fn new(id: u32, entry: HistoryEntry) -> Self {
        let document = parse_html(&entry.html);
        let title = if !document.title.is_empty() {
            document.title.clone()
        } else if !entry.title.is_empty() {
            entry.title.clone()
        } else {
            entry.url.clone()
        };
        let url = entry.url.clone();
        let zone = entry.zone;
        let is_https = entry.is_https;
        Self {
            id,
            url: url.clone(),
            address_input: url,
            title,
            status_text: "Done".to_string(),
            zone,
            is_https,
            loading: false,
            document,
            history: vec![entry],
            history_index: 0,
            scroll_y: 0,
        }
    }

    /// `CTravelLog::CanInvoke` for Back navigation.
    pub fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    /// `CTravelLog::CanInvoke` for Forward navigation.
    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    /// Push a new entry onto the travel log, truncating any forward entries.
    pub fn push_entry(&mut self, entry: HistoryEntry) {
        if self.history_index + 1 < self.history.len() {
            self.history.truncate(self.history_index + 1);
        }
        self.history.push(entry);
        self.history_index = self.history.len() - 1;
        self.apply_current_history();
    }

    /// `CTravelLog::Travel(-1)`.
    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        self.apply_current_history();
        true
    }

    /// `CTravelLog::Travel(+1)`.
    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        self.apply_current_history();
        true
    }

    fn apply_current_history(&mut self) {
        if let Some(entry) = self.history.get(self.history_index) {
            self.document = parse_html(&entry.html);
            self.url = entry.url.clone();
            self.address_input = entry.url.clone();
            self.title = if !self.document.title.is_empty() {
                self.document.title.clone()
            } else if !entry.title.is_empty() {
                entry.title.clone()
            } else {
                entry.url.clone()
            };
            self.zone = entry.zone;
            self.is_https = entry.is_https;
            self.loading = false;
            self.status_text = "Done".to_string();
            self.scroll_y = 0;
        }
    }
}

/// Kind of live omnibox autocomplete suggestion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OmniboxSuggestionKind {
    Bookmark,
    History,
    Search,
}

/// A live omnibox autocomplete suggestion item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OmniboxSuggestion {
    pub title: String,
    pub url: String,
    pub kind: OmniboxSuggestionKind,
}

/// Multi-tab browser session shared across IE 5/6, IE 9/11, and Microsoft Edge.
#[derive(Debug, Clone)]
pub struct BrowserSession {
    pub edition: BrowserEdition,
    pub tabs: Vec<BrowserTab>,
    pub active_tab: usize,
    next_tab_id: u32,
    pub favorites: Vec<FavoriteItem>,
    local_files: Vec<(String, String)>,
    pub throbber_frame: u8,
    pub address_focused: bool,
    pub address_selected_all: bool,
    pub omnibox_suggestions: Vec<OmniboxSuggestion>,
    pub omnibox_selected_index: Option<usize>,
    pub favorites_panel_open: bool,
    pub history_panel_open: bool,
    pub profile_name: String,
    pub profile_email: String,
    pub profile_sync_enabled: bool,
    pub profile_menu_open: bool,
    pub hovered_tab: Option<usize>,
    pub hovered_close_tab: Option<usize>,
    pub hovered_new_tab: bool,
    pub hovered_profile: bool,
    pub open_menu_index: Option<usize>,
}

impl BrowserSession {
    /// Create a new browser session for `edition` initialized at its home page.
    pub fn new(edition: BrowserEdition) -> Self {
        let mut session = Self {
            edition,
            tabs: Vec::new(),
            active_tab: 0,
            next_tab_id: 1,
            favorites: default_favorites(edition),
            local_files: Vec::new(),
            throbber_frame: 0,
            address_focused: false,
            address_selected_all: false,
            omnibox_suggestions: Vec::new(),
            omnibox_selected_index: None,
            favorites_panel_open: false,
            history_panel_open: false,
            profile_name: "Darcy Reed".to_string(),
            profile_email: "darcy.reed@vibeos.local".to_string(),
            profile_sync_enabled: true,
            profile_menu_open: false,
            hovered_tab: None,
            hovered_close_tab: None,
            hovered_new_tab: false,
            hovered_profile: false,
            open_menu_index: None,
        };
        let home = edition.default_home_url();
        let entry = session.build_entry(home);
        let tab = BrowserTab::new(session.alloc_tab_id(), entry);
        session.tabs.push(tab);
        session
    }

    /// Process executable identity (`msedge.exe` on Win10/11, `iexplore.exe` on earlier editions).
    pub const fn exe_name(&self) -> &'static str {
        self.edition.exe_name()
    }

    /// Top-level Win32 window class name (`Chrome_WidgetWin_1` on Win10/11, `IEFrame` on IE).
    pub const fn window_class_name(&self) -> &'static str {
        self.edition.window_class_name()
    }

    /// Focus the address bar / omnibox, select the full URL, and populate suggestions.
    pub fn focus_address_bar(&mut self) {
        self.address_focused = true;
        self.address_selected_all = true;
        self.profile_menu_open = false;
        self.open_menu_index = None;
        self.refresh_omnibox_suggestions();
    }

    /// Blur the address bar / omnibox and dismiss autocomplete suggestions.
    pub fn blur_address_bar(&mut self) {
        self.address_focused = false;
        self.address_selected_all = false;
        self.omnibox_suggestions.clear();
        self.omnibox_selected_index = None;
    }

    /// Replace the active tab's omnibox text and refresh live autocomplete suggestions.
    pub fn set_address_input(&mut self, text: &str) {
        self.active_tab_mut().address_input = text.to_string();
        self.address_focused = true;
        self.address_selected_all = false;
        self.refresh_omnibox_suggestions();
    }

    /// Handle a typed character while the omnibox is focused.
    pub fn handle_omnibox_char(&mut self, ch: char) -> bool {
        if !self.address_focused {
            return false;
        }
        if ch == '\x08' {
            if self.address_selected_all {
                self.active_tab_mut().address_input.clear();
                self.address_selected_all = false;
            } else {
                self.active_tab_mut().address_input.pop();
            }
            self.refresh_omnibox_suggestions();
            return true;
        }
        if ch.is_control() {
            return false;
        }
        if self.address_selected_all {
            self.active_tab_mut().address_input.clear();
            self.address_selected_all = false;
        }
        self.active_tab_mut().address_input.push(ch);
        self.refresh_omnibox_suggestions();
        true
    }

    /// Handle a Win32 virtual key press (`VK_RETURN`, `VK_ESCAPE`, `VK_BACK`, `VK_UP`, `VK_DOWN`)
    /// while the omnibox is focused. Returns `Some(url)` if navigation occurred.
    pub fn handle_omnibox_keydown(&mut self, vk: u32) -> Option<String> {
        if !self.address_focused {
            return None;
        }
        match vk {
            0x0D => {
                // VK_RETURN
                let target = self
                    .omnibox_selected_index
                    .and_then(|idx| self.omnibox_suggestions.get(idx))
                    .map(|s| s.url.clone())
                    .unwrap_or_else(|| self.active_tab().address_input.clone());
                self.blur_address_bar();
                self.navigate(&target);
                Some(self.active_tab().url.clone())
            }
            0x1B => {
                // VK_ESCAPE
                let current_url = self.active_tab().url.clone();
                self.active_tab_mut().address_input = current_url;
                self.blur_address_bar();
                None
            }
            0x08 => {
                // VK_BACK
                self.handle_omnibox_char('\x08');
                None
            }
            0x28 => {
                // VK_DOWN
                if !self.omnibox_suggestions.is_empty() {
                    let next = match self.omnibox_selected_index {
                        Some(idx) => (idx + 1) % self.omnibox_suggestions.len(),
                        None => 0,
                    };
                    self.omnibox_selected_index = Some(next);
                }
                None
            }
            0x26 => {
                // VK_UP
                if !self.omnibox_suggestions.is_empty() {
                    let prev = match self.omnibox_selected_index {
                        Some(0) | None => self.omnibox_suggestions.len() - 1,
                        Some(idx) => idx - 1,
                    };
                    self.omnibox_selected_index = Some(prev);
                }
                None
            }
            _ => None,
        }
    }

    /// Recompute live autocomplete suggestions from bookmarks, history, and search.
    pub fn refresh_omnibox_suggestions(&mut self) {
        let query = self.active_tab().address_input.trim().to_string();
        let needle = query.to_ascii_lowercase();
        let mut out: Vec<OmniboxSuggestion> = Vec::new();
        let mut seen_urls: Vec<String> = Vec::new();

        // 1. Matching bookmarks (favorites)
        for fav in &self.favorites {
            let matches = needle.is_empty()
                || fav.title.to_ascii_lowercase().contains(&needle)
                || fav.url.to_ascii_lowercase().contains(&needle);
            if matches && !seen_urls.iter().any(|u| u.eq_ignore_ascii_case(&fav.url)) {
                seen_urls.push(fav.url.clone());
                out.push(OmniboxSuggestion {
                    title: fav.title.clone(),
                    url: fav.url.clone(),
                    kind: OmniboxSuggestionKind::Bookmark,
                });
            }
            if out.len() >= 5 {
                break;
            }
        }

        // 2. Matching history entries across tabs
        if out.len() < 5 {
            for tab in &self.tabs {
                for entry in tab.history.iter().rev() {
                    if entry.url.eq_ignore_ascii_case("edge://newtab")
                        || entry.url.eq_ignore_ascii_case("about:blank")
                    {
                        continue;
                    }
                    let matches = needle.is_empty()
                        || entry.title.to_ascii_lowercase().contains(&needle)
                        || entry.url.to_ascii_lowercase().contains(&needle);
                    if matches && !seen_urls.iter().any(|u| u.eq_ignore_ascii_case(&entry.url)) {
                        seen_urls.push(entry.url.clone());
                        out.push(OmniboxSuggestion {
                            title: entry.title.clone(),
                            url: entry.url.clone(),
                            kind: OmniboxSuggestionKind::History,
                        });
                    }
                    if out.len() >= 5 {
                        break;
                    }
                }
                if out.len() >= 5 {
                    break;
                }
            }
        }

        // 3. Live search suggestion when query is non-empty
        if !query.is_empty() {
            out.push(OmniboxSuggestion {
                title: format!("Search the web for \"{query}\""),
                url: query,
                kind: OmniboxSuggestionKind::Search,
            });
        }

        self.omnibox_suggestions = out;
        if let Some(sel) = self.omnibox_selected_index {
            if sel >= self.omnibox_suggestions.len() {
                self.omnibox_selected_index = None;
            }
        }
    }

    fn alloc_tab_id(&mut self) -> u32 {
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        id
    }

    /// Register a local file (e.g. `C:/Users/Darcy/readme.html`) for `file://` viewing.
    pub fn register_local_file(&mut self, path: &str, content: &str) {
        let key = normalize_windows_path(path).to_ascii_lowercase();
        if let Some(existing) = self.local_files.iter_mut().find(|(k, _)| *k == key) {
            existing.1 = content.to_string();
        } else {
            self.local_files.push((key, content.to_string()));
        }
    }

    fn lookup_local_file(&self, path: &str) -> Option<&str> {
        let key = normalize_windows_path(path).to_ascii_lowercase();
        self.local_files
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v.as_str())
    }

    pub fn active_tab(&self) -> &BrowserTab {
        &self.tabs[self.active_tab]
    }

    pub fn active_tab_mut(&mut self) -> &mut BrowserTab {
        &mut self.tabs[self.active_tab]
    }

    /// Navigate the active tab to a URL, local file path, `about:` page, or search query.
    pub fn navigate(&mut self, input: &str) {
        let entry = self.build_entry(input);
        self.active_tab_mut().push_entry(entry);
        self.open_menu_index = None;
        self.profile_menu_open = false;
        self.blur_address_bar();
    }

    /// Load explicit HTML content into the active tab at `url`.
    pub fn navigate_html(&mut self, url: &str, html: &str) {
        let resolved = resolve_url(url, self.edition);
        let parsed = parse_html(html);
        let title = if parsed.title.is_empty() {
            resolved.display_url.clone()
        } else {
            parsed.title
        };
        let entry = HistoryEntry {
            url: resolved.normalized,
            title,
            html: html.to_string(),
            zone: resolved.zone,
            is_https: resolved.is_https,
        };
        self.active_tab_mut().push_entry(entry);
    }

    /// Follow an `<a href="...">` link relative to the active tab's current URL.
    pub fn click_link(&mut self, href: &str) {
        let base = self.active_tab().url.clone();
        let target = resolve_relative_url(&base, href);
        self.navigate(&target);
    }

    pub fn go_back(&mut self) -> bool {
        self.active_tab_mut().go_back()
    }

    pub fn go_forward(&mut self) -> bool {
        self.active_tab_mut().go_forward()
    }

    pub fn stop(&mut self) {
        let tab = self.active_tab_mut();
        tab.loading = false;
        tab.status_text = "Done".to_string();
    }

    pub fn refresh(&mut self) {
        let current_url = self.active_tab().url.clone();
        let entry = self.build_entry(&current_url);
        let tab = self.active_tab_mut();
        if let Some(slot) = tab.history.get_mut(tab.history_index) {
            *slot = entry;
        }
        tab.apply_current_history();
    }

    pub fn go_home(&mut self) {
        let home = self.edition.default_home_url();
        self.navigate(home);
    }

    /// Open a new tab and make it active. Returns the new tab's index.
    pub fn new_tab(&mut self, initial_url: Option<&str>) -> usize {
        let target = initial_url.unwrap_or_else(|| {
            if self.edition.is_edge() {
                "edge://newtab"
            } else {
                "about:blank"
            }
        });
        let entry = self.build_entry(target);
        let tab = BrowserTab::new(self.alloc_tab_id(), entry);
        self.tabs.push(tab);
        self.active_tab = self.tabs.len() - 1;
        self.active_tab
    }

    /// Switch to tab `index`.
    pub fn select_tab(&mut self, index: usize) -> bool {
        if index < self.tabs.len() {
            self.active_tab = index;
            true
        } else {
            false
        }
    }

    /// Close tab `index`. If it is the last tab, resets it to `about:blank`.
    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        if self.tabs.len() == 1 {
            let entry = self.build_entry("about:blank");
            self.tabs[0] = BrowserTab::new(self.alloc_tab_id(), entry);
            self.active_tab = 0;
            return true;
        }
        self.tabs.remove(index);
        if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        true
    }

    pub fn add_favorite(&mut self, title: &str, url: &str) -> bool {
        if self
            .favorites
            .iter()
            .any(|f| f.url.eq_ignore_ascii_case(url))
        {
            return false;
        }
        self.favorites.push(FavoriteItem {
            title: title.to_string(),
            url: url.to_string(),
        });
        true
    }

    pub fn add_current_favorite(&mut self) -> bool {
        let title = self.active_tab().title.clone();
        let url = self.active_tab().url.clone();
        self.add_favorite(&title, &url)
    }

    pub fn remove_favorite(&mut self, url: &str) -> bool {
        let before = self.favorites.len();
        self.favorites.retain(|f| !f.url.eq_ignore_ascii_case(url));
        self.favorites.len() != before
    }

    pub fn is_favorite(&self, url: &str) -> bool {
        self.favorites
            .iter()
            .any(|f| f.url.eq_ignore_ascii_case(url))
    }

    pub fn toggle_current_favorite(&mut self) -> bool {
        let url = self.active_tab().url.clone();
        if self.is_favorite(&url) {
            self.remove_favorite(&url);
            false
        } else {
            self.add_current_favorite();
            true
        }
    }

    pub fn set_loading(&mut self, loading: bool) {
        let tab = self.active_tab_mut();
        tab.loading = loading;
        tab.status_text = if loading {
            format!("Opening page {}...", tab.url)
        } else {
            "Done".to_string()
        };
    }

    pub fn tick_throbber(&mut self) {
        self.throbber_frame = (self.throbber_frame + 1) % 8;
    }

    fn build_entry(&self, input: &str) -> HistoryEntry {
        let resolved = resolve_url(input, self.edition);
        let html = match resolved.kind {
            UrlKind::AboutBlank => {
                "<title>about:blank</title>".to_string()
            }
            UrlKind::AboutHome => default_home_html(self.edition),
            UrlKind::LocalFile => {
                let path = resolved.local_path.as_deref().unwrap_or("");
                if let Some(contents) = self.lookup_local_file(path) {
                    contents.to_string()
                } else {
                    format!(
                        "<title>File Not Found</title><h1>Cannot find local file</h1>\
                         <p>The file <b>{path}</b> could not be opened.</p>\
                         <p><a href=\"about:home\">Return to Home</a></p>"
                    )
                }
            }
            UrlKind::SearchQuery => {
                let query = input.trim();
                format!(
                    "<title>{query} - Search</title>\
                     <h1>Search Results</h1>\
                     <p>Showing results for <b>{query}</b>.</p>\
                     <ul>\
                       <li><a href=\"https://www.microsoft.com/\">Microsoft Corporation</a></li>\
                       <li><a href=\"https://en.wikipedia.org/wiki/Windows\">Windows Documentation</a></li>\
                     </ul>"
                )
            }
            UrlKind::Http | UrlKind::Https => {
                let url = &resolved.normalized;
                format!(
                    "<title>{url}</title>\
                     <h1>{url}</h1>\
                     <p>Loaded in <b>{}</b> ({}).</p>\
                     <ul>\
                       <li><a href=\"about:home\">Home Page</a></li>\
                       <li><a href=\"about:blank\">Blank Page</a></li>\
                     </ul>",
                    self.edition.app_title(),
                    resolved.zone.label(),
                )
            }
        };
        let parsed = parse_html(&html);
        let title = if parsed.title.is_empty() {
            resolved.display_url.clone()
        } else {
            parsed.title
        };
        HistoryEntry {
            url: resolved.normalized,
            title,
            html,
            zone: resolved.zone,
            is_https: resolved.is_https,
        }
    }
}

fn default_favorites(edition: BrowserEdition) -> Vec<FavoriteItem> {
    if edition.is_edge() {
        vec![
            FavoriteItem {
                title: "MSN".to_string(),
                url: "https://www.msn.com/".to_string(),
            },
            FavoriteItem {
                title: "Microsoft".to_string(),
                url: "https://www.microsoft.com/".to_string(),
            },
            FavoriteItem {
                title: "GitHub".to_string(),
                url: "https://github.com/".to_string(),
            },
        ]
    } else {
        vec![
            FavoriteItem {
                title: "MSN.com".to_string(),
                url: "http://www.msn.com/".to_string(),
            },
            FavoriteItem {
                title: "Windows Update".to_string(),
                url: "http://windowsupdate.microsoft.com/".to_string(),
            },
            FavoriteItem {
                title: "Microsoft Home".to_string(),
                url: "http://www.microsoft.com/".to_string(),
            },
        ]
    }
}

fn default_home_html(edition: BrowserEdition) -> String {
    match edition {
        BrowserEdition::Win95
        | BrowserEdition::Win98
        | BrowserEdition::WinMe
        | BrowserEdition::Win2000
        | BrowserEdition::WinXp => format!(
            "<title>MSN.com - {}</title>\
             <h1>Welcome to {}</h1>\
             <p>Browse the World Wide Web or open local HTML documents.</p>\
             <h2>Quick Links</h2>\
             <ul>\
               <li><a href=\"http://www.microsoft.com/\">Microsoft Corporation</a></li>\
               <li><a href=\"http://windowsupdate.microsoft.com/\">Windows Update</a></li>\
               <li><a href=\"about:blank\">Blank Page</a></li>\
             </ul>",
            edition.app_title(),
            edition.app_title(),
        ),
        BrowserEdition::Win7 | BrowserEdition::Win81 => format!(
            "<title>New Tab - {}</title>\
             <h1>{}</h1>\
             <p>Fast, streamlined browsing with tabbed navigation.</p>\
             <ul>\
               <li><a href=\"https://www.msn.com/\">MSN Portal</a></li>\
               <li><a href=\"https://www.microsoft.com/\">Microsoft</a></li>\
             </ul>",
            edition.app_title(),
            edition.app_title(),
        ),
        BrowserEdition::Win10 | BrowserEdition::Win11 => {
            "<title>New tab</title>\
             <h1>Microsoft Edge</h1>\
             <p>Signed in as <b>Darcy Reed</b>.</p>\
             <h3>Top Sites</h3>\
             <ul>\
               <li><a href=\"https://www.msn.com/\">MSN</a></li>\
               <li><a href=\"https://github.com/\">GitHub</a></li>\
               <li><a href=\"https://www.microsoft.com/\">Microsoft</a></li>\
             </ul>"
                .to_string()
        }
    }
}
