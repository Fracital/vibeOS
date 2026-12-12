//! `dwrite.dll` DirectWrite Text Layout and ClearType Rasterization Engine.
//!
//! Provides `DWriteFactory`, `DWriteTextFormat`, `DWriteTextLayout` (multi-line
//! word-wrapping, per-range inline styles, ellipsis trimming, text and line
//! metrics, point and text-position hit testing), and a 3x horizontal subpixel
//! ClearType RGB coverage mask generator with a 5-tap LCD color filter.

use super::usp10::{self, ScriptItem};

/// Font weight clamped to the DirectWrite range `100..=900`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DWriteFontWeight(u16);

impl DWriteFontWeight {
    pub const THIN: Self = Self(100);
    pub const EXTRA_LIGHT: Self = Self(200);
    pub const LIGHT: Self = Self(300);
    pub const REGULAR: Self = Self(400);
    pub const MEDIUM: Self = Self(500);
    pub const SEMI_BOLD: Self = Self(600);
    pub const BOLD: Self = Self(700);
    pub const EXTRA_BOLD: Self = Self(800);
    pub const BLACK: Self = Self(900);

    pub fn new(weight: u16) -> Self {
        Self(weight.clamp(100, 900))
    }

    pub fn value(self) -> u16 {
        self.0
    }
}

impl Default for DWriteFontWeight {
    fn default() -> Self {
        Self::REGULAR
    }
}

/// Font slant style (`DWRITE_FONT_STYLE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DWriteFontStyle {
    #[default]
    Normal,
    Oblique,
    Italic,
}

/// Horizontal text alignment (`DWRITE_TEXT_ALIGNMENT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DWriteTextAlignment {
    #[default]
    Leading,
    Trailing,
    Center,
    Justified,
}

/// Vertical paragraph alignment (`DWRITE_PARAGRAPH_ALIGNMENT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DWriteParagraphAlignment {
    #[default]
    Near,
    Far,
    Center,
}

/// Word-wrapping mode (`DWRITE_WORD_WRAPPING`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DWriteWordWrapping {
    #[default]
    Wrap,
    NoWrap,
    EmergencyBreak,
    WholeWord,
    Character,
}

/// Text trimming granularity (`DWRITE_TRIMMING_GRANULARITY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DWriteTrimmingGranularity {
    #[default]
    None,
    Character,
    Word,
}

/// Text trimming options (`DWRITE_TRIMMING`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DWriteTrimming {
    pub granularity: DWriteTrimmingGranularity,
    pub delimiter: Option<char>,
    pub delimiter_count: u32,
    pub ellipsis: String,
}

impl Default for DWriteTrimming {
    fn default() -> Self {
        Self {
            granularity: DWriteTrimmingGranularity::None,
            delimiter: None,
            delimiter_count: 0,
            ellipsis: "...".to_string(),
        }
    }
}

impl DWriteTrimming {
    pub fn ellipsis_character() -> Self {
        Self {
            granularity: DWriteTrimmingGranularity::Character,
            ..Self::default()
        }
    }

    pub fn ellipsis_word() -> Self {
        Self {
            granularity: DWriteTrimmingGranularity::Word,
            ..Self::default()
        }
    }
}

/// Logical character range (`DWRITE_TEXT_RANGE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DWriteTextRange {
    pub start_position: usize,
    pub length: usize,
}

impl DWriteTextRange {
    pub fn new(start_position: usize, length: usize) -> Self {
        Self {
            start_position,
            length,
        }
    }

    pub fn contains(self, pos: usize) -> bool {
        pos >= self.start_position && pos < self.start_position.saturating_add(self.length)
    }
}

/// Resolved inline styling at a character position.
#[derive(Debug, Clone, PartialEq)]
pub struct DWriteInlineStyle {
    pub font_family: String,
    pub font_weight: DWriteFontWeight,
    pub font_style: DWriteFontStyle,
    pub font_size: f32,
    pub underline: bool,
    pub strikethrough: bool,
    pub color: Option<[u8; 4]>,
}

#[derive(Debug, Clone)]
struct StyleSpan {
    range: DWriteTextRange,
    font_family: Option<String>,
    font_weight: Option<DWriteFontWeight>,
    font_style: Option<DWriteFontStyle>,
    font_size: Option<f32>,
    underline: Option<bool>,
    strikethrough: Option<bool>,
    color: Option<[u8; 4]>,
}

/// Format descriptor shared by one or more layouts (`IDWriteTextFormat`).
#[derive(Debug, Clone, PartialEq)]
pub struct DWriteTextFormat {
    pub font_family: String,
    pub font_weight: DWriteFontWeight,
    pub font_style: DWriteFontStyle,
    pub font_size: f32,
    pub locale: String,
    pub text_alignment: DWriteTextAlignment,
    pub paragraph_alignment: DWriteParagraphAlignment,
    pub word_wrapping: DWriteWordWrapping,
    pub trimming: DWriteTrimming,
    pub line_spacing_multiplier: f32,
}

impl DWriteTextFormat {
    pub fn new(
        font_family: impl Into<String>,
        font_weight: DWriteFontWeight,
        font_style: DWriteFontStyle,
        font_size: f32,
        locale: impl Into<String>,
    ) -> Self {
        Self {
            font_family: font_family.into(),
            font_weight,
            font_style,
            font_size: font_size.max(1.0),
            locale: locale.into(),
            text_alignment: DWriteTextAlignment::Leading,
            paragraph_alignment: DWriteParagraphAlignment::Near,
            word_wrapping: DWriteWordWrapping::Wrap,
            trimming: DWriteTrimming::default(),
            line_spacing_multiplier: 1.25,
        }
    }

