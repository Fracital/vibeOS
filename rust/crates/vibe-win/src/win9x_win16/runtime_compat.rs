//! Runtime compatibility DLLs for vibeOS: `msxml6.dll`, `urlmon.dll`, and
//! `vcruntime140.dll`.
//!
//! Provides:
//! - [`XmlDom`] (`msxml6.dll`): zero-dep XML 1.0 parser, DOM tree, XPath subset
//!   evaluator (`/a/b[@attr='val']`, `//tag`, positional and text predicates),
//!   and XML serializer.
//! - [`UrlMon`] (`urlmon.dll`): `find_mime_from_data` content sniffer,
//!   `co_internet_parse_url`, `url_download_to_file` with `IBindStatusCallback`
//!   state machine, and security zone classification.
//! - [`VcRuntimeSeh`] (`vcruntime140.dll`): x64 `.pdata` `RUNTIME_FUNCTION`
//!   binary search, `UNWIND_INFO` virtual unwinder, `__C_specific_handler`
//!   scope table evaluator, and `__try`/`__finally` termination unwinding.

use std::collections::{BTreeMap, HashMap};

// ===========================================================================
// 1. msxml6.dll: Zero-dep XML 1.0 parser, DOM tree, and XPath subset
// ===========================================================================

/// Errors returned by `XmlDom` parsing or XPath evaluation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlError {
    UnexpectedEof,
    MalformedTag(String),
    MismatchedCloseTag { expected: String, found: String },
    InvalidXPath(String),
    InvalidNode(usize),
}

/// Arena index for a node inside [`XmlDom`].
pub type XmlNodeId = usize;

/// Kind of DOM node in [`XmlDom`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlNodeKind {
    Document,
    Element {
        tag: String,
        attributes: BTreeMap<String, String>,
    },
    Text(String),
    CData(String),
    Comment(String),
}

/// DOM node stored in [`XmlDom`]'s arena.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlNode {
    pub id: XmlNodeId,
    pub parent: Option<XmlNodeId>,
    pub children: Vec<XmlNodeId>,
    pub kind: XmlNodeKind,
}

/// Zero-dep `msxml6.dll` XML 1.0 DOM document.
#[derive(Debug, Clone)]
pub struct XmlDom {
    nodes: Vec<XmlNode>,
    document_id: XmlNodeId,
}

impl Default for XmlDom {
    fn default() -> Self {
        Self::new()
    }
}

impl XmlDom {
    /// Creates an empty XML DOM document.
    pub fn new() -> Self {
        let doc = XmlNode {
            id: 0,
            parent: None,
            children: Vec::new(),
            kind: XmlNodeKind::Document,
        };
        Self {
            nodes: vec![doc],
            document_id: 0,
        }
    }

    fn alloc_node(&mut self, parent: Option<XmlNodeId>, kind: XmlNodeKind) -> XmlNodeId {
        let id = self.nodes.len();
        self.nodes.push(XmlNode {
            id,
            parent,
            children: Vec::new(),
            kind,
        });
        if let Some(p) = parent
            && let Some(parent_node) = self.nodes.get_mut(p)
        {
            parent_node.children.push(id);
        }
        id
    }

    /// Parses an XML 1.0 string into this DOM, replacing any prior contents.
    pub fn load_xml(&mut self, xml: &str) -> Result<(), XmlError> {
        *self = Self::new();
        let mut parser = XmlParser {
            src: xml,
            pos: 0,
            dom: self,
        };
        parser.parse_document()
    }

    /// Returns the document root node ID (`0`).
    pub fn document_node(&self) -> XmlNodeId {
        self.document_id
    }

    /// Returns the first top-level element node ID, if any.
    pub fn root_element(&self) -> Option<XmlNodeId> {
        self.nodes[self.document_id]
            .children
            .iter()
            .copied()
            .find(|&id| matches!(self.nodes[id].kind, XmlNodeKind::Element { .. }))
    }

    /// Returns a reference to a node by ID.
    pub fn node(&self, id: XmlNodeId) -> Option<&XmlNode> {
        self.nodes.get(id)
    }

    /// Returns the tag name of an element node.
    pub fn tag_name(&self, id: XmlNodeId) -> Option<&str> {
        match &self.nodes.get(id)?.kind {
            XmlNodeKind::Element { tag, .. } => Some(tag.as_str()),
            _ => None,
        }
    }

    /// Returns an attribute value on an element node.
    pub fn attribute(&self, id: XmlNodeId, name: &str) -> Option<&str> {
        match &self.nodes.get(id)?.kind {
            XmlNodeKind::Element { attributes, .. } => attributes.get(name).map(String::as_str),
            _ => None,
        }
    }

    /// Sets or updates an attribute on an element node.
    pub fn set_attribute(
        &mut self,
        id: XmlNodeId,
        name: &str,
        value: &str,
    ) -> Result<(), XmlError> {
        let node = self.nodes.get_mut(id).ok_or(XmlError::InvalidNode(id))?;
        match &mut node.kind {
            XmlNodeKind::Element { attributes, .. } => {
                attributes.insert(String::from(name), String::from(value));
                Ok(())
            }
            _ => Err(XmlError::InvalidNode(id)),
        }
    }

    /// Appends a new child element under `parent` and returns its node ID.
    pub fn append_element(&mut self, parent: XmlNodeId, tag: &str) -> Result<XmlNodeId, XmlError> {
        if parent >= self.nodes.len() {
            return Err(XmlError::InvalidNode(parent));
        }
        Ok(self.alloc_node(
            Some(parent),
            XmlNodeKind::Element {
                tag: String::from(tag),
                attributes: BTreeMap::new(),
            },
        ))
    }

    /// Appends a text node under `parent`.
    pub fn append_text(&mut self, parent: XmlNodeId, text: &str) -> Result<XmlNodeId, XmlError> {
        if parent >= self.nodes.len() {
            return Err(XmlError::InvalidNode(parent));
        }
        Ok(self.alloc_node(Some(parent), XmlNodeKind::Text(String::from(text))))
    }

    /// Returns concatenated text content of a node and all its descendants.
    pub fn text_content(&self, id: XmlNodeId) -> String {
        let mut out = String::new();
        self.collect_text(id, &mut out);
        out
    }

    fn collect_text(&self, id: XmlNodeId, out: &mut String) {
        let Some(node) = self.nodes.get(id) else {
            return;
        };
        match &node.kind {
            XmlNodeKind::Text(s) | XmlNodeKind::CData(s) => out.push_str(s),
            XmlNodeKind::Document | XmlNodeKind::Element { .. } => {
                for &child in &node.children {
                    self.collect_text(child, out);
                }
            }
            XmlNodeKind::Comment(_) => {}
        }
    }

