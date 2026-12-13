//! `wordpad.exe`: Windows WordPad rich text editor.
//!
//! Implements RTF 1.x parsing and serialization, rich paragraph formatting
//! (bold, italic, underline, font family, size, color, alignment), bullet
//! lists, undo/redo history, and page setup.

/// Horizontal paragraph alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParagraphAlign {
    Left,
    Center,
    Right,
    Justify,
}

/// Character formatting attributes for a text run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CharFormat {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub font_family: String,
    pub font_size_pt: u16,
    pub color_rgb: (u8, u8, u8),
}

impl Default for CharFormat {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            font_family: "Calibri".to_string(),
            font_size_pt: 11,
            color_rgb: (0, 0, 0),
        }
    }
}

/// A contiguous run of uniformly formatted text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextRun {
    pub text: String,
    pub format: CharFormat,
}

/// A paragraph containing one or more formatted text runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub alignment: ParagraphAlign,
    pub bullet: bool,
    pub indent_twips: i32,
    pub runs: Vec<TextRun>,
}

impl Default for Paragraph {
    fn default() -> Self {
        Self {
            alignment: ParagraphAlign::Left,
            bullet: false,
            indent_twips: 0,
            runs: Vec::new(),
        }
    }
}

/// Page orientation for WordPad Page Setup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageOrientation {
    Portrait,
    Landscape,
}

/// Paper sizes supported by WordPad Page Setup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaperSize {
    Letter,
    A4,
    Legal,
}

impl PaperSize {
    /// Width and height in twips (1 inch = 1440 twips) in portrait orientation.
    pub fn dimensions_twips(self) -> (u32, u32) {
        match self {
            PaperSize::Letter => (12_240, 15_840),
            PaperSize::A4 => (11_906, 16_838),
            PaperSize::Legal => (12_240, 20_160),
        }
    }
}

/// WordPad Page Setup configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSetup {
    pub paper_size: PaperSize,
    pub orientation: PageOrientation,
    pub margin_left_twips: u32,
    pub margin_right_twips: u32,
    pub margin_top_twips: u32,
    pub margin_bottom_twips: u32,
}

impl Default for PageSetup {
    fn default() -> Self {
        Self {
            paper_size: PaperSize::Letter,
            orientation: PageOrientation::Portrait,
            margin_left_twips: 1_800,
            margin_right_twips: 1_800,
            margin_top_twips: 1_440,
            margin_bottom_twips: 1_440,
        }
    }
}

impl PageSetup {
    /// Returns `(printable_width_twips, printable_height_twips)`.
    pub fn printable_area_twips(&self) -> (u32, u32) {
        let (pw, ph) = self.paper_size.dimensions_twips();
        let (w, h) = match self.orientation {
            PageOrientation::Portrait => (pw, ph),
            PageOrientation::Landscape => (ph, pw),
        };
        let usable_w = w.saturating_sub(self.margin_left_twips + self.margin_right_twips);
        let usable_h = h.saturating_sub(self.margin_top_twips + self.margin_bottom_twips);
        (usable_w, usable_h)
    }
}

/// Complete `wordpad.exe` document and editor state.
#[derive(Debug, Clone)]
pub struct WordPadApp {
    pub title: String,
    pub paragraphs: Vec<Paragraph>,
    pub page_setup: PageSetup,
    pub dirty: bool,
    undo_stack: Vec<Vec<Paragraph>>,
    redo_stack: Vec<Vec<Paragraph>>,
}

impl Default for WordPadApp {
    fn default() -> Self {
        Self::new()
    }
}