    pub fn set_text_alignment(&mut self, alignment: DWriteTextAlignment) -> &mut Self {
        self.text_alignment = alignment;
        self
    }

    pub fn set_paragraph_alignment(&mut self, alignment: DWriteParagraphAlignment) -> &mut Self {
        self.paragraph_alignment = alignment;
        self
    }

    pub fn set_word_wrapping(&mut self, wrapping: DWriteWordWrapping) -> &mut Self {
        self.word_wrapping = wrapping;
        self
    }

    pub fn set_trimming(&mut self, trimming: DWriteTrimming) -> &mut Self {
        self.trimming = trimming;
        self
    }
}

/// Overall metrics of a laid-out text block (`DWRITE_TEXT_METRICS`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DWriteTextMetrics {
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub width_including_trailing_whitespace: f32,
    pub height: f32,
    pub layout_width: f32,
    pub layout_height: f32,
    pub max_bidi_reordering_depth: u32,
    pub line_count: u32,
}

/// Per-line layout metrics (`DWRITE_LINE_METRICS`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DWriteLineMetrics {
    pub length: usize,
    pub trailing_whitespace_length: usize,
    pub newline_length: usize,
    pub height: f32,
    pub baseline: f32,
    pub is_trimmed: bool,
}

/// Hit-test geometry box (`DWRITE_HIT_TEST_METRICS`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DWriteHitTestMetrics {
    pub text_position: usize,
    pub length: usize,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub bidi_level: u8,
    pub is_text: bool,
    pub is_trimmed: bool,
}

/// Result of [`DWriteTextLayout::hit_test_point`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DWritePointHitTest {
    pub is_trailing_hit: bool,
    pub is_inside: bool,
    pub metrics: DWriteHitTestMetrics,
}

/// A laid-out glyph cell on a line, used for hit testing and Direct2D rendering.
#[derive(Debug, Clone, PartialEq)]
pub struct DWriteLaidOutGlyph {
    pub text_position: usize,
    pub ch: char,
    pub x: f32,
    pub advance: f32,
    pub bidi_level: u8,
    pub font_size: f32,
    pub font_weight: DWriteFontWeight,
    pub font_style: DWriteFontStyle,
    pub underline: bool,
    pub strikethrough: bool,
    pub color: Option<[u8; 4]>,
    pub is_ellipsis: bool,
}

/// A single laid-out visual line within a [`DWriteTextLayout`].
#[derive(Debug, Clone, PartialEq)]
pub struct DWriteLayoutLine {
    pub start_position: usize,
    pub length: usize,
    pub trailing_whitespace_length: usize,
    pub newline_length: usize,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub width_including_trailing_whitespace: f32,
    pub height: f32,
    pub baseline: f32,
    pub is_trimmed: bool,
    pub glyphs: Vec<DWriteLaidOutGlyph>,
}

/// ClearType subpixel RGB coverage mask (3 bytes per pixel: R, G, B alpha in `0..=255`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DWriteClearTypeMask {
    pub width: u32,
    pub height: u32,
    pub rgb_coverage: Vec<u8>,
}

impl DWriteClearTypeMask {
    pub fn pixel_rgb(&self, x: u32, y: u32) -> [u8; 3] {
        if x >= self.width || y >= self.height {
            return [0, 0, 0];
        }
        let idx = ((y * self.width + x) * 3) as usize;
        [
            self.rgb_coverage[idx],
            self.rgb_coverage[idx + 1],
            self.rgb_coverage[idx + 2],
        ]
    }
}

/// DirectWrite factory (`IDWriteFactory`).
#[derive(Debug, Clone)]
pub struct DWriteFactory {
    system_fonts: Vec<String>,
}

impl Default for DWriteFactory {
    fn default() -> Self {
        Self::new()
    }
}

impl DWriteFactory {
    pub fn new() -> Self {
        Self {
            system_fonts: vec![
                "Segoe UI".to_string(),
                "Arial".to_string(),
                "Consolas".to_string(),
                "Tahoma".to_string(),
                "Times New Roman".to_string(),
                "MS Shell Dlg".to_string(),
            ],
        }
    }

    pub fn system_font_families(&self) -> &[String] {
        &self.system_fonts
    }

    pub fn register_font_family(&mut self, family: impl Into<String>) {
        let f = family.into();
        if !self.system_fonts.iter().any(|x| x.eq_ignore_ascii_case(&f)) {
            self.system_fonts.push(f);
        }
    }

    pub fn create_text_format(
        &self,
        font_family: impl Into<String>,
        font_weight: DWriteFontWeight,
        font_style: DWriteFontStyle,
        font_size: f32,
        locale: impl Into<String>,
    ) -> DWriteTextFormat {
        DWriteTextFormat::new(font_family, font_weight, font_style, font_size, locale)
    }

    pub fn create_text_layout(
        &self,
        text: impl Into<String>,
        format: DWriteTextFormat,
        max_width: f32,
        max_height: f32,
    ) -> DWriteTextLayout {
        DWriteTextLayout::new(text, format, max_width, max_height)
    }

    /// Generates a ClearType subpixel RGB coverage mask for a single character.
    pub fn rasterize_cleartype_glyph(
        &self,
        ch: char,
        font_size: f32,
        weight: DWriteFontWeight,
        style: DWriteFontStyle,
    ) -> DWriteClearTypeMask {
        rasterize_cleartype_glyph(ch, font_size, weight, style)
    }
}

/// Multi-line DirectWrite text layout (`IDWriteTextLayout`).
#[derive(Debug, Clone)]
pub struct DWriteTextLayout {
    text: String,
    chars: Vec<char>,
    format: DWriteTextFormat,
    max_width: f32,
    max_height: f32,
    spans: Vec<StyleSpan>,
    lines: Vec<DWriteLayoutLine>,
    dirty: bool,
}