    /// Evaluates an XPath subset expression against the document:
    /// `/a/b[@attr='val']`, `//tag`, `/root/*`, `[1]`, `[text()='x']`.
    pub fn select_nodes(&self, xpath: &str) -> Result<Vec<XmlNodeId>, XmlError> {
        let steps = parse_xpath_steps(xpath)?;
        if steps.is_empty() {
            return Err(XmlError::InvalidXPath(String::from(xpath)));
        }

        let mut current = vec![self.document_id];
        for step in &steps {
            let mut next = Vec::new();
            for &ctx in &current {
                let mut candidates = Vec::new();
                if step.descendant {
                    self.collect_descendant_elements(ctx, &mut candidates);
                } else {
                    for &child in &self.nodes[ctx].children {
                        if matches!(self.nodes[child].kind, XmlNodeKind::Element { .. }) {
                            candidates.push(child);
                        }
                    }
                }

                let mut matched: Vec<XmlNodeId> = candidates
                    .into_iter()
                    .filter(|&cid| {
                        step.tag == "*"
                            || self.tag_name(cid).is_some_and(|t| t == step.tag.as_str())
                    })
                    .collect();

                for pred in &step.predicates {
                    matched = self.apply_predicate(matched, pred);
                }
                for m in matched {
                    if !next.contains(&m) {
                        next.push(m);
                    }
                }
            }
            current = next;
        }
        Ok(current)
    }

    /// Evaluates an XPath subset expression and returns the first matching node.
    pub fn select_single_node(&self, xpath: &str) -> Result<Option<XmlNodeId>, XmlError> {
        Ok(self.select_nodes(xpath)?.into_iter().next())
    }

    fn collect_descendant_elements(&self, id: XmlNodeId, out: &mut Vec<XmlNodeId>) {
        for &child in &self.nodes[id].children {
            if matches!(self.nodes[child].kind, XmlNodeKind::Element { .. }) {
                out.push(child);
            }
            self.collect_descendant_elements(child, out);
        }
    }

    fn apply_predicate(&self, nodes: Vec<XmlNodeId>, pred: &XPathPredicate) -> Vec<XmlNodeId> {
        match pred {
            XPathPredicate::Index(idx) => {
                if *idx == 0 {
                    Vec::new()
                } else {
                    nodes.get(*idx - 1).copied().into_iter().collect()
                }
            }
            XPathPredicate::AttrExists(attr) => nodes
                .into_iter()
                .filter(|&id| self.attribute(id, attr).is_some())
                .collect(),
            XPathPredicate::AttrEquals(attr, expected) => nodes
                .into_iter()
                .filter(|&id| self.attribute(id, attr) == Some(expected.as_str()))
                .collect(),
            XPathPredicate::TextEquals(expected) => nodes
                .into_iter()
                .filter(|&id| self.text_content(id) == *expected)
                .collect(),
        }
    }

    /// Serializes the DOM back to an XML 1.0 string.
    pub fn to_xml(&self) -> String {
        let mut out = String::new();
        self.serialize_node(self.document_id, &mut out);
        out
    }

    fn serialize_node(&self, id: XmlNodeId, out: &mut String) {
        let node = &self.nodes[id];
        match &node.kind {
            XmlNodeKind::Document => {
                for &c in &node.children {
                    self.serialize_node(c, out);
                }
            }
            XmlNodeKind::Element { tag, attributes } => {
                out.push('<');
                out.push_str(tag);
                for (k, v) in attributes {
                    out.push(' ');
                    out.push_str(k);
                    out.push_str("=\"");
                    escape_xml_attr(v, out);
                    out.push('"');
                }
                if node.children.is_empty() {
                    out.push_str("/>");
                } else {
                    out.push('>');
                    for &c in &node.children {
                        self.serialize_node(c, out);
                    }
                    out.push_str("</");
                    out.push_str(tag);
                    out.push('>');
                }
            }
            XmlNodeKind::Text(t) => escape_xml_text(t, out),
            XmlNodeKind::CData(c) => {
                out.push_str("<![CDATA[");
                out.push_str(c);
                out.push_str("]]>");
            }
            XmlNodeKind::Comment(c) => {
                out.push_str("<!--");
                out.push_str(c);
                out.push_str("-->");
            }
        }
    }
}

fn escape_xml_text(s: &str, out: &mut String) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
}

fn escape_xml_attr(s: &str, out: &mut String) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
}

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let ent = &after[..semi];
            match ent {
                "amp" => out.push('&'),
                "lt" => out.push('<'),
                "gt" => out.push('>'),
                "quot" => out.push('"'),
                "apos" => out.push('\''),
                _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                    if let Ok(cp) = u32::from_str_radix(&ent[2..], 16)
                        && let Some(ch) = char::from_u32(cp)
                    {
                        out.push(ch);
                    }
                }
                _ if ent.starts_with('#') => {
                    if let Ok(cp) = ent[1..].parse::<u32>()
                        && let Some(ch) = char::from_u32(cp)
                    {
                        out.push(ch);
                    }
                }
                _ => {
                    out.push('&');
                    out.push_str(ent);
                    out.push(';');
                }
            }
            rest = &after[semi + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

struct XmlParser<'a> {
    src: &'a str,
    pos: usize,
    dom: &'a mut XmlDom,
}

