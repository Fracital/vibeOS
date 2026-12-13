//! Zero-dependency Rust implementation of MSXML (`msxml3.dll`, `msxml6.dll`),
//! Windows Scripting Runtime (`scrrun.dll`), VBScript/JScript (`vbscript.dll`,
//! `jscript.dll`), and IDispatchEx (`dispex.dll`).

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// MSXML 3.0 / 6.0 DOMDocument + XPath subset (msxml3.dll, msxml6.dll)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsXmlVersion {
    MsXml3,
    MsXml6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub usize);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlNodeKind {
    Document,
    Element,
    Text,
    Comment,
    CData,
    ProcessingInstruction,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlAttribute {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlNode {
    pub id: NodeId,
    pub kind: XmlNodeKind,
    pub name: String,
    pub value: String,
    pub attributes: Vec<XmlAttribute>,
    pub parent: Option<NodeId>,
    pub children: Vec<NodeId>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlParseError {
    pub message: String,
    pub line: usize,
    pub column: usize,
}

impl std::fmt::Display for XmlParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "XML parse error at line {}, column {}: {}",
            self.line, self.column, self.message
        )
    }
}

impl std::error::Error for XmlParseError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XPathError {
    EmptyExpression,
    SyntaxError(String),
    InvalidNode(NodeId),
}

impl std::fmt::Display for XPathError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            XPathError::EmptyExpression => write!(f, "empty XPath expression"),
            XPathError::SyntaxError(msg) => write!(f, "XPath syntax error: {}", msg),
            XPathError::InvalidNode(id) => write!(f, "invalid XML node id {}", id.0),
        }
    }
}

impl std::error::Error for XPathError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XPathValue {
    Node(NodeId),
    Text(String),
    Attribute { owner: NodeId, name: String, value: String },
}

#[derive(Debug, Clone)]
pub struct MsXmlDom {
    pub version: MsXmlVersion,
    pub async_load: bool,
    pub resolve_externals: bool,
    pub preserve_whitespace: bool,
    nodes: Vec<XmlNode>,
    root: NodeId,
    last_error: Option<XmlParseError>,
}

impl Default for MsXmlDom {
    fn default() -> Self {
        Self::new(MsXmlVersion::MsXml6)
    }
}

impl MsXmlDom {
    pub fn new(version: MsXmlVersion) -> Self {
        let root = XmlNode {
            id: NodeId(0),
            kind: XmlNodeKind::Document,
            name: "#document".to_string(),
            value: String::new(),
            attributes: Vec::new(),
            parent: None,
            children: Vec::new(),
        };
        Self {
            version,
            async_load: false,
            resolve_externals: false,
            preserve_whitespace: false,
            nodes: vec![root],
            root: NodeId(0),
            last_error: None,
        }
    }

    pub fn root(&self) -> NodeId {
        self.root
    }

    pub fn last_error(&self) -> Option<&XmlParseError> {
        self.last_error.as_ref()
    }

    pub fn node(&self, id: NodeId) -> Option<&XmlNode> {
        self.nodes.get(id.0)
    }

    pub fn document_element(&self) -> Option<NodeId> {
        let doc = self.node(self.root)?;
        doc.children
            .iter()
            .copied()
            .find(|&cid| self.node(cid).is_some_and(|n| n.kind == XmlNodeKind::Element))
    }

    pub fn load_xml(&mut self, xml: &str) -> Result<(), XmlParseError> {
        self.nodes.clear();
        self.nodes.push(XmlNode {
            id: NodeId(0),
            kind: XmlNodeKind::Document,
            name: "#document".to_string(),
            value: String::new(),
            attributes: Vec::new(),
            parent: None,
            children: Vec::new(),
        });
        self.root = NodeId(0);
        self.last_error = None;

        let mut parser = XmlParser::new(xml, self);
        match parser.parse_document() {
            Ok(()) => Ok(()),
            Err(err) => {
                self.last_error = Some(err.clone());
                Err(err)
            }
        }
    }

    fn alloc_node(&mut self, kind: XmlNodeKind, name: String, value: String) -> NodeId {
        let id = NodeId(self.nodes.len());
        self.nodes.push(XmlNode {
            id,
            kind,
            name,
            value,
            attributes: Vec::new(),
            parent: None,
            children: Vec::new(),
        });
        id
    }

    pub fn create_element(&mut self, tag: &str) -> NodeId {
        self.alloc_node(XmlNodeKind::Element, tag.to_string(), String::new())
    }

    pub fn create_text_node(&mut self, text: &str) -> NodeId {
        self.alloc_node(XmlNodeKind::Text, "#text".to_string(), text.to_string())
    }

    pub fn create_comment(&mut self, comment: &str) -> NodeId {
        self.alloc_node(
            XmlNodeKind::Comment,
            "#comment".to_string(),
            comment.to_string(),
        )
    }

    pub fn create_cdata_section(&mut self, data: &str) -> NodeId {
        self.alloc_node(
            XmlNodeKind::CData,
            "#cdata-section".to_string(),
            data.to_string(),
        )
    }

    pub fn create_processing_instruction(&mut self, target: &str, data: &str) -> NodeId {
        self.alloc_node(
            XmlNodeKind::ProcessingInstruction,
            target.to_string(),
            data.to_string(),
        )
    }

    pub fn append_child(&mut self, parent: NodeId, child: NodeId) -> bool {
        if parent.0 >= self.nodes.len() || child.0 >= self.nodes.len() || parent == child {
            return false;
        }
        if let Some(old_parent) = self.nodes[child.0].parent {
            self.nodes[old_parent.0].children.retain(|&c| c != child);
        }
        self.nodes[child.0].parent = Some(parent);
        self.nodes[parent.0].children.push(child);
        true
    }

    pub fn remove_child(&mut self, parent: NodeId, child: NodeId) -> bool {
        if parent.0 >= self.nodes.len() || child.0 >= self.nodes.len() {
            return false;
        }
        let before = self.nodes[parent.0].children.len();
        self.nodes[parent.0].children.retain(|&c| c != child);
        if self.nodes[parent.0].children.len() < before {
            self.nodes[child.0].parent = None;
            true
        } else {
            false
        }
    }

    pub fn set_attribute(&mut self, elem: NodeId, name: &str, value: &str) -> bool {
        let Some(node) = self.nodes.get_mut(elem.0) else {
            return false;
        };
        if node.kind != XmlNodeKind::Element {
            return false;
        }
        if let Some(attr) = node.attributes.iter_mut().find(|a| a.name == name) {
            attr.value = value.to_string();
        } else {
            node.attributes.push(XmlAttribute {
                name: name.to_string(),
                value: value.to_string(),
            });
        }
        true
    }

    pub fn get_attribute(&self, elem: NodeId, name: &str) -> Option<&str> {
        let node = self.node(elem)?;
        node.attributes
            .iter()
            .find(|a| a.name == name)
            .map(|a| a.value.as_str())
    }

    pub fn remove_attribute(&mut self, elem: NodeId, name: &str) -> bool {
        let Some(node) = self.nodes.get_mut(elem.0) else {
            return false;
        };
        let before = node.attributes.len();
        node.attributes.retain(|a| a.name != name);
        node.attributes.len() < before
    }

    pub fn text_content(&self, id: NodeId) -> String {
        let mut out = String::new();
        self.collect_text(id, &mut out);
        out
    }

    fn collect_text(&self, id: NodeId, out: &mut String) {
        let Some(node) = self.node(id) else {
            return;
        };
        match node.kind {
            XmlNodeKind::Text | XmlNodeKind::CData => out.push_str(&node.value),
            XmlNodeKind::Document | XmlNodeKind::Element => {
                for &child in &node.children {
                    self.collect_text(child, out);
                }
            }
            XmlNodeKind::Comment | XmlNodeKind::ProcessingInstruction => {}
        }
    }

    pub fn get_elements_by_tag_name(&self, tag: &str) -> Vec<NodeId> {
        let mut results = Vec::new();
        self.collect_by_tag(self.root, tag, &mut results);
        results
    }

    fn collect_by_tag(&self, id: NodeId, tag: &str, out: &mut Vec<NodeId>) {
        let Some(node) = self.node(id) else {
            return;
        };
        if node.kind == XmlNodeKind::Element && (tag == "*" || node.name == tag) {
            out.push(id);
        }
        for &child in &node.children {
            self.collect_by_tag(child, tag, out);
        }
    }

    pub fn to_xml(&self) -> String {
        let mut out = String::new();
        self.serialize_node(self.root, &mut out);
        out
    }

    fn serialize_node(&self, id: NodeId, out: &mut String) {
        let Some(node) = self.node(id) else {
            return;
        };
        match node.kind {
            XmlNodeKind::Document => {
                for &child in &node.children {
                    self.serialize_node(child, out);
                }
            }
            XmlNodeKind::ProcessingInstruction => {
                out.push_str("<?");
                out.push_str(&node.name);
                if !node.value.is_empty() {
                    out.push(' ');
                    out.push_str(&node.value);
                }
                out.push_str("?>");
            }
            XmlNodeKind::Comment => {
                out.push_str("<!--");
                out.push_str(&node.value);
                out.push_str("-->");
            }
            XmlNodeKind::CData => {
                out.push_str("<![CDATA[");
                out.push_str(&node.value);
                out.push_str("]]>");
            }
            XmlNodeKind::Text => {
                escape_xml_text(&node.value, out);
            }
            XmlNodeKind::Element => {
                out.push('<');
                out.push_str(&node.name);
                for attr in &node.attributes {
                    out.push(' ');
                    out.push_str(&attr.name);
                    out.push_str("=\"");
                    escape_xml_attr(&attr.value, out);
                    out.push('"');
                }
                if node.children.is_empty() {
                    out.push_str("/>");
                } else {
                    out.push('>');
                    for &child in &node.children {
                        self.serialize_node(child, out);
                    }
                    out.push_str("</");
                    out.push_str(&node.name);
                    out.push('>');
                }
            }
        }
    }

    pub fn select_nodes(&self, xpath: &str) -> Result<Vec<NodeId>, XPathError> {
        self.select_nodes_from(self.root, xpath)
    }

    pub fn select_single_node(&self, xpath: &str) -> Result<Option<NodeId>, XPathError> {
        Ok(self.select_nodes(xpath)?.into_iter().next())
    }

    pub fn select_nodes_from(&self, context: NodeId, xpath: &str) -> Result<Vec<NodeId>, XPathError> {
        let values = self.evaluate_xpath(context, xpath)?;
        let mut nodes = Vec::new();
        for v in values {
            if let XPathValue::Node(id) = v {
                nodes.push(id);
            }
        }
        Ok(nodes)
    }