impl WordPadApp {
    pub fn new() -> Self {
        Self {
            title: "Document - WordPad".to_string(),
            paragraphs: vec![Paragraph::default()],
            page_setup: PageSetup::default(),
            dirty: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(self.paragraphs.clone());
        self.redo_stack.clear();
        self.dirty = true;
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        if let Some(prev) = self.undo_stack.pop() {
            self.redo_stack.push(self.paragraphs.clone());
            self.paragraphs = prev;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    pub fn redo(&mut self) -> bool {
        if let Some(next) = self.redo_stack.pop() {
            self.undo_stack.push(self.paragraphs.clone());
            self.paragraphs = next;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    /// Appends a formatted run to the specified paragraph index (creating it if needed).
    pub fn append_run(&mut self, para_idx: usize, text: &str, format: CharFormat) {
        self.push_undo();
        while self.paragraphs.len() <= para_idx {
            self.paragraphs.push(Paragraph::default());
        }
        self.paragraphs[para_idx].runs.push(TextRun {
            text: text.to_string(),
            format,
        });
    }

    /// Sets paragraph alignment and bullet state.
    pub fn set_paragraph_style(
        &mut self,
        para_idx: usize,
        alignment: ParagraphAlign,
        bullet: bool,
    ) {
        self.push_undo();
        while self.paragraphs.len() <= para_idx {
            self.paragraphs.push(Paragraph::default());
        }
        self.paragraphs[para_idx].alignment = alignment;
        self.paragraphs[para_idx].bullet = bullet;
        if bullet && self.paragraphs[para_idx].indent_twips == 0 {
            self.paragraphs[para_idx].indent_twips = 360;
        }
    }

    /// Returns plain text across all paragraphs separated by newlines.
    pub fn plain_text(&self) -> String {
        self.paragraphs
            .iter()
            .map(|p| {
                let mut line = String::new();
                if p.bullet {
                    line.push_str("* ");
                }
                for run in &p.runs {
                    line.push_str(&run.text);
                }
                line
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Serializes the document to RTF 1.x format.
    pub fn to_rtf(&self) -> String {
        let mut fonts: Vec<String> = Vec::new();
        let mut colors: Vec<(u8, u8, u8)> = Vec::new();

        for p in &self.paragraphs {
            for r in &p.runs {
                if !fonts.contains(&r.format.font_family) {
                    fonts.push(r.format.font_family.clone());
                }
                if !colors.contains(&r.format.color_rgb) {
                    colors.push(r.format.color_rgb);
                }
            }
        }
        if fonts.is_empty() {
            fonts.push("Calibri".to_string());
        }
        if colors.is_empty() {
            colors.push((0, 0, 0));
        }

        let mut out = String::from("{\\rtf1\\ansi\\deff0");
        out.push_str("{\\fonttbl");
        for (i, font) in fonts.iter().enumerate() {
            out.push_str(&format!("{{\\f{}\\fnil {};}}", i, escape_rtf(font)));
        }
        out.push('}');

        out.push_str("{\\colortbl;");
        for (r, g, b) in &colors {
            out.push_str(&format!("\\red{}\\green{}\\blue{};", r, g, b));
        }
        out.push('}');

        let (pw, ph) = self.page_setup.paper_size.dimensions_twips();
        out.push_str(&format!(
            "\\paperw{}\\paperh{}\\margl{}\\margr{}\\margt{}\\margb{}",
            pw,
            ph,
            self.page_setup.margin_left_twips,
            self.page_setup.margin_right_twips,
            self.page_setup.margin_top_twips,
            self.page_setup.margin_bottom_twips,
        ));
        if self.page_setup.orientation == PageOrientation::Landscape {
            out.push_str("\\landscape");
        }

        for (p_idx, p) in self.paragraphs.iter().enumerate() {
            if p_idx > 0 {
                out.push_str("\\par ");
            }
            out.push_str("\\pard");
            match p.alignment {
                ParagraphAlign::Left => out.push_str("\\ql"),
                ParagraphAlign::Center => out.push_str("\\qc"),
                ParagraphAlign::Right => out.push_str("\\qr"),
                ParagraphAlign::Justify => out.push_str("\\qj"),
            }
            if p.indent_twips > 0 {
                out.push_str(&format!("\\li{}", p.indent_twips));
            }
            if p.bullet {
                out.push_str("{\\pntext\\bullet\\tab}");
            }
            for r in &p.runs {
                let f_idx = fonts
                    .iter()
                    .position(|f| f == &r.format.font_family)
                    .unwrap_or(0);
                let c_idx = colors
                    .iter()
                    .position(|c| c == &r.format.color_rgb)
                    .unwrap_or(0)
                    + 1;
                out.push('{');
                out.push_str(&format!(
                    "\\f{}\\fs{}\\cf{}",
                    f_idx,
                    r.format.font_size_pt * 2,
                    c_idx
                ));
                if r.format.bold {
                    out.push_str("\\b");
                }
                if r.format.italic {
                    out.push_str("\\i");
                }
                if r.format.underline {
                    out.push_str("\\ul");
                }
                out.push(' ');
                out.push_str(&escape_rtf(&r.text));
                out.push('}');
            }
        }
        out.push('}');
        out
    }

    /// Parses an RTF 1.x string into a `WordPadApp` document.
    pub fn from_rtf(rtf: &str) -> Result<Self, String> {
        let trimmed = rtf.trim();
        if !trimmed.starts_with("{\\rtf") {
            return Err("Input does not start with {\\rtf".to_string());
        }

        let fonts = parse_font_table(trimmed);
        let colors = parse_color_table(trimmed);

        let mut app = WordPadApp::new();
        app.paragraphs.clear();
        let mut current_para = Paragraph::default();
        let mut state_stack: Vec<CharFormat> = vec![CharFormat::default()];
        let mut skip_group_depth: Option<usize> = None;
        let mut depth: usize = 0;

        let bytes = trimmed.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            let b = bytes[i];
            if b == b'{' {
                depth += 1;
                let top = state_stack.last().cloned().unwrap_or_default();
                state_stack.push(top);
                if skip_group_depth.is_none() {
                    let rest = &trimmed[i + 1..];
                    if rest.starts_with("\\fonttbl")
                        || rest.starts_with("\\colortbl")
                        || rest.starts_with("\\stylesheet")
                        || rest.starts_with("\\info")
                        || rest.starts_with("\\*")
                    {
                        skip_group_depth = Some(depth);
                    } else if rest.starts_with("\\pntext") {
                        current_para.bullet = true;
                        skip_group_depth = Some(depth);
                    }
                }
                i += 1;
                continue;
            }
            if b == b'}' {
                if skip_group_depth == Some(depth) {
                    skip_group_depth = None;
                }
                if state_stack.len() > 1 {
                    state_stack.pop();
                }
                depth = depth.saturating_sub(1);
                i += 1;
                continue;
            }
            if skip_group_depth.is_some() {
                i += 1;
                continue;
            }
            if b == b'\\' {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                if next == b'\\' || next == b'{' || next == b'}' {
                    push_text_char(
                        &mut current_para,
                        next as char,
                        state_stack.last().unwrap(),
                    );
                    i += 1;
                    continue;
                }
                if next == b'\'' && i + 2 < bytes.len() {
                    if let Ok(hex_byte) = u8::from_str_radix(&trimmed[i + 1..i + 3], 16) {
                        push_text_char(
                            &mut current_para,
                            hex_byte as char,
                            state_stack.last().unwrap(),
                        );
                    }
                    i += 3;
                    continue;
                }
                let word_start = i;
                while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                    i += 1;
                }
                let word = &trimmed[word_start..i];
                let num_start = i;
                if i < bytes.len() && bytes[i] == b'-' {
                    i += 1;
                }
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                let param: Option<i32> = if i > num_start {
                    trimmed[num_start..i].parse::<i32>().ok()
                } else {
                    None
                };
                if i < bytes.len() && bytes[i] == b' ' {
                    i += 1;
                }

                let fmt = state_stack.last_mut().unwrap();
                match word {
                    "b" => fmt.bold = param != Some(0),
                    "i" => fmt.italic = param != Some(0),
                    "ul" => fmt.underline = param != Some(0),
                    "ulnone" => fmt.underline = false,
                    "fs" => {
                        if let Some(hp) = param {
                            if hp > 0 {
                                fmt.font_size_pt = (hp / 2) as u16;
                            }
                        }
                    }
                    "f" => {
                        if let Some(idx) = param {
                            if let Some(name) = fonts.get(idx as usize) {
                                fmt.font_family = name.clone();
                            }
                        }
                    }
                    "cf" => {
                        if let Some(idx) = param {
                            if idx > 0 {
                                if let Some(&rgb) = colors.get((idx - 1) as usize) {
                                    fmt.color_rgb = rgb;
                                }
                            }
                        }
                    }
                    "ql" => current_para.alignment = ParagraphAlign::Left,
                    "qc" => current_para.alignment = ParagraphAlign::Center,
                    "qr" => current_para.alignment = ParagraphAlign::Right,
                    "qj" => current_para.alignment = ParagraphAlign::Justify,
                    "li" => {
                        if let Some(tw) = param {
                            current_para.indent_twips = tw;
                        }
                    }
                    "pard" => {
                        current_para.alignment = ParagraphAlign::Left;
                        current_para.bullet = false;
                        current_para.indent_twips = 0;
                    }
                    "landscape" => app.page_setup.orientation = PageOrientation::Landscape,
                    "margl" => {
                        if let Some(v) = param {
                            app.page_setup.margin_left_twips = v.max(0) as u32;
                        }
                    }
                    "margr" => {
                        if let Some(v) = param {
                            app.page_setup.margin_right_twips = v.max(0) as u32;
                        }
                    }
                    "margt" => {
                        if let Some(v) = param {
                            app.page_setup.margin_top_twips = v.max(0) as u32;
                        }
                    }
                    "margb" => {
                        if let Some(v) = param {
                            app.page_setup.margin_bottom_twips = v.max(0) as u32;
                        }
                    }
                    "par" => {
                        app.paragraphs.push(current_para);
                        current_para = Paragraph::default();
                    }
                    "tab" => push_text_char(&mut current_para, '\t', fmt),
                    "bullet" => current_para.bullet = true,
                    _ => {}
                }
                continue;
            }
            if b == b'\r' || b == b'\n' {
                i += 1;
                continue;
            }
            let ch = trimmed[i..].chars().next().unwrap();
            push_text_char(&mut current_para, ch, state_stack.last().unwrap());
            i += ch.len_utf8();
        }
        if !current_para.runs.is_empty() || app.paragraphs.is_empty() || current_para.bullet {
            app.paragraphs.push(current_para);
        }
        Ok(app)
    }
}

fn push_text_char(para: &mut Paragraph, ch: char, fmt: &CharFormat) {
    if let Some(last) = para.runs.last_mut() {
        if &last.format == fmt {
            last.text.push(ch);
            return;
        }
    }
    para.runs.push(TextRun {
        text: ch.to_string(),
        format: fmt.clone(),
    });
}

fn escape_rtf(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            _ => out.push(ch),
        }
    }
    out
}

fn parse_font_table(rtf: &str) -> Vec<String> {
    let mut fonts = Vec::new();
    let Some(start) = rtf.find("{\\fonttbl") else {
        return fonts;
    };
    let rest = &rtf[start + 9..];
    let mut depth = 1usize;
    let mut end = rest.len();
    for (idx, b) in rest.bytes().enumerate() {
        if b == b'{' {
            depth += 1;
        } else if b == b'}' {
            depth -= 1;
            if depth == 0 {
                end = idx;
                break;
            }
        }
    }
    let body = &rest[..end];
    for entry in body.split(';') {
        if let Some(space_idx) = entry.rfind(' ') {
            let name = entry[space_idx + 1..].trim();
            if !name.is_empty() {
                fonts.push(name.to_string());
            }
        }
    }
    fonts
}

fn parse_color_table(rtf: &str) -> Vec<(u8, u8, u8)> {
    let mut colors = Vec::new();
    let Some(start) = rtf.find("{\\colortbl") else {
        return colors;
    };
    let rest = &rtf[start + 10..];
    let Some(end) = rest.find('}') else {
        return colors;
    };
    let body = &rest[..end];
    for entry in body.split(';') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let r = extract_color_channel(trimmed, "\\red").unwrap_or(0);
        let g = extract_color_channel(trimmed, "\\green").unwrap_or(0);
        let b = extract_color_channel(trimmed, "\\blue").unwrap_or(0);
        colors.push((r, g, b));
    }
    colors
}

fn extract_color_channel(entry: &str, prefix: &str) -> Option<u8> {
    let idx = entry.find(prefix)?;
    let digits: String = entry[idx + prefix.len()..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u8>().ok()
}