impl<'a> XmlParser<'a> {
    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn skip_ws(&mut self) {
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn parse_document(&mut self) -> Result<(), XmlError> {
        let mut stack: Vec<(XmlNodeId, String)> = Vec::new();
        while self.pos < self.src.len() {
            let parent = stack.last().map(|(id, _)| *id).unwrap_or(0);
            if self.rest().starts_with("<?") {
                let end = self
                    .rest()
                    .find("?>")
                    .ok_or(XmlError::UnexpectedEof)?;
                self.pos += end + 2;
            } else if self.rest().starts_with("<!--") {
                let end = self
                    .rest()
                    .find("-->")
                    .ok_or(XmlError::UnexpectedEof)?;
                let comment = self.rest()[4..end].to_string();
                self.dom.alloc_node(Some(parent), XmlNodeKind::Comment(comment));
                self.pos += end + 3;
            } else if self.rest().starts_with("<![CDATA[") {
                let end = self
                    .rest()
                    .find("]]>")
                    .ok_or(XmlError::UnexpectedEof)?;
                let cdata = self.rest()[9..end].to_string();
                self.dom.alloc_node(Some(parent), XmlNodeKind::CData(cdata));
                self.pos += end + 3;
            } else if self.rest().starts_with("<!DOCTYPE") || self.rest().starts_with("<!doctype") {
                let end = self.rest().find('>').ok_or(XmlError::UnexpectedEof)?;
                self.pos += end + 1;
            } else if self.rest().starts_with("</") {
                self.pos += 2;
                let close_name = self.read_name()?;
                self.skip_ws();
                if !self.rest().starts_with('>') {
                    return Err(XmlError::MalformedTag(close_name));
                }
                self.pos += 1;
                let Some((_, open_name)) = stack.pop() else {
                    return Err(XmlError::MismatchedCloseTag {
                        expected: String::from("<none>"),
                        found: close_name,
                    });
                };
                if open_name != close_name {
                    return Err(XmlError::MismatchedCloseTag {
                        expected: open_name,
                        found: close_name,
                    });
                }
            } else if self.rest().starts_with('<') {
                self.pos += 1;
                let tag = self.read_name()?;
                let mut attributes = BTreeMap::new();
                let self_closing = loop {
                    self.skip_ws();
                    if self.rest().starts_with("/>") {
                        self.pos += 2;
                        break true;
                    } else if self.rest().starts_with('>') {
                        self.pos += 1;
                        break false;
                    } else if self.pos >= self.src.len() {
                        return Err(XmlError::UnexpectedEof);
                    }
                    let attr_name = self.read_name()?;
                    self.skip_ws();
                    if !self.rest().starts_with('=') {
                        return Err(XmlError::MalformedTag(attr_name));
                    }
                    self.pos += 1;
                    self.skip_ws();
                    let attr_val = self.read_quoted()?;
                    attributes.insert(attr_name, decode_xml_entities(&attr_val));
                };
                let id = self
                    .dom
                    .alloc_node(Some(parent), XmlNodeKind::Element { tag: tag.clone(), attributes });
                if !self_closing {
                    stack.push((id, tag));
                }
            } else {
                let next_lt = self.rest().find('<').unwrap_or(self.rest().len());
                let raw_text = &self.rest()[..next_lt];
                self.pos += next_lt;
                if !(parent == 0 && raw_text.trim().is_empty()) {
                    let decoded = decode_xml_entities(raw_text);
                    self.dom.alloc_node(Some(parent), XmlNodeKind::Text(decoded));
                }
            }
        }
        if let Some((_, unclosed)) = stack.pop() {
            return Err(XmlError::MismatchedCloseTag {
                expected: unclosed,
                found: String::from("<eof>"),
            });
        }
        Ok(())
    }

    fn read_name(&mut self) -> Result<String, XmlError> {
        let start = self.pos;
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_alphanumeric() || matches!(ch, '_' | '-' | ':' | '.') {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if self.pos == start {
            return Err(XmlError::MalformedTag(String::from("empty name")));
        }
        Ok(self.src[start..self.pos].to_string())
    }

    fn read_quoted(&mut self) -> Result<String, XmlError> {
        let quote = self
            .rest()
            .chars()
            .next()
            .ok_or(XmlError::UnexpectedEof)?;
        if quote != '"' && quote != '\'' {
            return Err(XmlError::MalformedTag(String::from("expected quote")));
        }
        self.pos += 1;
        let end = self
            .rest()
            .find(quote)
            .ok_or(XmlError::UnexpectedEof)?;
        let val = self.rest()[..end].to_string();
        self.pos += end + 1;
        Ok(val)
    }
}

#[derive(Debug, Clone)]
enum XPathPredicate {
    Index(usize),
    AttrExists(String),
    AttrEquals(String, String),
    TextEquals(String),
}

#[derive(Debug, Clone)]
struct XPathStep {
    descendant: bool,
    tag: String,
    predicates: Vec<XPathPredicate>,
}

fn parse_xpath_steps(xpath: &str) -> Result<Vec<XPathStep>, XmlError> {
    let s = xpath.trim();
    if s.is_empty() {
        return Err(XmlError::InvalidXPath(String::from(xpath)));
    }
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut steps = Vec::new();

    while i < bytes.len() {
        let descendant = if s[i..].starts_with("//") {
            i += 2;
            true
        } else if bytes[i] == b'/' {
            i += 1;
            false
        } else if steps.is_empty() {
            false
        } else {
            return Err(XmlError::InvalidXPath(String::from(xpath)));
        };

        let tag_start = i;
        while i < bytes.len() && bytes[i] != b'/' && bytes[i] != b'[' {
            i += 1;
        }
        let tag = s[tag_start..i].trim().to_string();
        if tag.is_empty() {
            return Err(XmlError::InvalidXPath(String::from(xpath)));
        }

        let mut predicates = Vec::new();
        while i < bytes.len() && bytes[i] == b'[' {
            i += 1;
            let pred_start = i;
            let mut in_quote: Option<u8> = None;
            while i < bytes.len() {
                let b = bytes[i];
                if let Some(q) = in_quote {
                    if b == q {
                        in_quote = None;
                    }
                } else if b == b'\'' || b == b'"' {
                    in_quote = Some(b);
                } else if b == b']' {
                    break;
                }
                i += 1;
            }
            if i >= bytes.len() || bytes[i] != b']' {
                return Err(XmlError::InvalidXPath(String::from(xpath)));
            }
            let pred_str = s[pred_start..i].trim();
            i += 1;
            predicates.push(parse_xpath_predicate(pred_str)?);
        }

        steps.push(XPathStep {
            descendant,
            tag,
            predicates,
        });
    }

    Ok(steps)
}

fn parse_xpath_predicate(pred: &str) -> Result<XPathPredicate, XmlError> {
    if let Ok(idx) = pred.parse::<usize>() {
        return Ok(XPathPredicate::Index(idx));
    }
    if let Some(rest) = pred.strip_prefix('@') {
        if let Some(eq) = rest.find('=') {
            let attr = rest[..eq].trim().to_string();
            let val = strip_quotes(rest[eq + 1..].trim())?;
            return Ok(XPathPredicate::AttrEquals(attr, val));
        }
        return Ok(XPathPredicate::AttrExists(rest.trim().to_string()));
    }
    if let Some(rest) = pred.strip_prefix("text()")
        && let Some(after_eq) = rest.trim().strip_prefix('=')
    {
        let val = strip_quotes(after_eq.trim())?;
        return Ok(XPathPredicate::TextEquals(val));
    }
    Err(XmlError::InvalidXPath(String::from(pred)))
}

fn strip_quotes(s: &str) -> Result<String, XmlError> {
    if (s.starts_with('\'') && s.ends_with('\'')) || (s.starts_with('"') && s.ends_with('"')) {
        if s.len() >= 2 {
            return Ok(s[1..s.len() - 1].to_string());
        }
    }
    Err(XmlError::InvalidXPath(String::from(s)))
}

// ===========================================================================
// 2. urlmon.dll: MIME sniffer, URL parser, Security Zones, Download state machine
// ===========================================================================

/// Errors returned by `urlmon.dll` APIs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UrlMonError {
    InvalidUrl(String),
    Aborted,
    SourceNotFound(String),
}

/// Internet Explorer / `urlmon.dll` URL security zones (`URLZONE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrlZone {
    LocalMachine = 0,
    Intranet = 1,
    Trusted = 2,
    Internet = 3,
    Untrusted = 4,
}

/// Actions for `CoInternetParseUrl` (`PARSEACTION`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseAction {
    ParseCanonicalize,
    ParseFriendly,
    ParseSecurityUrl,
    ParseRootDocument,
    ParseDocument,
    ParseAnchor,
    ParseEncode,
    ParseDecode,
    ParsePathFromUrl,
    ParseUrlFromPath,
    ParseSchema,
    ParseSite,
    ParseDomain,
    ParseLocation,
}

/// `BINDSTATUS` progress notifications delivered to `IBindStatusCallback`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BindStatus {
    FindingResource = 1,
    Connecting = 2,
    Redirecting = 3,
    BeginDownloadData = 4,
    DownloadingData = 5,
    EndDownloadData = 6,
    MimeTypeAvailable = 13,
    CacheFilenameAvailable = 14,
}

/// Callback interface mirroring `IBindStatusCallback`.
pub trait IBindStatusCallback {
    fn on_start_binding(&mut self, url: &str) -> bool {
        let _ = url;
        true
    }
    fn on_progress(
        &mut self,
        progress: usize,
        progress_max: usize,
        status: BindStatus,
        status_text: &str,
    ) -> bool {
        let _ = (progress, progress_max, status, status_text);
        true
    }
    fn on_data_available(&mut self, mime: &str, total_bytes: usize) {
        let _ = (mime, total_bytes);
    }
    fn on_stop_binding(&mut self, hresult: u32, error_text: Option<&str>) {
        let _ = (hresult, error_text);
    }
}