    pub fn select_values(&self, xpath: &str) -> Result<Vec<String>, XPathError> {
        let values = self.evaluate_xpath(self.root, xpath)?;
        let mut out = Vec::new();
        for v in values {
            match v {
                XPathValue::Node(id) => out.push(self.text_content(id)),
                XPathValue::Text(s) => out.push(s),
                XPathValue::Attribute { value, .. } => out.push(value),
            }
        }
        Ok(out)
    }

    pub fn evaluate_xpath(
        &self,
        context: NodeId,
        xpath: &str,
    ) -> Result<Vec<XPathValue>, XPathError> {
        if context.0 >= self.nodes.len() {
            return Err(XPathError::InvalidNode(context));
        }
        let expr = xpath.trim();
        if expr.is_empty() {
            return Err(XPathError::EmptyExpression);
        }

        let steps = parse_xpath(expr)?;
        let start_node = if expr.starts_with('/') {
            self.root
        } else {
            context
        };

        let mut current: Vec<XPathValue> = vec![XPathValue::Node(start_node)];

        for step in steps {
            let mut next: Vec<XPathValue> = Vec::new();
            for item in current {
                let XPathValue::Node(node_id) = item else {
                    continue;
                };
                match &step.test {
                    XPathNodeTest::SelfNode => {
                        next.push(XPathValue::Node(node_id));
                    }
                    XPathNodeTest::ParentNode => {
                        if let Some(p) = self.node(node_id).and_then(|n| n.parent) {
                            next.push(XPathValue::Node(p));
                        }
                    }
                    XPathNodeTest::TextFn => {
                        let candidates = if step.descendant {
                            self.descendants(node_id)
                        } else {
                            self.node(node_id)
                                .map(|n| n.children.clone())
                                .unwrap_or_default()
                        };
                        for cid in candidates {
                            if let Some(cn) = self.node(cid)
                                && (cn.kind == XmlNodeKind::Text || cn.kind == XmlNodeKind::CData)
                            {
                                next.push(XPathValue::Text(cn.value.clone()));
                            }
                        }
                    }
                    XPathNodeTest::Attribute(attr_name) => {
                        let candidates = if step.descendant {
                            let mut d = vec![node_id];
                            d.extend(self.descendants(node_id));
                            d
                        } else {
                            vec![node_id]
                        };
                        for cid in candidates {
                            if let Some(val) = self.get_attribute(cid, attr_name) {
                                next.push(XPathValue::Attribute {
                                    owner: cid,
                                    name: attr_name.clone(),
                                    value: val.to_string(),
                                });
                            }
                        }
                    }
                    XPathNodeTest::Name(tag) => {
                        let candidates = if step.descendant {
                            self.descendants(node_id)
                        } else {
                            self.node(node_id)
                                .map(|n| n.children.clone())
                                .unwrap_or_default()
                        };
                        let mut matched: Vec<NodeId> = candidates
                            .into_iter()
                            .filter(|&cid| {
                                self.node(cid).is_some_and(|n| {
                                    n.kind == XmlNodeKind::Element
                                        && (tag == "*" || n.name == *tag)
                                })
                            })
                            .collect();

                        for pred in &step.predicates {
                            matched = self.apply_predicate(matched, pred);
                        }
                        for cid in matched {
                            next.push(XPathValue::Node(cid));
                        }
                    }
                }
            }
            // Deduplicate node results while preserving document order.
            let mut deduped = Vec::with_capacity(next.len());
            for val in next {
                if !deduped.contains(&val) {
                    deduped.push(val);
                }
            }
            current = deduped;
        }

        Ok(current)
    }

    fn descendants(&self, id: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        self.collect_descendants(id, &mut out);
        out
    }

    fn collect_descendants(&self, id: NodeId, out: &mut Vec<NodeId>) {
        if let Some(node) = self.node(id) {
            for &child in &node.children {
                out.push(child);
                self.collect_descendants(child, out);
            }
        }
    }

    fn apply_predicate(&self, nodes: Vec<NodeId>, pred: &XPathPredicate) -> Vec<NodeId> {
        match pred {
            XPathPredicate::AttrEquals { name, value } => nodes
                .into_iter()
                .filter(|&id| self.get_attribute(id, name) == Some(value.as_str()))
                .collect(),
            XPathPredicate::AttrExists(name) => nodes
                .into_iter()
                .filter(|&id| self.get_attribute(id, name).is_some())
                .collect(),
            XPathPredicate::TextEquals(expected) => nodes
                .into_iter()
                .filter(|&id| self.text_content(id) == *expected)
                .collect(),
            XPathPredicate::Index(idx) => {
                if *idx == 0 {
                    Vec::new()
                } else {
                    nodes.into_iter().nth(*idx - 1).into_iter().collect()
                }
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

fn decode_xml_entities(input: &str) -> Result<String, String> {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '&' {
            out.push(ch);
            continue;
        }
        let mut entity = String::new();
        let mut closed = false;
        for ec in chars.by_ref() {
            if ec == ';' {
                closed = true;
                break;
            }
            entity.push(ec);
        }
        if !closed {
            return Err(format!("unterminated entity '&{}'", entity));
        }
        match entity.as_str() {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            s if s.starts_with("#x") || s.starts_with("#X") => {
                let code = u32::from_str_radix(&s[2..], 16)
                    .map_err(|_| format!("invalid hex character reference '&{};'", s))?;
                let decoded = char::from_u32(code)
                    .ok_or_else(|| format!("invalid unicode scalar in '&{};'", s))?;
                out.push(decoded);
            }
            s if s.starts_with('#') => {
                let code = s[1..]
                    .parse::<u32>()
                    .map_err(|_| format!("invalid decimal character reference '&{};'", s))?;
                let decoded = char::from_u32(code)
                    .ok_or_else(|| format!("invalid unicode scalar in '&{};'", s))?;
                out.push(decoded);
            }
            other => return Err(format!("unknown XML entity '&{};'", other)),
        }
    }
    Ok(out)
}

struct XmlParser<'a> {
    src: &'a [u8],
    pos: usize,
    line: usize,
    col: usize,
    dom: &'a mut MsXmlDom,
}

impl<'a> XmlParser<'a> {
    fn new(xml: &'a str, dom: &'a mut MsXmlDom) -> Self {
        Self {
            src: xml.as_bytes(),
            pos: 0,
            line: 1,
            col: 1,
            dom,
        }
    }

    fn err(&self, msg: impl Into<String>) -> XmlParseError {
        XmlParseError {
            message: msg.into(),
            line: self.line,
            column: self.col,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn starts_with(&self, pat: &str) -> bool {
        self.src[self.pos..].starts_with(pat.as_bytes())
    }

    fn advance(&mut self, n: usize) {
        for _ in 0..n {
            if let Some(&b) = self.src.get(self.pos) {
                self.pos += 1;
                if b == b'\n' {
                    self.line += 1;
                    self.col = 1;
                } else {
                    self.col += 1;
                }
            }
        }
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.advance(1);
            } else {
                break;
            }
        }
    }

    fn parse_document(&mut self) -> Result<(), XmlParseError> {
        // Strip UTF-8 BOM if present.
        if self.src.starts_with(&[0xEF, 0xBB, 0xBF]) {
            self.pos += 3;
        }

        let root = self.dom.root();
        let mut root_elements = 0usize;

        while self.pos < self.src.len() {
            self.skip_ws();
            if self.pos >= self.src.len() {
                break;
            }
            if self.starts_with("<?") {
                let pi = self.parse_pi()?;
                self.dom.append_child(root, pi);
            } else if self.starts_with("<!--") {
                let comment = self.parse_comment()?;
                self.dom.append_child(root, comment);
            } else if self.starts_with("<!DOCTYPE") {
                self.skip_doctype()?;
            } else if self.peek() == Some(b'<') {
                if self.starts_with("</") {
                    return Err(self.err("unexpected closing tag at document root"));
                }
                root_elements += 1;
                if root_elements > 1 {
                    return Err(self.err("multiple root elements in XML document"));
                }
                let elem = self.parse_element()?;
                self.dom.append_child(root, elem);
            } else {
                return Err(self.err("unexpected character data outside root element"));
            }
        }

        if root_elements == 0 {
            return Err(self.err("XML document has no root element"));
        }
        Ok(())
    }

    fn skip_doctype(&mut self) -> Result<(), XmlParseError> {
        self.advance("<!DOCTYPE".len());
        let mut depth = 1usize;
        while self.pos < self.src.len() && depth > 0 {
            match self.peek() {
                Some(b'<') => {
                    depth += 1;
                    self.advance(1);
                }
                Some(b'>') => {
                    depth -= 1;
                    self.advance(1);
                }
                _ => self.advance(1),
            }
        }
        if depth != 0 {
            return Err(self.err("unterminated DOCTYPE declaration"));
        }
        Ok(())
    }

    fn parse_pi(&mut self) -> Result<NodeId, XmlParseError> {
        self.advance(2); // "<?"
        let target = self.parse_name()?;
        self.skip_ws();
        let start = self.pos;
        while self.pos < self.src.len() && !self.starts_with("?>") {
            self.advance(1);
        }
        if !self.starts_with("?>") {
            return Err(self.err("unterminated processing instruction"));
        }
        let data = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.err("invalid UTF-8 in processing instruction"))?
            .trim()
            .to_string();
        self.advance(2);
        Ok(self.dom.create_processing_instruction(&target, &data))
    }

    fn parse_comment(&mut self) -> Result<NodeId, XmlParseError> {
        self.advance(4); // "<!--"
        let start = self.pos;
        while self.pos < self.src.len() && !self.starts_with("-->") {
            self.advance(1);
        }
        if !self.starts_with("-->") {
            return Err(self.err("unterminated XML comment"));
        }
        let text = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.err("invalid UTF-8 in comment"))?
            .to_string();
        self.advance(3);
        Ok(self.dom.create_comment(&text))
    }