impl DWriteTextLayout {
    pub fn new(
        text: impl Into<String>,
        format: DWriteTextFormat,
        max_width: f32,
        max_height: f32,
    ) -> Self {
        let text = text.into();
        let chars: Vec<char> = text.chars().collect();
        let mut layout = Self {
            text,
            chars,
            format,
            max_width: max_width.max(0.0),
            max_height: max_height.max(0.0),
            spans: Vec::new(),
            lines: Vec::new(),
            dirty: true,
        };
        layout.ensure_layout();
        layout
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn format(&self) -> &DWriteTextFormat {
        &self.format
    }

    pub fn set_max_width(&mut self, max_width: f32) {
        self.max_width = max_width.max(0.0);
        self.dirty = true;
    }

    pub fn set_max_height(&mut self, max_height: f32) {
        self.max_height = max_height.max(0.0);
        self.dirty = true;
    }

    pub fn set_text_alignment(&mut self, alignment: DWriteTextAlignment) {
        self.format.text_alignment = alignment;
        self.dirty = true;
    }

    pub fn set_paragraph_alignment(&mut self, alignment: DWriteParagraphAlignment) {
        self.format.paragraph_alignment = alignment;
        self.dirty = true;
    }

    pub fn set_word_wrapping(&mut self, wrapping: DWriteWordWrapping) {
        self.format.word_wrapping = wrapping;
        self.dirty = true;
    }

    pub fn set_trimming(&mut self, trimming: DWriteTrimming) {
        self.format.trimming = trimming;
        self.dirty = true;
    }

    pub fn set_font_family(&mut self, family: impl Into<String>, range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: Some(family.into()),
            font_weight: None,
            font_style: None,
            font_size: None,
            underline: None,
            strikethrough: None,
            color: None,
        });
        self.dirty = true;
    }

    pub fn set_font_weight(&mut self, weight: DWriteFontWeight, range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: None,
            font_weight: Some(weight),
            font_style: None,
            font_size: None,
            underline: None,
            strikethrough: None,
            color: None,
        });
        self.dirty = true;
    }

    pub fn set_font_style(&mut self, style: DWriteFontStyle, range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: None,
            font_weight: None,
            font_style: Some(style),
            font_size: None,
            underline: None,
            strikethrough: None,
            color: None,
        });
        self.dirty = true;
    }

    pub fn set_font_size(&mut self, size: f32, range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: None,
            font_weight: None,
            font_style: None,
            font_size: Some(size.max(1.0)),
            underline: None,
            strikethrough: None,
            color: None,
        });
        self.dirty = true;
    }

    pub fn set_underline(&mut self, underline: bool, range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: None,
            font_weight: None,
            font_style: None,
            font_size: None,
            underline: Some(underline),
            strikethrough: None,
            color: None,
        });
        self.dirty = true;
    }

    pub fn set_strikethrough(&mut self, strikethrough: bool, range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: None,
            font_weight: None,
            font_style: None,
            font_size: None,
            underline: None,
            strikethrough: Some(strikethrough),
            color: None,
        });
        self.dirty = true;
    }

    pub fn set_color(&mut self, rgba: [u8; 4], range: DWriteTextRange) {
        self.spans.push(StyleSpan {
            range,
            font_family: None,
            font_weight: None,
            font_style: None,
            font_size: None,
            underline: None,
            strikethrough: None,
            color: Some(rgba),
        });
        self.dirty = true;
    }

    /// Resolves effective inline style at logical character index `pos`.
    pub fn style_at(&self, pos: usize) -> DWriteInlineStyle {
        let mut style = DWriteInlineStyle {
            font_family: self.format.font_family.clone(),
            font_weight: self.format.font_weight,
            font_style: self.format.font_style,
            font_size: self.format.font_size,
            underline: false,
            strikethrough: false,
            color: None,
        };
        for span in &self.spans {
            if span.range.contains(pos) {
                if let Some(ref f) = span.font_family {
                    style.font_family = f.clone();
                }
                if let Some(w) = span.font_weight {
                    style.font_weight = w;
                }
                if let Some(s) = span.font_style {
                    style.font_style = s;
                }
                if let Some(sz) = span.font_size {
                    style.font_size = sz;
                }
                if let Some(u) = span.underline {
                    style.underline = u;
                }
                if let Some(st) = span.strikethrough {
                    style.strikethrough = st;
                }
                if let Some(c) = span.color {
                    style.color = Some(c);
                }
            }
        }
        style
    }

    /// Returns the computed visual lines, recomputing if any property changed.
    pub fn lines(&mut self) -> &[DWriteLayoutLine] {
        self.ensure_layout();
        &self.lines
    }

    fn char_advance(&self, ch: char, style: &DWriteInlineStyle) -> f32 {
        if ch == '\n' || ch == '\r' {
            return 0.0;
        }
        let base = usp10::glyph_base_advance(usp10::char_to_glyph(ch), style.font_size.round() as i32) as f32;
        let bold_factor = if style.font_weight.value() >= 700 { 1.06 } else { 1.0 };
        (base * bold_factor).max(1.0)
    }

    fn ensure_layout(&mut self) {
        if !self.dirty {
            return;
        }
        self.dirty = false;
        self.lines.clear();

        let items: Vec<ScriptItem> = usp10::script_itemize(&self.text, false);
        let mut bidi_levels = vec![0u8; self.chars.len()];
        for item in &items {
            for idx in item.char_pos..(item.char_pos + item.char_len).min(self.chars.len()) {
                bidi_levels[idx] = item.analysis.state.bidi_level;
            }
        }

        if self.chars.is_empty() {
            let line_h = self.format.font_size * self.format.line_spacing_multiplier;
            self.lines.push(DWriteLayoutLine {
                start_position: 0,
                length: 0,
                trailing_whitespace_length: 0,
                newline_length: 0,
                left: 0.0,
                top: 0.0,
                width: 0.0,
                width_including_trailing_whitespace: 0.0,
                height: line_h,
                baseline: self.format.font_size * 0.85,
                is_trimmed: false,
                glyphs: Vec::new(),
            });
            self.apply_paragraph_alignment();
            return;
        }

        // Split into hard paragraphs first.
        let mut para_start = 0usize;
        while para_start <= self.chars.len() {
            let mut para_end = para_start;
            let mut newline_len = 0usize;
            while para_end < self.chars.len() {
                if self.chars[para_end] == '\r' {
                    newline_len = if para_end + 1 < self.chars.len() && self.chars[para_end + 1] == '\n' {
                        2
                    } else {
                        1
                    };
                    break;
                } else if self.chars[para_end] == '\n' {
                    newline_len = 1;
                    break;
                }
                para_end += 1;
            }

            self.layout_paragraph(para_start, para_end, newline_len, &bidi_levels);

            if newline_len == 0 {
                break;
            }
            para_start = para_end + newline_len;
            if para_start == self.chars.len() {
                // Trailing empty line after final newline.
                let line_h = self.format.font_size * self.format.line_spacing_multiplier;
                self.lines.push(DWriteLayoutLine {
                    start_position: para_start,
                    length: 0,
                    trailing_whitespace_length: 0,
                    newline_length: 0,
                    left: 0.0,
                    top: 0.0,
                    width: 0.0,
                    width_including_trailing_whitespace: 0.0,
                    height: line_h,
                    baseline: self.format.font_size * 0.85,
                    is_trimmed: false,
                    glyphs: Vec::new(),
                });
                break;
            }
        }

        // Assign Y coordinates and horizontal alignment.
        let mut y = 0.0f32;
        for line in &mut self.lines {
            line.top = y;
            y += line.height;
        }

        self.apply_horizontal_alignment();
        self.apply_paragraph_alignment();
    }

    fn layout_paragraph(
        &mut self,
        start: usize,
        end: usize,
        newline_len: usize,
        bidi_levels: &[u8],
    ) {
        if start == end {
            let line_h = self.format.font_size * self.format.line_spacing_multiplier;
            self.lines.push(DWriteLayoutLine {
                start_position: start,
                length: newline_len,
                trailing_whitespace_length: 0,
                newline_length: newline_len,
                left: 0.0,
                top: 0.0,
                width: 0.0,
                width_including_trailing_whitespace: 0.0,
                height: line_h,
                baseline: self.format.font_size * 0.85,
                is_trimmed: false,
                glyphs: Vec::new(),
            });
            return;
        }

        let para_chars = &self.chars[start..end];
        let dummy_analysis = usp10::ScriptAnalysis::new(usp10::ScriptId::Latin, 0, false);
        let breaks = usp10::script_break(para_chars, &dummy_analysis);

        let wrap_enabled = self.format.word_wrapping != DWriteWordWrapping::NoWrap && self.max_width > 0.0;
        let mut line_start = start;

        while line_start < end {
            let mut cursor_x = 0.0f32;
            let mut last_soft_break: Option<usize> = None;
            let mut line_end = line_start;
            let mut overflowed = false;

            while line_end < end {
                let rel = line_end - start;
                if line_end > line_start && breaks[rel].soft_break {
                    last_soft_break = Some(line_end);
                }

                let style = self.style_at(line_end);
                let adv = self.char_advance(self.chars[line_end], &style);

                if wrap_enabled && cursor_x + adv > self.max_width && line_end > line_start {
                    overflowed = true;
                    break;
                }

                cursor_x += adv;
                line_end += 1;
            }

            let mut actual_end = line_end;
            if overflowed {
                match self.format.word_wrapping {
                    DWriteWordWrapping::Character => {
                        // Break right before overflowing character.
                    }
                    DWriteWordWrapping::WholeWord => {
                        if let Some(brk) = last_soft_break {
                            actual_end = brk;
                        } else {
                            // Advance to the end of the unbreakable word.
                            while actual_end < end && !breaks[actual_end - start].soft_break {
                                actual_end += 1;
                            }
                        }
                    }
                    DWriteWordWrapping::Wrap | DWriteWordWrapping::EmergencyBreak => {
                        if let Some(brk) = last_soft_break {
                            actual_end = brk;
                        }
                    }
                    DWriteWordWrapping::NoWrap => {
                        actual_end = end;
                    }
                }
            }

            if actual_end <= line_start {
                actual_end = (line_start + 1).min(end);
            }

            let is_last_in_para = actual_end == end;
            let nl = if is_last_in_para { newline_len } else { 0 };
            let line = self.build_line(line_start, actual_end, nl, bidi_levels);
            self.lines.push(line);

            line_start = actual_end;
        }
    }

    fn build_line(
        &self,
        start: usize,
        end: usize,
        newline_len: usize,
        bidi_levels: &[u8],
    ) -> DWriteLayoutLine {
        let mut glyphs = Vec::with_capacity(end - start);
        let mut x = 0.0f32;
        let mut max_font_size = self.format.font_size;

        for pos in start..end {
            let style = self.style_at(pos);
            if style.font_size > max_font_size {
                max_font_size = style.font_size;
            }
            let adv = self.char_advance(self.chars[pos], &style);
            glyphs.push(DWriteLaidOutGlyph {
                text_position: pos,
                ch: self.chars[pos],
                x,
                advance: adv,
                bidi_level: bidi_levels.get(pos).copied().unwrap_or(0),
                font_size: style.font_size,
                font_weight: style.font_weight,
                font_style: style.font_style,
                underline: style.underline,
                strikethrough: style.strikethrough,
                color: style.color,
                is_ellipsis: false,
            });
            x += adv;
        }

        // Apply ellipsis trimming if configured and the line exceeds max_width.
        let mut is_trimmed = false;
        if self.format.trimming.granularity != DWriteTrimmingGranularity::None
            && self.max_width > 0.0
            && x > self.max_width
        {
            is_trimmed = true;
            let ellipsis_chars: Vec<char> = self.format.trimming.ellipsis.chars().collect();
            let base_style = self.style_at(start);
            let ellipsis_w: f32 = ellipsis_chars
                .iter()
                .map(|&c| self.char_advance(c, &base_style))
                .sum();
            let budget = (self.max_width - ellipsis_w).max(0.0);

            let mut keep = 0usize;
            let mut acc = 0.0f32;
            for (idx, g) in glyphs.iter().enumerate() {
                if acc + g.advance <= budget {
                    acc += g.advance;
                    keep = idx + 1;
                } else {
                    break;
                }
            }

            if self.format.trimming.granularity == DWriteTrimmingGranularity::Word && keep > 0 {
                while keep > 0 && !glyphs[keep - 1].ch.is_whitespace() && keep < glyphs.len() {
                    if glyphs[keep].ch.is_whitespace() {
                        break;
                    }
                    keep -= 1;
                }
                while keep > 0 && glyphs[keep - 1].ch.is_whitespace() {
                    keep -= 1;
                }
            }

            glyphs.truncate(keep);
            let mut ex = glyphs.last().map(|g| g.x + g.advance).unwrap_or(0.0);
            let ellipsis_pos = start + keep;
            for ch in ellipsis_chars {
                let adv = self.char_advance(ch, &base_style);
                glyphs.push(DWriteLaidOutGlyph {
                    text_position: ellipsis_pos,
                    ch,
                    x: ex,
                    advance: adv,
                    bidi_level: 0,
                    font_size: base_style.font_size,
                    font_weight: base_style.font_weight,
                    font_style: base_style.font_style,
                    underline: false,
                    strikethrough: false,
                    color: base_style.color,
                    is_ellipsis: true,
                });
                ex += adv;
            }
            x = ex;
        }

        let trailing_ws = if is_trimmed {
            0
        } else {
            self.chars[start..end]
                .iter()
                .rev()
                .take_while(|c| c.is_whitespace())
                .count()
        };

        let width_no_ws = if trailing_ws == 0 {
            x
        } else {
            let cut = glyphs.len().saturating_sub(trailing_ws);
            glyphs.get(cut).map(|g| g.x).unwrap_or(0.0)
        };

        let height = max_font_size * self.format.line_spacing_multiplier;
        let baseline = max_font_size * 0.85;

        DWriteLayoutLine {
            start_position: start,
            length: (end - start) + newline_len,
            trailing_whitespace_length: trailing_ws,
            newline_length: newline_len,
            left: 0.0,
            top: 0.0,
            width: width_no_ws,
            width_including_trailing_whitespace: x,
            height,
            baseline,
            is_trimmed,
            glyphs,
        }
    }

    fn apply_horizontal_alignment(&mut self) {
        if self.max_width <= 0.0 {
            return;
        }
        let line_count = self.lines.len();
        for (idx, line) in self.lines.iter_mut().enumerate() {
            let extra = (self.max_width - line.width).max(0.0);
            match self.format.text_alignment {
                DWriteTextAlignment::Leading => {
                    line.left = 0.0;
                }
                DWriteTextAlignment::Trailing => {
                    line.left = extra;
                    for g in &mut line.glyphs {
                        g.x += extra;
                    }
                }
                DWriteTextAlignment::Center => {
                    let offset = extra * 0.5;
                    line.left = offset;
                    for g in &mut line.glyphs {
                        g.x += offset;
                    }
                }
                DWriteTextAlignment::Justified => {
                    // Justify all non-final lines that do not end with a hard newline.
                    let is_last = idx + 1 == line_count || line.newline_length > 0;
                    if !is_last && extra > 0.0 {
                        let space_indices: Vec<usize> = line
                            .glyphs
                            .iter()
                            .enumerate()
                            .filter(|(_, g)| g.ch.is_whitespace())
                            .map(|(i, _)| i)
                            .collect();
                        if !space_indices.is_empty() {
                            let add = extra / space_indices.len() as f32;
                            let mut shift = 0.0f32;
                            for g in &mut line.glyphs {
                                g.x += shift;
                                if g.ch.is_whitespace() {
                                    g.advance += add;
                                    shift += add;
                                }
                            }
                            line.width += extra;
                            line.width_including_trailing_whitespace += extra;
                        }
                    }
                }
            }
        }
    }

    fn apply_paragraph_alignment(&mut self) {
        if self.max_height <= 0.0 || self.lines.is_empty() {
            return;
        }
        let total_h: f32 = self.lines.iter().map(|l| l.height).sum();
        let extra = (self.max_height - total_h).max(0.0);
        let shift = match self.format.paragraph_alignment {
            DWriteParagraphAlignment::Near => 0.0,
            DWriteParagraphAlignment::Center => extra * 0.5,
            DWriteParagraphAlignment::Far => extra,
        };
        if shift > 0.0 {
            for line in &mut self.lines {
                line.top += shift;
            }
        }
    }

    /// Returns aggregate metrics (`IDWriteTextLayout::GetMetrics`).
    pub fn get_metrics(&mut self) -> DWriteTextMetrics {
        self.ensure_layout();
        let left = self
            .lines
            .iter()
            .map(|l| l.left)
            .fold(f32::INFINITY, f32::min);
        let left = if left.is_finite() { left } else { 0.0 };
        let top = self.lines.first().map(|l| l.top).unwrap_or(0.0);
        let width = self.lines.iter().map(|l| l.width).fold(0.0f32, f32::max);
        let width_ws = self
            .lines
            .iter()
            .map(|l| l.width_including_trailing_whitespace)
            .fold(0.0f32, f32::max);
        let height: f32 = self.lines.iter().map(|l| l.height).sum();
        let max_bidi = self
            .lines
            .iter()
            .flat_map(|l| l.glyphs.iter())
            .map(|g| g.bidi_level as u32)
            .max()
            .unwrap_or(0);

        DWriteTextMetrics {
            left,
            top,
            width,
            width_including_trailing_whitespace: width_ws,
            height,
            layout_width: self.max_width,
            layout_height: self.max_height,
            max_bidi_reordering_depth: max_bidi + 1,
            line_count: self.lines.len() as u32,
        }
    }

    /// Returns per-line metrics (`IDWriteTextLayout::GetLineMetrics`).
    pub fn get_line_metrics(&mut self) -> Vec<DWriteLineMetrics> {
        self.ensure_layout();
        self.lines
            .iter()
            .map(|l| DWriteLineMetrics {
                length: l.length,
                trailing_whitespace_length: l.trailing_whitespace_length,
                newline_length: l.newline_length,
                height: l.height,
                baseline: l.baseline,
                is_trimmed: l.is_trimmed,
            })
            .collect()
    }

    /// Maps a 2D point `(x, y)` to a text position and bounding box
    /// (`IDWriteTextLayout::HitTestPoint`).
    pub fn hit_test_point(&mut self, x: f32, y: f32) -> DWritePointHitTest {
        self.ensure_layout();
        let line_idx = self
            .lines
            .iter()
            .position(|l| y >= l.top && y < l.top + l.height)
            .unwrap_or_else(|| {
                if self.lines.first().map(|l| y < l.top).unwrap_or(true) {
                    0
                } else {
                    self.lines.len().saturating_sub(1)
                }
            });

        let line = &self.lines[line_idx];
        let y_inside = y >= line.top && y < line.top + line.height;

        if line.glyphs.is_empty() {
            return DWritePointHitTest {
                is_trailing_hit: false,
                is_inside: false,
                metrics: DWriteHitTestMetrics {
                    text_position: line.start_position,
                    length: 0,
                    left: line.left,
                    top: line.top,
                    width: 0.0,
                    height: line.height,
                    bidi_level: 0,
                    is_text: false,
                    is_trimmed: line.is_trimmed,
                },
            };
        }

        let first = &line.glyphs[0];
        let last = &line.glyphs[line.glyphs.len() - 1];
        if x < first.x {
            return DWritePointHitTest {
                is_trailing_hit: false,
                is_inside: false,
                metrics: DWriteHitTestMetrics {
                    text_position: first.text_position,
                    length: 1,
                    left: first.x,
                    top: line.top,
                    width: first.advance,
                    height: line.height,
                    bidi_level: first.bidi_level,
                    is_text: true,
                    is_trimmed: line.is_trimmed,
                },
            };
        }
        if x >= last.x + last.advance {
            return DWritePointHitTest {
                is_trailing_hit: true,
                is_inside: false,
                metrics: DWriteHitTestMetrics {
                    text_position: last.text_position,
                    length: 1,
                    left: last.x,
                    top: line.top,
                    width: last.advance,
                    height: line.height,
                    bidi_level: last.bidi_level,
                    is_text: true,
                    is_trimmed: line.is_trimmed,
                },
            };
        }

        for g in &line.glyphs {
            if x >= g.x && x < g.x + g.advance {
                let trailing = (x - g.x) >= g.advance * 0.5;
                return DWritePointHitTest {
                    is_trailing_hit: trailing,
                    is_inside: y_inside,
                    metrics: DWriteHitTestMetrics {
                        text_position: g.text_position,
                        length: 1,
                        left: g.x,
                        top: line.top,
                        width: g.advance,
                        height: line.height,
                        bidi_level: g.bidi_level,
                        is_text: true,
                        is_trimmed: line.is_trimmed,
                    },
                };
            }
        }

        DWritePointHitTest {
            is_trailing_hit: true,
            is_inside: y_inside,
            metrics: DWriteHitTestMetrics {
                text_position: last.text_position,
                length: 1,
                left: last.x,
                top: line.top,
                width: last.advance,
                height: line.height,
                bidi_level: last.bidi_level,
                is_text: true,
                is_trimmed: line.is_trimmed,
            },
        }
    }

    /// Maps a logical character position to caret coordinates `(point_x, point_y)`
    /// and hit-test box (`IDWriteTextLayout::HitTestTextPosition`).
    pub fn hit_test_text_position(
        &mut self,
        text_position: usize,
        is_trailing_hit: bool,
    ) -> (f32, f32, DWriteHitTestMetrics) {
        self.ensure_layout();
        for line in &self.lines {
            for g in &line.glyphs {
                if g.text_position == text_position && !g.is_ellipsis {
                    let caret_x = if is_trailing_hit {
                        g.x + g.advance
                    } else {
                        g.x
                    };
                    return (
                        caret_x,
                        line.top,
                        DWriteHitTestMetrics {
                            text_position: g.text_position,
                            length: 1,
                            left: g.x,
                            top: line.top,
                            width: g.advance,
                            height: line.height,
                            bidi_level: g.bidi_level,
                            is_text: true,
                            is_trimmed: line.is_trimmed,
                        },
                    );
                }
            }
        }

        // Fallback to end of last line.
        let last_line = &self.lines[self.lines.len() - 1];
        let x = last_line
            .glyphs
            .last()
            .map(|g| g.x + g.advance)
            .unwrap_or(last_line.left);
        (
            x,
            last_line.top,
            DWriteHitTestMetrics {
                text_position: self.chars.len(),
                length: 0,
                left: x,
                top: last_line.top,
                width: 0.0,
                height: last_line.height,
                bidi_level: 0,
                is_text: false,
                is_trimmed: last_line.is_trimmed,
            },
        )
    }
}