/// Default recording callback for inspecting `url_download_to_file` state transitions.
#[derive(Debug, Clone, Default)]
pub struct RecordingBindCallback {
    pub events: Vec<(BindStatus, usize, usize, String)>,
    pub mime: Option<String>,
    pub final_hresult: Option<u32>,
    pub abort_after_bytes: Option<usize>,
}

impl IBindStatusCallback for RecordingBindCallback {
    fn on_progress(
        &mut self,
        progress: usize,
        progress_max: usize,
        status: BindStatus,
        status_text: &str,
    ) -> bool {
        self.events
            .push((status, progress, progress_max, String::from(status_text)));
        if let Some(limit) = self.abort_after_bytes
            && progress >= limit
            && status == BindStatus::DownloadingData
        {
            return false;
        }
        true
    }

    fn on_data_available(&mut self, mime: &str, _total_bytes: usize) {
        self.mime = Some(String::from(mime));
    }

    fn on_stop_binding(&mut self, hresult: u32, _error_text: Option<&str>) {
        self.final_hresult = Some(hresult);
    }
}

/// `FindMimeFromData`: sniffs MIME type from payload magic bytes, URL extension,
/// and proposed MIME type (HTML, XML, PNG, JPEG, GIF, PDF, ZIP, PE, text, binary).
pub fn find_mime_from_data(
    url: Option<&str>,
    data: &[u8],
    proposed_mime: Option<&str>,
) -> String {
    // 1. Binary magic byte signatures take priority.
    if data.len() >= 8 && &data[..8] == b"\x89PNG\r\n\x1A\n" {
        return String::from("image/png");
    }
    if data.len() >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
        return String::from("image/jpeg");
    }
    if data.len() >= 6 && (&data[..6] == b"GIF87a" || &data[..6] == b"GIF89a") {
        return String::from("image/gif");
    }
    if data.len() >= 5 && &data[..5] == b"%PDF-" {
        return String::from("application/pdf");
    }
    if data.len() >= 4 && (&data[..4] == b"PK\x03\x04" || &data[..4] == b"PK\x05\x06") {
        return String::from("application/zip");
    }
    if data.len() >= 2 && &data[..2] == b"MZ" {
        return String::from("application/x-msdownload");
    }

    // 2. Text/markup sniffing on leading non-whitespace slice.
    let sample_len = data.len().min(512);
    let sample = &data[..sample_len];
    if let Ok(text) = std::str::from_utf8(sample) {
        let trimmed = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}');
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("<!doctype html")
            || lower.starts_with("<html")
            || lower.starts_with("<head")
            || lower.starts_with("<body")
            || lower.starts_with("<script")
            || lower.starts_with("<title")
        {
            return String::from("text/html");
        }
        if lower.starts_with("<?xml") || lower.starts_with("<svg") {
            return String::from("text/xml");
        }
    }

    // 3. Honor specific proposed MIME if not generic.
    if let Some(prop) = proposed_mime {
        let p = prop.trim();
        if !p.is_empty()
            && !p.eq_ignore_ascii_case("application/octet-stream")
            && !p.eq_ignore_ascii_case("text/plain")
        {
            return String::from(p);
        }
    }

    // 4. URL extension fallback.
    if let Some(u) = url {
        let path_part = u.split(['?', '#']).next().unwrap_or(u);
        if let Some(ext) = path_part.rsplit('.').next() {
            let mime = match ext.to_ascii_lowercase().as_str() {
                "htm" | "html" => Some("text/html"),
                "xml" | "xsl" => Some("text/xml"),
                "png" => Some("image/png"),
                "jpg" | "jpeg" => Some("image/jpeg"),
                "gif" => Some("image/gif"),
                "pdf" => Some("application/pdf"),
                "zip" => Some("application/zip"),
                "exe" | "dll" => Some("application/x-msdownload"),
                "txt" | "log" | "ini" => Some("text/plain"),
                "json" => Some("application/json"),
                "css" => Some("text/css"),
                "js" => Some("application/javascript"),
                _ => None,
            };
            if let Some(m) = mime {
                return String::from(m);
            }
        }
    }

    // 5. Distinguish plain text from arbitrary binary.
    if !data.is_empty() {
        let is_text = sample
            .iter()
            .all(|&b| b == b'\t' || b == b'\n' || b == b'\r' || (0x20..=0x7E).contains(&b));
        if is_text {
            return String::from("text/plain");
        }
    }

    String::from("application/octet-stream")
}

fn split_url(url: &str) -> Result<(&str, &str, &str, Option<&str>), UrlMonError> {
    let trimmed = url.trim();
    let Some(scheme_end) = trimmed.find("://") else {
        return Err(UrlMonError::InvalidUrl(String::from(url)));
    };
    let scheme = &trimmed[..scheme_end];
    let after_scheme = &trimmed[scheme_end + 3..];
    let (without_anchor, anchor) = match after_scheme.find('#') {
        Some(idx) => (&after_scheme[..idx], Some(&after_scheme[idx + 1..])),
        None => (after_scheme, None),
    };
    let (authority, path) = match without_anchor.find('/') {
        Some(idx) => (&without_anchor[..idx], &without_anchor[idx..]),
        None => (without_anchor, "/"),
    };
    Ok((scheme, authority, path, anchor))
}

/// `CoInternetParseUrl`: parses and transforms URLs according to `ParseAction`.
pub fn co_internet_parse_url(url: &str, action: ParseAction) -> Result<String, UrlMonError> {
    match action {
        ParseAction::ParseUrlFromPath => {
            let replaced = url.replace('\\', "/");
            if replaced.starts_with('/') {
                Ok(format!("file://{replaced}"))
            } else {
                Ok(format!("file:///{replaced}"))
            }
        }
        ParseAction::ParsePathFromUrl => {
            let stripped = url
                .strip_prefix("file:///")
                .or_else(|| url.strip_prefix("file://"))
                .ok_or_else(|| UrlMonError::InvalidUrl(String::from(url)))?;
            Ok(stripped.replace('/', "\\"))
        }
        ParseAction::ParseEncode => {
            let mut out = String::with_capacity(url.len());
            for b in url.bytes() {
                if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/' | b':' | b'?' | b'=' | b'&') {
                    out.push(b as char);
                } else {
                    out.push_str(&format!("%{b:02X}"));
                }
            }
            Ok(out)
        }
        ParseAction::ParseDecode => {
            let bytes = url.as_bytes();
            let mut out = Vec::with_capacity(bytes.len());
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'%' && i + 2 < bytes.len() {
                    if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3])
                        && let Ok(val) = u8::from_str_radix(hex, 16)
                    {
                        out.push(val);
                        i += 3;
                        continue;
                    }
                }
                out.push(bytes[i]);
                i += 1;
            }
            Ok(String::from_utf8_lossy(&out).into_owned())
        }
        _ => {
            let (scheme, authority, path, anchor) = split_url(url)?;
            let scheme_lower = scheme.to_ascii_lowercase();
            let host_only = authority
                .rsplit('@')
                .next()
                .unwrap_or(authority)
                .split(':')
                .next()
                .unwrap_or(authority);
            match action {
                ParseAction::ParseSchema => Ok(scheme_lower),
                ParseAction::ParseSite | ParseAction::ParseDomain => {
                    Ok(host_only.to_ascii_lowercase())
                }
                ParseAction::ParseRootDocument => {
                    Ok(format!("{scheme_lower}://{}/", authority.to_ascii_lowercase()))
                }
                ParseAction::ParseSecurityUrl => {
                    Ok(format!("{scheme_lower}:{}", host_only.to_ascii_lowercase()))
                }
                ParseAction::ParseAnchor | ParseAction::ParseLocation => {
                    Ok(anchor.map(|a| format!("#{a}")).unwrap_or_default())
                }
                ParseAction::ParseDocument => {
                    Ok(format!("{scheme_lower}://{authority}{path}"))
                }
                ParseAction::ParseCanonicalize | ParseAction::ParseFriendly => {
                    let mut canon = format!("{scheme_lower}://{}{path}", authority.to_ascii_lowercase());
                    if let Some(a) = anchor {
                        canon.push('#');
                        canon.push_str(a);
                    }
                    Ok(canon)
                }
                ParseAction::ParseEncode
                | ParseAction::ParseDecode
                | ParseAction::ParsePathFromUrl
                | ParseAction::ParseUrlFromPath => unreachable!(),
            }
        }
    }
}