    fn parse_cdata(&mut self) -> Result<NodeId, XmlParseError> {
        self.advance(9); // "<![CDATA["
        let start = self.pos;
        while self.pos < self.src.len() && !self.starts_with("]]>") {
            self.advance(1);
        }
        if !self.starts_with("]]>") {
            return Err(self.err("unterminated CDATA section"));
        }
        let text = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.err("invalid UTF-8 in CDATA"))?
            .to_string();
        self.advance(3);
        Ok(self.dom.create_cdata_section(&text))
    }

    fn parse_name(&mut self) -> Result<String, XmlParseError> {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':' | b'.') {
                self.advance(1);
            } else {
                break;
            }
        }
        if self.pos == start {
            return Err(self.err("expected XML name"));
        }
        let name = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.err("invalid UTF-8 in name"))?;
        Ok(name.to_string())
    }

    fn parse_attr_value(&mut self) -> Result<String, XmlParseError> {
        let quote = match self.peek() {
            Some(b'"') | Some(b'\'') => {
                let q = self.peek().unwrap();
                self.advance(1);
                q
            }
            _ => return Err(self.err("expected quoted attribute value")),
        };
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b == quote {
                break;
            }
            if b == b'<' {
                return Err(self.err("'<' is not allowed in attribute value"));
            }
            self.advance(1);
        }
        if self.peek() != Some(quote) {
            return Err(self.err("unterminated attribute value"));
        }
        let raw = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.err("invalid UTF-8 in attribute value"))?;
        self.advance(1);
        decode_xml_entities(raw).map_err(|e| self.err(e))
    }

    fn parse_element(&mut self) -> Result<NodeId, XmlParseError> {
        self.advance(1); // '<'
        let tag = self.parse_name()?;
        let elem = self.dom.create_element(&tag);

        let mut seen_attrs: Vec<String> = Vec::new();
        loop {
            self.skip_ws();
            if self.starts_with("/>") {
                self.advance(2);
                return Ok(elem);
            }
            if self.peek() == Some(b'>') {
                self.advance(1);
                break;
            }
            if self.pos >= self.src.len() {
                return Err(self.err(format!("unterminated start tag <{}>", tag)));
            }
            let attr_name = self.parse_name()?;
            if seen_attrs.contains(&attr_name) {
                return Err(self.err(format!("duplicate attribute '{}'", attr_name)));
            }
            seen_attrs.push(attr_name.clone());
            self.skip_ws();
            if self.peek() != Some(b'=') {
                return Err(self.err(format!("expected '=' after attribute '{}'", attr_name)));
            }
            self.advance(1);
            self.skip_ws();
            let attr_val = self.parse_attr_value()?;
            self.dom.set_attribute(elem, &attr_name, &attr_val);
        }

        // Parse child nodes until matching closing tag.
        loop {
            if self.pos >= self.src.len() {
                return Err(self.err(format!("missing closing tag </{}>", tag)));
            }
            if self.starts_with("</") {
                self.advance(2);
                let close_tag = self.parse_name()?;
                self.skip_ws();
                if self.peek() != Some(b'>') {
                    return Err(self.err(format!("expected '>' in closing tag </{}>", close_tag)));
                }
                self.advance(1);
                if close_tag != tag {
                    return Err(self.err(format!(
                        "mismatched closing tag </{}> for <{}>",
                        close_tag, tag
                    )));
                }
                return Ok(elem);
            } else if self.starts_with("<!--") {
                let c = self.parse_comment()?;
                self.dom.append_child(elem, c);
            } else if self.starts_with("<![CDATA[") {
                let cd = self.parse_cdata()?;
                self.dom.append_child(elem, cd);
            } else if self.starts_with("<?") {
                let pi = self.parse_pi()?;
                self.dom.append_child(elem, pi);
            } else if self.peek() == Some(b'<') {
                let child = self.parse_element()?;
                self.dom.append_child(elem, child);
            } else {
                let start = self.pos;
                while self.pos < self.src.len() && self.peek() != Some(b'<') {
                    self.advance(1);
                }
                let raw = std::str::from_utf8(&self.src[start..self.pos])
                    .map_err(|_| self.err("invalid UTF-8 in text node"))?;
                let decoded = decode_xml_entities(raw).map_err(|e| self.err(e))?;
                if self.dom.preserve_whitespace || !decoded.trim().is_empty() {
                    let txt = self.dom.create_text_node(&decoded);
                    self.dom.append_child(elem, txt);
                }
            }
        }
    }
}

#[derive(Debug, Clone)]
struct XPathStep {
    descendant: bool,
    test: XPathNodeTest,
    predicates: Vec<XPathPredicate>,
}

#[derive(Debug, Clone)]
enum XPathNodeTest {
    Name(String),
    SelfNode,
    ParentNode,
    TextFn,
    Attribute(String),
}

#[derive(Debug, Clone)]
enum XPathPredicate {
    AttrEquals { name: String, value: String },
    AttrExists(String),
    TextEquals(String),
    Index(usize),
}

fn parse_xpath(expr: &str) -> Result<Vec<XPathStep>, XPathError> {
    let bytes = expr.as_bytes();
    let mut pos = 0usize;
    let mut steps = Vec::new();

    while pos < bytes.len() {
        let mut descendant = false;
        if bytes[pos] == b'/' {
            pos += 1;
            if pos < bytes.len() && bytes[pos] == b'/' {
                descendant = true;
                pos += 1;
            }
        }
        if pos >= bytes.len() {
            return Err(XPathError::SyntaxError("trailing '/' in XPath".to_string()));
        }

        let test = if bytes[pos] == b'@' {
            pos += 1;
            let start = pos;
            while pos < bytes.len()
                && (bytes[pos].is_ascii_alphanumeric()
                    || matches!(bytes[pos], b'_' | b'-' | b':' | b'.'))
            {
                pos += 1;
            }
            if pos == start {
                return Err(XPathError::SyntaxError(
                    "expected attribute name after '@'".to_string(),
                ));
            }
            XPathNodeTest::Attribute(expr[start..pos].to_string())
        } else if expr[pos..].starts_with("text()") {
            pos += "text()".len();
            XPathNodeTest::TextFn
        } else if expr[pos..].starts_with("..")
            && (pos + 2 == bytes.len() || bytes[pos + 2] == b'/')
        {
            pos += 2;
            XPathNodeTest::ParentNode
        } else if bytes[pos] == b'.' && (pos + 1 == bytes.len() || bytes[pos + 1] == b'/') {
            pos += 1;
            XPathNodeTest::SelfNode
        } else if bytes[pos] == b'*' {
            pos += 1;
            XPathNodeTest::Name("*".to_string())
        } else {
            let start = pos;
            while pos < bytes.len()
                && (bytes[pos].is_ascii_alphanumeric()
                    || matches!(bytes[pos], b'_' | b'-' | b':' | b'.'))
            {
                pos += 1;
            }
            if pos == start {
                return Err(XPathError::SyntaxError(format!(
                    "unexpected token at '{}'",
                    &expr[pos..]
                )));
            }
            XPathNodeTest::Name(expr[start..pos].to_string())
        };

        let mut predicates = Vec::new();
        while pos < bytes.len() && bytes[pos] == b'[' {
            pos += 1;
            let pred_start = pos;
            let mut in_quote: Option<u8> = None;
            while pos < bytes.len() {
                let b = bytes[pos];
                if let Some(q) = in_quote {
                    if b == q {
                        in_quote = None;
                    }
                } else if b == b'\'' || b == b'"' {
                    in_quote = Some(b);
                } else if b == b']' {
                    break;
                }
                pos += 1;
            }
            if pos >= bytes.len() || bytes[pos] != b']' {
                return Err(XPathError::SyntaxError(
                    "unterminated predicate '[...]'".to_string(),
                ));
            }
            let pred_str = expr[pred_start..pos].trim();
            pos += 1; // skip ']'
            predicates.push(parse_xpath_predicate(pred_str)?);
        }

        steps.push(XPathStep {
            descendant,
            test,
            predicates,
        });

        if pos < bytes.len() && bytes[pos] != b'/' {
            return Err(XPathError::SyntaxError(format!(
                "expected '/' at '{}'",
                &expr[pos..]
            )));
        }
    }

    Ok(steps)
}

fn parse_xpath_predicate(pred: &str) -> Result<XPathPredicate, XPathError> {
    if let Ok(idx) = pred.parse::<usize>() {
        return Ok(XPathPredicate::Index(idx));
    }
    if let Some(rest) = pred.strip_prefix('@') {
        if let Some(eq_pos) = rest.find('=') {
            let name = rest[..eq_pos].trim().to_string();
            let raw_val = rest[eq_pos + 1..].trim();
            let value = strip_quotes(raw_val)?;
            return Ok(XPathPredicate::AttrEquals { name, value });
        }
        return Ok(XPathPredicate::AttrExists(rest.trim().to_string()));
    }
    if let Some(rest) = pred.strip_prefix("text()") {
        let rest = rest.trim();
        if let Some(raw_val) = rest.strip_prefix('=') {
            let value = strip_quotes(raw_val.trim())?;
            return Ok(XPathPredicate::TextEquals(value));
        }
    }
    Err(XPathError::SyntaxError(format!(
        "unsupported predicate '[{}]'",
        pred
    )))
}

fn strip_quotes(s: &str) -> Result<String, XPathError> {
    if s.len() >= 2
        && ((s.starts_with('\'') && s.ends_with('\''))
            || (s.starts_with('"') && s.ends_with('"')))
    {
        Ok(s[1..s.len() - 1].to_string())
    } else {
        Err(XPathError::SyntaxError(format!(
            "expected quoted string in predicate, found '{}'",
            s
        )))
    }
}

// ---------------------------------------------------------------------------
// Scripting Runtime: scrrun.dll (FSO + Dictionary), dispex.dll (IDispatchEx),
// vbscript.dll & jscript.dll expression and statement evaluator
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum ScriptValue {
    Undefined,
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Object(usize),
}

impl ScriptValue {
    pub fn to_bool(&self) -> bool {
        match self {
            ScriptValue::Undefined | ScriptValue::Null => false,
            ScriptValue::Bool(b) => *b,
            ScriptValue::Int(i) => *i != 0,
            ScriptValue::Float(f) => *f != 0.0 && !f.is_nan(),
            ScriptValue::Str(s) => !s.is_empty(),
            ScriptValue::Object(_) => true,
        }
    }

    pub fn to_i64(&self) -> i64 {
        match self {
            ScriptValue::Int(i) => *i,
            ScriptValue::Float(f) => *f as i64,
            ScriptValue::Bool(b) => i64::from(*b),
            ScriptValue::Str(s) => s.trim().parse::<i64>().unwrap_or(0),
            _ => 0,
        }
    }

    pub fn to_f64(&self) -> f64 {
        match self {
            ScriptValue::Int(i) => *i as f64,
            ScriptValue::Float(f) => *f,
            ScriptValue::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            ScriptValue::Str(s) => s.trim().parse::<f64>().unwrap_or(0.0),
            _ => 0.0,
        }
    }

    pub fn to_string_value(&self) -> String {
        match self {
            ScriptValue::Undefined => "undefined".to_string(),
            ScriptValue::Null => "null".to_string(),
            ScriptValue::Bool(b) => {
                if *b {
                    "true".to_string()
                } else {
                    "false".to_string()
                }
            }
            ScriptValue::Int(i) => i.to_string(),
            ScriptValue::Float(f) => format!("{}", f),
            ScriptValue::Str(s) => s.clone(),
            ScriptValue::Object(id) => format!("[object #{}]", id),
        }
    }
}

// --- scrrun.dll: Scripting.Dictionary ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompareMode {
    BinaryCompare = 0,
    TextCompare = 1,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScrRunError {
    KeyAlreadyExists(String),
    KeyNotFound(String),
    FileNotFound(String),
    FileAlreadyExists(String),
    FolderNotFound(String),
    FolderAlreadyExists(String),
    InvalidStreamMode,
}

