//! Legacy Edge Web Notes, Print & Print Preview, Settings Pane, Download Prompt/Shelf,
//! Adaptive Chrome, Dialogs, Keyboard Shortcut Dispatcher, Reading View HTML, and
//! New Tab / Start Page (`MainPage.xaml.cs` L5301-L7690).
//!
//! Pure Rust (`#![forbid(unsafe_code)]`), dual-target `x86_64` and `wasm32-unknown-unknown`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::models::{BrowserItem, BrowserTab, DownloadItem, StorageFileRef, Visibility};
use crate::services::BrowserDataStore;
use crate::theme::ThemeMode;
use crate::ui::layout::Rect;
use crate::ui::tabs_and_navigation::{ReadingBlock, ReadingContent};
use crate::util::Guid;

/// Default maximum characters rendered in `view-source:` documents (`MainPage.xaml.cs` L5591).
pub const MAX_SOURCE_VIEW_CHARACTERS: usize = 4 * 1024 * 1024;

/// Upstream script injected to clone the live DOM and strip find highlights (`MainPage.xaml.cs` L5531).
pub const VIEW_SOURCE_DOM_EXTRACT_SCRIPT: &str = "(function(){try{var d=document.doctype,r=document.documentElement,c,a,i,m,p;if(!r)return '';c=r.cloneNode(true);a=c.querySelectorAll('span[data-legacy-edge-find=\"1\"]');for(i=a.length-1;i>=0;i--){m=a[i];p=m.parentNode;if(p)p.replaceChild(document.createTextNode(m.textContent||''),m);}return(d?'<!DOCTYPE '+d.name+'>\\n':'')+c.outerHTML;}catch(e){return '';}})()";

/// Upstream script injected to extract Reading View content (`MainPage.xaml.cs` L7481).
pub const EXTRACT_READING_CONTENT_SCRIPT: &str = "(function(){function clean(v){return (v||'').replace(/\\s+/g,' ').replace(/^\\s+|\\s+$/g,'');}var root=document.querySelector('article,[role=main],main')||document.body;if(!root)return '';var title=clean((root.querySelector('h1')||document.querySelector('h1')||{}).textContent)||clean(document.title);var by=document.querySelector('.byline,[rel=author],[itemprop=author]');var byline=by?clean(by.textContent):'';function skipped(n){for(var p=n;p&&p!==root;p=p.parentElement){var t=p.tagName;if(t==='NAV'||t==='ASIDE'||t==='FORM'||t==='FOOTER')return true;var c=typeof p.className==='string'?p.className:'';if(/(^|\\s)(nav|menu|advert|advertisement|sidebar|social|share|comments?)(\\s|$)/i.test(c))return true;}return false;}var nodes=root.querySelectorAll('h1,h2,h3,p,blockquote,li,img,figcaption');var blocks=[],seen={},total=0,index=0;for(var i=0;i<nodes.length&&blocks.length<300&&total<120000;i++){var n=nodes[i];if(skipped(n))continue;var style=window.getComputedStyle?window.getComputedStyle(n):null;if(style&&(style.display==='none'||style.visibility==='hidden'))continue;var tag=(n.tagName||'p').toLowerCase();if(tag==='img'){var src=n.src||'';if(src)blocks.push({kind:'img',text:'',url:src,alt:clean(n.alt),index:-1});continue;}var text=clean(n.textContent);if(!text||(text.length<20&&(tag==='p'||tag==='li'||tag==='blockquote'))||seen[text])continue;seen[text]=true;n.setAttribute('data-legacy-edge-speech-index',String(index));blocks.push({kind:tag,text:text,url:'',alt:'',index:index});total+=text.length;index++;}if(!blocks.length){var fallback=clean(root.innerText);if(fallback)blocks.push({kind:'p',text:fallback,url:'',alt:'',index:0});}return JSON.stringify({title:title,byline:byline,blocks:blocks});})()";

/// Transient status auto-dismiss duration in milliseconds (`MainPage.xaml.cs` L7457).
pub const TRANSIENT_STATUS_DURATION_MS: u64 = 4_000;

/// Legacy Edge Web Note ink palette.
pub const WEB_NOTE_INK_PALETTE: &[(&str, &str)] = &[
    ("Blue", "#0078D7"),
    ("Red", "#E81123"),
    ("Green", "#107C10"),
    ("Yellow", "#FFB900"),
    ("Purple", "#8764B8"),
    ("Black", "#1F1F1F"),
    ("White", "#FFFFFF"),
    ("Orange", "#D83B01"),
    ("Pink", "#E3008C"),
    ("Cyan", "#00B7C3"),
];

/// Legacy Edge Web Note pen stroke sizes in DIPs.
pub const WEB_NOTE_STROKE_SIZES: &[f64] = &[2.0, 4.0, 8.0, 14.0, 22.0];

/// Default search engine templates (`MainPage.xaml.cs` L6131-L6139).
pub const SEARCH_TEMPLATE_BING: &str = "https://www.bing.com/search?q={0}";
pub const SEARCH_TEMPLATE_GOOGLE: &str = "https://www.google.com/search?q={0}";
pub const SEARCH_TEMPLATE_DUCKDUCKGO: &str = "https://duckduckgo.com/?q={0}";

/// External URLs referenced by menu and download commands (`MainPage.xaml.cs` L6201, L6247, L6254, L6642).
pub const PROXY_SETTINGS_URI: &str = "ms-settings:network-proxy";
pub const EDGE_HELP_URI: &str = "https://support.microsoft.com/microsoft-edge";
pub const EDGE_FEEDBACK_URI: &str = "https://aka.ms/edgefeedback";
pub const SMARTSCREEN_REPORT_URI: &str = "https://www.microsoft.com/en-us/wdsi/AppRepSubmission";

// ============================================================================
// Helpers (`MainPage.xaml.cs` L7462-L7476, L7530-L7533)
// ============================================================================

/// Returns true if `value` is an absolute `http://` or `https://` URI (`MainPage.xaml.cs` L7462).
pub fn is_web_address(value: &str) -> bool {
    let trimmed = value.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("http://") {
        !rest.is_empty() && !rest.starts_with('/')
    } else if let Some(rest) = lower.strip_prefix("https://") {
        !rest.is_empty() && !rest.starts_with('/')
    } else {
        false
    }
}

/// Extracts the host label from an absolute URI or returns `"New tab"` (`MainPage.xaml.cs` L7463).
pub fn host_label(value: &str) -> String {
    let trimmed = value.trim();
    if let Some(idx) = trimmed.find("://") {
        let after_scheme = &trimmed[idx + 3..];
        let authority = after_scheme
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default();
        let host_port = authority
            .rsplit_once('@')
            .map(|(_, h)| h)
            .unwrap_or(authority);
        let host = if host_port.starts_with('[') {
            host_port
                .split(']')
                .next()
                .map(|s| format!("{s}]"))
                .unwrap_or_default()
        } else {
            host_port
                .split(':')
                .next()
                .unwrap_or_default()
                .to_string()
        };
        if !host.is_empty() {
            return host;
        }
    }
    "New tab".to_string()
}

/// Escapes a string for single-quoted JavaScript literals (`MainPage.xaml.cs` L7464).
pub fn escape_javascript(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace('\r', "\\r")
        .replace('\n', "\\n")
        .replace("</", "<\\/")
}

/// Sanitizes a string for use as a file name, capped at 80 characters (`MainPage.xaml.cs` L7466-L7471).
pub fn safe_file_name(value: Option<&str>) -> String {
    let raw = value.unwrap_or("download");
    let mut cleaned = String::with_capacity(raw.len().min(80));
    for ch in raw.chars() {
        let invalid = matches!(
            ch,
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'..='\x1f'
        );
        cleaned.push(if invalid { '_' } else { ch });
        if cleaned.chars().count() == 80 {
            break;
        }
    }
    cleaned
}

/// HTML-encodes `&`, `<`, `>`, `"`, and `'` (`MainPage.xaml.cs` L7473-L7476).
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

/// Normalizes whitespace in reading-view text (`MainPage.xaml.cs` L7530-L7533).
pub fn normalize_reading_text(value: &str) -> String {
    value
        .split([' ', '\r', '\n', '\t'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Compares two HTTP/HTTPS URLs ignoring fragment and case (`MainPage.xaml.cs` L5580-L5586).
pub fn is_same_http_document(address: Option<&str>, requested: &str) -> bool {
    let Some(current) = address else {
        return false;
    };
    if !is_web_address(current) || !is_web_address(requested) {
        return false;
    }
    let cur_base = current.split('#').next().unwrap_or(current);
    let req_base = requested.split('#').next().unwrap_or(requested);
    cur_base.eq_ignore_ascii_case(req_base)
}

/// Maps a search URL template to `"Google"`, `"DuckDuckGo"`, `"Bing"`, or `"Custom"`
/// (`MainPage.xaml.cs` L6122-L6129).
pub fn search_provider_from_template(template: &str) -> &'static str {
    let lower = template.to_ascii_lowercase();
    if lower.contains("google.") {
        "Google"
    } else if lower.contains("duckduckgo.com") {
        "DuckDuckGo"
    } else if lower.contains("bing.com") {
        "Bing"
    } else {
        "Custom"
    }
}

/// Returns the built-in search template for a provider name (`MainPage.xaml.cs` L6131-L6139).
pub fn search_template_for_provider(provider: &str) -> &'static str {
    match provider {
        "Google" => SEARCH_TEMPLATE_GOOGLE,
        "DuckDuckGo" => SEARCH_TEMPLATE_DUCKDUCKGO,
        _ => SEARCH_TEMPLATE_BING,
    }
}

/// Formats a byte count using Legacy Edge's download prompt rules (`MainPage.xaml.cs` L6416-L6427).
pub fn format_download_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0usize;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{:.0} {}", value, UNITS[unit])
    } else if value >= 10.0 {
        format!("{:.1} {}", value, UNITS[unit])
    } else {
        format!("{:.2} {}", value, UNITS[unit])
    }
}

/// Computes a safe suggested download file name from a URI (`MainPage.xaml.cs` L6499-L6514).
pub fn suggested_download_file_name(uri: &str) -> String {
    let path_part = uri
        .split(['?', '#'])
        .next()
        .unwrap_or(uri);
    let raw_name = path_part.rsplit('/').next().unwrap_or("");
    let decoded = percent_decode(raw_name);
    let mut name = if decoded.trim().is_empty() || decoded == "." || decoded == ".." {
        "download.bin".to_string()
    } else {
        decoded
    };
    name = safe_file_name(Some(&name));
    let ext = file_extension(&name);
    if ext.is_empty() || ext.len() > 12 {
        let stem = file_stem(&name);
        let stem = if stem.trim().is_empty() {
            "download"
        } else {
            stem
        };
        name = format!("{stem}.bin");
    }
    name
}

/// Returns true if the file extension is an executable package (`MainPage.xaml.cs` L6369-L6372).
pub fn is_executable_download_extension(file_name: &str) -> bool {
    let ext = file_extension(file_name).to_ascii_lowercase();
    matches!(ext.as_str(), ".exe" | ".msi" | ".msix" | ".appx")
}

fn file_extension(name: &str) -> &str {
    match name.rfind('.') {
        Some(idx) if idx > 0 => &name[idx..],
        _ => "",
    }
}

fn file_stem(name: &str) -> &str {
    match name.rfind('.') {
        Some(idx) if idx > 0 => &name[..idx],
        _ => name,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

// ============================================================================
// 1. Web Notes (`MainPage.xaml.cs` L5302-L5392)
// ============================================================================

/// Active Web Note tool in the ink toolbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum WebNoteTool {
    #[default]
    BallpointPen,
    Highlighter,
    Eraser,
    TypedNote,
    Clip,
}

/// Destination for saving a Web Note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebNoteSaveTarget {
    PngFile,
    OneNote,
    Favorites,
    ReadingList,
}

/// A single ink point in DIP coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WebNoteStrokePoint {
    pub x: f64,
    pub y: f64,
    pub pressure: f32,
}

/// A single ink stroke drawn on the Web Note canvas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WebNoteStroke {
    pub id: u64,
    pub tool: WebNoteTool,
    pub color: String,
    pub size: f64,
    pub opacity: f32,
    pub points: Vec<WebNoteStrokePoint>,
}

/// A sticky typed note pinned onto the Web Note canvas.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WebNoteTypedNote {
    pub id: u64,
    pub x: f64,
    pub y: f64,
    pub text: String,
    pub collapsed: bool,
}

/// State for Legacy Edge Web Notes (`MainPage.xaml.cs` L5302-L5392).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WebNoteState {
    pub active: bool,
    pub bar_visibility: Visibility,
    pub surface_visibility: Visibility,
    pub tool: WebNoteTool,
    pub pen_color: String,
    pub highlighter_color: String,
    pub pen_size: f64,
    pub highlighter_size: f64,
    pub captured_tab_id: Option<Guid>,
    pub captured_title: String,
    pub captured_address: String,
    pub captured_from_pdf: bool,
    pub has_preview_image: bool,
    pub strokes: Vec<WebNoteStroke>,
    pub typed_notes: Vec<WebNoteTypedNote>,
    pub clip_rect: Option<Rect>,
    pub next_item_id: u64,
}