/// `urlmon.dll` subsystem holding security zone policy, virtual download sources,
/// and cached files written by `url_download_to_file`.
#[derive(Debug, Clone, Default)]
pub struct UrlMon {
    trusted_hosts: Vec<String>,
    untrusted_hosts: Vec<String>,
    intranet_hosts: Vec<String>,
    virtual_resources: HashMap<String, (Vec<u8>, Option<String>)>,
    downloaded_files: HashMap<String, Vec<u8>>,
}

impl UrlMon {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_trusted_host(&mut self, host: &str) {
        self.trusted_hosts.push(host.to_ascii_lowercase());
    }

    pub fn add_untrusted_host(&mut self, host: &str) {
        self.untrusted_hosts.push(host.to_ascii_lowercase());
    }

    pub fn add_intranet_host(&mut self, host: &str) {
        self.intranet_hosts.push(host.to_ascii_lowercase());
    }

    /// Registers a mock/virtual resource payload served to `url_download_to_file`.
    pub fn register_resource(&mut self, url: &str, data: Vec<u8>, proposed_mime: Option<&str>) {
        self.virtual_resources
            .insert(String::from(url), (data, proposed_mime.map(String::from)));
    }

    /// Returns the bytes previously saved to `dest_path` by `url_download_to_file`.
    pub fn get_downloaded_file(&self, dest_path: &str) -> Option<&[u8]> {
        self.downloaded_files.get(dest_path).map(Vec::as_slice)
    }

    /// Classifies a URL into a Windows security zone (`URLZONE_*`).
    pub fn map_url_to_zone(&self, url: &str) -> UrlZone {
        let lower = url.trim().to_ascii_lowercase();
        if lower.starts_with("file://") || (lower.len() >= 2 && lower.as_bytes()[1] == b':') {
            return UrlZone::LocalMachine;
        }
        let Ok((_scheme, authority, _path, _anchor)) = split_url(url) else {
            return UrlZone::LocalMachine;
        };
        let host = authority
            .rsplit('@')
            .next()
            .unwrap_or(authority)
            .split(':')
            .next()
            .unwrap_or(authority)
            .to_ascii_lowercase();

        if self.untrusted_hosts.iter().any(|h| h == &host) {
            return UrlZone::Untrusted;
        }
        if self.trusted_hosts.iter().any(|h| h == &host) {
            return UrlZone::Trusted;
        }
        if host == "localhost"
            || host == "127.0.0.1"
            || host.starts_with("10.")
            || host.starts_with("192.168.")
            || !host.contains('.')
            || self.intranet_hosts.iter().any(|h| h == &host)
        {
            return UrlZone::Intranet;
        }
        UrlZone::Internet
    }

    /// `URLDownloadToFile`: drives an `IBindStatusCallback` state machine over a
    /// registered resource and writes the completed payload to `dest_path`.
    pub fn url_download_to_file<C: IBindStatusCallback>(
        &mut self,
        url: &str,
        dest_path: &str,
        chunk_size: usize,
        callback: &mut C,
    ) -> Result<String, UrlMonError> {
        if !callback.on_start_binding(url) {
            callback.on_stop_binding(0x8000_4004, Some("E_ABORT"));
            return Err(UrlMonError::Aborted);
        }

        let (payload, proposed_mime) = match self.virtual_resources.get(url) {
            Some((d, m)) => (d.clone(), m.clone()),
            None => {
                callback.on_stop_binding(0x800C_0005, Some("INET_E_RESOURCE_NOT_FOUND"));
                return Err(UrlMonError::SourceNotFound(String::from(url)));
            }
        };

        let host = co_internet_parse_url(url, ParseAction::ParseSite).unwrap_or_default();
        if !callback.on_progress(0, payload.len(), BindStatus::FindingResource, &host)
            || !callback.on_progress(0, payload.len(), BindStatus::Connecting, &host)
        {
            callback.on_stop_binding(0x8000_4004, Some("E_ABORT"));
            return Err(UrlMonError::Aborted);
        }

        let mime = find_mime_from_data(Some(url), &payload, proposed_mime.as_deref());
        let _ = callback.on_progress(0, payload.len(), BindStatus::MimeTypeAvailable, &mime);
        let _ = callback.on_progress(0, payload.len(), BindStatus::BeginDownloadData, url);

        let step = chunk_size.max(1);
        let mut downloaded = 0usize;
        while downloaded < payload.len() {
            downloaded = (downloaded + step).min(payload.len());
            if !callback.on_progress(downloaded, payload.len(), BindStatus::DownloadingData, url) {
                callback.on_stop_binding(0x8000_4004, Some("E_ABORT"));
                return Err(UrlMonError::Aborted);
            }
        }

        let _ = callback.on_progress(
            payload.len(),
            payload.len(),
            BindStatus::CacheFilenameAvailable,
            dest_path,
        );
        let _ = callback.on_progress(
            payload.len(),
            payload.len(),
            BindStatus::EndDownloadData,
            url,
        );
        callback.on_data_available(&mime, payload.len());
        self.downloaded_files.insert(String::from(dest_path), payload);
        callback.on_stop_binding(0, None);
        Ok(mime)
    }
}

// ===========================================================================
// 3. vcruntime140.dll: x64 .pdata / UNWIND_INFO + __C_specific_handler SEH
// ===========================================================================

// UNWIND_INFO flags.
pub const UNW_FLAG_NHANDLER: u8 = 0x00;
pub const UNW_FLAG_EHANDLER: u8 = 0x01;
pub const UNW_FLAG_UHANDLER: u8 = 0x02;
pub const UNW_FLAG_CHAININFO: u8 = 0x04;

// Exception flags.
pub const EXCEPTION_NONCONTINUABLE: u32 = 0x01;
pub const EXCEPTION_UNWINDING: u32 = 0x02;
pub const EXCEPTION_EXIT_UNWIND: u32 = 0x04;
pub const EXCEPTION_TARGET_UNWIND: u32 = 0x20;
pub const EXCEPTION_COLLIDED_UNWIND: u32 = 0x40;

// SEH filter return values.
pub const EXCEPTION_CONTINUE_EXECUTION: i32 = -1;
pub const EXCEPTION_CONTINUE_SEARCH: i32 = 0;
pub const EXCEPTION_EXECUTE_HANDLER: i32 = 1;