#[derive(Debug, Clone)]
pub struct ScriptingDictionary {
    compare_mode: CompareMode,
    entries: Vec<(String, ScriptValue)>,
}

impl Default for ScriptingDictionary {
    fn default() -> Self {
        Self::new(CompareMode::BinaryCompare)
    }
}

impl ScriptingDictionary {
    pub fn new(compare_mode: CompareMode) -> Self {
        Self {
            compare_mode,
            entries: Vec::new(),
        }
    }

    pub fn compare_mode(&self) -> CompareMode {
        self.compare_mode
    }

    pub fn set_compare_mode(&mut self, mode: CompareMode) -> bool {
        if self.entries.is_empty() {
            self.compare_mode = mode;
            true
        } else {
            false
        }
    }

    fn key_eq(&self, a: &str, b: &str) -> bool {
        match self.compare_mode {
            CompareMode::BinaryCompare => a == b,
            CompareMode::TextCompare => a.eq_ignore_ascii_case(b),
        }
    }

    fn find_index(&self, key: &str) -> Option<usize> {
        self.entries.iter().position(|(k, _)| self.key_eq(k, key))
    }

    pub fn add(&mut self, key: impl Into<String>, value: ScriptValue) -> Result<(), ScrRunError> {
        let key = key.into();
        if self.find_index(&key).is_some() {
            return Err(ScrRunError::KeyAlreadyExists(key));
        }
        self.entries.push((key, value));
        Ok(())
    }

    pub fn exists(&self, key: &str) -> bool {
        self.find_index(key).is_some()
    }

    pub fn item(&self, key: &str) -> Option<&ScriptValue> {
        self.find_index(key).map(|i| &self.entries[i].1)
    }

    pub fn set_item(&mut self, key: impl Into<String>, value: ScriptValue) {
        let key = key.into();
        if let Some(i) = self.find_index(&key) {
            self.entries[i].1 = value;
        } else {
            self.entries.push((key, value));
        }
    }

    pub fn set_key(&mut self, old_key: &str, new_key: impl Into<String>) -> Result<(), ScrRunError> {
        let new_key = new_key.into();
        let Some(idx) = self.find_index(old_key) else {
            return Err(ScrRunError::KeyNotFound(old_key.to_string()));
        };
        if let Some(conflict) = self.find_index(&new_key)
            && conflict != idx
        {
            return Err(ScrRunError::KeyAlreadyExists(new_key));
        }
        self.entries[idx].0 = new_key;
        Ok(())
    }

    pub fn remove(&mut self, key: &str) -> Result<ScriptValue, ScrRunError> {
        let Some(idx) = self.find_index(key) else {
            return Err(ScrRunError::KeyNotFound(key.to_string()));
        };
        Ok(self.entries.remove(idx).1)
    }

    pub fn remove_all(&mut self) {
        self.entries.clear();
    }

    pub fn count(&self) -> usize {
        self.entries.len()
    }

    pub fn keys(&self) -> Vec<String> {
        self.entries.iter().map(|(k, _)| k.clone()).collect()
    }

    pub fn items(&self) -> Vec<ScriptValue> {
        self.entries.iter().map(|(_, v)| v.clone()).collect()
    }
}

// --- scrrun.dll: Scripting.FileSystemObject ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IoMode {
    ForReading = 1,
    ForWriting = 2,
    ForAppending = 8,
}

#[derive(Debug, Clone)]
pub struct FileSystemObject {
    folders: BTreeMap<String, String>, // canonical lowercase -> display path
    files: BTreeMap<String, (String, String)>, // canonical lowercase -> (display path, content)
}

impl Default for FileSystemObject {
    fn default() -> Self {
        Self::new()
    }
}

impl FileSystemObject {
    pub fn new() -> Self {
        let mut fso = Self {
            folders: BTreeMap::new(),
            files: BTreeMap::new(),
        };
        let _ = fso.create_folder("C:\\");
        let _ = fso.create_folder("C:\\Windows");
        let _ = fso.create_folder("C:\\Windows\\Temp");
        fso
    }

    pub fn normalize_path(path: &str) -> String {
        let mut s = path.trim().replace('/', "\\");
        while s.contains("\\\\") {
            s = s.replace("\\\\", "\\");
        }
        if s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        s
    }

    fn canonical_key(path: &str) -> String {
        Self::normalize_path(path).to_ascii_lowercase()
    }

    pub fn drive_exists(&self, drive: &str) -> bool {
        let letter = drive
            .trim()
            .chars()
            .next()
            .map(|c| c.to_ascii_lowercase());
        let Some(ch) = letter else {
            return false;
        };
        let root = format!("{}:\\", ch);
        self.folders.contains_key(&root)
    }

    pub fn folder_exists(&self, path: &str) -> bool {
        self.folders.contains_key(&Self::canonical_key(path))
    }

    pub fn file_exists(&self, path: &str) -> bool {
        self.files.contains_key(&Self::canonical_key(path))
    }

    pub fn create_folder(&mut self, path: &str) -> Result<String, ScrRunError> {
        let norm = Self::normalize_path(path);
        let key = norm.to_ascii_lowercase();
        if self.folders.contains_key(&key) {
            return Err(ScrRunError::FolderAlreadyExists(norm));
        }
        self.folders.insert(key, norm.clone());
        Ok(norm)
    }

    pub fn delete_folder(&mut self, path: &str) -> Result<(), ScrRunError> {
        let key = Self::canonical_key(path);
        if !self.folders.contains_key(&key) {
            return Err(ScrRunError::FolderNotFound(path.to_string()));
        }
        let prefix = if key.ends_with('\\') {
            key.clone()
        } else {
            format!("{}\\", key)
        };
        self.folders.retain(|k, _| k != &key && !k.starts_with(&prefix));
        self.files.retain(|k, _| !k.starts_with(&prefix));
        Ok(())
    }

    pub fn create_text_file(
        &mut self,
        path: &str,
        overwrite: bool,
    ) -> Result<(), ScrRunError> {
        let norm = Self::normalize_path(path);
        let key = norm.to_ascii_lowercase();
        if !overwrite && self.files.contains_key(&key) {
            return Err(ScrRunError::FileAlreadyExists(norm));
        }
        self.files.insert(key, (norm, String::new()));
        Ok(())
    }

    pub fn write_text_file(
        &mut self,
        path: &str,
        content: &str,
        mode: IoMode,
    ) -> Result<(), ScrRunError> {
        let norm = Self::normalize_path(path);
        let key = norm.to_ascii_lowercase();
        match mode {
            IoMode::ForReading => Err(ScrRunError::InvalidStreamMode),
            IoMode::ForWriting => {
                self.files.insert(key, (norm, content.to_string()));
                Ok(())
            }
            IoMode::ForAppending => {
                if let Some((_, existing)) = self.files.get_mut(&key) {
                    existing.push_str(content);
                } else {
                    self.files.insert(key, (norm, content.to_string()));
                }
                Ok(())
            }
        }
    }

    pub fn read_all(&self, path: &str) -> Result<String, ScrRunError> {
        let key = Self::canonical_key(path);
        self.files
            .get(&key)
            .map(|(_, content)| content.clone())
            .ok_or_else(|| ScrRunError::FileNotFound(path.to_string()))
    }

    pub fn delete_file(&mut self, path: &str) -> Result<(), ScrRunError> {
        let key = Self::canonical_key(path);
        self.files
            .remove(&key)
            .map(|_| ())
            .ok_or_else(|| ScrRunError::FileNotFound(path.to_string()))
    }

    pub fn copy_file(
        &mut self,
        src: &str,
        dst: &str,
        overwrite: bool,
    ) -> Result<(), ScrRunError> {
        let content = self.read_all(src)?;
        let dst_norm = Self::normalize_path(dst);
        let dst_key = dst_norm.to_ascii_lowercase();
        if !overwrite && self.files.contains_key(&dst_key) {
            return Err(ScrRunError::FileAlreadyExists(dst_norm));
        }
        self.files.insert(dst_key, (dst_norm, content));
        Ok(())
    }

    pub fn move_file(&mut self, src: &str, dst: &str) -> Result<(), ScrRunError> {
        self.copy_file(src, dst, true)?;
        self.delete_file(src)
    }

    pub fn build_path(base: &str, name: &str) -> String {
        let base_norm = Self::normalize_path(base);
        let name_clean = name.trim_start_matches(['\\', '/']);
        if base_norm.ends_with('\\') {
            format!("{}{}", base_norm, name_clean)
        } else {
            format!("{}\\{}", base_norm, name_clean)
        }
    }

    pub fn get_file_name(path: &str) -> String {
        let norm = Self::normalize_path(path);
        norm.rsplit('\\').next().unwrap_or("").to_string()
    }

    pub fn get_extension_name(path: &str) -> String {
        let fname = Self::get_file_name(path);
        match fname.rfind('.') {
            Some(pos) if pos > 0 => fname[pos + 1..].to_string(),
            _ => String::new(),
        }
    }

    pub fn get_base_name(path: &str) -> String {
        let fname = Self::get_file_name(path);
        match fname.rfind('.') {
            Some(pos) if pos > 0 => fname[..pos].to_string(),
            _ => fname,
        }
    }

    pub fn get_parent_folder_name(path: &str) -> String {
        let norm = Self::normalize_path(path);
        match norm.rfind('\\') {
            Some(pos) if pos <= 2 => norm[..=pos].to_string(),
            Some(pos) => norm[..pos].to_string(),
            None => String::new(),
        }
    }

    pub fn list_files(&self, folder: &str) -> Vec<String> {
        let key = Self::canonical_key(folder);
        let prefix = if key.ends_with('\\') {
            key
        } else {
            format!("{}\\", key)
        };
        self.files
            .iter()
            .filter_map(|(k, (display, _))| {
                let rest = k.strip_prefix(&prefix)?;
                if !rest.contains('\\') {
                    Some(display.clone())
                } else {
                    None
                }
            })
            .collect()
    }
}

// --- dispex.dll: IDispatchEx dynamic property bag ---

pub const FDEX_NAME_CASE_SENSITIVE: u32 = 0x0000_0001;
pub const FDEX_NAME_ENSURE: u32 = 0x0000_0002;
pub const FDEX_NAME_CASE_INSENSITIVE: u32 = 0x0000_0008;

pub const DISPATCH_METHOD: u16 = 0x1;
pub const DISPATCH_PROPERTYGET: u16 = 0x2;
pub const DISPATCH_PROPERTYPUT: u16 = 0x4;

pub const DISPID_STARTENUM: i32 = -1;

#[derive(Debug, Clone)]
struct DispatchExMember {
    dispid: i32,
    name: String,
    value: ScriptValue,
    deleted: bool,
}