impl Default for WebNoteState {
    fn default() -> Self {
        Self {
            active: false,
            bar_visibility: Visibility::Collapsed,
            surface_visibility: Visibility::Collapsed,
            tool: WebNoteTool::BallpointPen,
            pen_color: "#0078D7".to_string(),
            highlighter_color: "#FFB900".to_string(),
            pen_size: 4.0,
            highlighter_size: 14.0,
            captured_tab_id: None,
            captured_title: String::new(),
            captured_address: String::new(),
            captured_from_pdf: false,
            has_preview_image: false,
            strokes: Vec::new(),
            typed_notes: Vec::new(),
            clip_rect: None,
            next_item_id: 1,
        }
    }
}

/// Outcome of saving a Web Note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebNoteSaveResult {
    pub target: WebNoteSaveTarget,
    pub suggested_file_name: String,
    pub status_message: String,
    pub recorded_item: Option<BrowserItem>,
}

impl WebNoteState {
    /// Enters Web Note mode for the active tab (`WebNote_Click`, L5302-L5346).
    pub fn enter(&mut self, tab: &BrowserTab, preview_captured: bool) -> Result<&'static str, &'static str> {
        if self.active {
            return Ok("Web Note mode is already active.");
        }
        if !preview_captured {
            return Err("A Web Note could not be created for this page.");
        }
        self.active = true;
        self.bar_visibility = Visibility::Visible;
        self.surface_visibility = Visibility::Visible;
        self.captured_tab_id = Some(tab.id);
        self.captured_title = if tab.title.trim().is_empty() {
            "Web Note".to_string()
        } else {
            tab.title.clone()
        };
        self.captured_address = tab.address.clone();
        self.captured_from_pdf = tab.is_pdf_view;
        self.has_preview_image = true;
        self.strokes.clear();
        self.typed_notes.clear();
        self.clip_rect = None;
        Ok("Draw on the captured page, then save your Web Note as a PNG.")
    }

    /// Selects the active Web Note tool.
    pub fn set_tool(&mut self, tool: WebNoteTool) {
        self.tool = tool;
    }

    /// Sets the active ink color for the current drawing tool (pen or highlighter).
    pub fn set_color(&mut self, hex_color: impl Into<String>) {
        let color = hex_color.into();
        if self.tool == WebNoteTool::Highlighter {
            self.highlighter_color = color;
        } else {
            self.pen_color = color;
        }
    }

    /// Sets the stroke width (clamped to 1.0..=36.0 DIPs).
    pub fn set_stroke_size(&mut self, size: f64) {
        let clamped = size.clamp(1.0, 36.0);
        if self.tool == WebNoteTool::Highlighter {
            self.highlighter_size = clamped;
        } else {
            self.pen_size = clamped;
        }
    }

    /// Appends a drawn stroke to the ink canvas.
    pub fn add_stroke(&mut self, points: Vec<WebNoteStrokePoint>) -> Option<u64> {
        if !self.active || points.is_empty() {
            return None;
        }
        let id = self.next_item_id;
        self.next_item_id += 1;
        let (color, size, opacity) = match self.tool {
            WebNoteTool::Highlighter => (self.highlighter_color.clone(), self.highlighter_size, 0.45),
            _ => (self.pen_color.clone(), self.pen_size, 1.0),
        };
        self.strokes.push(WebNoteStroke {
            id,
            tool: self.tool,
            color,
            size,
            opacity,
            points,
        });
        Some(id)
    }

    /// Erases any stroke containing a point within `radius` DIPs of `(x, y)`.
    pub fn erase_at(&mut self, x: f64, y: f64, radius: f64) -> usize {
        if !self.active {
            return 0;
        }
        let r2 = (radius.max(4.0)) * (radius.max(4.0));
        let before = self.strokes.len();
        self.strokes.retain(|stroke| {
            !stroke.points.iter().any(|pt| {
                let dx = pt.x - x;
                let dy = pt.y - y;
                dx * dx + dy * dy <= r2
            })
        });
        before - self.strokes.len()
    }

    /// Adds a typed sticky note at `(x, y)`.
    pub fn add_typed_note(&mut self, x: f64, y: f64, text: impl Into<String>) -> Option<u64> {
        if !self.active {
            return None;
        }
        let id = self.next_item_id;
        self.next_item_id += 1;
        self.typed_notes.push(WebNoteTypedNote {
            id,
            x,
            y,
            text: text.into(),
            collapsed: false,
        });
        Some(id)
    }

    /// Sets the rectangular clip selection on the Web Note canvas.
    pub fn set_clip_rect(&mut self, rect: Option<Rect>) {
        if self.active {
            self.clip_rect = rect;
        }
    }

    /// Removes the most recent ink stroke.
    pub fn undo_stroke(&mut self) -> bool {
        self.strokes.pop().is_some()
    }

    /// Clears all ink strokes, typed notes, and clip selection.
    pub fn clear_annotations(&mut self) {
        self.strokes.clear();
        self.typed_notes.clear();
        self.clip_rect = None;
    }

    /// Saves the current Web Note to PNG, OneNote, Favorites, or Reading List (`SaveNote_Click`, L5348-L5373).
    pub fn save(
        &self,
        target: WebNoteSaveTarget,
        store: &BrowserDataStore,
    ) -> Result<WebNoteSaveResult, &'static str> {
        if !self.active {
            return Err("The Web Note could not be saved.");
        }
        let title = if self.captured_title.trim().is_empty() {
            "Web Note".to_string()
        } else {
            self.captured_title.clone()
        };
        let suggested = format!("{}.png", safe_file_name(Some(&title)));
        match target {
            WebNoteSaveTarget::PngFile => Ok(WebNoteSaveResult {
                target,
                suggested_file_name: suggested,
                status_message: "Web Note saved.".to_string(),
                recorded_item: None,
            }),
            WebNoteSaveTarget::OneNote => Ok(WebNoteSaveResult {
                target,
                suggested_file_name: suggested,
                status_message: "Web Note sent to OneNote.".to_string(),
                recorded_item: None,
            }),
            WebNoteSaveTarget::Favorites => {
                let item = BrowserItem {
                    title: format!("Web Note: {title}"),
                    url: self.captured_address.clone(),
                    folder: "Web Notes".to_string(),
                    ..BrowserItem::default()
                };
                store.upsert_favorite(item.clone());
                Ok(WebNoteSaveResult {
                    target,
                    suggested_file_name: suggested,
                    status_message: "Web Note saved to Favorites.".to_string(),
                    recorded_item: Some(item),
                })
            }
            WebNoteSaveTarget::ReadingList => {
                let item = BrowserItem {
                    title: format!("Web Note: {title}"),
                    url: self.captured_address.clone(),
                    folder: "Reading list".to_string(),
                    ..BrowserItem::default()
                };
                store.set_reading_list_item(item.clone(), true);
                Ok(WebNoteSaveResult {
                    target,
                    suggested_file_name: suggested,
                    status_message: "Web Note saved to Reading list.".to_string(),
                    recorded_item: Some(item),
                })
            }
        }
    }

    /// Exits Web Note mode and clears preview & strokes (`ExitNoteMode`, L5377-L5392).
    pub fn exit(&mut self) {
        self.active = false;
        self.bar_visibility = Visibility::Collapsed;
        self.surface_visibility = Visibility::Collapsed;
        self.has_preview_image = false;
        self.captured_tab_id = None;
        self.captured_from_pdf = false;
        self.strokes.clear();
        self.typed_notes.clear();
        self.clip_rect = None;
    }
}

// ============================================================================
// 2. Share, Save Page & View Source (`MainPage.xaml.cs` L5394-L5656)
// ============================================================================

/// Payload prepared for `DataTransferManager` (`ShareManager_DataRequested`, L5400-L5408).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SharePayload {
    pub title: String,
    pub description: String,
    pub web_link: Option<String>,
    pub local_file: Option<StorageFileRef>,
    pub text: Option<String>,
}

/// Builds a `SharePayload` for a tab (`ShareManager_DataRequested`, L5400-L5408).
pub fn build_share_payload(tab: &BrowserTab) -> SharePayload {
    let title = if tab.title.trim().is_empty() {
        "Shared from Legacy Edge".to_string()
    } else {
        tab.title.clone()
    };
    let description = tab.address.clone();
    if let Some(ref file) = tab.local_file {
        SharePayload {
            title,
            description,
            web_link: None,
            local_file: Some(file.clone()),
            text: None,
        }
    } else if is_web_address(&tab.address) {
        SharePayload {
            title,
            description,
            web_link: Some(tab.address.clone()),
            local_file: None,
            text: None,
        }
    } else {
        SharePayload {
            title,
            description,
            web_link: None,
            local_file: None,
            text: Some(tab.address.clone()),
        }
    }
}

/// Action plan computed by `SavePage_Click` (L5410-L5439, L5468-L5488).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SavePagePlan {
    SavePdf {
        suggested_file_name: String,
    },
    CopyLocalFile {
        source: StorageFileRef,
        suggested_file_name: String,
        extension: String,
    },
    FetchAndSaveHtml {
        url: String,
        suggested_file_name: String,
    },
    Unavailable,
}

/// Determines how to save the current tab (`SavePage_Click`, L5410-L5439).
pub fn plan_save_page(tab: &BrowserTab) -> SavePagePlan {
    if tab.is_pdf_view {
        let name = if tab.title.trim().is_empty() {
            "document".to_string()
        } else {
            safe_file_name(Some(&tab.title))
        };
        return SavePagePlan::SavePdf {
            suggested_file_name: format!("{name}.pdf"),
        };
    }
    if let Some(ref file) = tab.local_file {
        let ext = file_extension(&file.name);
        let extension = if ext.trim().is_empty() {
            ".txt".to_string()
        } else {
            ext.to_string()
        };
        let stem = file_stem(&file.name);
        return SavePagePlan::CopyLocalFile {
            source: file.clone(),
            suggested_file_name: if stem.trim().is_empty() {
                "document".to_string()
            } else {
                stem.to_string()
            },
            extension,
        };
    }
    if is_web_address(&tab.address) {
        let base = if tab.title.trim().is_empty() {
            host_label(&tab.address)
        } else {
            tab.title.clone()
        };
        return SavePagePlan::FetchAndSaveHtml {
            url: tab.address.clone(),
            suggested_file_name: format!("{}.html", safe_file_name(Some(&base))),
        };
    }
    SavePagePlan::Unavailable
}

/// Rendered `view-source:` document (`OpenSourceDocument`, L5588-L5656).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceViewerDocument {
    pub source_address: String,
    pub title: String,
    pub source_kind: String,
    pub truncated: bool,
    pub html: String,
}

/// Builds a `view-source:` HTML document matching `BuildSourceViewerHtml` (L5645-L5656).
pub fn build_source_viewer_document(
    address: &str,
    display_name: Option<&str>,
    source: &str,
    source_kind: &str,
) -> SourceViewerDocument {
    let char_count = source.chars().count();
    let truncated = char_count > MAX_SOURCE_VIEW_CHARACTERS;
    let body_source: String = if truncated {
        source.chars().take(MAX_SOURCE_VIEW_CHARACTERS).collect()
    } else {
        source.to_string()
    };
    let name = match display_name {
        Some(n) if !n.trim().is_empty() => n.to_string(),
        _ => host_label(address),
    };
    let title = format!("Source: {name}");
    let html = build_source_viewer_html(&title, address, &body_source, source_kind, truncated);
    SourceViewerDocument {
        source_address: format!("view-source:{address}"),
        title,
        source_kind: source_kind.to_string(),
        truncated,
        html,
    }
}

/// Exact HTML generator from `MainPage.xaml.cs` L5645-L5656.
pub fn build_source_viewer_html(
    title: &str,
    address: &str,
    source: &str,
    source_kind: &str,
    truncated: bool,
) -> String {
    let notice = if truncated {
        " &middot; Source was truncated after 4 million characters"
    } else {
        ""
    };
    format!(
        "<!doctype html><html><head><meta charset='utf-8'><title>{}</title><style>html,body{{margin:0;min-height:100%;background:#fff;color:#202020}}body{{font-family:Consolas,'Courier New',monospace;font-size:13px}}header{{position:sticky;top:0;z-index:1;padding:10px 16px;background:#f3f3f3;border-bottom:1px solid #d2d2d2;font-family:'Segoe UI',sans-serif}}header strong{{display:block;font-size:14px;font-weight:600}}header span{{display:block;margin-top:2px;color:#555;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}pre{{box-sizing:border-box;margin:0;padding:16px;white-space:pre-wrap;word-wrap:break-word;tab-size:4;line-height:1.45}}</style></head><body><header><strong>{}</strong><span>{} &middot; {}{}</span></header><pre>{}</pre></body></html>",
        html_encode(title),
        html_encode(title),
        html_encode(address),
        html_encode(source_kind),
        notice,
        html_encode(source),
    )
}

// ============================================================================
// 3. Print & Print Preview (`MainPage.xaml.cs` L5658-L5937)
// ============================================================================

/// Page orientation for print preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PrintOrientation {
    #[default]
    Portrait,
    Landscape,
}

/// Scaling mode for print preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PrintScaleMode {
    #[default]
    ShrinkToFit,
    ActualSize,
    CustomPercent(u16),
}

/// Margin preset for print preview.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PrintMargins {
    #[default]
    Normal,
    Narrow,
    Wide,
    None,
    Custom {
        top: f64,
        right: f64,
        bottom: f64,
        left: f64,
    },
}