/// x64 `.pdata` `RUNTIME_FUNCTION` entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuntimeFunction {
    pub begin_address: u32,
    pub end_address: u32,
    pub unwind_info_address: u32,
}

/// x64 `UNWIND_CODE` operation kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnwindOpCode {
    PushNonVol = 0,
    AllocLarge = 1,
    AllocSmall = 2,
    SetFpReg = 3,
    SaveNonVol = 4,
    SaveNonVolFar = 5,
    SaveXmm128 = 8,
    SaveXmm128Far = 9,
    PushMachFrame = 10,
}

/// Decoded x64 unwind operation entry inside `UNWIND_INFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnwindCode {
    pub code_offset: u8,
    pub op: UnwindOpCode,
    pub op_info: u8,
    pub slot_value: u32,
}

/// `__C_specific_handler` scope table record (`C_SCOPE_TABLE_ENTRY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScopeRecord {
    pub begin_address: u32,
    pub end_address: u32,
    /// RVA of the filter function (for `__except`) or termination handler (for `__finally`),
    /// or `1` (`EXCEPTION_EXECUTE_HANDLER`) for a constant-1 `__except(1)` filter.
    pub handler_address: u32,
    /// Non-zero RVA of the `__except` handler block; `0` denotes a `__finally` block.
    pub jump_target: u32,
}

/// x64 `UNWIND_INFO` descriptor associated with a `RUNTIME_FUNCTION`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnwindInfo {
    pub version: u8,
    pub flags: u8,
    pub size_of_prolog: u8,
    pub frame_register: u8,
    pub frame_offset: u8,
    pub unwind_codes: Vec<UnwindCode>,
    pub exception_handler_rva: u32,
    pub scope_table: Vec<ScopeRecord>,
}

/// Exception disposition returned by `__C_specific_handler`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExceptionDisposition {
    ContinueExecution = 0,
    ContinueSearch = 1,
    NestedException = 2,
    CollidedUnwind = 3,
}

/// Windows `EXCEPTION_RECORD` passed to SEH filters and handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExceptionRecord {
    pub exception_code: u32,
    pub exception_flags: u32,
    pub exception_address: u64,
    pub parameters: Vec<u64>,
}

/// Simplified x64 CPU register context for virtual unwinding.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct X64Context {
    pub rip: u64,
    pub rsp: u64,
    pub rbp: u64,
    pub regs: [u64; 16],
    /// Simulated stack memory indexed by 8-byte aligned address.
    pub stack: BTreeMap<u64, u64>,
}

impl X64Context {
    pub fn push_u64(&mut self, value: u64) {
        self.rsp = self.rsp.wrapping_sub(8);
        self.stack.insert(self.rsp, value);
    }

    pub fn read_stack_u64(&self, addr: u64) -> u64 {
        self.stack.get(&addr).copied().unwrap_or(0)
    }
}

/// Outcome of a full SEH dispatch (`VcRuntimeSeh::dispatch_exception`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SehDispatchOutcome {
    /// A filter returned `EXCEPTION_CONTINUE_EXECUTION` (-1); execution resumes.
    ContinueExecution,
    /// A `__except` handler matched; all intervening `__finally` blocks executed and
    /// `context.rip` now points to `handler_rip`.
    Handled {
        handler_rip: u64,
        finally_handlers_run: Vec<u32>,
    },
    /// No handler claimed the exception across the entire call stack.
    Unhandled {
        finally_handlers_run: Vec<u32>,
    },
}

/// Result of a single `__C_specific_handler` invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpecificHandlerResult {
    pub disposition: ExceptionDisposition,
    pub target_rva: Option<u32>,
    pub finally_handlers_run: Vec<u32>,
}

/// Errors returned by `VcRuntimeSeh`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SehError {
    FunctionNotFound(u64),
    UnwindInfoNotFound(u32),
}

#[derive(Debug, Clone)]
struct ModulePdata {
    image_base: u64,
    image_size: u32,
    functions: Vec<RuntimeFunction>,
    unwind_infos: BTreeMap<u32, UnwindInfo>,
}

/// `vcruntime140.dll` x64 SEH / `.pdata` / `__C_specific_handler` runtime.
#[derive(Debug, Clone, Default)]
pub struct VcRuntimeSeh {
    modules: Vec<ModulePdata>,
}

impl VcRuntimeSeh {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a PE module's `.pdata` `RUNTIME_FUNCTION` table and `UNWIND_INFO` map.
    /// The `.pdata` table is sorted by `begin_address` for O(log N) binary search.
    pub fn add_function_table(
        &mut self,
        image_base: u64,
        image_size: u32,
        mut functions: Vec<RuntimeFunction>,
        unwind_infos: BTreeMap<u32, UnwindInfo>,
    ) {
        functions.sort_by_key(|f| f.begin_address);
        self.modules.push(ModulePdata {
            image_base,
            image_size,
            functions,
            unwind_infos,
        });
    }

    /// `RtlLookupFunctionEntry`: binary searches `.pdata` for the `RUNTIME_FUNCTION`
    /// covering `rip`.
    pub fn lookup_function_entry(&self, rip: u64) -> Option<(u64, &RuntimeFunction, &UnwindInfo)> {
        for m in &self.modules {
            if rip >= m.image_base && rip < m.image_base + u64::from(m.image_size) {
                let rva = (rip - m.image_base) as u32;
                let idx = m.functions.partition_point(|f| f.begin_address <= rva);
                if idx > 0 {
                    let func = &m.functions[idx - 1];
                    if rva >= func.begin_address && rva < func.end_address {
                        if let Some(info) = m.unwind_infos.get(&func.unwind_info_address) {
                            return Some((m.image_base, func, info));
                        }
                    }
                }
            }
        }
        None
    }

    /// `RtlVirtualUnwind`: applies `UNWIND_INFO` opcodes in reverse to restore
    /// caller `rsp`, `rbp`, non-volatile registers, and return `rip`.
    pub fn virtual_unwind(&self, ctx: &mut X64Context) -> Result<u64, SehError> {
        let (image_base, func, info) = self
            .lookup_function_entry(ctx.rip)
            .ok_or(SehError::FunctionNotFound(ctx.rip))?;
        let rva = (ctx.rip - image_base) as u32;
        let prolog_offset = rva.saturating_sub(func.begin_address);

        for code in &info.unwind_codes {
            if prolog_offset < u32::from(code.code_offset) {
                continue;
            }
            match code.op {
                UnwindOpCode::AllocSmall => {
                    let size = (u64::from(code.op_info) * 8) + 8;
                    ctx.rsp = ctx.rsp.wrapping_add(size);
                }
                UnwindOpCode::AllocLarge => {
                    ctx.rsp = ctx.rsp.wrapping_add(u64::from(code.slot_value));
                }
                UnwindOpCode::PushNonVol => {
                    let val = ctx.read_stack_u64(ctx.rsp);
                    ctx.rsp = ctx.rsp.wrapping_add(8);
                    let reg_idx = (code.op_info as usize) & 0x0F;
                    ctx.regs[reg_idx] = val;
                    if reg_idx == 5 {
                        ctx.rbp = val;
                    }
                }
                UnwindOpCode::SetFpReg => {
                    let fp_reg = (info.frame_register as usize) & 0x0F;
                    let fp_val = if fp_reg == 5 { ctx.rbp } else { ctx.regs[fp_reg] };
                    ctx.rsp = fp_val.wrapping_sub(u64::from(info.frame_offset) * 16);
                }
                UnwindOpCode::SaveNonVol | UnwindOpCode::SaveNonVolFar => {
                    let addr = ctx.rsp.wrapping_add(u64::from(code.slot_value));
                    let val = ctx.read_stack_u64(addr);
                    let reg_idx = (code.op_info as usize) & 0x0F;
                    ctx.regs[reg_idx] = val;
                    if reg_idx == 5 {
                        ctx.rbp = val;
                    }
                }
                UnwindOpCode::SaveXmm128
                | UnwindOpCode::SaveXmm128Far
                | UnwindOpCode::PushMachFrame => {}
            }
        }

        // Pop return address from stack.
        let ret_rip = ctx.read_stack_u64(ctx.rsp);
        ctx.rsp = ctx.rsp.wrapping_add(8);
        ctx.rip = ret_rip;
        Ok(ret_rip)
    }

