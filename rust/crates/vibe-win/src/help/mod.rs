//! Windows HTML Help (`.CHM` / ITSF), WinHelp 3.1/4.0 (`.HLP`), and WebView2 host subsystem.
//!
//! Zero-dependency Rust implementation targeting both native and `wasm32-unknown-unknown`.

pub mod chm;
pub mod webview2;
pub mod winhelp;

use std::fmt;

pub use chm::{
    ChmArchive, ChmBuilder, ChmDirectoryEntry, ChmSystemMetadata, ItsfHeader, ItspHeader,
    LzxControlData, LzxResetTable, decode_encint, encode_encint, parse_hhc, parse_hhk,
};
pub use webview2::{
    COREWEBVIEW2_DEFAULT_USER_AGENT, CoreWebView2, CoreWebView2Controller,
    CoreWebView2Environment, CoreWebView2Settings, DocumentCreatedScript, HostResourceAccessKind,
    NavigationEvent, StompWebViewBridge, VirtualHostMapping, WEBVIEW2_CLIENT_GUID,
    WEBVIEW2_RUNTIME_NAME, WEBVIEW2_RUNTIME_VERSION, WebMessage, WebResourceContext,
    WebResourceFilter, WebView2Color, WebView2Host, WebView2Rect, WebView2RegistryEntry,
    compare_browser_versions,
};
pub use winhelp::{
    BTreeHeader, WinHelpArchive, WinHelpBuilder, WinHelpHeader, WinHelpSystemInfo, WinHelpTopic,
    zeck_compress, zeck_decompress,
};

/// Errors produced by the Windows help and WebView2 subsystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HelpError {
    /// Input buffer ended before a header, table, or record finished.
    UnexpectedEof(&'static str),
    /// Magic signature or format version did not match the specification.
    InvalidSignature(&'static str),
    /// Structural invariant violated while parsing a container or stream.
    InvalidFormat(String),
    /// Requested internal file, topic, or object does not exist.
    NotFound(String),
    /// Compressed stream contained invalid tokens or out-of-range back-references.
    DecompressionFailed(String),
    /// Unsupported feature or version.
    Unsupported(String),
    /// Invalid argument passed to a host API.
    InvalidArgument(String),
    /// Operation rejected because a WebView2 feature is disabled in settings.
    Disabled(&'static str),
}

impl fmt::Display for HelpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnexpectedEof(ctx) => write!(f, "unexpected end of data while reading {ctx}"),
            Self::InvalidSignature(ctx) => write!(f, "invalid signature in {ctx}"),
            Self::InvalidFormat(msg) => write!(f, "invalid format: {msg}"),
            Self::NotFound(name) => write!(f, "not found: {name}"),
            Self::DecompressionFailed(msg) => write!(f, "decompression failed: {msg}"),
            Self::Unsupported(msg) => write!(f, "unsupported: {msg}"),
            Self::InvalidArgument(msg) => write!(f, "invalid argument: {msg}"),
            Self::Disabled(feat) => write!(f, "feature disabled: {feat}"),
        }
    }
}

impl std::error::Error for HelpError {}

/// A node in a help Table of Contents tree (from `.hhc` or WinHelp `.cnt`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelpTocNode {
    pub title: String,
    pub local: Option<String>,
    pub children: Vec<HelpTocNode>,
}

/// An entry in a help keyword index (from `.hhk` or WinHelp keyword B+tree).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelpIndexEntry {
    pub keyword: String,
    pub local: String,
}

/// A single help topic extracted from a `.CHM` or `.HLP` book.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelpTopic {
    pub id: String,
    pub title: String,
    pub content: String,
}

/// A scored full-text search hit across help topics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelpSearchResult {
    pub topic_id: String,
    pub title: String,
    pub score: u32,
}