impl PrintMargins {
    /// Returns `(left, top, right, bottom)` margins in DIPs (96 DPI).
    pub fn insets(self) -> (f64, f64, f64, f64) {
        match self {
            PrintMargins::Normal => (48.0, 48.0, 48.0, 48.0),
            PrintMargins::Narrow => (24.0, 24.0, 24.0, 24.0),
            PrintMargins::Wide => (72.0, 72.0, 72.0, 72.0),
            PrintMargins::None => (0.0, 0.0, 0.0, 0.0),
            PrintMargins::Custom {
                top,
                right,
                bottom,
                left,
            } => (left.max(0.0), top.max(0.0), right.max(0.0), bottom.max(0.0)),
        }
    }
}

/// Page range selection for print jobs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PrintPageRange {
    #[default]
    All,
    CurrentPage,
    Custom(String),
}

/// Print settings configured in the Edge Print Preview dialog.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrintJobSettings {
    pub printer_name: String,
    pub copies: u16,
    pub orientation: PrintOrientation,
    pub scale: PrintScaleMode,
    pub margins: PrintMargins,
    pub headers_and_footers: bool,
    pub background_graphics: bool,
    pub page_range: PrintPageRange,
    pub page_width: f64,
    pub page_height: f64,
}

impl Default for PrintJobSettings {
    fn default() -> Self {
        Self {
            printer_name: "Microsoft Print to PDF".to_string(),
            copies: 1,
            orientation: PrintOrientation::Portrait,
            scale: PrintScaleMode::ShrinkToFit,
            margins: PrintMargins::Normal,
            headers_and_footers: true,
            background_graphics: false,
            page_range: PrintPageRange::All,
            page_width: 816.0,  // 8.5 in * 96 DPI
            page_height: 1056.0, // 11.0 in * 96 DPI
        }
    }
}

/// Computed print page layout (`BuildPrintPage`, L5748-L5816).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrintPageLayout {
    pub page_width: f64,
    pub page_height: f64,
    pub imageable_rect: Rect,
    pub header_title: String,
    pub footer_text: String,
    pub show_headers_and_footers: bool,
    pub preview_page_count: u32,
}

/// Dispatched print job summary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DispatchedPrintJob {
    pub job_id: u64,
    pub title: String,
    pub address: String,
    pub settings: PrintJobSettings,
    pub page_layout: PrintPageLayout,
}

/// Print controller (`MainPage.xaml.cs` L5658-L5937).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrintController {
    pub registered: bool,
    pub preparing: bool,
    pub preview_open: bool,
    pub operation_generation: i32,
    pub print_title: String,
    pub print_address: String,
    pub has_preview_bitmap: bool,
    pub settings: PrintJobSettings,
    pub current_layout: Option<PrintPageLayout>,
    pub last_dispatched_job: Option<DispatchedPrintJob>,
    pub next_job_id: u64,
}

impl Default for PrintController {
    fn default() -> Self {
        Self {
            registered: false,
            preparing: false,
            preview_open: false,
            operation_generation: 0,
            print_title: String::new(),
            print_address: String::new(),
            has_preview_bitmap: false,
            settings: PrintJobSettings::default(),
            current_layout: None,
            last_dispatched_job: None,
            next_job_id: 1,
        }
    }
}

impl PrintController {
    /// Registers the print manager (`RegisterForPrinting`, L5658-L5677).
    pub fn register(&mut self, supported: bool) -> bool {
        if self.registered {
            return true;
        }
        if !supported {
            return false;
        }
        self.registered = true;
        true
    }

    /// Unregisters printing and clears visuals (`UnregisterForPrinting`, L5679-L5699).
    pub fn unregister(&mut self) {
        self.operation_generation += 1;
        self.registered = false;
        self.preparing = false;
        self.preview_open = false;
        self.clear_print_visual();
    }

    /// Prepares print preview for `tab` (`PreparePrintPreviewAsync` + `Print_Click`, L5830-L5925).
    pub fn prepare_preview(
        &mut self,
        tab: &BrowserTab,
        capture_ok: bool,
    ) -> Result<PrintPageLayout, &'static str> {
        if self.preparing {
            return Err("Print preparation is already in progress.");
        }
        if !self.registered {
            self.register(true);
        }
        self.operation_generation += 1;
        self.preparing = true;

        if !capture_ok || tab.is_loading {
            self.preparing = false;
            return Err("A printable preview could not be captured for this page.");
        }

        let raw_title = if tab.title.trim().is_empty() {
            host_label(&tab.address)
        } else {
            tab.title.clone()
        };
        let title: String = if raw_title.chars().count() > 80 {
            raw_title.chars().take(80).collect()
        } else {
            raw_title
        };
        self.print_title = if title.trim().is_empty() {
            "Legacy Edge".to_string()
        } else {
            title
        };
        self.print_address = tab.address.clone();
        self.has_preview_bitmap = true;
        self.preview_open = true;
        let layout = self.build_print_page(None);
        self.preparing = false;
        Ok(layout)
    }

    /// Builds the print page layout (`BuildPrintPage`, L5748-L5816).
    pub fn build_print_page(&mut self, explicit_imageable: Option<Rect>) -> PrintPageLayout {
        let (raw_w, raw_h) = match self.settings.orientation {
            PrintOrientation::Portrait => (
                self.settings.page_width.min(self.settings.page_height),
                self.settings.page_width.max(self.settings.page_height),
            ),
            PrintOrientation::Landscape => (
                self.settings.page_width.max(self.settings.page_height),
                self.settings.page_width.min(self.settings.page_height),
            ),
        };
        let page_width = raw_w.max(1.0);
        let page_height = raw_h.max(1.0);
        let (left, top, right, bottom) = self.settings.margins.insets();
        let imageable = match explicit_imageable {
            Some(rect) if rect.width >= 1.0 && rect.height >= 1.0 => rect,
            _ => Rect::new(
                left,
                top,
                (page_width - left - right).max(1.0),
                (page_height - top - bottom).max(1.0),
            ),
        };

        let header_title = if self.print_title.trim().is_empty() {
            "Legacy Edge".to_string()
        } else {
            self.print_title.clone()
        };
        let footer_text = format!("Current view  \u{2022}  {}", self.print_address);
        let layout = PrintPageLayout {
            page_width,
            page_height,
            imageable_rect: imageable,
            header_title,
            footer_text,
            show_headers_and_footers: self.settings.headers_and_footers,
            preview_page_count: 1,
        };
        self.current_layout = Some(layout.clone());
        layout
    }

    /// Updates print settings and refreshes the preview page layout if open.
    pub fn update_settings(&mut self, settings: PrintJobSettings) -> Option<PrintPageLayout> {
        self.settings = settings;
        if self.preview_open {
            Some(self.build_print_page(None))
        } else {
            None
        }
    }

    /// Dispatches the print job (`PrintDocument_AddPages`, L5741-L5746) and closes preview.
    pub fn dispatch_job(&mut self) -> Result<DispatchedPrintJob, &'static str> {
        if !self.preview_open || !self.has_preview_bitmap {
            return Err("No printable preview is prepared.");
        }
        let layout = self
            .current_layout
            .clone()
            .unwrap_or_else(|| self.build_print_page(None));
        let job = DispatchedPrintJob {
            job_id: self.next_job_id,
            title: self.print_title.clone(),
            address: self.print_address.clone(),
            settings: self.settings.clone(),
            page_layout: layout,
        };
        self.next_job_id += 1;
        self.last_dispatched_job = Some(job.clone());
        self.preview_open = false;
        self.clear_print_visual();
        Ok(job)
    }

    /// Closes the print preview without printing.
    pub fn close_preview(&mut self) {
        self.preview_open = false;
        self.clear_print_visual();
    }

    /// Clears the print visual and bitmap (`ClearPrintVisual`, L5818-L5822).
    pub fn clear_print_visual(&mut self) {
        self.current_layout = None;
        self.has_preview_bitmap = false;
    }
}

// ============================================================================
// 4. Full Screen (`MainPage.xaml.cs` L5939-L5972)
// ============================================================================

/// Full-screen layout state (`EnterFullScreen` / `ExitFullScreen`, L5945-L5972).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FullScreenState {
    pub is_full_screen: bool,
    pub toolbar_row_height: f64,
    pub chrome_collapsed: bool,
}

impl Default for FullScreenState {
    fn default() -> Self {
        Self {
            is_full_screen: false,
            toolbar_row_height: 53.0,
            chrome_collapsed: false,
        }
    }
}

impl FullScreenState {
    pub fn enter(&mut self) {
        self.is_full_screen = true;
        self.toolbar_row_height = 0.0;
        self.chrome_collapsed = true;
    }

    pub fn exit(&mut self) {
        self.is_full_screen = false;
        self.toolbar_row_height = 53.0;
        self.chrome_collapsed = false;
    }

    pub fn toggle(&mut self) -> bool {
        if self.is_full_screen {
            self.exit();
        } else {
            self.enter();
        }
        self.is_full_screen
    }
}

// ============================================================================
// 5. Settings Pane & Adaptive Chrome (`MainPage.xaml.cs` L5974-L6323)
// ============================================================================

/// Settings pane sections (`ShowSettingsSection`, L6017-L6030).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SettingsSection {
    #[default]
    General,
    Privacy,
    Passwords,
    Advanced,
}

impl SettingsSection {
    pub fn as_str(self) -> &'static str {
        match self {
            SettingsSection::General => "general",
            SettingsSection::Privacy => "privacy",
            SettingsSection::Passwords => "passwords",
            SettingsSection::Advanced => "advanced",
        }
    }

    pub fn from_tag(tag: &str) -> Self {
        match tag.trim().to_ascii_lowercase().as_str() {
            "privacy" => SettingsSection::Privacy,
            "passwords" => SettingsSection::Passwords,
            "advanced" => SettingsSection::Advanced,
            _ => SettingsSection::General,
        }
    }
}

/// Cookies policy in Advanced Settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CookiesPolicy {
    #[default]
    DontBlock,
    BlockOnlyThirdParty,
    BlockAll,
}

/// Checkboxes in the "Clear browsing data" flyout/section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClearBrowsingDataSelection {
    pub browsing_history: bool,
    pub cookies_and_saved_website_data: bool,
    pub cached_data_and_files: bool,
    pub download_history: bool,
    pub form_data: bool,
    pub passwords: bool,
    pub media_licenses: bool,
}

impl Default for ClearBrowsingDataSelection {
    fn default() -> Self {
        Self {
            browsing_history: true,
            cookies_and_saved_website_data: true,
            cached_data_and_files: true,
            download_history: false,
            form_data: false,
            passwords: false,
            media_licenses: false,
        }
    }
}

/// Advanced Settings fields matching Windows 10 Legacy Edge (`settings-dark.png` / `settings-light.png`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdvancedSettingsState {
    pub search_provider: String,
    pub search_template: String,
    pub block_popups: bool,
    pub send_do_not_track: bool,
    pub cookies_policy: CookiesPolicy,
    pub downloads_location: String,
    pub use_adobe_flash: bool,
    pub open_pdfs_in_edge: bool,
    pub save_form_entries: bool,
    pub offer_to_save_passwords: bool,
    pub smartscreen_filter: bool,
}

impl Default for AdvancedSettingsState {
    fn default() -> Self {
        Self {
            search_provider: "Bing".to_string(),
            search_template: SEARCH_TEMPLATE_BING.to_string(),
            block_popups: true,
            send_do_not_track: false,
            cookies_policy: CookiesPolicy::DontBlock,
            downloads_location: "C:\\Users\\User\\Downloads".to_string(),
            use_adobe_flash: false,
            open_pdfs_in_edge: true,
            save_form_entries: true,
            offer_to_save_passwords: true,
            smartscreen_filter: true,
        }
    }
}

/// About Legacy Edge version and build metadata (`About_Click`, L6258-L6267).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AboutEdgeInfo {
    pub product_name: String,
    pub version: String,
    pub edge_version: String,
    pub edge_html_version: String,
    pub description: String,
}

impl Default for AboutEdgeInfo {
    fn default() -> Self {
        Self {
            product_name: "Microsoft Edge".to_string(),
            version: "1.0".to_string(),
            edge_version: "44.19041.1266.0".to_string(),
            edge_html_version: "18.19041".to_string(),
            description: "Version 1.0\n\nThis is an independent recreation of the Windows 10 Microsoft Edge experience using the classic system EdgeHTML WebView. It is not affiliated with Microsoft.".to_string(),
        }
    }
}

/// Patch payload for updating settings from UI or JSON commands.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettingsPatch {
    pub startup_mode: Option<String>,
    pub startup_page: Option<String>,
    pub new_tab_mode: Option<String>,
    pub app_theme: Option<String>,
    pub home_page: Option<String>,
    pub search_provider: Option<String>,
    pub search_template: Option<String>,
    pub show_favorites_bar: Option<bool>,
    pub show_home_button: Option<bool>,
    pub show_search_suggestions: Option<bool>,
    pub ask_what_to_do_with_each_download: Option<bool>,
    pub show_legacy_support_notice: Option<bool>,
    pub block_popups: Option<bool>,
    pub send_do_not_track: Option<bool>,
    pub cookies_policy: Option<CookiesPolicy>,
    pub downloads_location: Option<String>,
    pub use_adobe_flash: Option<bool>,
    pub open_pdfs_in_edge: Option<bool>,
    pub save_form_entries: Option<bool>,
    pub offer_to_save_passwords: Option<bool>,
    pub smartscreen_filter: Option<bool>,
}

