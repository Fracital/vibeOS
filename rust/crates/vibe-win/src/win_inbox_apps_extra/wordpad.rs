//! `wordpad.exe`: Windows WordPad rich text editor.
//!
//! Implements RTF 1.x parsing and serialization, rich paragraph formatting
//! (bold, italic, underline, font family, size, color, alignment), bullet
//! lists, undo/redo history, page setup, interactive mouse/keyboard input,
//! and RGBA32 rendering through `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in WordPad.
pub const WORDPAD_OWNER_NAME: &str = "Darcy Reed";
pub const WORDPAD_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const WORDPAD_USER_PROFILE: &str = r"C:\Users\user";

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
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub active_ribbon_tab: usize,
    pub active_paragraph: usize,
    pub active_format: CharFormat,
    pub word_wrap: bool,
    pub show_ruler: bool,
    pub zoom_pct: u16,
    pub status_message: String,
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
            owner_name: WORDPAD_OWNER_NAME.to_string(),
            owner_email: WORDPAD_OWNER_EMAIL.to_string(),
            user_profile: WORDPAD_USER_PROFILE.to_string(),
            active_ribbon_tab: 0,
            active_paragraph: 0,
            active_format: CharFormat::default(),
            word_wrap: true,
            show_ruler: true,
            zoom_pct: 100,
            status_message: "Ready".to_string(),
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

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(580) as i32;
        let _h = height.max(400) as i32;

        // Ribbon tab strip at y = 36..60
        if (36..60).contains(&y) {
            if (12..82).contains(&x) {
                self.active_ribbon_tab = 0;
                self.status_message = "Home tab".to_string();
                return true;
            }
            if (86..156).contains(&x) {
                self.active_ribbon_tab = 1;
                self.status_message = "View tab".to_string();
                return true;
            }
        }

        // Ribbon toolbar buttons at y = 66..92
        if (66..92).contains(&y) {
            if self.active_ribbon_tab == 0 {
                if (12..40).contains(&x) {
                    self.active_format.bold = !self.active_format.bold;
                    self.status_message = if self.active_format.bold {
                        "Bold enabled".to_string()
                    } else {
                        "Bold disabled".to_string()
                    };
                    return true;
                }
                if (44..72).contains(&x) {
                    self.active_format.italic = !self.active_format.italic;
                    self.status_message = if self.active_format.italic {
                        "Italic enabled".to_string()
                    } else {
                        "Italic disabled".to_string()
                    };
                    return true;
                }
                if (76..104).contains(&x) {
                    self.active_format.underline = !self.active_format.underline;
                    self.status_message = if self.active_format.underline {
                        "Underline enabled".to_string()
                    } else {
                        "Underline disabled".to_string()
                    };
                    return true;
                }
                if (112..144).contains(&x) {
                    self.active_format.font_size_pt =
                        self.active_format.font_size_pt.saturating_sub(2).max(8);
                    self.status_message = format!("Font size {} pt", self.active_format.font_size_pt);
                    return true;
                }
                if (148..180).contains(&x) {
                    self.active_format.font_size_pt =
                        (self.active_format.font_size_pt + 2).min(48);
                    self.status_message = format!("Font size {} pt", self.active_format.font_size_pt);
                    return true;
                }
                let p_idx = self
                    .active_paragraph
                    .min(self.paragraphs.len().saturating_sub(1));
                let cur_bullet = self.paragraphs.get(p_idx).map(|p| p.bullet).unwrap_or(false);
                let cur_align = self
                    .paragraphs
                    .get(p_idx)
                    .map(|p| p.alignment)
                    .unwrap_or(ParagraphAlign::Left);
                if (190..232).contains(&x) {
                    self.set_paragraph_style(p_idx, ParagraphAlign::Left, cur_bullet);
                    self.status_message = "Align Left".to_string();
                    return true;
                }
                if (236..288).contains(&x) {
                    self.set_paragraph_style(p_idx, ParagraphAlign::Center, cur_bullet);
                    self.status_message = "Align Center".to_string();
                    return true;
                }
                if (292..338).contains(&x) {
                    self.set_paragraph_style(p_idx, ParagraphAlign::Right, cur_bullet);
                    self.status_message = "Align Right".to_string();
                    return true;
                }
                if (346..400).contains(&x) {
                    self.set_paragraph_style(p_idx, cur_align, !cur_bullet);
                    self.status_message = if !cur_bullet {
                        "Bullet list on".to_string()
                    } else {
                        "Bullet list off".to_string()
                    };
                    return true;
                }
                if (410..462).contains(&x) {
                    let ok = self.undo();
                    self.status_message = if ok {
                        "Undo".to_string()
                    } else {
                        "Nothing to undo".to_string()
                    };
                    return ok;
                }
                if (466..518).contains(&x) {
                    let ok = self.redo();
                    self.status_message = if ok {
                        "Redo".to_string()
                    } else {
                        "Nothing to redo".to_string()
                    };
                    return ok;
                }
            } else {
                // View tab controls
                if (12..72).contains(&x) {
                    self.zoom_pct = self.zoom_pct.saturating_sub(10).max(50);
                    self.status_message = format!("Zoom {}%", self.zoom_pct);
                    return true;
                }
                if (78..138).contains(&x) {
                    self.zoom_pct = (self.zoom_pct + 10).min(200);
                    self.status_message = format!("Zoom {}%", self.zoom_pct);
                    return true;
                }
                if (144..198).contains(&x) {
                    self.zoom_pct = 100;
                    self.status_message = "Zoom 100%".to_string();
                    return true;
                }
                if (210..294).contains(&x) {
                    self.show_ruler = !self.show_ruler;
                    self.status_message = if self.show_ruler {
                        "Ruler shown".to_string()
                    } else {
                        "Ruler hidden".to_string()
                    };
                    return true;
                }
                if (304..410).contains(&x) {
                    self.word_wrap = !self.word_wrap;
                    self.status_message = if self.word_wrap {
                        "Word wrap enabled".to_string()
                    } else {
                        "Word wrap disabled".to_string()
                    };
                    return true;
                }
            }
        }

        // Document canvas paragraph selection
        let page_x = 36;
        let page_w = (w - 72).max(300);
        let page_y = if self.show_ruler { 126 } else { 104 };
        let line_h = 24;
        if (page_x..page_x + page_w).contains(&x) && y >= page_y + 12 {
            let idx = ((y - (page_y + 12)) / line_h) as usize;
            if idx < self.paragraphs.len() {
                self.active_paragraph = idx;
                self.status_message = format!("Paragraph {}", idx + 1);
                return true;
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            // VK_RETURN: insert new paragraph after active_paragraph
            0x0D => {
                self.push_undo();
                let insert_at = (self.active_paragraph + 1).min(self.paragraphs.len());
                self.paragraphs.insert(insert_at, Paragraph::default());
                self.active_paragraph = insert_at;
                self.status_message = format!("Paragraph {}", self.active_paragraph + 1);
                true
            }
            // VK_BACK: delete last character in active paragraph
            0x08 => {
                if self.paragraphs.is_empty() {
                    return false;
                }
                let p_idx = self.active_paragraph.min(self.paragraphs.len() - 1);
                if let Some(last_run) = self.paragraphs[p_idx].runs.last_mut() {
                    if !last_run.text.is_empty() {
                        self.push_undo();
                        let p_idx = self.active_paragraph.min(self.paragraphs.len() - 1);
                        if let Some(run) = self.paragraphs[p_idx].runs.last_mut() {
                            run.text.pop();
                            if run.text.is_empty() {
                                self.paragraphs[p_idx].runs.pop();
                            }
                        }
                        self.status_message = "Deleted character".to_string();
                        return true;
                    }
                }
                if p_idx > 0 && self.paragraphs[p_idx].runs.is_empty() {
                    self.push_undo();
                    self.paragraphs.remove(p_idx);
                    self.active_paragraph = p_idx - 1;
                    self.status_message = format!("Paragraph {}", self.active_paragraph + 1);
                    return true;
                }
                false
            }
            // VK_UP
            0x26 => {
                if self.active_paragraph > 0 {
                    self.active_paragraph -= 1;
                    self.status_message = format!("Paragraph {}", self.active_paragraph + 1);
                    true
                } else {
                    false
                }
            }
            // VK_DOWN
            0x28 => {
                if self.active_paragraph + 1 < self.paragraphs.len() {
                    self.active_paragraph += 1;
                    self.status_message = format!("Paragraph {}", self.active_paragraph + 1);
                    true
                } else {
                    false
                }
            }
            // VK_TAB: switch ribbon tab
            0x09 => {
                self.active_ribbon_tab = 1 - self.active_ribbon_tab;
                self.status_message = if self.active_ribbon_tab == 0 {
                    "Home tab".to_string()
                } else {
                    "View tab".to_string()
                };
                true
            }
            // VK_F2: toggle Bold
            0x71 => {
                self.active_format.bold = !self.active_format.bold;
                true
            }
            // VK_F3: toggle Italic
            0x72 => {
                self.active_format.italic = !self.active_format.italic;
                true
            }
            // VK_F4: toggle Underline
            0x73 => {
                self.active_format.underline = !self.active_format.underline;
                true
            }
            // VK_F5: toggle Bullet on active paragraph
            0x74 => {
                let p_idx = self
                    .active_paragraph
                    .min(self.paragraphs.len().saturating_sub(1));
                let cur_bullet = self.paragraphs.get(p_idx).map(|p| p.bullet).unwrap_or(false);
                let cur_align = self
                    .paragraphs
                    .get(p_idx)
                    .map(|p| p.alignment)
                    .unwrap_or(ParagraphAlign::Left);
                self.set_paragraph_style(p_idx, cur_align, !cur_bullet);
                true
            }
            // VK_F6: Undo
            0x75 => self.undo(),
            // VK_F7: Redo
            0x76 => self.redo(),
            _ => false,
        }
    }

    /// Handles a printable Unicode character input (`WM_CHAR`).
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        self.push_undo();
        if self.paragraphs.is_empty() {
            self.paragraphs.push(Paragraph::default());
        }
        let p_idx = self.active_paragraph.min(self.paragraphs.len() - 1);
        let fmt = self.active_format.clone();
        push_text_char(&mut self.paragraphs[p_idx], ch, &fmt);
        self.status_message = format!("Editing paragraph {}", p_idx + 1);
        true
    }

    /// Renders WordPad (`wordpad.exe`) to RGBA32 using host TrueType text rendering.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(580) as usize;
        let h = height.max(400) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let workspace_bg = [0xD9, 0xDF, 0xE8, 0xFF];
        let ribbon_bg = [0xF5, 0xF6, 0xF7, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB8, 0xC0, 0xCC, 0xFF];
        let accent = [0x00, 0x67, 0xC0, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, workspace_bg);

        // Title / identity bar
        fill_rect(&mut buf, w, 0, 0, wi, 36, surface);
        fill_rect(&mut buf, w, 0, 35, wi, 1, border);
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            9,
            &self.title,
            fg,
            TextStyle::bold(12.5),
            240,
        );
        let identity = format!(
            "{} | {} | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            230,
            11,
            &identity,
            muted,
            TextStyle::regular(10.0),
            wi - 12,
        );

        // Ribbon tabs + toolbar backdrop
        fill_rect(&mut buf, w, 0, 36, wi, 62, ribbon_bg);
        fill_rect(&mut buf, w, 0, 97, wi, 1, border);
        draw_tab(&mut buf, w, 12, 36, 70, 24, "Home", self.active_ribbon_tab == 0, fg, accent);
        draw_tab(&mut buf, w, 86, 36, 70, 24, "View", self.active_ribbon_tab == 1, fg, accent);

        let p_idx = self
            .active_paragraph
            .min(self.paragraphs.len().saturating_sub(1));
        let cur_para = self.paragraphs.get(p_idx);
        let cur_align = cur_para.map(|p| p.alignment).unwrap_or(ParagraphAlign::Left);
        let cur_bullet = cur_para.map(|p| p.bullet).unwrap_or(false);

        if self.active_ribbon_tab == 0 {
            draw_toggle_btn(&mut buf, w, 12, 66, 28, 26, "B", self.active_format.bold, fg, accent);
            draw_toggle_btn(&mut buf, w, 44, 66, 28, 26, "I", self.active_format.italic, fg, accent);
            draw_toggle_btn(&mut buf, w, 76, 66, 28, 26, "U", self.active_format.underline, fg, accent);
            draw_toggle_btn(&mut buf, w, 112, 66, 32, 26, "A-", false, fg, accent);
            draw_toggle_btn(&mut buf, w, 148, 66, 32, 26, "A+", false, fg, accent);
            draw_toggle_btn(
                &mut buf,
                w,
                190,
                66,
                42,
                26,
                "Left",
                cur_align == ParagraphAlign::Left,
                fg,
                accent,
            );
            draw_toggle_btn(
                &mut buf,
                w,
                236,
                66,
                52,
                26,
                "Center",
                cur_align == ParagraphAlign::Center,
                fg,
                accent,
            );
            draw_toggle_btn(
                &mut buf,
                w,
                292,
                66,
                46,
                26,
                "Right",
                cur_align == ParagraphAlign::Right,
                fg,
                accent,
            );
            draw_toggle_btn(&mut buf, w, 346, 66, 54, 26, "Bullet", cur_bullet, fg, accent);
            draw_toggle_btn(&mut buf, w, 410, 66, 52, 26, "Undo", self.can_undo(), fg, accent);
            draw_toggle_btn(&mut buf, w, 466, 66, 52, 26, "Redo", self.can_redo(), fg, accent);
        } else {
            draw_toggle_btn(&mut buf, w, 12, 66, 60, 26, "Zoom -", false, fg, accent);
            draw_toggle_btn(&mut buf, w, 78, 66, 60, 26, "Zoom +", false, fg, accent);
            draw_toggle_btn(&mut buf, w, 144, 66, 54, 26, "100%", self.zoom_pct == 100, fg, accent);
            draw_checkbox(&mut buf, w, 210, 72, "Ruler", self.show_ruler, fg, accent);
            draw_checkbox(&mut buf, w, 304, 72, "Word wrap", self.word_wrap, fg, accent);
        }

        // Optional ruler
        let page_x = 36;
        let page_w = (wi - 72).max(300);
        if self.show_ruler {
            fill_rect(&mut buf, w, page_x, 102, page_w, 18, surface);
            stroke_rect(&mut buf, w, page_x, 102, page_w, 18, border);
            let mut tick_x = page_x + 20;
            let mut inch = 1;
            while tick_x < page_x + page_w - 16 {
                fill_rect(&mut buf, w, tick_x, 112, 1, 8, muted);
                let lbl = format!("{}", inch);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tick_x + 3,
                    104,
                    &lbl,
                    muted,
                    TextStyle::regular(9.0),
                    tick_x + 20,
                );
                tick_x += 72;
                inch += 1;
            }
        }

        // Document paper sheet
        let page_y = if self.show_ruler { 126 } else { 104 };
        let page_h = (hi - page_y - 26).max(160);
        fill_rect(&mut buf, w, page_x, page_y, page_w, page_h, surface);
        stroke_rect(&mut buf, w, page_x, page_y, page_w, page_h, border);

        let line_h = 24;
        for (idx, para) in self.paragraphs.iter().enumerate() {
            let py = page_y + 12 + (idx as i32) * line_h;
            if py + line_h > page_y + page_h - 6 {
                break;
            }
            if idx == self.active_paragraph {
                fill_rect(
                    &mut buf,
                    w,
                    page_x + 4,
                    py - 2,
                    page_w - 8,
                    line_h - 2,
                    [0xEC, 0xF4, 0xFC, 0xFF],
                );
            }
            let mut line_text = String::new();
            if para.bullet {
                line_text.push_str("* ");
            }
            let mut bold = self.active_format.bold;
            let mut color = fg;
            let mut font_sz = self.active_format.font_size_pt as f32;
            if let Some(first_run) = para.runs.first() {
                bold = first_run.format.bold;
                color = [
                    first_run.format.color_rgb.0,
                    first_run.format.color_rgb.1,
                    first_run.format.color_rgb.2,
                    0xFF,
                ];
                font_sz = first_run.format.font_size_pt as f32;
            }
            for run in &para.runs {
                line_text.push_str(&run.text);
            }
            if line_text.is_empty() && idx == self.active_paragraph {
                line_text.push('|');
            }
            let style = if bold {
                TextStyle::bold(font_sz.clamp(9.0, 22.0))
            } else {
                TextStyle::regular(font_sz.clamp(9.0, 22.0))
            };
            let tw = measure_text_px(&line_text, style);
            let tx = match para.alignment {
                ParagraphAlign::Left | ParagraphAlign::Justify => page_x + 14,
                ParagraphAlign::Center => page_x + ((page_w - tw) / 2).max(14),
                ParagraphAlign::Right => (page_x + page_w - tw - 14).max(page_x + 14),
            };
            draw_text_rgba32(&mut buf, w, tx, py + 3, &line_text, color, style, page_x + page_w - 10);
        }

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        let status = format!(
            "{} | {} {}pt | Zoom {}% | {}",
            self.status_message,
            self.active_format.font_family,
            self.active_format.font_size_pt,
            self.zoom_pct,
            if self.dirty { "Modified" } else { "Saved" }
        );
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
            &status,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