/// Normalize a Windows help file path (such as `C:\WINDOWS\Help\calc.chm::/calc.htm>Main`)
/// into a canonical lowercase book key with standard Windows XP aliases applied.
pub fn normalize_help_file_key(help_file: &str) -> String {
    let trimmed = help_file.trim();
    let without_topic = trimmed.split("::").next().unwrap_or(trimmed);
    let without_window = without_topic.split('>').next().unwrap_or(without_topic);
    let file_name = without_window
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(without_window);
    let lower = file_name.to_ascii_lowercase();
    let stem = lower
        .strip_suffix(".chm")
        .or_else(|| lower.strip_suffix(".hlp"))
        .unwrap_or(&lower);
    match stem {
        "calculator" => "calc".to_string(),
        "minesweeper" => "winmine".to_string(),
        "solitaire" => "sol".to_string(),
        "hearts" => "mshearts".to_string(),
        "spacecadet" => "pinball".to_string(),
        "paint" | "pbrush" => "mspaint".to_string(),
        "write" => "wordpad".to_string(),
        "taskmanager" => "taskmgr".to_string(),
        "registry" => "regedit".to_string(),
        "sndvol" => "sndvol32".to_string(),
        "clipbook" => "clipbrd".to_string(),
        "mplayer" => "mplay32".to_string(),
        "directx" => "dxdiag".to_string(),
        other => other.to_string(),
    }
}

/// Strip HTML tags and decode basic entities to plain whitespace-normalized text.
pub fn strip_html_tags(html: &str) -> String {
    let mut plain = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => {
                in_tag = true;
                plain.push(' ');
            }
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let decoded = decode_basic_html_entities(&plain);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Decode common HTML character entities used in `.hhc`, `.hhk`, and HTML help topics.
pub(crate) fn decode_basic_html_entities(input: &str) -> String {
    input
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

/// Full-text search across a slice of help topics, scoring title matches higher than body matches.
pub fn search_topics(topics: &[HelpTopic], query: &str) -> Vec<HelpSearchResult> {
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|t| t.to_ascii_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    if terms.is_empty() {
        return Vec::new();
    }

    let mut results = Vec::new();
    for topic in topics {
        let title_lower = topic.title.to_ascii_lowercase();
        let body_lower = strip_html_tags(&topic.content).to_ascii_lowercase();
        let mut score: u32 = 0;
        let mut matched_all = true;

        for term in &terms {
            let mut term_score = 0u32;
            if title_lower.contains(term.as_str()) {
                term_score += 10;
            }
            let body_hits = body_lower.matches(term.as_str()).count() as u32;
            if body_hits > 0 {
                term_score += body_hits.min(10);
            }
            if term_score == 0 {
                matched_all = false;
                break;
            }
            score += term_score;
        }

        if matched_all && score > 0 {
            results.push(HelpSearchResult {
                topic_id: topic.id.clone(),
                title: topic.title.clone(),
                score,
            });
        }
    }

    results.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_help_key_handles_paths_topics_windows_and_aliases() {
        assert_eq!(
            normalize_help_file_key(r"C:\WINDOWS\Help\Calculator.CHM::/overview.htm>Main"),
            "calc"
        );
        assert_eq!(normalize_help_file_key("pbrush.hlp"), "mspaint");
        assert_eq!(normalize_help_file_key("notepad.chm"), "notepad");
    }

    #[test]
    fn strip_html_and_search_topics_ranks_title_above_body() {
        let topics = vec![
            HelpTopic {
                id: "t1".into(),
                title: "Clipboard".into(),
                content: "<p>Use &quot;Copy&quot; in Calculator.</p>".into(),
            },
            HelpTopic {
                id: "t2".into(),
                title: "Calculator overview".into(),
                content: "<h1>Calculator</h1><p>Perform arithmetic.</p>".into(),
            },
        ];
        assert_eq!(
            strip_html_tags(&topics[0].content),
            "Use \"Copy\" in Calculator."
        );
        let hits = search_topics(&topics, "calculator");
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].topic_id, "t2");
        assert!(hits[0].score > hits[1].score);
    }
}