/// Side-effect flags returned by `SettingsPaneState::save_to_store`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettingsSaveOutcome {
    pub theme_changed: bool,
    pub new_tab_mode_changed: bool,
    pub favorites_bar_visibility: Visibility,
    pub show_home_button: bool,
    pub status_message: Option<String>,
}

impl Default for SettingsSaveOutcome {
    fn default() -> Self {
        Self {
            theme_changed: false,
            new_tab_mode_changed: false,
            favorites_bar_visibility: Visibility::Collapsed,
            show_home_button: true,
            status_message: None,
        }
    }
}

/// Complete Settings Pane state (`MainPage.xaml.cs` L5974-L6267).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettingsPaneState {
    pub open: bool,
    pub active_section: SettingsSection,
    pub loading_settings: bool,
    pub startup_mode: String,
    pub startup_page: String,
    pub startup_specific_page_visible: bool,
    pub new_tab_mode: String,
    pub app_theme: String,
    pub home_page: String,
    pub show_favorites_bar: bool,
    pub show_home_button: bool,
    pub show_search_suggestions: bool,
    pub ask_what_to_do_with_each_download: bool,
    pub show_legacy_support_notice: bool,
    pub custom_search_panel_visible: bool,
    pub clear_data_selection: ClearBrowsingDataSelection,
    pub advanced: AdvancedSettingsState,
    pub about: AboutEdgeInfo,
}

impl Default for SettingsPaneState {
    fn default() -> Self {
        Self {
            open: false,
            active_section: SettingsSection::General,
            loading_settings: false,
            startup_mode: "PreviousPages".to_string(),
            startup_page: "https://www.bing.com/".to_string(),
            startup_specific_page_visible: false,
            new_tab_mode: "TopSitesAndSuggestedContent".to_string(),
            app_theme: "Light".to_string(),
            home_page: "https://www.bing.com/".to_string(),
            show_favorites_bar: false,
            show_home_button: true,
            show_search_suggestions: true,
            ask_what_to_do_with_each_download: true,
            show_legacy_support_notice: true,
            custom_search_panel_visible: false,
            clear_data_selection: ClearBrowsingDataSelection::default(),
            advanced: AdvancedSettingsState::default(),
            about: AboutEdgeInfo::default(),
        }
    }
}

impl SettingsPaneState {
    /// Loads all controls from `BrowserDataStore` and opens the pane (`Settings_Click`, L5974-L6004).
    pub fn open_from_store(&mut self, store: &BrowserDataStore) {
        self.loading_settings = true;
        let startup = store.startup_mode();
        self.startup_mode = match startup.as_str() {
            "StartPage" | "NewTabPage" | "PreviousPages" | "SpecificPage" => startup,
            _ => "PreviousPages".to_string(),
        };
        self.startup_page = store.startup_page();
        let new_tab = store.new_tab_mode();
        self.new_tab_mode = match new_tab.as_str() {
            "TopSitesAndSuggestedContent" | "TopSites" | "Blank" => new_tab,
            _ => "TopSitesAndSuggestedContent".to_string(),
        };
        let theme = store.app_theme();
        self.app_theme = if theme == "Dark" {
            "Dark".to_string()
        } else {
            "Light".to_string()
        };
        self.home_page = store.home_page();
        let template = store.search_template();
        self.advanced.search_provider = search_provider_from_template(&template).to_string();
        self.advanced.search_template = template;
        self.show_favorites_bar = store.show_favorites_bar();
        self.show_home_button = store.show_home_button();
        self.show_search_suggestions = store.show_search_suggestions();
        self.ask_what_to_do_with_each_download = store.ask_what_to_do_with_each_download();
        self.show_legacy_support_notice = store.show_legacy_support_notice();
        self.update_dependent_controls();
        self.loading_settings = false;
        self.open = true;
    }

    /// Switches the active settings section (`ShowSettingsSection`, L6017-L6030).
    pub fn select_section(&mut self, section: SettingsSection) {
        self.active_section = section;
    }

    /// Updates dependent panel visibilities (`UpdateSettingsDependentControls`, L6074-L6078).
    pub fn update_dependent_controls(&mut self) {
        self.startup_specific_page_visible = self.startup_mode == "SpecificPage";
        self.custom_search_panel_visible = self.advanced.search_provider == "Custom";
    }

    /// Applies a patch and persists to `BrowserDataStore` (`SaveSettingsFromControls`, L6080-L6120).
    pub fn apply_patch_and_save(
        &mut self,
        patch: SettingsPatch,
        store: &BrowserDataStore,
    ) -> Result<SettingsSaveOutcome, &'static str> {
        if let Some(mode) = patch.startup_mode {
            self.startup_mode = mode;
        }
        if let Some(page) = patch.startup_page {
            self.startup_page = page;
        }
        if let Some(mode) = patch.new_tab_mode {
            self.new_tab_mode = mode;
        }
        if let Some(theme) = patch.app_theme {
            self.app_theme = if theme.eq_ignore_ascii_case("dark") {
                "Dark".to_string()
            } else {
                "Light".to_string()
            };
        }
        if let Some(home) = patch.home_page {
            self.home_page = home;
        }
        if let Some(provider) = patch.search_provider {
            if provider != "Custom" {
                self.advanced.search_template = search_template_for_provider(&provider).to_string();
            }
            self.advanced.search_provider = provider;
        }
        if let Some(template) = patch.search_template {
            self.advanced.search_template = template;
        }
        if let Some(v) = patch.show_favorites_bar {
            self.show_favorites_bar = v;
        }
        if let Some(v) = patch.show_home_button {
            self.show_home_button = v;
        }
        if let Some(v) = patch.show_search_suggestions {
            self.show_search_suggestions = v;
        }
        if let Some(v) = patch.ask_what_to_do_with_each_download {
            self.ask_what_to_do_with_each_download = v;
        }
        if let Some(v) = patch.show_legacy_support_notice {
            self.show_legacy_support_notice = v;
        }
        if let Some(v) = patch.block_popups {
            self.advanced.block_popups = v;
        }
        if let Some(v) = patch.send_do_not_track {
            self.advanced.send_do_not_track = v;
        }
        if let Some(v) = patch.cookies_policy {
            self.advanced.cookies_policy = v;
        }
        if let Some(v) = patch.downloads_location {
            self.advanced.downloads_location = v;
        }
        if let Some(v) = patch.use_adobe_flash {
            self.advanced.use_adobe_flash = v;
        }
        if let Some(v) = patch.open_pdfs_in_edge {
            self.advanced.open_pdfs_in_edge = v;
        }
        if let Some(v) = patch.save_form_entries {
            self.advanced.save_form_entries = v;
        }
        if let Some(v) = patch.offer_to_save_passwords {
            self.advanced.offer_to_save_passwords = v;
        }
        if let Some(v) = patch.smartscreen_filter {
            self.advanced.smartscreen_filter = v;
        }
        self.update_dependent_controls();
        self.save_to_store(store)
    }

    /// Validates and persists controls to `BrowserDataStore` (`SaveSettingsFromControls`, L6080-L6120).
    pub fn save_to_store(
        &mut self,
        store: &BrowserDataStore,
    ) -> Result<SettingsSaveOutcome, &'static str> {
        if self.loading_settings {
            return Ok(SettingsSaveOutcome::default());
        }
        let search = if self.advanced.search_provider == "Custom" {
            self.advanced.search_template.trim().to_string()
        } else {
            search_template_for_provider(&self.advanced.search_provider).to_string()
        };
        let test_url = search.replace("{0}", "test");
        if !search.contains("{0}") || !is_web_address(&test_url) {
            self.loading_settings = true;
            let saved = store.search_template();
            self.advanced.search_template = saved.clone();
            self.advanced.search_provider = search_provider_from_template(&saved).to_string();
            self.update_dependent_controls();
            self.loading_settings = false;
            return Err("The custom search URL must be an absolute address containing {0}.");
        }

        let previous_new_tab_mode = store.new_tab_mode();
        let previous_theme = store.app_theme();

        store.set_startup_mode(self.startup_mode.clone());
        store.set_restore_previous_session(self.startup_mode == "PreviousPages");
        store.set_startup_page(normalize_settings_url(&self.startup_page));
        store.set_new_tab_mode(self.new_tab_mode.clone());
        store.set_app_theme(&self.app_theme);
        store.set_home_page(normalize_settings_url(&self.home_page));
        store.set_search_template(search);
        store.set_show_favorites_bar(self.show_favorites_bar);
        store.set_show_home_button(self.show_home_button);
        store.set_show_search_suggestions(self.show_search_suggestions);
        store.set_ask_what_to_do_with_each_download(self.ask_what_to_do_with_each_download);
        store.set_show_legacy_support_notice(self.show_legacy_support_notice);

        Ok(SettingsSaveOutcome {
            theme_changed: previous_theme != self.app_theme,
            new_tab_mode_changed: previous_new_tab_mode != self.new_tab_mode,
            favorites_bar_visibility: if self.show_favorites_bar {
                Visibility::Visible
            } else {
                Visibility::Collapsed
            },
            show_home_button: self.show_home_button,
            status_message: None,
        })
    }

    /// Returns the active `ThemeMode`.
    pub fn theme_mode(&self) -> ThemeMode {
        if self.app_theme.eq_ignore_ascii_case("dark") {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        }
    }
}

fn normalize_settings_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "https://www.bing.com/".to_string();
    }
    if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

/// Adaptive chrome breakpoints matching `UpdateAdaptiveChrome` (`MainPage.xaml.cs` L6146-L6197).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AdaptiveChromeState {
    pub effective_width: f64,
    pub show_home_button: bool,
    pub home_button_column_width: f64,
    pub show_hub_button: bool,
    pub hub_button_column_width: f64,
    pub show_direct_actions: bool,
    pub web_note_column_width: f64,
    pub share_column_width: f64,
    pub compact_pdf_controls: bool,
    pub show_pdf_title_panel: bool,
    pub compact_read_aloud: bool,
    pub very_narrow_read_aloud: bool,
    pub read_aloud_label_width: f64,
    pub show_read_aloud_position: bool,
    pub read_aloud_voice_width: f64,
    pub find_bar_width: f64,
}

impl Default for AdaptiveChromeState {
    fn default() -> Self {
        Self::compute(1280.0, 0.0, true)
    }
}

impl AdaptiveChromeState {
    /// Computes adaptive chrome visibility and widths (`UpdateAdaptiveChrome`, L6146-L6197).
    pub fn compute(window_width: f64, docked_pane_width: f64, show_home: bool) -> Self {
        let width = (window_width - docked_pane_width).max(320.0);
        let show_hub = width >= 640.0;
        let show_direct_actions = width >= 860.0;
        let compact_pdf = width < 900.0;
        let show_pdf_title = width >= 560.0;
        let compact_read_aloud = width < 720.0;
        let very_narrow_read_aloud = width < 520.0;
        let read_aloud_label_width = if very_narrow_read_aloud {
            0.0
        } else if compact_read_aloud {
            52.0
        } else {
            170.0
        };
        let show_read_aloud_position = width >= 620.0;
        let read_aloud_voice_width = if compact_read_aloud { 52.0 } else { 132.0 };
        let find_bar_width = (width - 20.0).clamp(320.0, 500.0);

        Self {
            effective_width: width,
            show_home_button: show_home,
            home_button_column_width: if show_home { 48.0 } else { 0.0 },
            show_hub_button: show_hub,
            hub_button_column_width: if show_hub { 48.0 } else { 0.0 },
            show_direct_actions,
            web_note_column_width: if show_direct_actions { 48.0 } else { 0.0 },
            share_column_width: if show_direct_actions { 48.0 } else { 0.0 },
            compact_pdf_controls: compact_pdf,
            show_pdf_title_panel: show_pdf_title,
            compact_read_aloud,
            very_narrow_read_aloud,
            read_aloud_label_width,
            show_read_aloud_position,
            read_aloud_voice_width,
            find_bar_width,
        }
    }
}

// ============================================================================
// 6. Download Prompt & Shelf Actions (`MainPage.xaml.cs` L6325-L6730)
// ============================================================================

/// Download confirmation prompt displayed in the bottom download shelf (`ShowDownloadPrompt`, L6357-L6414).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadPromptState {
    pub pending_uri: Option<String>,
    pub file_name: String,
    pub content_length: Option<u64>,
    pub action_busy: bool,
    pub shelf_visible: bool,
    pub shelf_hidden: bool,
    pub title_text: String,
    pub detail_text: String,
    pub primary_run_or_open_label: String,
    pub open_after_download_id: Option<String>,
}

impl Default for DownloadPromptState {
    fn default() -> Self {
        Self {
            pending_uri: None,
            file_name: String::new(),
            content_length: None,
            action_busy: false,
            shelf_visible: false,
            shelf_hidden: false,
            title_text: String::new(),
            detail_text: String::new(),
            primary_run_or_open_label: "Open".to_string(),
            open_after_download_id: None,
        }
    }
}