/// Evaluates whether normalized glyph coordinates `(u, v)` in `[0, 1] x [0, 1]`
/// fall inside a deterministic procedural vector stroke for `ch`.
fn sample_procedural_glyph(ch: char, u: f32, v: f32, stroke: f32) -> bool {
    if ch.is_whitespace() {
        return false;
    }
    let lo = 0.14;
    let hi = 0.86;
    let mid_x = 0.5;
    let mid_y = 0.5;

    let near = |a: f32, b: f32| (a - b).abs() <= stroke;
    let in_box = u >= lo && u <= hi && v >= lo && v <= hi;

    match ch {
        '.' => (u - mid_x).hypot(v - 0.82) <= stroke * 1.1,
        ',' => (u - mid_x).hypot(v - 0.82) <= stroke * 1.1 || (near(u, mid_x - 0.04) && v >= 0.80 && v <= 0.94),
        '-' => near(v, mid_y) && u >= 0.22 && u <= 0.78,
        '_' => near(v, 0.88) && u >= 0.10 && u <= 0.90,
        '!' => (near(u, mid_x) && v >= lo && v <= 0.66) || (u - mid_x).hypot(v - 0.82) <= stroke,
        'I' | 'l' | '|' => near(u, mid_x) && v >= lo && v <= hi,
        'i' => (near(u, mid_x) && v >= 0.36 && v <= hi) || (u - mid_x).hypot(v - 0.20) <= stroke,
        'T' => (near(v, lo) && u >= lo && u <= hi) || (near(u, mid_x) && v >= lo && v <= hi),
        'L' => (near(u, lo) && v >= lo && v <= hi) || (near(v, hi) && u >= lo && u <= hi),
        'H' => {
            (near(u, lo) || near(u, hi)) && v >= lo && v <= hi
                || (near(v, mid_y) && u >= lo && u <= hi)
        }
        'E' => {
            (near(u, lo) && v >= lo && v <= hi)
                || ((near(v, lo) || near(v, mid_y) || near(v, hi)) && u >= lo && u <= hi)
        }
        'F' => {
            (near(u, lo) && v >= lo && v <= hi)
                || ((near(v, lo) || near(v, mid_y)) && u >= lo && u <= hi)
        }
        'O' | '0' | 'o' => {
            let rx = 0.34;
            let ry = if ch == 'o' { 0.24 } else { 0.34 };
            let cy = if ch == 'o' { 0.62 } else { 0.50 };
            let d = ((u - mid_x) / rx).hypot((v - cy) / ry);
            (d - 1.0).abs() <= stroke * 2.2
        }
        'A' => {
            let left_x = mid_x - (v - lo) * 0.48;
            let right_x = mid_x + (v - lo) * 0.48;
            (v >= lo && v <= hi && (near(u, left_x) || near(u, right_x)))
                || (near(v, 0.58) && u >= 0.28 && u <= 0.72)
        }
        'V' => {
            let left_x = lo + (v - lo) * 0.48;
            let right_x = hi - (v - lo) * 0.48;
            v >= lo && v <= hi && (near(u, left_x) || near(u, right_x))
        }
        'X' | 'x' => {
            let top = if ch == 'x' { 0.36 } else { lo };
            let t = (v - top) / (hi - top).max(0.01);
            v >= top && v <= hi && (near(u, lo + t * (hi - lo)) || near(u, hi - t * (hi - lo)))
        }
        _ => {
            // Deterministic geometric glyph based on codepoint bit pattern so every
            // script (Latin, Cyrillic, Greek, Arabic, Hebrew, CJK) produces a crisp,
            // non-empty subpixel outline.
            if !in_box {
                return false;
            }
            let cp = ch as u32;
            let gx = (((u - lo) / (hi - lo)) * 5.0).floor().clamp(0.0, 4.0) as u32;
            let gy = (((v - lo) / (hi - lo)) * 7.0).floor().clamp(0.0, 6.0) as u32;
            let hash = cp.wrapping_mul(2654435761) ^ (gx.wrapping_mul(31) + gy.wrapping_mul(17));
            let border = gx == 0 || gy == 0 || gy == 6;
            border || (hash & 3) == 0
        }
    }
}