#[allow(clippy::too_many_arguments)]
fn draw_tab(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    active: bool,
    fg: [u8; 4],
    accent: [u8; 4],
) {
    let bg = if active {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        [0xE6, 0xE8, 0xEC, 0xFF]
    };
    fill_rect(buf, stride_px, x, y, w, h, bg);
    stroke_rect(buf, stride_px, x, y, w, h, [0xB8, 0xC0, 0xCC, 0xFF]);
    if active {
        fill_rect(buf, stride_px, x, y, w, 3, accent);
    }
    let style = if active {
        TextStyle::bold(10.5)
    } else {
        TextStyle::regular(10.5)
    };
    let tw = measure_text_px(label, style);
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(buf, stride_px, tx, y + 6, label, fg, style, x + w - 4);
}

#[allow(clippy::too_many_arguments)]
fn draw_toggle_btn(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    active: bool,
    fg: [u8; 4],
    accent: [u8; 4],
) {
    let bg = if active {
        [0xCE, 0xE3, 0xF8, 0xFF]
    } else {
        [0xE9, 0xEC, 0xF0, 0xFF]
    };
    let bd = if active {
        accent
    } else {
        [0xB0, 0xB8, 0xC4, 0xFF]
    };
    fill_rect(buf, stride_px, x, y, w, h, bg);
    stroke_rect(buf, stride_px, x, y, w, h, bd);
    let style = if active {
        TextStyle::bold(10.5)
    } else {
        TextStyle::regular(10.5)
    };
    let tw = measure_text_px(label, style);
    let tx = x + ((w - tw) / 2).max(3);
    draw_text_rgba32(buf, stride_px, tx, y + 6, label, fg, style, x + w - 3);
}