impl DownloadPromptState {
    /// Shows the "What do you want to do with X?" prompt (`ShowDownloadPrompt`, L6357-L6389).
    pub fn show_prompt(&mut self, uri: &str) -> Result<(), &'static str> {
        let lower = uri.trim().to_ascii_lowercase();
        if !lower.starts_with("http://")
            && !lower.starts_with("https://")
            && !lower.starts_with("ftp://")
        {
            return Err("Only HTTP, HTTPS, and FTP downloads are supported.");
        }
        if self.action_busy
            || self
                .pending_uri
                .as_deref()
                .is_some_and(|existing| !existing.eq_ignore_ascii_case(uri))
        {
            return Err("Finish the current download choice before starting another download.");
        }

        let file_name = suggested_download_file_name(uri);
        let run = is_executable_download_extension(&file_name);
        let host = host_label(uri);
        let from = if host == "New tab" {
            uri.to_string()
        } else {
            host
        };

        self.pending_uri = Some(uri.to_string());
        self.file_name = file_name.clone();
        self.content_length = None;
        self.shelf_hidden = false;
        self.shelf_visible = true;
        self.title_text = format!("What do you want to do with {file_name}?");
        self.detail_text = format!("From: {from}");
        self.primary_run_or_open_label = if run {
            "Run".to_string()
        } else {
            "Open".to_string()
        };
        Ok(())
    }

    /// Populates the download size once response headers arrive (`PopulateDownloadPromptSizeAsync`, L6391-L6414).
    pub fn populate_size(&mut self, uri: &str, content_length: u64) {
        if content_length == 0 {
            return;
        }
        if self
            .pending_uri
            .as_deref()
            .is_some_and(|existing| existing.eq_ignore_ascii_case(uri))
        {
            self.content_length = Some(content_length);
            self.title_text = format!(
                "What do you want to do with {} ({})?",
                self.file_name,
                format_download_size(content_length)
            );
        }
    }

    /// Dismisses the pending download prompt (`DownloadShelfCancel_Click` / `DownloadShelfClose_Click`).
    pub fn dismiss(&mut self) {
        self.pending_uri = None;
        self.content_length = None;
        self.action_busy = false;
        self.shelf_hidden = true;
        self.shelf_visible = false;
    }

    /// Returns the URL to copy for SmartScreen reporting (`DownloadReportUnsafe_Click`, L6633-L6645).
    pub fn smartscreen_report_action(item: &DownloadItem) -> (Option<String>, &'static str, &'static str) {
        let copied = if item.source_url.trim().is_empty() {
            None
        } else {
            Some(item.source_url.clone())
        };
        (
            copied,
            SMARTSCREEN_REPORT_URI,
            "The download address was copied for the Microsoft SmartScreen report.",
        )
    }
}

// ============================================================================
// 7. Debug Activation Parser (`MainPage.xaml.cs` L6735-L6847)
// ============================================================================

/// Protocol-driven debug test hooks (`TryHandleDebugDownloadActivation`, L6735-L6847).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DebugActivationCommand {
    DownloadPrompt { url: String },
    DownloadDirect { url: String },
    Subcommand { command: String },
}

/// Parses `debug-download/`, `debug-download-prompt/`, and `debug-download-command/` URIs.
pub fn parse_debug_download_activation(address: &str) -> Option<DebugActivationCommand> {
    let value = address.trim_start_matches('/');
    let lower = value.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("debug-download-prompt/") {
        let raw = &value[value.len() - rest.len()..];
        let decoded = percent_decode(raw);
        return Some(DebugActivationCommand::DownloadPrompt { url: decoded });
    }
    if let Some(rest) = lower.strip_prefix("debug-download/") {
        let raw = &value[value.len() - rest.len()..];
        let decoded = percent_decode(raw);
        return Some(DebugActivationCommand::DownloadDirect { url: decoded });
    }
    if let Some(rest) = lower.strip_prefix("debug-download-command/") {
        let command = rest.trim_matches('/').to_string();
        return Some(DebugActivationCommand::Subcommand { command });
    }
    None
}

// ============================================================================
// 8. Dialogs, Transient Status & Keyboard Shortcuts (`MainPage.xaml.cs` L7343-L7460)
// ============================================================================

/// Dialog purpose so the app can route primary button confirmation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DialogKind {
    ClearBrowsingData,
    AboutEdge,
    InPrivateNotice,
    Custom,
}

/// Result of a modal `ContentDialog` (`ShowDialogAsync`, L7443-L7450).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DialogResult {
    None,
    Primary,
    Secondary,
    Close,
}

/// Modal dialog descriptor matching WinRT `ContentDialog`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DialogSpec {
    pub kind: DialogKind,
    pub title: String,
    pub content: String,
    pub primary_button_text: Option<String>,
    pub close_button_text: String,
}

/// Single-dialog modal guard (`ShowDialogAsync`, L7443-L7450).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DialogController {
    pub active_dialog: Option<DialogSpec>,
}

impl DialogController {
    /// Opens a dialog if none is currently open (`if (_dialogOpen) return ContentDialogResult.None`).
    pub fn show(&mut self, dialog: DialogSpec) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        self.active_dialog = Some(dialog);
        true
    }

    /// Resolves and closes the active dialog.
    pub fn resolve(&mut self, result: DialogResult) -> Option<(DialogKind, DialogResult)> {
        self.active_dialog.take().map(|d| (d.kind, result))
    }

    /// Exact "Clear browsing data?" dialog (`ClearData_Click`, L6207-L6214).
    pub fn clear_browsing_data_spec() -> DialogSpec {
        DialogSpec {
            kind: DialogKind::ClearBrowsingData,
            title: "Clear browsing data?".to_string(),
            content: "This removes local history, the previous session, EdgeHTML cache, cookies, IndexedDB data, and temporary files. Favorites and reading list items are kept.".to_string(),
            primary_button_text: Some("Clear".to_string()),
            close_button_text: "Cancel".to_string(),
        }
    }

    /// Exact "Microsoft Edge" About dialog (`About_Click`, L6261-L6266).
    pub fn about_edge_spec() -> DialogSpec {
        let about = AboutEdgeInfo::default();
        DialogSpec {
            kind: DialogKind::AboutEdge,
            title: about.product_name,
            content: about.description,
            primary_button_text: None,
            close_button_text: "Close".to_string(),
        }
    }

    /// Exact "InPrivate browsing" confirmation dialog (`NewPrivateWindow_Click`, L6314-L6320).
    pub fn inprivate_notice_spec() -> DialogSpec {
        DialogSpec {
            kind: DialogKind::InPrivateNotice,
            title: "InPrivate browsing".to_string(),
            content: "This window will not be added to history or session restore. The embedded EdgeHTML engine shares its cookie store across app windows, so this recreation cannot provide the full profile isolation of Microsoft Edge.".to_string(),
            primary_button_text: Some("Open InPrivate window".to_string()),
            close_button_text: "Cancel".to_string(),
        }
    }
}

/// Bottom-left transient status bubble (`ShowTransientStatus`, L7452-L7460).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransientStatusState {
    pub visible: bool,
    pub text: String,
    pub remaining_ms: u64,
}

impl TransientStatusState {
    pub fn show(&mut self, message: impl Into<String>) {
        self.text = message.into();
        self.visible = true;
        self.remaining_ms = TRANSIENT_STATUS_DURATION_MS;
    }

    pub fn tick(&mut self, elapsed_ms: u64) {
        if !self.visible {
            return;
        }
        if elapsed_ms >= self.remaining_ms {
            self.visible = false;
            self.remaining_ms = 0;
        } else {
            self.remaining_ms -= elapsed_ms;
        }
    }

    pub fn dismiss(&mut self) {
        self.visible = false;
        self.remaining_ms = 0;
    }
}

/// Modifier state for keyboard shortcuts (`Dispatcher_AcceleratorKeyActivated`, L7343-L7403).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcceleratorModifiers {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

/// Action resolved by the keyboard shortcut dispatcher (`MainPage.xaml.cs` L7353-L7400).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum AcceleratorAction {
    ReopenClosedTab,
    ReadAloud,
    ReadingView,
    NewPrivateWindow,
    ClearBrowsingData,
    NewTab,
    NewWindow,
    OpenFile,
    CloseTab,
    FocusAddressBar,
    Refresh,
    OpenFind,
    FindNext,
    FindPrevious,
    Favorite,
    OpenHistoryHub,
    OpenDownloadsHub,
    Print,
    SavePage,
    PdfFit,
    PdfRotateCounterClockwise,
    PdfRotateClockwise,
    PdfPreviousPage,
    PdfNextPage,
    ZoomIn,
    ZoomOut,
    ZoomReset,
    ActivateNumberedTab { index: usize },
    CycleTab { direction: i32 },
    OpenKeyboardPageContextMenu,
    Back,
    Forward,
    Home,
    OpenMoreMenu,
    ToggleFullScreen,
    Escape,
    ToggleDevTools,
}

/// Context needed to disambiguate PDF and Find shortcuts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AcceleratorContext {
    pub is_pdf_view: bool,
    pub find_bar_visible: bool,
    pub find_query_non_empty: bool,
}

/// Exact port of `Dispatcher_AcceleratorKeyActivated` (`MainPage.xaml.cs` L7343-L7403)
/// plus F12 for DevTools.
pub fn dispatch_accelerator_key(
    key: &str,
    mods: AcceleratorModifiers,
    ctx: AcceleratorContext,
) -> Option<AcceleratorAction> {
    let k = key.trim();
    let lower = k.to_ascii_lowercase();

    if mods.ctrl && mods.shift {
        return match lower.as_str() {
            "t" => Some(AcceleratorAction::ReopenClosedTab),
            "g" => Some(AcceleratorAction::ReadAloud),
            "r" => Some(AcceleratorAction::ReadingView),
            "p" => Some(AcceleratorAction::NewPrivateWindow),
            "delete" => Some(AcceleratorAction::ClearBrowsingData),
            "tab" => Some(AcceleratorAction::CycleTab { direction: -1 }),
            "i" => Some(AcceleratorAction::ToggleDevTools),
            _ => None,
        };
    }

    if mods.ctrl && !mods.alt {
        return match lower.as_str() {
            "t" => Some(AcceleratorAction::NewTab),
            "n" => Some(AcceleratorAction::NewWindow),
            "o" => Some(AcceleratorAction::OpenFile),
            "w" | "f4" => Some(AcceleratorAction::CloseTab),
            "l" | "k" | "e" => Some(AcceleratorAction::FocusAddressBar),
            "r" => Some(AcceleratorAction::Refresh),
            "f" => Some(AcceleratorAction::OpenFind),
            "d" => Some(AcceleratorAction::Favorite),
            "h" => Some(AcceleratorAction::OpenHistoryHub),
            "j" => Some(AcceleratorAction::OpenDownloadsHub),
            "p" => Some(AcceleratorAction::Print),
            "s" => Some(AcceleratorAction::SavePage),
            "\\" if ctx.is_pdf_view => Some(AcceleratorAction::PdfFit),
            "[" if ctx.is_pdf_view => Some(AcceleratorAction::PdfRotateCounterClockwise),
            "]" if ctx.is_pdf_view => Some(AcceleratorAction::PdfRotateClockwise),
            "+" | "=" | "add" => Some(AcceleratorAction::ZoomIn),
            "-" | "subtract" => Some(AcceleratorAction::ZoomOut),
            "0" => Some(AcceleratorAction::ZoomReset),
            "1" => Some(AcceleratorAction::ActivateNumberedTab { index: 0 }),
            "2" => Some(AcceleratorAction::ActivateNumberedTab { index: 1 }),
            "3" => Some(AcceleratorAction::ActivateNumberedTab { index: 2 }),
            "4" => Some(AcceleratorAction::ActivateNumberedTab { index: 3 }),
            "5" => Some(AcceleratorAction::ActivateNumberedTab { index: 4 }),
            "6" => Some(AcceleratorAction::ActivateNumberedTab { index: 5 }),
            "7" => Some(AcceleratorAction::ActivateNumberedTab { index: 6 }),
            "8" => Some(AcceleratorAction::ActivateNumberedTab { index: 7 }),
            "9" => Some(AcceleratorAction::ActivateNumberedTab { index: 8 }),
            "tab" => Some(AcceleratorAction::CycleTab { direction: 1 }),
            _ => None,
        };
    }

    if ctx.is_pdf_view && !mods.ctrl && !mods.alt {
        if lower == "pageup" {
            return Some(AcceleratorAction::PdfPreviousPage);
        }
        if lower == "pagedown" {
            return Some(AcceleratorAction::PdfNextPage);
        }
    }

    if (mods.shift && lower == "f10") || lower == "contextmenu" || lower == "application" {
        return Some(AcceleratorAction::OpenKeyboardPageContextMenu);
    }

    if mods.alt && !mods.ctrl {
        return match lower.as_str() {
            "d" => Some(AcceleratorAction::FocusAddressBar),
            "arrowleft" | "left" => Some(AcceleratorAction::Back),
            "arrowright" | "right" => Some(AcceleratorAction::Forward),
            "home" => Some(AcceleratorAction::Home),
            "x" => Some(AcceleratorAction::OpenMoreMenu),
            _ => None,
        };
    }

    match lower.as_str() {
        "f5" => Some(AcceleratorAction::Refresh),
        "f4" if !mods.alt => Some(AcceleratorAction::FocusAddressBar),
        "f3" => {
            if ctx.find_bar_visible && ctx.find_query_non_empty {
                if mods.shift {
                    Some(AcceleratorAction::FindPrevious)
                } else {
                    Some(AcceleratorAction::FindNext)
                }
            } else {
                Some(AcceleratorAction::OpenFind)
            }
        }
        "f11" => Some(AcceleratorAction::ToggleFullScreen),
        "f12" => Some(AcceleratorAction::ToggleDevTools),
        "escape" | "esc" => Some(AcceleratorAction::Escape),
        _ => None,
    }
}