/// Generates a 3x horizontal supersampled ClearType RGB coverage mask for `ch`
/// using a 5-tap LCD color filter `[1/9, 2/9, 3/9, 2/9, 1/9]`.
pub fn rasterize_cleartype_glyph(
    ch: char,
    font_size: f32,
    weight: DWriteFontWeight,
    style: DWriteFontStyle,
) -> DWriteClearTypeMask {
    let size_px = font_size.round().clamp(4.0, 128.0) as u32;
    let adv = usp10::glyph_base_advance(usp10::char_to_glyph(ch), size_px as i32).max(1) as u32;
    let width = adv.max(1);
    let height = size_px.max(1);

    let sub_w = (width * 3) as usize;
    let mut sub_cov = vec![0.0f32; sub_w * height as usize];

    let stroke = if weight.value() >= 700 { 0.13 } else { 0.085 };
    let italic_shear = match style {
        DWriteFontStyle::Normal => 0.0,
        DWriteFontStyle::Oblique | DWriteFontStyle::Italic => 0.18,
    };

    for y in 0..height {
        let v = (y as f32 + 0.5) / height as f32;
        let shear = (0.5 - v) * italic_shear;
        for sx in 0..sub_w {
            let u = (sx as f32 + 0.5) / sub_w as f32 - shear;
            if sample_procedural_glyph(ch, u, v, stroke) {
                sub_cov[y as usize * sub_w + sx] = 1.0;
            }
        }
    }

    // 5-tap LCD subpixel filter [1, 2, 3, 2, 1] / 9 to suppress color fringing.
    const KERNEL: [f32; 5] = [1.0 / 9.0, 2.0 / 9.0, 3.0 / 9.0, 2.0 / 9.0, 1.0 / 9.0];
    let mut rgb_coverage = vec![0u8; (width * height * 3) as usize];

    for y in 0..height as usize {
        let row = &sub_cov[y * sub_w..(y + 1) * sub_w];
        for x in 0..width as usize {
            for c in 0..3usize {
                let center = (x * 3 + c) as isize;
                let mut acc = 0.0f32;
                for (ki, &w) in KERNEL.iter().enumerate() {
                    let sidx = center + (ki as isize - 2);
                    if sidx >= 0 && (sidx as usize) < sub_w {
                        acc += row[sidx as usize] * w;
                    }
                }
                rgb_coverage[(y * width as usize + x) * 3 + c] =
                    (acc.clamp(0.0, 1.0) * 255.0).round() as u8;
            }
        }
    }

    DWriteClearTypeMask {
        width,
        height,
        rgb_coverage,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_wrapping_and_metrics() {
        let factory = DWriteFactory::new();
        let format = factory.create_text_format(
            "Segoe UI",
            DWriteFontWeight::REGULAR,
            DWriteFontStyle::Normal,
            16.0,
            "en-US",
        );
        let mut layout = factory.create_text_layout(
            "DirectWrite multi-line word wrapping test for vibeOS",
            format,
            140.0,
            200.0,
        );

        let metrics = layout.get_metrics();
        assert!(metrics.line_count >= 3, "expected >= 3 wrapped lines, got {}", metrics.line_count);
        assert!(metrics.width <= 140.5);
        assert!(metrics.height > 40.0);

        let line_metrics = layout.get_line_metrics();
        assert_eq!(line_metrics.len(), metrics.line_count as usize);
        let total_len: usize = line_metrics.iter().map(|l| l.length).sum();
        assert_eq!(total_len, layout.text().chars().count());
    }

    #[test]
    fn trimming_ellipsis_and_inline_styles() {
        let factory = DWriteFactory::new();
        let mut format = factory.create_text_format(
            "Segoe UI",
            DWriteFontWeight::REGULAR,
            DWriteFontStyle::Normal,
            16.0,
            "en-US",
        );
        format
            .set_word_wrapping(DWriteWordWrapping::NoWrap)
            .set_trimming(DWriteTrimming::ellipsis_character());

        let mut layout = factory.create_text_layout("A very long window title string", format, 80.0, 32.0);
        layout.set_font_weight(DWriteFontWeight::BOLD, DWriteTextRange::new(2, 4));
        layout.set_underline(true, DWriteTextRange::new(2, 4));

        assert_eq!(layout.style_at(3).font_weight, DWriteFontWeight::BOLD);
        assert!(layout.style_at(3).underline);
        assert_eq!(layout.style_at(0).font_weight, DWriteFontWeight::REGULAR);

        let lm = layout.get_line_metrics();
        assert_eq!(lm.len(), 1);
        assert!(lm[0].is_trimmed);

        let lines = layout.lines();
        let tail: String = lines[0].glyphs.iter().rev().take(3).map(|g| g.ch).collect();
        assert_eq!(tail, "...");
    }

    #[test]
    fn hit_test_point_and_text_position_roundtrip() {
        let factory = DWriteFactory::new();
        let format = factory.create_text_format(
            "Consolas",
            DWriteFontWeight::REGULAR,
            DWriteFontStyle::Normal,
            16.0,
            "en-US",
        );
        let mut layout = factory.create_text_layout("Hello\nWorld", format, 200.0, 100.0);

        let (px, py, box_m) = layout.hit_test_text_position(7, false); // 'o' in "World"
        assert!(py > 0.0, "second line must have positive y");
        assert!(px > 0.0);

        let hit = layout.hit_test_point(px + box_m.width * 0.25, py + box_m.height * 0.5);
        assert!(hit.is_inside);
        assert_eq!(hit.metrics.text_position, 7);
        assert!(!hit.is_trailing_hit);
    }

    #[test]
    fn cleartype_subpixel_rgb_mask_has_non_trivial_subpixel_edges() {
        let factory = DWriteFactory::new();
        let mask = factory.rasterize_cleartype_glyph(
            'A',
            20.0,
            DWriteFontWeight::REGULAR,
            DWriteFontStyle::Normal,
        );
        assert!(mask.width > 0 && mask.height == 20);
        assert_eq!(mask.rgb_coverage.len(), (mask.width * mask.height * 3) as usize);

        let mut any_nonzero = false;
        let mut any_subpixel_diff = false;
        for y in 0..mask.height {
            for x in 0..mask.width {
                let [r, g, b] = mask.pixel_rgb(x, y);
                if r > 0 || g > 0 || b > 0 {
                    any_nonzero = true;
                }
                if r != g || g != b {
                    any_subpixel_diff = true;
                }
            }
        }
        assert!(any_nonzero, "ClearType mask must contain lit pixels");
        assert!(any_subpixel_diff, "ClearType LCD filter must produce distinct R/G/B subpixel edge weights");
    }
}