#[derive(Debug, Clone, Default)]
pub struct DispatchExObject {
    next_dispid: i32,
    members: Vec<DispatchExMember>,
}

impl DispatchExObject {
    pub fn new() -> Self {
        Self {
            next_dispid: 1,
            members: Vec::new(),
        }
    }

    pub fn get_disp_id(&mut self, name: &str, flags: u32) -> Option<i32> {
        let case_insensitive = (flags & FDEX_NAME_CASE_INSENSITIVE) != 0
            && (flags & FDEX_NAME_CASE_SENSITIVE) == 0;

        for m in &mut self.members {
            let matches = if case_insensitive {
                m.name.eq_ignore_ascii_case(name)
            } else {
                m.name == name
            };
            if matches {
                if m.deleted {
                    if (flags & FDEX_NAME_ENSURE) != 0 {
                        m.deleted = false;
                        m.value = ScriptValue::Undefined;
                        return Some(m.dispid);
                    }
                    return None;
                }
                return Some(m.dispid);
            }
        }

        if (flags & FDEX_NAME_ENSURE) != 0 {
            let dispid = self.next_dispid;
            self.next_dispid += 1;
            self.members.push(DispatchExMember {
                dispid,
                name: name.to_string(),
                value: ScriptValue::Undefined,
                deleted: false,
            });
            Some(dispid)
        } else {
            None
        }
    }

    pub fn invoke_ex(
        &mut self,
        dispid: i32,
        flags: u16,
        args: &[ScriptValue],
    ) -> Result<ScriptValue, String> {
        let Some(member) = self
            .members
            .iter_mut()
            .find(|m| m.dispid == dispid && !m.deleted)
        else {
            return Err(format!("DISP_E_MEMBERNOTFOUND: dispid {}", dispid));
        };

        if (flags & DISPATCH_PROPERTYPUT) != 0 {
            let val = args.first().cloned().unwrap_or(ScriptValue::Undefined);
            member.value = val.clone();
            Ok(val)
        } else if (flags & DISPATCH_PROPERTYGET) != 0 || (flags & DISPATCH_METHOD) != 0 {
            Ok(member.value.clone())
        } else {
            Err("DISP_E_BADPARAMCOUNT".to_string())
        }
    }

    pub fn delete_member_by_name(&mut self, name: &str, flags: u32) -> bool {
        let case_insensitive = (flags & FDEX_NAME_CASE_INSENSITIVE) != 0
            && (flags & FDEX_NAME_CASE_SENSITIVE) == 0;
        for m in &mut self.members {
            let matches = if case_insensitive {
                m.name.eq_ignore_ascii_case(name)
            } else {
                m.name == name
            };
            if matches && !m.deleted {
                m.deleted = true;
                m.value = ScriptValue::Undefined;
                return true;
            }
        }
        false
    }

    pub fn delete_member_by_disp_id(&mut self, dispid: i32) -> bool {
        for m in &mut self.members {
            if m.dispid == dispid && !m.deleted {
                m.deleted = true;
                m.value = ScriptValue::Undefined;
                return true;
            }
        }
        false
    }

    pub fn get_next_disp_id(&self, current: i32) -> Option<i32> {
        if current == DISPID_STARTENUM {
            return self
                .members
                .iter()
                .find(|m| !m.deleted)
                .map(|m| m.dispid);
        }
        let pos = self.members.iter().position(|m| m.dispid == current)?;
        self.members[pos + 1..]
            .iter()
            .find(|m| !m.deleted)
            .map(|m| m.dispid)
    }

    pub fn get_member_name(&self, dispid: i32) -> Option<&str> {
        self.members
            .iter()
            .find(|m| m.dispid == dispid && !m.deleted)
            .map(|m| m.name.as_str())
    }
}

// --- vbscript.dll & jscript.dll runtime ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScriptEngineKind {
    VBScript,
    JScript,
}

#[derive(Debug, Clone)]
pub enum HostObject {
    Dictionary(ScriptingDictionary),
    DispatchEx(DispatchExObject),
    FileSystemRef,
}

#[derive(Debug, Clone)]
struct UserFunction {
    params: Vec<String>,
    body: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ScriptingRuntime {
    pub fso: FileSystemObject,
    globals: BTreeMap<String, ScriptValue>,
    objects: Vec<HostObject>,
    functions: BTreeMap<String, UserFunction>,
    output: Vec<String>,
}

impl Default for ScriptingRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl ScriptingRuntime {
    pub fn new() -> Self {
        Self {
            fso: FileSystemObject::new(),
            globals: BTreeMap::new(),
            objects: Vec::new(),
            functions: BTreeMap::new(),
            output: Vec::new(),
        }
    }

    pub fn output(&self) -> &[String] {
        &self.output
    }

    pub fn clear_output(&mut self) {
        self.output.clear();
    }

    pub fn set_global(&mut self, name: &str, value: ScriptValue) {
        self.globals.insert(name.to_string(), value);
    }

    pub fn get_global(&self, name: &str) -> Option<&ScriptValue> {
        self.globals.get(name)
    }

    pub fn get_global_ci(&self, name: &str) -> Option<&ScriptValue> {
        self.globals
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v)
    }

    pub fn create_object(&mut self, prog_id: &str) -> Result<usize, String> {
        let lower = prog_id.to_ascii_lowercase();
        let obj = match lower.as_str() {
            "scripting.dictionary" => HostObject::Dictionary(ScriptingDictionary::default()),
            "scripting.filesystemobject" => HostObject::FileSystemRef,
            "dispex.object" | "object" => HostObject::DispatchEx(DispatchExObject::new()),
            _ => return Err(format!("ActiveX component cannot create object '{}'", prog_id)),
        };
        let id = self.objects.len();
        self.objects.push(obj);
        Ok(id)
    }

    pub fn get_object(&self, id: usize) -> Option<&HostObject> {
        self.objects.get(id)
    }

    pub fn get_object_mut(&mut self, id: usize) -> Option<&mut HostObject> {
        self.objects.get_mut(id)
    }

    pub fn eval_expr(
        &mut self,
        engine: ScriptEngineKind,
        expr: &str,
    ) -> Result<ScriptValue, String> {
        let tokens = tokenize_expr(expr, engine)?;
        let mut parser = ExprEvaluator {
            runtime: self,
            engine,
            tokens,
            pos: 0,
        };
        let val = parser.parse_or()?;
        Ok(val)
    }

    pub fn exec(
        &mut self,
        engine: ScriptEngineKind,
        source: &str,
    ) -> Result<ScriptValue, String> {
        match engine {
            ScriptEngineKind::VBScript => self.exec_vbscript(source),
            ScriptEngineKind::JScript => self.exec_jscript(source),
        }
    }

    fn exec_vbscript(&mut self, source: &str) -> Result<ScriptValue, String> {
        let lines: Vec<String> = source
            .lines()
            .map(|l| {
                // Strip single-quote comments outside string literals.
                strip_vbs_comment(l).trim().to_string()
            })
            .filter(|l| !l.is_empty())
            .collect();
        self.exec_vbs_lines(&lines)
    }

    fn exec_vbs_lines(&mut self, lines: &[String]) -> Result<ScriptValue, String> {
        let mut last = ScriptValue::Undefined;
        let mut i = 0usize;
        while i < lines.len() {
            let line = lines[i].trim();
            let upper = line.to_ascii_uppercase();

            if upper.starts_with("DIM ") {
                let vars = line[4..].split(',');
                for v in vars {
                    let name = v.trim();
                    if !name.is_empty() {
                        self.globals
                            .entry(name.to_ascii_lowercase())
                            .or_insert(ScriptValue::Undefined);
                    }
                }
                i += 1;
            } else if upper.starts_with("FUNCTION ") || upper.starts_with("SUB ") {
                let is_fn = upper.starts_with("FUNCTION ");
                let header = if is_fn { &line[9..] } else { &line[4..] };
                let end_kw = if is_fn { "END FUNCTION" } else { "END SUB" };
                let (name, params) = parse_fn_header(header)?;
                let mut body = Vec::new();
                i += 1;
                while i < lines.len() && lines[i].trim().to_ascii_uppercase() != end_kw {
                    body.push(lines[i].clone());
                    i += 1;
                }
                self.functions.insert(
                    name.to_ascii_lowercase(),
                    UserFunction {
                        params: params.into_iter().map(|p| p.to_ascii_lowercase()).collect(),
                        body,
                    },
                );
                i += 1;
            } else if upper.starts_with("IF ") && upper.contains(" THEN") {
                let then_pos = upper.find(" THEN").unwrap();
                let cond_str = line[3..then_pos].trim();
                let after_then = line[then_pos + 5..].trim();
                let cond = self.eval_expr(ScriptEngineKind::VBScript, cond_str)?.to_bool();
                if !after_then.is_empty() {
                    if cond {
                        last = self.exec_vbs_lines(&[after_then.to_string()])?;
                    }
                    i += 1;
                } else {
                    let mut then_lines = Vec::new();
                    let mut else_lines = Vec::new();
                    let mut in_else = false;
                    let mut depth = 0usize;
                    i += 1;
                    while i < lines.len() {
                        let u = lines[i].trim().to_ascii_uppercase();
                        if u.starts_with("IF ") && u.ends_with(" THEN") {
                            depth += 1;
                        } else if u == "END IF" {
                            if depth == 0 {
                                break;
                            }
                            depth -= 1;
                        } else if u == "ELSE" && depth == 0 {
                            in_else = true;
                            i += 1;
                            continue;
                        }
                        if in_else {
                            else_lines.push(lines[i].clone());
                        } else {
                            then_lines.push(lines[i].clone());
                        }
                        i += 1;
                    }
                    if cond {
                        last = self.exec_vbs_lines(&then_lines)?;
                    } else if !else_lines.is_empty() {
                        last = self.exec_vbs_lines(&else_lines)?;
                    }
                    i += 1;
                }
            } else if upper.starts_with("FOR ") {
                // For var = start To end [Step s]
                let rest = line[4..].trim();
                let eq_pos = rest
                    .find('=')
                    .ok_or_else(|| format!("invalid For loop: {}", line))?;
                let var = rest[..eq_pos].trim().to_ascii_lowercase();
                let rhs = rest[eq_pos + 1..].trim();
                let rhs_upper = rhs.to_ascii_uppercase();
                let to_pos = rhs_upper
                    .find(" TO ")
                    .ok_or_else(|| format!("missing 'To' in For loop: {}", line))?;
                let start_val = self
                    .eval_expr(ScriptEngineKind::VBScript, rhs[..to_pos].trim())?
                    .to_i64();
                let after_to = rhs[to_pos + 4..].trim();
                let after_to_upper = after_to.to_ascii_uppercase();
                let (end_val, step_val) = if let Some(sp) = after_to_upper.find(" STEP ") {
                    let ev = self
                        .eval_expr(ScriptEngineKind::VBScript, after_to[..sp].trim())?
                        .to_i64();
                    let sv = self
                        .eval_expr(ScriptEngineKind::VBScript, after_to[sp + 6..].trim())?
                        .to_i64();
                    (ev, sv)
                } else {
                    (
                        self.eval_expr(ScriptEngineKind::VBScript, after_to)?.to_i64(),
                        1,
                    )
                };

                let mut body = Vec::new();
                let mut depth = 0usize;
                i += 1;
                while i < lines.len() {
                    let u = lines[i].trim().to_ascii_uppercase();
                    if u.starts_with("FOR ") {
                        depth += 1;
                    } else if u == "NEXT" || u.starts_with("NEXT ") {
                        if depth == 0 {
                            break;
                        }
                        depth -= 1;
                    }
                    body.push(lines[i].clone());
                    i += 1;
                }

                let mut cur = start_val;
                while (step_val > 0 && cur <= end_val) || (step_val < 0 && cur >= end_val) {
                    self.globals.insert(var.clone(), ScriptValue::Int(cur));
                    last = self.exec_vbs_lines(&body)?;
                    cur += step_val;
                }
                i += 1;
            } else if upper.starts_with("SET ") {
                let rest = line[4..].trim();
                last = self.exec_assignment(ScriptEngineKind::VBScript, rest)?;
                i += 1;
            } else if upper.starts_with("WSCRIPT.ECHO ") {
                let val = self.eval_expr(ScriptEngineKind::VBScript, line[13..].trim())?;
                self.output.push(val.to_string_value());
                last = val;
                i += 1;
            } else if find_top_level_assign(line).is_some() {
                last = self.exec_assignment(ScriptEngineKind::VBScript, line)?;
                i += 1;
            } else {
                last = self.eval_expr(ScriptEngineKind::VBScript, line)?;
                i += 1;
            }
        }
        Ok(last)
    }