/// Computes the next tab index for `CycleTab` (`MainPage.xaml.cs` L7405-L7410).
pub fn compute_cycle_tab_index(current_index: usize, tab_count: usize, direction: i32) -> Option<usize> {
    if tab_count < 2 {
        return None;
    }
    let count = tab_count as isize;
    let next = (current_index as isize + direction as isize).rem_euclid(count);
    Some(next as usize)
}

/// Resolves Ctrl+1..9 tab index (`ActivateNumberedTab`, L7412-L7417: index 8 maps to last tab).
pub fn resolve_numbered_tab_index(index: usize, tab_count: usize) -> Option<usize> {
    if tab_count == 0 {
        return None;
    }
    let target = if index == 8 { tab_count - 1 } else { index };
    if target < tab_count {
        Some(target)
    } else {
        None
    }
}

/// Priority chain for `HandleEscape` (`MainPage.xaml.cs` L7419-L7441).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EscapeAction {
    CancelTabDrag,
    DismissOmniboxPreview,
    CloseOmniboxAndFocusContent,
    StopReadAloud,
    ExitWebNote,
    CloseFindBar,
    CloseSidePane,
    HideTabPreviews,
    ExitFullScreen,
    StopLoading,
    None,
}

/// Flags representing active overlays for `resolve_escape_action`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct EscapeContext {
    pub tab_drag_active: bool,
    pub omnibox_popup_open: bool,
    pub omnibox_editing: bool,
    pub read_aloud_visible: bool,
    pub web_note_active: bool,
    pub find_bar_visible: bool,
    pub side_pane_open: bool,
    pub tab_previews_visible: bool,
    pub is_full_screen: bool,
    pub current_tab_loading: bool,
}

/// Resolves the exact Escape priority chain (`HandleEscape`, L7419-L7441).
pub fn resolve_escape_action(ctx: EscapeContext) -> EscapeAction {
    if ctx.tab_drag_active {
        EscapeAction::CancelTabDrag
    } else if ctx.omnibox_popup_open {
        EscapeAction::DismissOmniboxPreview
    } else if ctx.omnibox_editing {
        EscapeAction::CloseOmniboxAndFocusContent
    } else if ctx.read_aloud_visible {
        EscapeAction::StopReadAloud
    } else if ctx.web_note_active {
        EscapeAction::ExitWebNote
    } else if ctx.find_bar_visible {
        EscapeAction::CloseFindBar
    } else if ctx.side_pane_open {
        EscapeAction::CloseSidePane
    } else if ctx.tab_previews_visible {
        EscapeAction::HideTabPreviews
    } else if ctx.is_full_screen {
        EscapeAction::ExitFullScreen
    } else if ctx.current_tab_loading {
        EscapeAction::StopLoading
    } else {
        EscapeAction::None
    }
}

// ============================================================================
// 9. Reading View Extraction & Upstream HTML (`MainPage.xaml.cs` L7478-L7582)
// ============================================================================

/// Parses the JSON emitted by `EXTRACT_READING_CONTENT_SCRIPT` (`ExtractReadingContentAsync`, L7486-L7508).
pub fn parse_reading_content_json(raw_json: &str, fallback_title: &str) -> Option<ReadingContent> {
    let parsed: serde_json::Value = serde_json::from_str(raw_json).ok()?;
    let obj = parsed.as_object()?;
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_title)
        .to_string();
    let byline = obj
        .get("byline")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut blocks = Vec::new();
    if let Some(arr) = obj.get("blocks").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(item_obj) = item.as_object() else {
                continue;
            };
            blocks.push(ReadingBlock {
                kind: item_obj
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("p")
                    .to_string(),
                text: item_obj
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                url: item_obj
                    .get("url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                alt: item_obj
                    .get("alt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                speech_index: item_obj
                    .get("index")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(-1) as i32,
            });
        }
    }
    if blocks.iter().any(|b| !b.text.trim().is_empty()) {
        Some(ReadingContent {
            title,
            byline,
            blocks,
        })
    } else {
        None
    }
}

/// Fallback plain-text paragraph splitter (`ExtractReadingContentAsync`, L7514-L7525).
pub fn reading_content_from_plain_text(text: &str, document_title: &str) -> Option<ReadingContent> {
    if text.trim().is_empty() {
        return None;
    }
    let normalized_breaks = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks = Vec::new();
    let mut speech_index = 0i32;
    for paragraph in normalized_breaks.split("\n\n").take(300) {
        let normalized = normalize_reading_text(paragraph);
        if normalized.is_empty() {
            continue;
        }
        blocks.push(ReadingBlock {
            kind: "p".to_string(),
            text: normalized,
            url: String::new(),
            alt: String::new(),
            speech_index,
        });
        speech_index += 1;
    }
    if blocks.is_empty() {
        None
    } else {
        Some(ReadingContent {
            title: document_title.to_string(),
            byline: String::new(),
            blocks,
        })
    }
}

/// Exact upstream Reading View HTML generator (`BuildReadingViewHtml`, L7535-L7582).
pub fn build_reading_view_html_upstream(content: &ReadingContent) -> String {
    let title = if content.title.trim().is_empty() {
        "Reading view"
    } else {
        content.title.as_str()
    };
    let norm_title = normalize_reading_text(title);
    let title_block_idx = content.blocks.iter().position(|block| {
        block.kind.eq_ignore_ascii_case("h1")
            && normalize_reading_text(&block.text).eq_ignore_ascii_case(&norm_title)
    });
    let title_attr = match title_block_idx {
        Some(idx) => format!(
            " data-legacy-edge-speech-index='{}'",
            content.blocks[idx].speech_index
        ),
        None => String::new(),
    };

    let mut html = String::with_capacity(2048);
    html.push_str("<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>");
    html.push_str(&html_encode(title));
    html.push_str("</title><style>*{box-sizing:border-box}body{margin:0;background:#f7f4ec;color:#282722;font-family:Georgia,'Times New Roman',serif}article{max-width:780px;margin:0 auto;padding:68px 50px 110px}h1{font:42px/1.16 'Segoe UI Light','Segoe UI',sans-serif;font-weight:300;margin:0 0 12px;color:#242424}h2{font:29px/1.3 'Segoe UI Semibold','Segoe UI',sans-serif;margin:42px 0 14px}h3{font:23px/1.35 'Segoe UI Semibold','Segoe UI',sans-serif;margin:34px 0 12px}.byline{font:14px/1.5 'Segoe UI',sans-serif;color:#6c6860;margin:0 0 38px}p,blockquote{font-size:20px;line-height:1.72;margin:0 0 24px}blockquote{margin-left:0;padding:4px 0 4px 24px;border-left:4px solid #b8afa1;color:#4c4943;font-style:italic}.list{padding-left:26px;position:relative}.list:before{content:'\\2022';position:absolute;left:6px}.caption{font:14px/1.5 'Segoe UI',sans-serif;color:#69655e;margin-top:-14px}img{display:block;max-width:100%;height:auto;margin:32px auto 24px}.legacy-edge-speaking{background:#d8eaf8;box-shadow:0 0 0 4px #d8eaf8;border-radius:1px}@media(max-width:700px){article{padding:46px 26px 80px}h1{font-size:34px}p,blockquote{font-size:18px}}</style></head><body><article><h1");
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
                html.push_str("<h2");
                html.push_str(&attr);
                html.push('>');
                html.push_str(&html_encode(&text));
                html.push_str("</h2>");
            }
            "h3" => {
                html.push_str("<h3");
                html.push_str(&attr);
                html.push('>');
                html.push_str(&html_encode(&text));
                html.push_str("</h3>");
            }
            "blockquote" => {
                html.push_str("<blockquote");
                html.push_str(&attr);
                html.push('>');
                html.push_str(&html_encode(&text));
                html.push_str("</blockquote>");
            }
            "li" => {
                html.push_str("<p class='list'");
                html.push_str(&attr);
                html.push('>');
                html.push_str(&html_encode(&text));
                html.push_str("</p>");
            }
            "figcaption" => {
                html.push_str("<p class='caption'");
                html.push_str(&attr);
                html.push('>');
                html.push_str(&html_encode(&text));
                html.push_str("</p>");
            }
            _ => {
                html.push_str("<p");
                html.push_str(&attr);
                html.push('>');
                html.push_str(&html_encode(&text));
                html.push_str("</p>");
            }
        }
    }

    html.push_str("</article></body></html>");
    html
}

// ============================================================================
// 10. New Tab Page / Start Page / Top Sites / Feed (`MainPage.xaml.cs` L7584-L7688)
// ============================================================================

/// A Top Site tile on the Start / New Tab Page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartPageTile {
    pub title: String,
    pub url: String,
    pub icon_url: String,
    pub initial: String,
    pub color: String,
}

/// A suggested feed story card on the Start / New Tab Page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartPageStory {
    pub title: String,
    pub url: String,
    pub host: String,
    pub gradient: String,
    pub glyph: String,
}

/// Structured New Tab Page data for both native rendering and HTML generation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartPageData {
    pub is_private: bool,
    pub is_dark_theme: bool,
    pub mode: String,
    pub show_top_sites: bool,
    pub show_suggested_content: bool,
    pub accent_color: String,
    pub prompt_text: String,
    pub search_template: String,
    pub top_sites: Vec<StartPageTile>,
    pub stories: Vec<StartPageStory>,
}

const DEFAULT_TOP_SITES: &[(&str, &str, &str)] = &[
    ("MSN", "https://www.msn.com/", "https://www.msn.com/favicon.ico"),
    ("Bing", "https://www.bing.com/", "https://www.bing.com/favicon.ico"),
    ("Wikipedia", "https://en.wikipedia.org/", "https://en.wikipedia.org/favicon.ico"),
    ("Outlook", "https://outlook.live.com/", "https://outlook.live.com/favicon.ico"),
    ("GitHub", "https://github.com/", "https://github.com/favicon.ico"),
    ("YouTube", "https://www.youtube.com/", "https://www.youtube.com/favicon.ico"),
];

const TILE_COLORS: &[&str] = &[
    "#0078d7", "#107c10", "#8764b8", "#d83b01", "#008272", "#5c2d91", "#c239b3", "#486860",
];

const DEFAULT_STORIES: &[(&str, &str)] = &[
    ("Top stories from around the world", "https://www.msn.com/en-us/news"),
    ("Your local weather forecast", "https://www.msn.com/en-us/weather"),
    ("Scores, schedules, and sports news", "https://www.msn.com/en-us/sports"),
    ("Markets and personal finance", "https://www.msn.com/en-us/money"),
    ("Explore today's Bing images", "https://www.bing.com/images"),
    ("Discover something new on Wikipedia", "https://en.wikipedia.org/wiki/Special:Random"),
];

const STORY_COLORS: &[&str] = &[
    "#315f7d,#162d40",
    "#507d2a,#263f18",
    "#9b4b28,#4c2418",
    "#594d87,#28233f",
    "#1c7771,#113e3a",
    "#8c3d63,#472033",
    "#3f6f9e,#20384f",
    "#82672d,#433516",
];

const STORY_GLYPHS: &[&str] = &[
    "&#xE8A5;", "&#xE706;", "&#xE7C1;", "&#xE8C7;", "&#xE8B7;", "&#xE774;", "&#xE81E;", "&#xE8D2;",
];