#[allow(clippy::too_many_arguments)]
fn draw_checkbox(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    label: &str,
    checked: bool,
    fg: [u8; 4],
    accent: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, 13, 13, [0xFF, 0xFF, 0xFF, 0xFF]);
    stroke_rect(buf, stride_px, x, y, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
    if checked {
        fill_rect(buf, stride_px, x + 3, y + 3, 7, 7, accent);
    }
    draw_text_rgba32(buf, stride_px, x + 18, y, label, fg, TextStyle::regular(10.5), x + 120);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wordpad_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = WordPadApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 600u32;
        let h = 420u32;
        let fb_initial = app.render_rgba32(w, h);

        // Click Bold button and type text
        assert!(app.handle_mouse_click(24, 76, w, h));
        assert!(app.active_format.bold);
        for ch in "Hello".chars() {
            assert!(app.handle_char(ch));
        }
        assert_eq!(app.plain_text(), "Hello");
        let fb_typed = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_typed);

        // Click Center alignment and Bullet buttons
        assert!(app.handle_mouse_click(250, 76, w, h));
        assert_eq!(app.paragraphs[0].alignment, ParagraphAlign::Center);
        assert!(app.handle_mouse_click(360, 76, w, h));
        assert!(app.paragraphs[0].bullet);
        let fb_styled = app.render_rgba32(w, h);
        assert_ne!(fb_typed, fb_styled);

        // Switch to View tab, hide ruler, zoom in
        assert!(app.handle_mouse_click(110, 48, w, h));
        assert_eq!(app.active_ribbon_tab, 1);
        assert!(app.handle_mouse_click(220, 78, w, h));
        assert!(!app.show_ruler);
        assert!(app.handle_mouse_click(100, 78, w, h));
        assert_eq!(app.zoom_pct, 110);
        let fb_view = app.render_rgba32(w, h);
        assert_ne!(fb_styled, fb_view);

        // Keyboard: Return adds a new paragraph, char types into it
        assert!(app.handle_keydown(0x0D));
        assert_eq!(app.paragraphs.len(), 2);
        assert_eq!(app.active_paragraph, 1);
        assert!(app.handle_char('!'));
        let fb_para2 = app.render_rgba32(w, h);
        assert_ne!(fb_view, fb_para2);

        // Verify host TrueType text renderer callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