    fn exec_jscript(&mut self, source: &str) -> Result<ScriptValue, String> {
        let stmts = split_jscript_statements(source);
        self.exec_js_stmts(&stmts)
    }

    fn exec_js_stmts(&mut self, stmts: &[String]) -> Result<ScriptValue, String> {
        let mut last = ScriptValue::Undefined;
        for raw in stmts {
            let stmt = raw.trim();
            if stmt.is_empty() {
                continue;
            }
            if let Some(rest) = stmt.strip_prefix("function ") {
                let brace = rest
                    .find('{')
                    .ok_or_else(|| format!("missing '{{' in function: {}", stmt))?;
                let header = rest[..brace].trim();
                let (name, params) = parse_fn_header(header)?;
                let body_src = rest[brace + 1..]
                    .trim()
                    .strip_suffix('}')
                    .ok_or_else(|| "missing '}' in function body".to_string())?;
                let body = split_jscript_statements(body_src);
                self.functions.insert(name, UserFunction { params, body });
            } else if let Some(rest) = stmt.strip_prefix("return ") {
                return self.eval_expr(ScriptEngineKind::JScript, rest.trim());
            } else if stmt == "return" {
                return Ok(ScriptValue::Undefined);
            } else if let Some(rest) = stmt.strip_prefix("if")
                && rest.trim_start().starts_with('(')
            {
                let (cond_src, after_cond) = extract_paren_group(rest.trim_start())?;
                let cond = self
                    .eval_expr(ScriptEngineKind::JScript, &cond_src)?
                    .to_bool();
                let (then_block, after_then) = extract_brace_group(after_cond.trim_start())?;
                let after_then = after_then.trim_start();
                if cond {
                    let inner = split_jscript_statements(&then_block);
                    last = self.exec_js_stmts(&inner)?;
                } else if let Some(else_rest) = after_then.strip_prefix("else") {
                    let (else_block, _) = extract_brace_group(else_rest.trim_start())?;
                    let inner = split_jscript_statements(&else_block);
                    last = self.exec_js_stmts(&inner)?;
                }
            } else if let Some(rest) = stmt.strip_prefix("for")
                && rest.trim_start().starts_with('(')
            {
                let (header, after_hdr) = extract_paren_group(rest.trim_start())?;
                let (body_src, _) = extract_brace_group(after_hdr.trim_start())?;
                let parts: Vec<&str> = header.split(';').collect();
                if parts.len() != 3 {
                    return Err(format!("invalid for(...) header: {}", header));
                }
                let init = parts[0].trim();
                let cond_s = parts[1].trim();
                let step_s = parts[2].trim();
                if !init.is_empty() {
                    self.exec_js_stmts(&[init.to_string()])?;
                }
                let body_stmts = split_jscript_statements(&body_src);
                let mut guard = 0usize;
                while cond_s.is_empty()
                    || self.eval_expr(ScriptEngineKind::JScript, cond_s)?.to_bool()
                {
                    guard += 1;
                    if guard > 100_000 {
                        return Err("JScript loop iteration limit exceeded".to_string());
                    }
                    last = self.exec_js_stmts(&body_stmts)?;
                    if !step_s.is_empty() {
                        self.exec_js_stmts(&[step_s.to_string()])?;
                    }
                }
            } else if let Some(rest) = stmt
                .strip_prefix("var ")
                .or_else(|| stmt.strip_prefix("let "))
            {
                let rest = rest.trim();
                if find_top_level_assign(rest).is_some() {
                    last = self.exec_assignment(ScriptEngineKind::JScript, rest)?;
                } else {
                    self.globals.insert(rest.to_string(), ScriptValue::Undefined);
                    last = ScriptValue::Undefined;
                }
            } else if let Some(inner) = stmt
                .strip_prefix("WScript.Echo(")
                .and_then(|s| s.strip_suffix(')'))
            {
                let val = self.eval_expr(ScriptEngineKind::JScript, inner)?;
                self.output.push(val.to_string_value());
                last = val;
            } else if let Some(var) = stmt.strip_suffix("++") {
                let name = var.trim();
                let cur = self
                    .globals
                    .get(name)
                    .map(ScriptValue::to_i64)
                    .unwrap_or(0);
                let next = ScriptValue::Int(cur + 1);
                self.globals.insert(name.to_string(), next.clone());
                last = next;
            } else if find_top_level_assign(stmt).is_some() {
                last = self.exec_assignment(ScriptEngineKind::JScript, stmt)?;
            } else {
                last = self.eval_expr(ScriptEngineKind::JScript, stmt)?;
            }
        }
        Ok(last)
    }

    fn exec_assignment(
        &mut self,
        engine: ScriptEngineKind,
        stmt: &str,
    ) -> Result<ScriptValue, String> {
        let eq_pos = find_top_level_assign(stmt)
            .ok_or_else(|| format!("invalid assignment: {}", stmt))?;
        let lhs = stmt[..eq_pos].trim();
        let rhs = stmt[eq_pos + 1..].trim();
        let val = self.eval_expr(engine, rhs)?;

        if let Some(dot) = lhs.find('.') {
            let obj_var = lhs[..dot].trim();
            let prop = lhs[dot + 1..].trim();
            let obj_key = match engine {
                ScriptEngineKind::VBScript => obj_var.to_ascii_lowercase(),
                ScriptEngineKind::JScript => obj_var.to_string(),
            };
            let Some(ScriptValue::Object(obj_id)) = self.globals.get(&obj_key).cloned() else {
                return Err(format!("'{}' is not an object", obj_var));
            };
            match self.objects.get_mut(obj_id) {
                Some(HostObject::DispatchEx(disp)) => {
                    let flags = match engine {
                        ScriptEngineKind::VBScript => {
                            FDEX_NAME_ENSURE | FDEX_NAME_CASE_INSENSITIVE
                        }
                        ScriptEngineKind::JScript => FDEX_NAME_ENSURE | FDEX_NAME_CASE_SENSITIVE,
                    };
                    let dispid = disp
                        .get_disp_id(prop, flags)
                        .ok_or_else(|| format!("failed to allocate property '{}'", prop))?;
                    disp.invoke_ex(dispid, DISPATCH_PROPERTYPUT, std::slice::from_ref(&val))?;
                }
                Some(HostObject::Dictionary(dict)) => {
                    dict.set_item(prop, val.clone());
                }
                _ => return Err(format!("cannot assign property '{}' on object", prop)),
            }
        } else {
            let key = match engine {
                ScriptEngineKind::VBScript => lhs.to_ascii_lowercase(),
                ScriptEngineKind::JScript => lhs.to_string(),
            };
            self.globals.insert(key, val.clone());
        }
        Ok(val)
    }

    fn call_method_on_object(
        &mut self,
        obj_id: usize,
        method: &str,
        args: &[ScriptValue],
    ) -> Result<ScriptValue, String> {
        let m_lower = method.to_ascii_lowercase();
        let kind_tag = match self.objects.get(obj_id) {
            Some(HostObject::Dictionary(_)) => 0u8,
            Some(HostObject::DispatchEx(_)) => 1u8,
            Some(HostObject::FileSystemRef) => 2u8,
            None => return Err(format!("invalid object id {}", obj_id)),
        };

        match kind_tag {
            0 => {
                let Some(HostObject::Dictionary(dict)) = self.objects.get_mut(obj_id) else {
                    unreachable!()
                };
                match m_lower.as_str() {
                    "add" => {
                        let k = args
                            .first()
                            .ok_or("Dictionary.Add requires key")?
                            .to_string_value();
                        let v = args.get(1).cloned().unwrap_or(ScriptValue::Undefined);
                        dict.add(k, v).map_err(|e| format!("{:?}", e))?;
                        Ok(ScriptValue::Undefined)
                    }
                    "exists" => {
                        let k = args
                            .first()
                            .ok_or("Dictionary.Exists requires key")?
                            .to_string_value();
                        Ok(ScriptValue::Bool(dict.exists(&k)))
                    }
                    "item" => {
                        let k = args
                            .first()
                            .ok_or("Dictionary.Item requires key")?
                            .to_string_value();
                        Ok(dict.item(&k).cloned().unwrap_or(ScriptValue::Undefined))
                    }
                    "remove" => {
                        let k = args
                            .first()
                            .ok_or("Dictionary.Remove requires key")?
                            .to_string_value();
                        dict.remove(&k).map_err(|e| format!("{:?}", e))
                    }
                    "removeall" => {
                        dict.remove_all();
                        Ok(ScriptValue::Undefined)
                    }
                    "count" => Ok(ScriptValue::Int(dict.count() as i64)),
                    _ => Err(format!("unknown Dictionary method '{}'", method)),
                }
            }
            1 => {
                let Some(HostObject::DispatchEx(disp)) = self.objects.get_mut(obj_id) else {
                    unreachable!()
                };
                let dispid = disp
                    .get_disp_id(method, FDEX_NAME_CASE_INSENSITIVE)
                    .ok_or_else(|| format!("unknown DispatchEx member '{}'", method))?;
                disp.invoke_ex(dispid, DISPATCH_PROPERTYGET, args)
            }
            2 => match m_lower.as_str() {
                "fileexists" => {
                    let p = args
                        .first()
                        .ok_or("FileExists requires path")?
                        .to_string_value();
                    Ok(ScriptValue::Bool(self.fso.file_exists(&p)))
                }
                "folderexists" => {
                    let p = args
                        .first()
                        .ok_or("FolderExists requires path")?
                        .to_string_value();
                    Ok(ScriptValue::Bool(self.fso.folder_exists(&p)))
                }
                "createfolder" => {
                    let p = args
                        .first()
                        .ok_or("CreateFolder requires path")?
                        .to_string_value();
                    let created = self
                        .fso
                        .create_folder(&p)
                        .map_err(|e| format!("{:?}", e))?;
                    Ok(ScriptValue::Str(created))
                }
                "getextensionname" => {
                    let p = args
                        .first()
                        .ok_or("GetExtensionName requires path")?
                        .to_string_value();
                    Ok(ScriptValue::Str(FileSystemObject::get_extension_name(&p)))
                }
                "buildpath" => {
                    let a = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                    let b = args.get(1).map(ScriptValue::to_string_value).unwrap_or_default();
                    Ok(ScriptValue::Str(FileSystemObject::build_path(&a, &b)))
                }
                _ => Err(format!("unknown FileSystemObject method '{}'", method)),
            },
            _ => unreachable!(),
        }
    }