/// Builds structured Start / New Tab Page data (`BuildStartPageHtml`, L7584-L7652).
pub fn build_start_page_data(
    is_private: bool,
    is_dark_theme: bool,
    new_tab_mode: &str,
    search_template: &str,
    favorites: &[BrowserItem],
    history: &[BrowserItem],
) -> StartPageData {
    let mode = if is_private {
        "TopSites".to_string()
    } else if matches!(new_tab_mode, "TopSitesAndSuggestedContent" | "TopSites" | "Blank") {
        new_tab_mode.to_string()
    } else {
        "TopSitesAndSuggestedContent".to_string()
    };
    let show_top_sites = mode != "Blank";
    let show_suggested_content = !is_private && mode == "TopSitesAndSuggestedContent";
    let accent_color = if is_private {
        "#744da9".to_string()
    } else {
        "#0078d7".to_string()
    };

    let mut candidates: Vec<BrowserItem> = Vec::new();
    candidates.extend_from_slice(favorites);
    if !is_private {
        candidates.extend_from_slice(history);
    }
    for &(title, url, icon) in DEFAULT_TOP_SITES {
        candidates.push(BrowserItem {
            title: title.to_string(),
            url: url.to_string(),
            icon_url: icon.to_string(),
            ..BrowserItem::default()
        });
    }

    let mut seen_hosts = HashSet::new();
    let mut top_sites = Vec::new();
    for item in candidates {
        if !is_web_address(&item.url) {
            continue;
        }
        let host = host_label(&item.url);
        let key = host.to_ascii_lowercase();
        if !seen_hosts.insert(key) {
            continue;
        }
        let mut label = if item.title.trim().is_empty() {
            host
        } else {
            item.title.clone()
        };
        if label.chars().count() > 28 {
            let truncated: String = label.chars().take(28).collect();
            label = format!("{truncated}\u{2026}");
        }
        let initial = label
            .chars()
            .next()
            .map(|c| c.to_uppercase().to_string())
            .unwrap_or_else(|| "W".to_string());
        let color = TILE_COLORS[top_sites.len() % TILE_COLORS.len()].to_string();
        top_sites.push(StartPageTile {
            title: label,
            url: item.url,
            icon_url: item.icon_url,
            initial,
            color,
        });
        if top_sites.len() == 8 {
            break;
        }
    }

    let mut story_candidates: Vec<(String, String)> = history
        .iter()
        .filter(|item| is_web_address(&item.url))
        .take(8)
        .map(|item| (item.title.clone(), item.url.clone()))
        .collect();
    for &(title, url) in DEFAULT_STORIES {
        story_candidates.push((title.to_string(), url.to_string()));
    }

    let mut seen_urls = HashSet::new();
    let mut stories = Vec::new();
    for (raw_title, url) in story_candidates {
        if !is_web_address(&url) {
            continue;
        }
        if !seen_urls.insert(url.to_ascii_lowercase()) {
            continue;
        }
        let host = host_label(&url);
        let mut title = if raw_title.trim().is_empty() {
            host.clone()
        } else {
            raw_title
        };
        if title.chars().count() > 82 {
            let truncated: String = title.chars().take(82).collect();
            title = format!("{truncated}\u{2026}");
        }
        let idx = stories.len();
        stories.push(StartPageStory {
            title,
            url,
            host,
            gradient: STORY_COLORS[idx % STORY_COLORS.len()].to_string(),
            glyph: STORY_GLYPHS[idx % STORY_GLYPHS.len()].to_string(),
        });
        if stories.len() == 8 {
            break;
        }
    }

    StartPageData {
        is_private,
        is_dark_theme,
        mode,
        show_top_sites,
        show_suggested_content,
        accent_color,
        prompt_text: if is_private {
            "InPrivate browsing".to_string()
        } else {
            "Where to next?".to_string()
        },
        search_template: search_template.to_string(),
        top_sites,
        stories,
    }
}

/// Exact upstream Start Page / New Tab Page HTML generator (`BuildStartPageHtml`, L7584-L7688).
pub fn build_start_page_html(data: &StartPageData) -> String {
    let mut tiles = String::new();
    for site in &data.top_sites {
        let icon = if is_web_address(&site.icon_url) {
            format!(
                "<img src='{}' alt='' onerror=\"this.style.display='none';this.nextElementSibling.style.display='flex'\"><span class='initial' style='display:none'>{}</span>",
                html_encode(&site.icon_url),
                html_encode(&site.initial)
            )
        } else {
            format!("<span class='initial'>{}</span>", html_encode(&site.initial))
        };
        tiles.push_str(&format!(
            "<a class='tile' href='{}'><span class='tile-art' style='background:{}'>{}</span><span class='tile-label'>{}</span></a>",
            html_encode(&site.url),
            site.color,
            icon,
            html_encode(&site.title)
        ));
    }

    let mut stories = String::new();
    for story in &data.stories {
        stories.push_str(&format!(
            "<a class='story' href='{}'><span class='story-art' style='background:linear-gradient(135deg,{})'><span class='story-glyph'>{}</span></span><span class='story-copy'><strong>{}</strong><small>{}</small></span></a>",
            html_encode(&story.url),
            story.gradient,
            story.glyph,
            html_encode(&story.title),
            html_encode(&story.host)
        ));
    }

    let customizer = if data.is_private {
        String::new()
    } else {
        format!(
            "<button id='customize-button' class='customize-button' type='button' title='Customize' aria-label='Customize new tab page'>&#xE713;</button><div id='customizer' class='customizer' role='dialog' aria-label='Customize new tab page'><h2>Customize</h2><a class='choice{}' href='legacyedge://newtab/TopSitesAndSuggestedContent'><span>Top sites and suggested content</span><i></i></a><a class='choice{}' href='legacyedge://newtab/TopSites'><span>Top sites</span><i></i></a><a class='choice{}' href='legacyedge://newtab/Blank'><span>A blank page</span><i></i></a></div>",
            if data.mode == "TopSitesAndSuggestedContent" { " selected" } else { "" },
            if data.mode == "TopSites" { " selected" } else { "" },
            if data.mode == "Blank" { " selected" } else { "" },
        )
    };

    let privacy_note = if data.is_private {
        "<section class='privacy'><strong>InPrivate browsing</strong><p>Pages from this window aren't added to browsing history or session restore. This EdgeHTML recreation shares cookies and website data with normal windows, so use Clear browsing data when you need to remove site data.</p><p>Favorites and downloads are still saved, and your school, workplace, or internet service provider may still be able to see your activity.</p></section>"
    } else {
        ""
    };

    let dark_accent = if data.is_private { "#c2a5e8" } else { "#6cb8f1" };
    let dark_theme_css = if data.is_dark_theme {
        format!(
            "html{{background:#1f1f1f}}body{{background:#1f1f1f;color:#f2f2f2}}.shell,.blank{{background:#1f1f1f}}.customize-button{{color:#e6e6e6}}.customize-button:hover,.customize-button:focus{{background:#3a3a3a}}.customizer{{background:#2b2b2b;border-color:#606060;box-shadow:0 5px 18px rgba(0,0,0,.55)}}.choice{{color:#f1f1f1}}.choice:hover{{background:#3a3a3a}}.choice i{{border-color:#b0b0b0}}.choice.selected i{{border-color:{dark_accent}}}.prompt{{color:#f2f2f2}}.search{{background:#2b2b2b;border-color:#858585;box-shadow:0 1px 3px rgba(0,0,0,.5)}}.search input{{background:#2b2b2b;color:#fff}}.search input::-ms-input-placeholder{{color:#bcbcbc}}.search input::placeholder{{color:#bcbcbc}}.section-title{{color:#e8e8e8}}.tile{{background:#2b2b2b;color:#f2f2f2;border-color:#515151;box-shadow:0 1px 1px rgba(0,0,0,.35)}}.tile:hover{{border-color:#aaa}}.tile-label{{background:#2b2b2b}}.privacy{{background:#2b2b2b;border-top-color:{dark_accent};color:#d6d6d6}}.privacy strong{{color:{dark_accent}}}.feed{{border-top-color:#444;background:#1b1b1b}}.feed-nav{{border-bottom-color:#444}}.feed-nav a{{color:#d0d0d0}}.feed-nav a.active{{color:{dark_accent};border-bottom-color:{dark_accent}}}.feed-title{{color:#f2f2f2}}.story{{background:#2b2b2b;border-color:#515151;color:#f2f2f2}}.story:hover{{border-color:#aaa}}.story-copy small{{color:#c0c0c0}}"
        )
    } else {
        String::new()
    };

    let page_title = if data.is_private { "InPrivate" } else { "New tab" };
    let accent = &data.accent_color;
    let search_template = escape_javascript(&data.search_template);

    let mut page = String::with_capacity(8192);
    page.push_str("<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>");
    page.push_str(page_title);
    page.push_str("</title><style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;font-family:'Segoe UI',sans-serif}body{background:#f2f2f2;color:#202020}.shell{min-height:100vh;position:relative}.customize-button{position:absolute;z-index:3;right:26px;top:20px;width:36px;height:36px;border:0;background:transparent;color:#444;font:17px 'Segoe MDL2 Assets';cursor:pointer}.customize-button:hover,.customize-button:focus{background:#ddd}.customizer{display:none;position:absolute;z-index:4;right:26px;top:59px;width:300px;padding:22px 0 12px;background:#fff;border:1px solid #bbb;box-shadow:0 5px 18px rgba(0,0,0,.24)}.customizer.open{display:block}.customizer h2{font-size:20px;font-weight:400;margin:0 22px 13px}.choice{height:46px;padding:0 20px;color:#222;text-decoration:none;display:flex;align-items:center;justify-content:space-between}.choice:hover{background:#eee}.choice i{width:15px;height:15px;border:1px solid #777;border-radius:50%}.choice.selected i{border:4px solid #0078d7}.hero{padding:61px 32px 27px}.prompt{font-size:28px;font-weight:300;text-align:center;margin:0 0 18px;color:#333}.search{height:48px;max-width:680px;margin:0 auto;display:flex;background:#fff;border:1px solid #888;box-shadow:0 1px 3px rgba(0,0,0,.15)}.search input{min-width:0;flex:1;border:0;padding:0 15px;font:16px 'Segoe UI';outline:0;background:#fff;color:#222}.search button{width:50px;border:0;background:");
    page.push_str(accent);
    page.push_str(";color:#fff;font:18px 'Segoe MDL2 Assets';cursor:pointer}.search button:hover{filter:brightness(.92)}.top-area{max-width:1056px;margin:31px auto 0}.section-title{font-size:15px;font-weight:400;margin:0 0 10px}.sites{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:10px}.tile{height:101px;min-width:0;background:#fff;color:#292929;text-decoration:none;display:flex;flex-direction:column;border:1px solid #d4d4d4;box-shadow:0 1px 1px rgba(0,0,0,.08)}.tile:hover{border-color:#777}.tile-art{height:72px;display:flex;align-items:center;justify-content:center}.tile-art img,.initial{width:34px;height:34px}.tile-art img{object-fit:contain}.initial{display:flex;align-items:center;justify-content:center;color:#fff;font-size:19px}.tile-label{height:28px;padding:5px 8px;background:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}.privacy{max-width:680px;margin:32px auto 0;padding:23px 26px;background:#fff;border-top:4px solid ");
    page.push_str(accent);
    page.push_str(";font-size:14px;line-height:1.5;color:#555}.privacy strong{font-size:21px;font-weight:400;color:");
    page.push_str(accent);
    page.push_str("}.privacy p{margin:10px 0 0}.feed{border-top:1px solid #ddd;background:#fff;padding:0 32px 72px}.feed-nav{max-width:1056px;height:52px;margin:0 auto;display:flex;align-items:center;border-bottom:1px solid #ddd}.feed-nav a{color:#444;text-decoration:none;font-size:13px;margin-right:27px}.feed-nav a.active{color:#0078d7;border-bottom:3px solid #0078d7;height:52px;display:flex;align-items:center}.feed-nav a.personalize{margin-left:auto;margin-right:0}.feed-title{max-width:1056px;margin:23px auto 12px;font-size:20px;font-weight:300}.stories{max-width:1056px;margin:0 auto;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:226px;gap:12px}.story{min-width:0;background:#fff;border:1px solid #d1d1d1;color:#222;text-decoration:none;display:flex;flex-direction:column;overflow:hidden}.story:hover{border-color:#777}.story-art{height:128px;display:flex;align-items:center;justify-content:center}.story-glyph{font:48px 'Segoe MDL2 Assets';color:rgba(255,255,255,.9)}.story-copy{padding:13px 15px;display:flex;min-height:0;flex:1;flex-direction:column}.story-copy strong{font-size:15px;line-height:1.28;font-weight:600;overflow:hidden}.story-copy small{margin-top:auto;color:#666;font-size:11px}.blank{min-height:100vh}@media(max-width:900px){.sites{grid-template-columns:repeat(4,minmax(0,1fr))}.stories{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:560px){.hero{padding:54px 18px 25px}.prompt{font-size:24px}.top-area{margin-top:25px}.sites{grid-template-columns:repeat(2,minmax(0,1fr))}.feed{padding-left:18px;padding-right:18px}.feed-nav a{margin-right:14px}.feed-nav a:nth-of-type(4),.feed-nav a:nth-of-type(5){display:none}.stories{grid-template-columns:1fr}.customizer{right:12px;width:calc(100% - 24px)}}");
    page.push_str(&dark_theme_css);
    page.push_str("</style></head><body><main class='shell'>");
    page.push_str(&customizer);

    if data.show_top_sites {
        page.push_str("<section class='hero'><div class='prompt'>");
        page.push_str(&html_encode(&data.prompt_text));
        page.push_str("</div><form id='search' class='search'><input id='q' autocomplete='off' spellcheck='false' aria-label='Search the web' placeholder='Search the web'><button title='Search' aria-label='Search'>&#xE721;</button></form><div class='top-area'><h1 class='section-title'>Top sites</h1><div class='sites'>");
        page.push_str(&tiles);
        page.push_str("</div></div>");
        page.push_str(privacy_note);
        page.push_str("</section>");
    } else {
        page.push_str("<div class='blank' aria-label='Blank new tab page'></div>");
    }

    if data.show_suggested_content {
        page.push_str("<section class='feed'><nav class='feed-nav'><a class='active' href='https://www.msn.com/'>My feed</a><a href='https://www.msn.com/en-us/news'>News</a><a href='https://www.msn.com/en-us/sports'>Sports</a><a href='https://www.msn.com/en-us/money'>Money</a><a href='https://www.msn.com/en-us/weather'>Weather</a><a class='personalize' href='https://www.msn.com/'>Personalize</a></nav><h2 class='feed-title'>Suggested for you</h2><div class='stories'>");
        page.push_str(&stories);
        page.push_str("</div></section>");
    }

    page.push_str("</main><script>(function(){var form=document.getElementById('search');if(form){form.onsubmit=function(e){e.preventDefault();var q=document.getElementById('q').value.trim();if(q){location.href='");
    page.push_str(&search_template);
    page.push_str("'.replace('{0}',encodeURIComponent(q));}};}var button=document.getElementById('customize-button'),panel=document.getElementById('customizer');if(button&&panel){button.onclick=function(e){e.stopPropagation();panel.className=panel.className.indexOf('open')<0?'customizer open':'customizer';};document.onclick=function(e){if(!panel.contains(e.target)&&e.target!==button)panel.className='customizer';};document.onkeydown=function(e){if(e.keyCode===27)panel.className='customizer';};}})();</script></body></html>");
    page
}