    /// `__C_specific_handler`: evaluates a frame's scope table during either exception
    /// dispatch (`EXCEPTION_UNWINDING == 0`) or termination unwind (`EXCEPTION_UNWINDING != 0`).
    pub fn c_specific_handler<F, T>(
        &self,
        exception: &ExceptionRecord,
        image_base: u64,
        control_rva: u32,
        target_rva: Option<u32>,
        scope_table: &[ScopeRecord],
        mut eval_filter: F,
        mut run_finally: T,
    ) -> SpecificHandlerResult
    where
        F: FnMut(u32, &ExceptionRecord) -> i32,
        T: FnMut(u32, bool),
    {
        let is_unwinding = (exception.exception_flags & EXCEPTION_UNWINDING) != 0;
        let mut finally_run = Vec::new();

        if !is_unwinding {
            // Exception dispatch pass: evaluate `__except` filters whose range covers `control_rva`.
            for rec in scope_table {
                if control_rva >= rec.begin_address
                    && control_rva < rec.end_address
                    && rec.jump_target != 0
                {
                    let decision = if rec.handler_address == 1 {
                        EXCEPTION_EXECUTE_HANDLER
                    } else {
                        eval_filter(rec.handler_address, exception)
                    };
                    if decision < 0 {
                        return SpecificHandlerResult {
                            disposition: ExceptionDisposition::ContinueExecution,
                            target_rva: None,
                            finally_handlers_run: finally_run,
                        };
                    } else if decision > 0 {
                        return SpecificHandlerResult {
                            disposition: ExceptionDisposition::ContinueSearch,
                            target_rva: Some(rec.jump_target),
                            finally_handlers_run: finally_run,
                        };
                    }
                }
            }
            SpecificHandlerResult {
                disposition: ExceptionDisposition::ContinueSearch,
                target_rva: None,
                finally_handlers_run: finally_run,
            }
        } else {
            // Unwind pass: execute `__finally` termination handlers (`jump_target == 0`)
            // covering `control_rva` that do not also enclose `target_rva`.
            let _ = image_base;
            for rec in scope_table {
                if control_rva >= rec.begin_address
                    && control_rva < rec.end_address
                    && rec.jump_target == 0
                {
                    let target_inside = target_rva
                        .is_some_and(|t| t >= rec.begin_address && t < rec.end_address);
                    if !target_inside {
                        run_finally(rec.handler_address, true);
                        finally_run.push(rec.handler_address);
                    }
                }
            }
            SpecificHandlerResult {
                disposition: ExceptionDisposition::ContinueSearch,
                target_rva: None,
                finally_handlers_run: finally_run,
            }
        }
    }