    fn call_function(
        &mut self,
        engine: ScriptEngineKind,
        name: &str,
        args: &[ScriptValue],
    ) -> Result<ScriptValue, String> {
        let lower = name.to_ascii_lowercase();
        match lower.as_str() {
            "createobject" | "activexobject" => {
                let prog_id = args
                    .first()
                    .ok_or("CreateObject requires ProgID")?
                    .to_string_value();
                let id = self.create_object(&prog_id)?;
                return Ok(ScriptValue::Object(id));
            }
            "len" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                return Ok(ScriptValue::Int(s.chars().count() as i64));
            }
            "ucase" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                return Ok(ScriptValue::Str(s.to_uppercase()));
            }
            "lcase" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                return Ok(ScriptValue::Str(s.to_lowercase()));
            }
            "trim" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                return Ok(ScriptValue::Str(s.trim().to_string()));
            }
            "left" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                let n = args.get(1).map(ScriptValue::to_i64).unwrap_or(0).max(0) as usize;
                return Ok(ScriptValue::Str(s.chars().take(n).collect()));
            }
            "right" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                let n = args.get(1).map(ScriptValue::to_i64).unwrap_or(0).max(0) as usize;
                let chars: Vec<char> = s.chars().collect();
                let start = chars.len().saturating_sub(n);
                return Ok(ScriptValue::Str(chars[start..].iter().collect()));
            }
            "cstr" => {
                let s = args.first().map(ScriptValue::to_string_value).unwrap_or_default();
                return Ok(ScriptValue::Str(s));
            }
            "cint" | "parseint" => {
                let n = args.first().map(ScriptValue::to_i64).unwrap_or(0);
                return Ok(ScriptValue::Int(n));
            }
            "abs" => {
                let n = args.first().map(ScriptValue::to_i64).unwrap_or(0);
                return Ok(ScriptValue::Int(n.abs()));
            }
            _ => {}
        }

        let fn_key = match engine {
            ScriptEngineKind::VBScript => lower.clone(),
            ScriptEngineKind::JScript => name.to_string(),
        };
        let Some(user_fn) = self.functions.get(&fn_key).cloned() else {
            return Err(format!("unknown function '{}'", name));
        };

        let saved_globals = self.globals.clone();
        for (idx, param) in user_fn.params.iter().enumerate() {
            let val = args.get(idx).cloned().unwrap_or(ScriptValue::Undefined);
            self.globals.insert(param.clone(), val);
        }

        let res = match engine {
            ScriptEngineKind::VBScript => {
                self.exec_vbs_lines(&user_fn.body)?;
                self.globals
                    .get(&fn_key)
                    .cloned()
                    .unwrap_or(ScriptValue::Undefined)
            }
            ScriptEngineKind::JScript => self.exec_js_stmts(&user_fn.body)?,
        };

        // Restore caller scope while preserving globals that existed before.
        self.globals = saved_globals;
        Ok(res)
    }
}

fn strip_vbs_comment(line: &str) -> &str {
    let mut in_str = false;
    for (idx, ch) in line.char_indices() {
        if ch == '"' {
            in_str = !in_str;
        } else if ch == '\'' && !in_str {
            return &line[..idx];
        }
    }
    line
}

fn parse_fn_header(header: &str) -> Result<(String, Vec<String>), String> {
    if let Some(open) = header.find('(') {
        let close = header
            .rfind(')')
            .ok_or_else(|| format!("missing ')' in function header '{}'", header))?;
        let name = header[..open].trim().to_string();
        let params: Vec<String> = header[open + 1..close]
            .split(',')
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect();
        Ok((name, params))
    } else {
        Ok((header.trim().to_string(), Vec::new()))
    }
}

fn find_top_level_assign(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth = 0usize;
    let mut in_quote: Option<u8> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == q {
                in_quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' | b'\'' => in_quote = Some(b),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.saturating_sub(1),
            b'=' if depth == 0 => {
                let prev = if i > 0 { bytes[i - 1] } else { 0 };
                let next = bytes.get(i + 1).copied().unwrap_or(0);
                if !matches!(prev, b'=' | b'!' | b'<' | b'>') && next != b'=' {
                    return Some(i);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn split_jscript_statements(src: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut brace_depth = 0usize;
    let mut paren_depth = 0usize;
    let mut in_quote: Option<char> = None;
    let mut chars = src.chars().peekable();

    while let Some(ch) = chars.next() {
        if let Some(q) = in_quote {
            current.push(ch);
            if ch == '\\'
                && let Some(next_ch) = chars.next()
            {
                current.push(next_ch);
            } else if ch == q {
                in_quote = None;
            }
            continue;
        }
        if ch == '/' && chars.peek() == Some(&'/') {
            for c in chars.by_ref() {
                if c == '\n' {
                    break;
                }
            }
            continue;
        }
        match ch {
            '"' | '\'' => {
                in_quote = Some(ch);
                current.push(ch);
            }
            '(' => {
                paren_depth += 1;
                current.push(ch);
            }
            ')' => {
                paren_depth = paren_depth.saturating_sub(1);
                current.push(ch);
            }
            '{' => {
                brace_depth += 1;
                current.push(ch);
            }
            '}' => {
                brace_depth = brace_depth.saturating_sub(1);
                current.push(ch);
                if brace_depth == 0 && paren_depth == 0 {
                    // Look ahead to see if 'else' follows.
                    let rest: String = chars.clone().collect();
                    if !rest.trim_start().starts_with("else") {
                        let s = current.trim().to_string();
                        if !s.is_empty() {
                            out.push(s);
                        }
                        current.clear();
                    }
                }
            }
            ';' | '\n' if brace_depth == 0 && paren_depth == 0 => {
                let s = current.trim().to_string();
                if !s.is_empty() {
                    out.push(s);
                }
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    let s = current.trim().to_string();
    if !s.is_empty() {
        out.push(s);
    }
    out
}

fn extract_paren_group(s: &str) -> Result<(String, &str), String> {
    if !s.starts_with('(') {
        return Err("expected '('".to_string());
    }
    let mut depth = 0usize;
    let mut in_quote: Option<char> = None;
    for (idx, ch) in s.char_indices() {
        if let Some(q) = in_quote {
            if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => in_quote = Some(ch),
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Ok((s[1..idx].to_string(), &s[idx + 1..]));
                }
            }
            _ => {}
        }
    }
    Err("unterminated '('".to_string())
}

fn extract_brace_group(s: &str) -> Result<(String, &str), String> {
    if !s.starts_with('{') {
        return Err("expected '{'".to_string());
    }
    let mut depth = 0usize;
    let mut in_quote: Option<char> = None;
    for (idx, ch) in s.char_indices() {
        if let Some(q) = in_quote {
            if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => in_quote = Some(ch),
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Ok((s[1..idx].to_string(), &s[idx + 1..]));
                }
            }
            _ => {}
        }
    }
    Err("unterminated '{'".to_string())
}

#[derive(Debug, Clone, PartialEq)]
enum ExprTok {
    Int(i64),
    Float(f64),
    Str(String),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Amp,
    Eq,
    Neq,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
    Not,
    LParen,
    RParen,
    Comma,
    Dot,
}

fn tokenize_expr(expr: &str, engine: ScriptEngineKind) -> Result<Vec<ExprTok>, String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = expr.chars().collect();
    let mut i = 0usize;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '+' => {
                tokens.push(ExprTok::Plus);
                i += 1;
            }
            '-' => {
                tokens.push(ExprTok::Minus);
                i += 1;
            }
            '*' => {
                tokens.push(ExprTok::Star);
                i += 1;
            }
            '/' => {
                tokens.push(ExprTok::Slash);
                i += 1;
            }
            '%' => {
                tokens.push(ExprTok::Percent);
                i += 1;
            }
            '(' => {
                tokens.push(ExprTok::LParen);
                i += 1;
            }
            ')' => {
                tokens.push(ExprTok::RParen);
                i += 1;
            }
            ',' => {
                tokens.push(ExprTok::Comma);
                i += 1;
            }
            '.' => {
                tokens.push(ExprTok::Dot);
                i += 1;
            }
            '&' => {
                if chars.get(i + 1) == Some(&'&') {
                    tokens.push(ExprTok::And);
                    i += 2;
                } else {
                    tokens.push(ExprTok::Amp);
                    i += 1;
                }
            }
            '|' if chars.get(i + 1) == Some(&'|') => {
                tokens.push(ExprTok::Or);
                i += 2;
            }
            '=' => {
                if chars.get(i + 1) == Some(&'=') {
                    if chars.get(i + 2) == Some(&'=') {
                        i += 3;
                    } else {
                        i += 2;
                    }
                } else {
                    i += 1;
                }
                tokens.push(ExprTok::Eq);
            }
            '!' => {
                if chars.get(i + 1) == Some(&'=') {
                    if chars.get(i + 2) == Some(&'=') {
                        i += 3;
                    } else {
                        i += 2;
                    }
                    tokens.push(ExprTok::Neq);
                } else {
                    tokens.push(ExprTok::Not);
                    i += 1;
                }
            }
            '<' => {
                if chars.get(i + 1) == Some(&'>') {
                    tokens.push(ExprTok::Neq);
                    i += 2;
                } else if chars.get(i + 1) == Some(&'=') {
                    tokens.push(ExprTok::Le);
                    i += 2;
                } else {
                    tokens.push(ExprTok::Lt);
                    i += 1;
                }
            }
            '>' => {
                if chars.get(i + 1) == Some(&'=') {
                    tokens.push(ExprTok::Ge);
                    i += 2;
                } else {
                    tokens.push(ExprTok::Gt);
                    i += 1;
                }
            }
            '"' | '\'' => {
                let quote = ch;
                i += 1;
                let mut s = String::new();
                while i < chars.len() && chars[i] != quote {
                    if chars[i] == '\\' && engine == ScriptEngineKind::JScript && i + 1 < chars.len()
                    {
                        i += 1;
                        s.push(chars[i]);
                    } else {
                        s.push(chars[i]);
                    }
                    i += 1;
                }
                if i >= chars.len() {
                    return Err("unterminated string literal".to_string());
                }
                i += 1;
                tokens.push(ExprTok::Str(s));
            }
            c if c.is_ascii_digit() => {
                let start = i;
                let mut is_float = false;
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    if chars[i] == '.' {
                        is_float = true;
                    }
                    i += 1;
                }
                let raw: String = chars[start..i].iter().collect();
                if is_float {
                    let f = raw
                        .parse::<f64>()
                        .map_err(|_| format!("invalid float '{}'", raw))?;
                    tokens.push(ExprTok::Float(f));
                } else {
                    let n = raw
                        .parse::<i64>()
                        .map_err(|_| format!("invalid int '{}'", raw))?;
                    tokens.push(ExprTok::Int(n));
                }
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                if engine == ScriptEngineKind::VBScript {
                    match word.to_ascii_uppercase().as_str() {
                        "AND" => tokens.push(ExprTok::And),
                        "OR" => tokens.push(ExprTok::Or),
                        "NOT" => tokens.push(ExprTok::Not),
                        "MOD" => tokens.push(ExprTok::Percent),
                        _ => tokens.push(ExprTok::Ident(word)),
                    }
                } else if word == "new" {
                    // 'new ActiveXObject(...)' maps directly to ActiveXObject(...)
                } else {
                    tokens.push(ExprTok::Ident(word));
                }
            }
            other => return Err(format!("unexpected character '{}' in expression", other)),
        }
    }
    Ok(tokens)
}