// ============================================================================
// Unified Controller (`NotesPrintSettingsController`)
// ============================================================================

/// Unified controller for `MainPage.xaml.cs` L5301-L7690.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NotesPrintSettingsController {
    pub web_note: WebNoteState,
    pub print: PrintController,
    pub full_screen: FullScreenState,
    pub settings: SettingsPaneState,
    pub adaptive_chrome: AdaptiveChromeState,
    pub download_prompt: DownloadPromptState,
    pub dialog: DialogController,
    pub transient_status: TransientStatusState,
}

impl NotesPrintSettingsController {
    pub fn new(store: &BrowserDataStore) -> Self {
        let mut ctrl = Self::default();
        ctrl.settings.open_from_store(store);
        ctrl.settings.open = false;
        ctrl.adaptive_chrome =
            AdaptiveChromeState::compute(1280.0, 0.0, store.show_home_button());
        ctrl
    }

    /// Recomputes adaptive chrome for the given viewport and docked pane width.
    pub fn update_adaptive_chrome(
        &mut self,
        window_width: f64,
        docked_pane_width: f64,
        show_home: bool,
    ) {
        self.adaptive_chrome =
            AdaptiveChromeState::compute(window_width, docked_pane_width, show_home);
    }

    /// Toggles the Home button on the toolbar (`ToggleHomeToolbarAsync`, L6228-L6234).
    pub fn toggle_home_toolbar(&mut self, store: &BrowserDataStore, window_width: f64, docked: f64) {
        let next = !store.show_home_button();
        store.set_show_home_button(next);
        self.settings.show_home_button = next;
        self.update_adaptive_chrome(window_width, docked, next);
        self.transient_status.show(if next {
            "Home button shown on the toolbar."
        } else {
            "Home button hidden from the toolbar."
        });
    }

    /// Toggles the Favorites bar (`ToggleFavoritesBar_Click`, L6236-L6242).
    pub fn toggle_favorites_bar(&mut self, store: &BrowserDataStore) -> bool {
        let next = !store.show_favorites_bar();
        store.set_show_favorites_bar(next);
        self.settings.show_favorites_bar = next;
        self.transient_status.show(if next {
            "Favorites bar shown."
        } else {
            "Favorites bar hidden."
        });
        next
    }

    /// Opens the Clear Browsing Data confirmation dialog (`ClearData_Click`, L6205-L6214).
    pub fn prompt_clear_browsing_data(&mut self) -> bool {
        self.dialog.show(DialogController::clear_browsing_data_spec())
    }

    /// Executes clear browsing data (`ClearData_Click`, L6216-L6221).
    pub fn execute_clear_browsing_data(
        &mut self,
        store: &BrowserDataStore,
        selection: Option<ClearBrowsingDataSelection>,
    ) {
        if let Some(sel) = selection {
            self.settings.clear_data_selection = sel;
        }
        if self.settings.clear_data_selection.browsing_history
            || self.settings.clear_data_selection.cookies_and_saved_website_data
            || self.settings.clear_data_selection.cached_data_and_files
        {
            store.clear_browsing_data();
        }
        self.settings.open = false;
        self.transient_status.show("Browsing data cleared.");
    }

    /// Opens the About Microsoft Edge dialog (`About_Click`, L6258-L6267).
    pub fn open_about_dialog(&mut self) -> bool {
        self.dialog.show(DialogController::about_edge_spec())
    }

    /// Opens the InPrivate confirmation dialog (`NewPrivateWindow_Click`, L6311-L6323).
    pub fn open_inprivate_dialog(&mut self) -> bool {
        self.dialog.show(DialogController::inprivate_notice_spec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_note_ink_erase_typed_note_save_and_exit() {
        let store = BrowserDataStore::new_in_memory();
        let tab = BrowserTab {
            title: "Example Article".to_string(),
            address: "https://example.com/article".to_string(),
            ..BrowserTab::default()
        };
        let mut note = WebNoteState::default();
        let msg = note.enter(&tab, true).expect("enter web note");
        assert!(msg.contains("PNG"));
        assert!(note.active);
        assert_eq!(note.bar_visibility, Visibility::Visible);

        note.set_tool(WebNoteTool::BallpointPen);
        note.set_color("#E81123");
        note.set_stroke_size(8.0);
        let s1 = note
            .add_stroke(vec![
                WebNoteStrokePoint { x: 10.0, y: 10.0, pressure: 0.5 },
                WebNoteStrokePoint { x: 20.0, y: 20.0, pressure: 0.5 },
            ])
            .expect("stroke 1");
        assert_eq!(s1, 1);

        note.set_tool(WebNoteTool::Highlighter);
        note.set_color("#FFB900");
        note.add_stroke(vec![WebNoteStrokePoint { x: 200.0, y: 200.0, pressure: 1.0 }]);
        assert_eq!(note.strokes.len(), 2);

        let erased = note.erase_at(11.0, 11.0, 6.0);
        assert_eq!(erased, 1);
        assert_eq!(note.strokes.len(), 1);

        note.add_typed_note(50.0, 80.0, "Check this paragraph");
        note.set_clip_rect(Some(Rect::new(0.0, 0.0, 300.0, 200.0)));
        assert_eq!(note.typed_notes.len(), 1);

        let fav_res = note.save(WebNoteSaveTarget::Favorites, &store).unwrap();
        assert_eq!(fav_res.status_message, "Web Note saved to Favorites.");
        assert_eq!(store.load_favorites().len(), 1);

        let rl_res = note.save(WebNoteSaveTarget::ReadingList, &store).unwrap();
        assert_eq!(rl_res.status_message, "Web Note saved to Reading list.");
        assert_eq!(store.load_reading_list().len(), 1);

        let png_res = note.save(WebNoteSaveTarget::PngFile, &store).unwrap();
        assert_eq!(png_res.suggested_file_name, "Example Article.png");

        note.exit();
        assert!(!note.active);
        assert!(note.strokes.is_empty());
        assert!(note.typed_notes.is_empty());
    }

    #[test]
    fn print_preview_layout_and_job_dispatch() {
        let mut print = PrintController::default();
        let tab = BrowserTab {
            title: "Quarterly Report".to_string(),
            address: "https://contoso.example/q4".to_string(),
            is_loading: false,
            ..BrowserTab::default()
        };
        let layout = print.prepare_preview(&tab, true).expect("prepare preview");
        assert_eq!(layout.header_title, "Quarterly Report");
        assert!(layout.footer_text.contains("https://contoso.example/q4"));
        assert_eq!(layout.page_width, 816.0);
        assert_eq!(layout.page_height, 1056.0);

        let mut settings = print.settings.clone();
        settings.orientation = PrintOrientation::Landscape;
        settings.margins = PrintMargins::Narrow;
        let landscape = print.update_settings(settings).expect("landscape layout");
        assert_eq!(landscape.page_width, 1056.0);
        assert_eq!(landscape.page_height, 816.0);
        assert_eq!(landscape.imageable_rect.x, 24.0);

        let job = print.dispatch_job().expect("dispatch print job");
        assert_eq!(job.job_id, 1);
        assert!(!print.preview_open);
        assert!(!print.has_preview_bitmap);
    }

    #[test]
    fn settings_pane_validation_theme_and_adaptive_chrome() {
        let store = BrowserDataStore::new_in_memory();
        let mut settings = SettingsPaneState::default();
        settings.open_from_store(&store);
        assert!(settings.open);
        assert_eq!(settings.app_theme, "Light");

        // Invalid custom search URL must be rejected and reverted
        let err = settings
            .apply_patch_and_save(
                SettingsPatch {
                    search_provider: Some("Custom".to_string()),
                    search_template: Some("not-a-url".to_string()),
                    ..SettingsPatch::default()
                },
                &store,
            )
            .unwrap_err();
        assert!(err.contains("{0}"));

        // Valid dark theme + Google search + favorites bar
        let outcome = settings
            .apply_patch_and_save(
                SettingsPatch {
                    app_theme: Some("Dark".to_string()),
                    search_provider: Some("Google".to_string()),
                    show_favorites_bar: Some(true),
                    startup_mode: Some("SpecificPage".to_string()),
                    startup_page: Some("example.com".to_string()),
                    ..SettingsPatch::default()
                },
                &store,
            )
            .expect("save settings");
        assert!(outcome.theme_changed);
        assert_eq!(outcome.favorites_bar_visibility, Visibility::Visible);
        assert_eq!(store.app_theme(), "Dark");
        assert_eq!(store.search_template(), SEARCH_TEMPLATE_GOOGLE);
        assert!(settings.startup_specific_page_visible);

        // Adaptive chrome breakpoints
        let narrow = AdaptiveChromeState::compute(500.0, 0.0, true);
        assert!(!narrow.show_hub_button);
        assert!(!narrow.show_direct_actions);
        assert!(narrow.compact_pdf_controls);
        assert!(narrow.very_narrow_read_aloud);

        let wide = AdaptiveChromeState::compute(1280.0, 0.0, true);
        assert!(wide.show_hub_button);
        assert!(wide.show_direct_actions);
        assert!(!wide.compact_pdf_controls);
        assert_eq!(wide.find_bar_width, 500.0);
    }

    #[test]
    fn keyboard_dispatcher_and_escape_priority() {
        let ctx_normal = AcceleratorContext::default();
        let ctx_pdf = AcceleratorContext {
            is_pdf_view: true,
            ..Default::default()
        };
        assert_eq!(
            dispatch_accelerator_key(
                "t",
                AcceleratorModifiers { ctrl: true, shift: true, alt: false },
                ctx_normal
            ),
            Some(AcceleratorAction::ReopenClosedTab)
        );
        assert_eq!(
            dispatch_accelerator_key(
                "9",
                AcceleratorModifiers { ctrl: true, shift: false, alt: false },
                ctx_normal
            ),
            Some(AcceleratorAction::ActivateNumberedTab { index: 8 })
        );
        assert_eq!(resolve_numbered_tab_index(8, 5), Some(4));
        assert_eq!(compute_cycle_tab_index(0, 3, -1), Some(2));
        assert_eq!(
            dispatch_accelerator_key(
                "]",
                AcceleratorModifiers { ctrl: true, shift: false, alt: false },
                ctx_pdf
            ),
            Some(AcceleratorAction::PdfRotateClockwise)
        );
        assert_eq!(
            dispatch_accelerator_key(
                "f11",
                AcceleratorModifiers::default(),
                ctx_normal
            ),
            Some(AcceleratorAction::ToggleFullScreen)
        );

        assert_eq!(
            resolve_escape_action(EscapeContext {
                web_note_active: true,
                find_bar_visible: true,
                ..Default::default()
            }),
            EscapeAction::ExitWebNote
        );
    }

    #[test]
    fn start_page_and_source_viewer_html_generation() {
        let data = build_start_page_data(
            false,
            true,
            "TopSitesAndSuggestedContent",
            SEARCH_TEMPLATE_BING,
            &[],
            &[],
        );
        assert_eq!(data.top_sites.len(), 6);
        assert_eq!(data.stories.len(), 6);
        let html = build_start_page_html(&data);
        assert!(html.contains("Where to next?"));
        assert!(html.contains("Suggested for you"));
        assert!(html.contains("background:#1f1f1f"));

        let priv_data = build_start_page_data(
            true,
            false,
            "TopSitesAndSuggestedContent",
            SEARCH_TEMPLATE_BING,
            &[],
            &[],
        );
        let priv_html = build_start_page_html(&priv_data);
        assert!(priv_html.contains("InPrivate browsing"));
        assert!(!priv_html.contains("Suggested for you"));

        let src = build_source_viewer_document(
            "https://example.com/",
            Some("example.com"),
            "<html><body>Hi</body></html>",
            "Loaded page DOM",
        );
        assert_eq!(src.source_address, "view-source:https://example.com/");
        assert!(src.html.contains("&lt;html&gt;"));
    }

    #[test]
    fn download_prompt_and_formatting_match_upstream() {
        assert_eq!(format_download_size(512), "512 B");
        assert_eq!(format_download_size(2048), "2.00 KB");
        assert_eq!(format_download_size(15 * 1024), "15.0 KB");
        assert_eq!(suggested_download_file_name("https://example.com/files/setup.exe?v=1"), "setup.exe");
        assert_eq!(suggested_download_file_name("https://example.com/"), "download.bin");

        let mut prompt = DownloadPromptState::default();
        prompt.show_prompt("https://example.com/installer.exe").unwrap();
        assert_eq!(prompt.primary_run_or_open_label, "Run");
        assert_eq!(prompt.title_text, "What do you want to do with installer.exe?");
        prompt.populate_size("https://example.com/installer.exe", 2 * 1024 * 1024);
        assert_eq!(prompt.title_text, "What do you want to do with installer.exe (2.00 MB)?");
    }
}