    /// Full two-pass x64 SEH dispatcher:
    /// 1. Pass 1 walks frames via `.pdata` + `virtual_unwind` evaluating `__except` filters.
    /// 2. Pass 2 unwinds frames up to the winning handler, invoking every `__finally`
    ///    termination handler along the way, and transfers `ctx.rip` to `jump_target`.
    pub fn dispatch_exception<F, T>(
        &self,
        exception: &ExceptionRecord,
        ctx: &mut X64Context,
        mut eval_filter: F,
        mut run_finally: T,
    ) -> SehDispatchOutcome
    where
        F: FnMut(u32, &ExceptionRecord) -> i32,
        T: FnMut(u32, bool),
    {
        // Pass 1: search for a matching `__except` filter on a cloned context.
        let mut search_ctx = ctx.clone();
        let mut winning_frame_depth: Option<usize> = None;
        let mut winning_target_rip: Option<u64> = None;
        let mut depth = 0usize;

        while search_ctx.rip != 0 && depth < 64 {
            let Some((image_base, _func, info)) = self.lookup_function_entry(search_ctx.rip) else {
                break;
            };
            let control_rva = (search_ctx.rip - image_base) as u32;
            if (info.flags & UNW_FLAG_EHANDLER) != 0 && !info.scope_table.is_empty() {
                let res = self.c_specific_handler(
                    exception,
                    image_base,
                    control_rva,
                    None,
                    &info.scope_table,
                    &mut eval_filter,
                    |_, _| {},
                );
                if res.disposition == ExceptionDisposition::ContinueExecution {
                    return SehDispatchOutcome::ContinueExecution;
                }
                if let Some(target_rva) = res.target_rva {
                    winning_frame_depth = Some(depth);
                    winning_target_rip = Some(image_base + u64::from(target_rva));
                    break;
                }
            }
            if self.virtual_unwind(&mut search_ctx).is_err() {
                break;
            }
            depth += 1;
        }

        let Some(target_depth) = winning_frame_depth else {
            return SehDispatchOutcome::Unhandled {
                finally_handlers_run: Vec::new(),
            };
        };
        let handler_rip = winning_target_rip.unwrap();

        // Pass 2: unwind real `ctx` from depth 0..=target_depth, running `__finally` blocks.
        let mut unwind_exc = exception.clone();
        unwind_exc.exception_flags |= EXCEPTION_UNWINDING;
        let mut all_finally = Vec::new();

        for d in 0..=target_depth {
            let Some((image_base, _func, info)) = self.lookup_function_entry(ctx.rip) else {
                break;
            };
            let control_rva = (ctx.rip - image_base) as u32;
            let target_rva = if d == target_depth {
                Some((handler_rip - image_base) as u32)
            } else {
                None
            };
            if (info.flags & UNW_FLAG_UHANDLER) != 0 && !info.scope_table.is_empty() {
                let res = self.c_specific_handler(
                    &unwind_exc,
                    image_base,
                    control_rva,
                    target_rva,
                    &info.scope_table,
                    |_, _| EXCEPTION_CONTINUE_SEARCH,
                    &mut run_finally,
                );
                all_finally.extend(res.finally_handlers_run);
            }
            if d < target_depth && self.virtual_unwind(ctx).is_err() {
                break;
            }
        }

        ctx.rip = handler_rip;
        SehDispatchOutcome::Handled {
            handler_rip,
            finally_handlers_run: all_finally,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msxml6_dom_xpath_and_serialization() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!-- vibeOS manifest -->
<config version="2">
  <servers>
    <server env="dev" port="8080">dev.local</server>
    <server env="prod" port="443">prod.vibeos.example &amp; cdn</server>
  </servers>
  <notes><![CDATA[raw <tag> & text]]></notes>
</config>"#;

        let mut dom = XmlDom::new();
        dom.load_xml(xml).unwrap();
        let prod = dom
            .select_single_node("/config/servers/server[@env='prod']")
            .unwrap()
            .unwrap();
        assert_eq!(dom.attribute(prod, "port"), Some("443"));
        assert_eq!(dom.text_content(prod), "prod.vibeos.example & cdn");

        let all_servers = dom.select_nodes("//server").unwrap();
        assert_eq!(all_servers.len(), 2);

        let first = dom.select_single_node("//server[1]").unwrap().unwrap();
        assert_eq!(dom.attribute(first, "env"), Some("dev"));

        let notes = dom.select_single_node("/config/notes").unwrap().unwrap();
        assert_eq!(dom.text_content(notes), "raw <tag> & text");

        let serialized = dom.to_xml();
        assert!(serialized.contains("env=\"prod\""));
        assert!(serialized.contains("&amp; cdn"));
    }

    #[test]
    fn urlmon_mime_parse_zones_and_download_callback() {
        assert_eq!(
            find_mime_from_data(None, b"\x89PNG\r\n\x1A\nrest", None),
            "image/png"
        );
        assert_eq!(
            find_mime_from_data(None, b"\xFF\xD8\xFF\xE0jpeg", None),
            "image/jpeg"
        );
        assert_eq!(find_mime_from_data(None, b"GIF89a...", None), "image/gif");
        assert_eq!(
            find_mime_from_data(None, b"%PDF-1.7\n", None),
            "application/pdf"
        );
        assert_eq!(
            find_mime_from_data(None, b"PK\x03\x04zip", None),
            "application/zip"
        );
        assert_eq!(
            find_mime_from_data(None, b"MZ\x90\x00pe", None),
            "application/x-msdownload"
        );
        assert_eq!(
            find_mime_from_data(None, b"<!DOCTYPE html><html></html>", None),
            "text/html"
        );
        assert_eq!(
            find_mime_from_data(None, b"<?xml version=\"1.0\"?><a/>", None),
            "text/xml"
        );
        assert_eq!(
            find_mime_from_data(None, b"hello plain text", None),
            "text/plain"
        );

        assert_eq!(
            co_internet_parse_url("HTTPS://Example.COM/a/b#top", ParseAction::ParseSite).unwrap(),
            "example.com"
        );
        assert_eq!(
            co_internet_parse_url("HTTPS://Example.COM/a/b#top", ParseAction::ParseAnchor)
                .unwrap(),
            "#top"
        );
        assert_eq!(
            co_internet_parse_url("C:\\Windows\\win.ini", ParseAction::ParseUrlFromPath).unwrap(),
            "file:///C:/Windows/win.ini"
        );

        let mut um = UrlMon::new();
        assert_eq!(
            um.map_url_to_zone("file:///C:/test.html"),
            UrlZone::LocalMachine
        );
        assert_eq!(um.map_url_to_zone("http://intranet/portal"), UrlZone::Intranet);
        assert_eq!(
            um.map_url_to_zone("https://example.org/file.zip"),
            UrlZone::Internet
        );

        let payload = b"PK\x03\x04sample-archive-bytes".to_vec();
        um.register_resource("https://example.org/pkg.zip", payload.clone(), None);
        let mut cb = RecordingBindCallback::default();
        let mime = um
            .url_download_to_file("https://example.org/pkg.zip", "C:\\temp\\pkg.zip", 8, &mut cb)
            .unwrap();
        assert_eq!(mime, "application/zip");
        assert_eq!(cb.final_hresult, Some(0));
        assert_eq!(um.get_downloaded_file("C:\\temp\\pkg.zip"), Some(payload.as_slice()));
    }

    #[test]
    fn vcruntime140_pdata_seh_except_and_finally_unwind() {
        let base = 0x0000_7FF7_0000_0000u64;
        let mut seh = VcRuntimeSeh::new();

        // Outer function: [0x1000..0x1200) has __try/__except catching access violation at 0x1150.
        // Inner function: [0x2000..0x2100) has __try/__finally cleanup at 0x20C0.
        let funcs = vec![
            RuntimeFunction {
                begin_address: 0x2000,
                end_address: 0x2100,
                unwind_info_address: 0x5020,
            },
            RuntimeFunction {
                begin_address: 0x1000,
                end_address: 0x1200,
                unwind_info_address: 0x5000,
            },
        ];

        let mut infos = BTreeMap::new();
        infos.insert(
            0x5000,
            UnwindInfo {
                version: 1,
                flags: UNW_FLAG_EHANDLER | UNW_FLAG_UHANDLER,
                size_of_prolog: 4,
                frame_register: 0,
                frame_offset: 0,
                unwind_codes: vec![UnwindCode {
                    code_offset: 4,
                    op: UnwindOpCode::AllocSmall,
                    op_info: 3, // 32 bytes
                    slot_value: 0,
                }],
                exception_handler_rva: 0x9000,
                scope_table: vec![ScopeRecord {
                    begin_address: 0x1020,
                    end_address: 0x1100,
                    handler_address: 0x1120, // filter RVA
                    jump_target: 0x1150,     // __except block RVA
                }],
            },
        );
        infos.insert(
            0x5020,
            UnwindInfo {
                version: 1,
                flags: UNW_FLAG_UHANDLER,
                size_of_prolog: 4,
                frame_register: 0,
                frame_offset: 0,
                unwind_codes: vec![UnwindCode {
                    code_offset: 4,
                    op: UnwindOpCode::AllocSmall,
                    op_info: 3, // 32 bytes
                    slot_value: 0,
                }],
                exception_handler_rva: 0x9000,
                scope_table: vec![ScopeRecord {
                    begin_address: 0x2010,
                    end_address: 0x20B0,
                    handler_address: 0x20C0, // __finally handler RVA
                    jump_target: 0,
                }],
            },
        );

        seh.add_function_table(base, 0x10000, funcs, infos);

        // Build call stack: outer (0x1050) called inner (0x2050).
        let mut ctx = X64Context {
            rsp: 0x0000_0000_0010_0100,
            ..X64Context::default()
        };
        ctx.push_u64(0); // outer return address
        ctx.rsp -= 32; // outer AllocSmall(32)
        ctx.push_u64(base + 0x1050); // inner return address into outer's __try
        ctx.rsp -= 32; // inner AllocSmall(32)
        ctx.rip = base + 0x2050; // fault inside inner's __try

        let exc = ExceptionRecord {
            exception_code: 0xC000_0005, // STATUS_ACCESS_VIOLATION
            exception_flags: 0,
            exception_address: ctx.rip,
            parameters: vec![0, 0],
        };

        let mut finally_called = Vec::new();
        let outcome = seh.dispatch_exception(
            &exc,
            &mut ctx,
            |filter_rva, rec| {
                if filter_rva == 0x1120 && rec.exception_code == 0xC000_0005 {
                    EXCEPTION_EXECUTE_HANDLER
                } else {
                    EXCEPTION_CONTINUE_SEARCH
                }
            },
            |finally_rva, abnormal| {
                assert!(abnormal);
                finally_called.push(finally_rva);
            },
        );

        assert_eq!(
            outcome,
            SehDispatchOutcome::Handled {
                handler_rip: base + 0x1150,
                finally_handlers_run: vec![0x20C0],
            }
        );
        assert_eq!(ctx.rip, base + 0x1150);
        assert_eq!(finally_called, vec![0x20C0]);
    }
}