struct ExprEvaluator<'a> {
    runtime: &'a mut ScriptingRuntime,
    engine: ScriptEngineKind,
    tokens: Vec<ExprTok>,
    pos: usize,
}

impl<'a> ExprEvaluator<'a> {
    fn peek(&self) -> Option<&ExprTok> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<ExprTok> {
        let tok = self.tokens.get(self.pos).cloned();
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn parse_or(&mut self) -> Result<ScriptValue, String> {
        let mut left = self.parse_and()?;
        while matches!(self.peek(), Some(ExprTok::Or)) {
            self.next();
            let right = self.parse_and()?;
            left = ScriptValue::Bool(left.to_bool() || right.to_bool());
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<ScriptValue, String> {
        let mut left = self.parse_cmp()?;
        while matches!(self.peek(), Some(ExprTok::And)) {
            self.next();
            let right = self.parse_cmp()?;
            left = ScriptValue::Bool(left.to_bool() && right.to_bool());
        }
        Ok(left)
    }

    fn parse_cmp(&mut self) -> Result<ScriptValue, String> {
        let mut left = self.parse_add()?;
        loop {
            let op = match self.peek() {
                Some(ExprTok::Eq) => 0,
                Some(ExprTok::Neq) => 1,
                Some(ExprTok::Lt) => 2,
                Some(ExprTok::Le) => 3,
                Some(ExprTok::Gt) => 4,
                Some(ExprTok::Ge) => 5,
                _ => break,
            };
            self.next();
            let right = self.parse_add()?;
            let cmp_res = match (&left, &right) {
                (ScriptValue::Str(a), ScriptValue::Str(b)) => match op {
                    0 => a == b,
                    1 => a != b,
                    2 => a < b,
                    3 => a <= b,
                    4 => a > b,
                    _ => a >= b,
                },
                (ScriptValue::Bool(a), ScriptValue::Bool(b)) => match op {
                    0 => a == b,
                    1 => a != b,
                    _ => false,
                },
                _ => {
                    let a = left.to_f64();
                    let b = right.to_f64();
                    match op {
                        0 => (a - b).abs() < f64::EPSILON,
                        1 => (a - b).abs() >= f64::EPSILON,
                        2 => a < b,
                        3 => a <= b,
                        4 => a > b,
                        _ => a >= b,
                    }
                }
            };
            left = ScriptValue::Bool(cmp_res);
        }
        Ok(left)
    }

    fn parse_add(&mut self) -> Result<ScriptValue, String> {
        let mut left = self.parse_mul()?;
        loop {
            match self.peek() {
                Some(ExprTok::Plus) => {
                    self.next();
                    let right = self.parse_mul()?;
                    left = match (&left, &right) {
                        (ScriptValue::Str(_), _) | (_, ScriptValue::Str(_)) => {
                            ScriptValue::Str(format!(
                                "{}{}",
                                left.to_string_value(),
                                right.to_string_value()
                            ))
                        }
                        (ScriptValue::Int(a), ScriptValue::Int(b)) => ScriptValue::Int(a + b),
                        _ => ScriptValue::Float(left.to_f64() + right.to_f64()),
                    };
                }
                Some(ExprTok::Minus) => {
                    self.next();
                    let right = self.parse_mul()?;
                    left = match (&left, &right) {
                        (ScriptValue::Int(a), ScriptValue::Int(b)) => ScriptValue::Int(a - b),
                        _ => ScriptValue::Float(left.to_f64() - right.to_f64()),
                    };
                }
                Some(ExprTok::Amp) => {
                    self.next();
                    let right = self.parse_mul()?;
                    left = ScriptValue::Str(format!(
                        "{}{}",
                        left.to_string_value(),
                        right.to_string_value()
                    ));
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_mul(&mut self) -> Result<ScriptValue, String> {
        let mut left = self.parse_unary()?;
        loop {
            match self.peek() {
                Some(ExprTok::Star) => {
                    self.next();
                    let right = self.parse_unary()?;
                    left = match (&left, &right) {
                        (ScriptValue::Int(a), ScriptValue::Int(b)) => ScriptValue::Int(a * b),
                        _ => ScriptValue::Float(left.to_f64() * right.to_f64()),
                    };
                }
                Some(ExprTok::Slash) => {
                    self.next();
                    let right = self.parse_unary()?;
                    let denom = right.to_f64();
                    if denom == 0.0 {
                        return Err("division by zero".to_string());
                    }
                    left = match (&left, &right) {
                        (ScriptValue::Int(a), ScriptValue::Int(b)) if a % b == 0 => {
                            ScriptValue::Int(a / b)
                        }
                        _ => ScriptValue::Float(left.to_f64() / denom),
                    };
                }
                Some(ExprTok::Percent) => {
                    self.next();
                    let right = self.parse_unary()?;
                    let b = right.to_i64();
                    if b == 0 {
                        return Err("modulo by zero".to_string());
                    }
                    left = ScriptValue::Int(left.to_i64() % b);
                }
                _ => break,
            }
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<ScriptValue, String> {
        match self.peek() {
            Some(ExprTok::Minus) => {
                self.next();
                let v = self.parse_unary()?;
                match v {
                    ScriptValue::Int(i) => Ok(ScriptValue::Int(-i)),
                    _ => Ok(ScriptValue::Float(-v.to_f64())),
                }
            }
            Some(ExprTok::Not) => {
                self.next();
                let v = self.parse_unary()?;
                Ok(ScriptValue::Bool(!v.to_bool()))
            }
            _ => self.parse_postfix(),
        }
    }

    fn parse_postfix(&mut self) -> Result<ScriptValue, String> {
        let mut val = self.parse_primary()?;
        while matches!(self.peek(), Some(ExprTok::Dot)) {
            self.next();
            let Some(ExprTok::Ident(member)) = self.next() else {
                return Err("expected member name after '.'".to_string());
            };
            let args = if matches!(self.peek(), Some(ExprTok::LParen)) {
                Some(self.parse_arg_list()?)
            } else {
                None
            };
            val = match val {
                ScriptValue::Object(obj_id) => {
                    let arg_slice = args.as_deref().unwrap_or(&[]);
                    self.runtime.call_method_on_object(obj_id, &member, arg_slice)?
                }
                ScriptValue::Str(ref s) if member == "length" => {
                    ScriptValue::Int(s.chars().count() as i64)
                }
                _ => return Err(format!("cannot access '.{}' on non-object", member)),
            };
        }
        Ok(val)
    }

    fn parse_arg_list(&mut self) -> Result<Vec<ScriptValue>, String> {
        if !matches!(self.next(), Some(ExprTok::LParen)) {
            return Err("expected '('".to_string());
        }
        let mut args = Vec::new();
        if !matches!(self.peek(), Some(ExprTok::RParen)) {
            loop {
                args.push(self.parse_or()?);
                if matches!(self.peek(), Some(ExprTok::Comma)) {
                    self.next();
                } else {
                    break;
                }
            }
        }
        if !matches!(self.next(), Some(ExprTok::RParen)) {
            return Err("expected ')'".to_string());
        }
        Ok(args)
    }

    fn parse_primary(&mut self) -> Result<ScriptValue, String> {
        match self.next() {
            Some(ExprTok::Int(i)) => Ok(ScriptValue::Int(i)),
            Some(ExprTok::Float(f)) => Ok(ScriptValue::Float(f)),
            Some(ExprTok::Str(s)) => Ok(ScriptValue::Str(s)),
            Some(ExprTok::LParen) => {
                let v = self.parse_or()?;
                if !matches!(self.next(), Some(ExprTok::RParen)) {
                    return Err("expected ')'".to_string());
                }
                Ok(v)
            }
            Some(ExprTok::Ident(name)) => {
                let lower = name.to_ascii_lowercase();
                if lower == "true" {
                    return Ok(ScriptValue::Bool(true));
                }
                if lower == "false" {
                    return Ok(ScriptValue::Bool(false));
                }
                if lower == "null" || lower == "nothing" {
                    return Ok(ScriptValue::Null);
                }
                if lower == "undefined" || lower == "empty" {
                    return Ok(ScriptValue::Undefined);
                }
                if matches!(self.peek(), Some(ExprTok::LParen)) {
                    let args = self.parse_arg_list()?;
                    return self.runtime.call_function(self.engine, &name, &args);
                }
                let lookup_key = match self.engine {
                    ScriptEngineKind::VBScript => lower,
                    ScriptEngineKind::JScript => name,
                };
                Ok(self
                    .runtime
                    .globals
                    .get(&lookup_key)
                    .cloned()
                    .unwrap_or(ScriptValue::Undefined))
            }
            other => Err(format!("unexpected token {:?} in expression", other)),
        }
    }
}
