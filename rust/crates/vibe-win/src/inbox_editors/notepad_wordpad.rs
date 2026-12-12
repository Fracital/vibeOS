//! Zero-dependency Rust implementation of Windows `notepad.exe` and
//! `wordpad.exe` / `write.exe` core engines.

use std::fmt;

// ============================================================================
// Windows-1252 (ANSI CP1252) codec
// ============================================================================

/// Mapping table for Windows-1252 bytes 0x80..=0x9F to Unicode scalar values.
/// Undefined slots (0x81, 0x8D, 0x8F, 0x90, 0x9D) map to their C1 code points
/// matching Windows MultiByteToWideChar(CP_ACP) behavior.
const CP1252_80_9F: [char; 32] = [
    '\u{20AC}', // 0x80 Euro sign
    '\u{0081}', // 0x81 undefined
    '\u{201A}', // 0x82 single low-9 quotation mark
    '\u{0192}', // 0x83 Latin small letter f with hook
    '\u{201E}', // 0x84 double low-9 quotation mark
    '\u{2026}', // 0x85 horizontal ellipsis
    '\u{2020}', // 0x86 dagger
    '\u{2021}', // 0x87 double dagger
    '\u{02C6}', // 0x88 modifier letter circumflex accent
    '\u{2030}', // 0x89 per mille sign
    '\u{0160}', // 0x8A Latin capital letter S with caron
    '\u{2039}', // 0x8B single left-pointing angle quotation mark
    '\u{0152}', // 0x8C Latin capital ligature OE
    '\u{008D}', // 0x8D undefined
    '\u{017D}', // 0x8E Latin capital letter Z with caron
    '\u{008F}', // 0x8F undefined
    '\u{0090}', // 0x90 undefined
    '\u{2018}', // 0x91 left single quotation mark
    '\u{2019}', // 0x92 right single quotation mark
    '\u{201C}', // 0x93 left double quotation mark
    '\u{201D}', // 0x94 right double quotation mark
    '\u{2022}', // 0x95 bullet
    '\u{2013}', // 0x96 en dash
    '\u{2014}', // 0x97 em dash
    '\u{02DC}', // 0x98 small tilde
    '\u{2122}', // 0x99 trade mark sign
    '\u{0161}', // 0x9A Latin small letter s with caron
    '\u{203A}', // 0x9B single right-pointing angle quotation mark
    '\u{0153}', // 0x9C Latin small ligature oe
    '\u{009D}', // 0x9D undefined
    '\u{017E}', // 0x9E Latin small letter z with caron
    '\u{0178}', // 0x9F Latin capital letter Y with diaeresis
];

/// Decode a single Windows-1252 byte into its Unicode scalar value.
pub fn decode_cp1252_byte(b: u8) -> char {
    if (0x80..=0x9F).contains(&b) {
        CP1252_80_9F[(b - 0x80) as usize]
    } else {
        b as char
    }
}

/// Decode a Windows-1252 byte slice into a Rust `String`.
pub fn decode_cp1252(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        out.push(decode_cp1252_byte(b));
    }
    out
}

/// Encode a single Unicode scalar value to Windows-1252 if representable.
pub fn encode_cp1252_char(ch: char) -> Option<u8> {
    let cp = ch as u32;
    if cp < 0x80 || (0xA0..=0xFF).contains(&cp) {
        return Some(cp as u8);
    }
    for (idx, &mapped) in CP1252_80_9F.iter().enumerate() {
        if mapped == ch {
            return Some(0x80 + idx as u8);
        }
    }
    None
}

/// Encode a Rust string slice into Windows-1252 bytes, replacing unmappable
/// characters with `?`.
pub fn encode_cp1252(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for ch in text.chars() {
        out.push(encode_cp1252_char(ch).unwrap_or(b'?'));
    }
    out
}

// ============================================================================
// NotepadEngine (notepad.exe, Win3.1 through Win11)
// ============================================================================

/// Supported text encodings in Windows Notepad.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Ansi1252,
}

impl TextEncoding {
    /// Status-bar display name matching Windows 10/11 Notepad.
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Utf8 => "UTF-8",
            Self::Utf8Bom => "UTF-8 with BOM",
            Self::Utf16Le => "UTF-16 LE",
            Self::Utf16Be => "UTF-16 BE",
            Self::Ansi1252 => "ANSI",
        }
    }
}

/// Line ending conventions preserved by Notepad.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    CrLf,
    Lf,
    Cr,
}

impl LineEnding {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CrLf => "\r\n",
            Self::Lf => "\n",
            Self::Cr => "\r",
        }
    }

    /// Status-bar display label matching Windows 10/11 Notepad.
    pub fn display_name(self) -> &'static str {
        match self {
            Self::CrLf => "Windows (CRLF)",
            Self::Lf => "Unix (LF)",
            Self::Cr => "Macintosh (CR)",
        }
    }
}

/// Detect Notepad text encoding from BOM and UTF-8 validity.
pub fn detect_encoding(bytes: &[u8]) -> TextEncoding {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        TextEncoding::Utf8Bom
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        TextEncoding::Utf16Le
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        TextEncoding::Utf16Be
    } else if std::str::from_utf8(bytes).is_ok() {
        TextEncoding::Utf8
    } else {
        TextEncoding::Ansi1252
    }
}

/// Decode raw file bytes using Notepad BOM/encoding rules.
pub fn decode_text_bytes(bytes: &[u8]) -> (TextEncoding, String) {
    let enc = detect_encoding(bytes);
    let text = match enc {
        TextEncoding::Utf8 => String::from_utf8_lossy(bytes).into_owned(),
        TextEncoding::Utf8Bom => String::from_utf8_lossy(&bytes[3..]).into_owned(),
        TextEncoding::Utf16Le => decode_utf16(&bytes[2..], false),
        TextEncoding::Utf16Be => decode_utf16(&bytes[2..], true),
        TextEncoding::Ansi1252 => decode_cp1252(bytes),
    };
    (enc, text)
}

fn decode_utf16(bytes: &[u8], big_endian: bool) -> String {
    let units = bytes.chunks_exact(2).map(|pair| {
        if big_endian {
            u16::from_be_bytes([pair[0], pair[1]])
        } else {
            u16::from_le_bytes([pair[0], pair[1]])
        }
    });
    char::decode_utf16(units)
        .map(|res| res.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

/// Encode text into raw file bytes for the selected Notepad encoding.
pub fn encode_text_bytes(text: &str, encoding: TextEncoding) -> Vec<u8> {
    match encoding {
        TextEncoding::Utf8 => text.as_bytes().to_vec(),
        TextEncoding::Utf8Bom => {
            let mut out = Vec::with_capacity(3 + text.len());
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(text.as_bytes());
            out
        }
        TextEncoding::Utf16Le => {
            let mut out = Vec::with_capacity(2 + text.len() * 2);
            out.extend_from_slice(&[0xFF, 0xFE]);
            for u in text.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            out
        }
        TextEncoding::Utf16Be => {
            let mut out = Vec::with_capacity(2 + text.len() * 2);
            out.extend_from_slice(&[0xFE, 0xFF]);
            for u in text.encode_utf16() {
                out.extend_from_slice(&u.to_be_bytes());
            }
            out
        }
        TextEncoding::Ansi1252 => encode_cp1252(text),
    }
}

/// Detect the primary line ending in decoded text (defaults to CRLF).
pub fn detect_line_ending(text: &str) -> LineEnding {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                return LineEnding::CrLf;
            }
            return LineEnding::Cr;
        }
        if bytes[i] == b'\n' {
            return LineEnding::Lf;
        }
        i += 1;
    }
    LineEnding::CrLf
}

fn normalize_newlines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(ch);
        }
    }
    out
}

fn apply_line_ending(normalized: &str, ending: LineEnding) -> String {
    if ending == LineEnding::Lf {
        return normalized.to_string();
    }
    let sep = ending.as_str();
    let mut out = String::with_capacity(normalized.len() + normalized.len() / 16);
    for ch in normalized.chars() {
        if ch == '\n' {
            out.push_str(sep);
        } else {
            out.push(ch);
        }
    }
    out
}

/// Options for Notepad Find and Replace operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FindOptions {
    pub match_case: bool,
    pub wrap_around: bool,
    pub search_up: bool,
}

impl Default for FindOptions {
    fn default() -> Self {
        Self {
            match_case: false,
            wrap_around: true,
            search_up: false,
        }
    }
}

/// Snapshot of Notepad status bar state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusBarInfo {
    pub line: usize,
    pub col: usize,
    pub encoding: TextEncoding,
    pub line_ending: LineEnding,
    pub word_wrap: bool,
}

impl StatusBarInfo {
    /// Format the classic `Ln X, Col Y` indicator.
    pub fn position_text(&self) -> String {
        format!("Ln {}, Col {}", self.line, self.col)
    }
}

/// Errors returned by Notepad operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotepadError {
    LineOutOfRange { requested: usize, total_lines: usize },
}

impl fmt::Display for NotepadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LineOutOfRange {
                requested,
                total_lines,
            } => write!(
                f,
                "The line number {} is beyond the total number of lines ({})",
                requested, total_lines
            ),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UndoSnapshot {
    text: String,
    cursor: usize,
    selection_anchor: Option<usize>,
}

/// Core state machine for Windows `notepad.exe`.
#[derive(Debug, Clone)]
pub struct NotepadEngine {
    /// Normalized text using `\n` internally.
    text: String,
    /// Caret position as a character index in `text`.
    cursor: usize,
    /// Selection anchor as a character index, if a selection is active.
    selection_anchor: Option<usize>,
    encoding: TextEncoding,
    line_ending: LineEnding,
    word_wrap: bool,
    show_status_bar: bool,
    modified: bool,
    undo_stack: Vec<UndoSnapshot>,
    redo_stack: Vec<UndoSnapshot>,
    last_find_query: String,
    last_find_options: FindOptions,
}

impl Default for NotepadEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl NotepadEngine {
    /// Create a fresh empty Notepad document (UTF-8, CRLF, Ln 1 Col 1).
    pub fn new() -> Self {
        Self {
            text: String::new(),
            cursor: 0,
            selection_anchor: None,
            encoding: TextEncoding::Utf8,
            line_ending: LineEnding::CrLf,
            word_wrap: false,
            show_status_bar: true,
            modified: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            last_find_query: String::new(),
            last_find_options: FindOptions::default(),
        }
    }

    /// Open raw bytes, auto-detecting encoding and line endings.
    /// If the first line is exactly `.LOG` and `log_timestamp` is provided,
    /// appends the timestamp at the end of the file just like Windows Notepad.
    pub fn open_bytes(&mut self, bytes: &[u8], log_timestamp: Option<&str>) {
        let (encoding, decoded) = decode_text_bytes(bytes);
        let line_ending = detect_line_ending(&decoded);
        let normalized = normalize_newlines(&decoded);

        self.text = normalized;
        self.encoding = encoding;
        self.line_ending = line_ending;
        self.cursor = 0;
        self.selection_anchor = None;
        self.modified = false;
        self.undo_stack.clear();
        self.redo_stack.clear();

        if self.has_log_header()
            && let Some(ts) = log_timestamp
        {
            if !self.text.ends_with('\n') {
                self.text.push('\n');
            }
            self.text.push_str(ts);
            self.text.push('\n');
            self.cursor = self.char_len();
            self.modified = true;
        }
    }

    /// Returns true if the document starts with the `.LOG` magic first line.
    pub fn has_log_header(&self) -> bool {
        self.text == ".LOG" || self.text.starts_with(".LOG\n")
    }

    /// Serialize the current document using its active encoding and line ending.
    pub fn save_bytes(&mut self) -> Vec<u8> {
        let with_endings = apply_line_ending(&self.text, self.line_ending);
        self.modified = false;
        encode_text_bytes(&with_endings, self.encoding)
    }

    /// Serialize without clearing the modified flag.
    pub fn to_bytes(&self) -> Vec<u8> {
        let with_endings = apply_line_ending(&self.text, self.line_ending);
        encode_text_bytes(&with_endings, self.encoding)
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn encoding(&self) -> TextEncoding {
        self.encoding
    }

    pub fn set_encoding(&mut self, encoding: TextEncoding) {
        self.encoding = encoding;
    }

    pub fn line_ending(&self) -> LineEnding {
        self.line_ending
    }

    pub fn set_line_ending(&mut self, line_ending: LineEnding) {
        self.line_ending = line_ending;
    }

    pub fn word_wrap(&self) -> bool {
        self.word_wrap
    }

    pub fn set_word_wrap(&mut self, enabled: bool) {
        self.word_wrap = enabled;
    }

    pub fn toggle_word_wrap(&mut self) {
        self.word_wrap = !self.word_wrap;
    }

    pub fn show_status_bar(&self) -> bool {
        self.show_status_bar
    }

    pub fn set_show_status_bar(&mut self, visible: bool) {
        self.show_status_bar = visible;
    }

    pub fn is_modified(&self) -> bool {
        self.modified
    }

    pub fn cursor(&self) -> usize {
        self.cursor
    }

    pub fn char_len(&self) -> usize {
        self.text.chars().count()
    }

    /// Active selection range `(start, end)` in character indices, if any.
    pub fn selection(&self) -> Option<(usize, usize)> {
        let anchor = self.selection_anchor?;
        if anchor == self.cursor {
            None
        } else if anchor < self.cursor {
            Some((anchor, self.cursor))
        } else {
            Some((self.cursor, anchor))
        }
    }

    pub fn selected_text(&self) -> String {
        match self.selection() {
            Some((start, end)) => self.slice_chars(start, end).to_string(),
            None => String::new(),
        }
    }

    pub fn set_cursor(&mut self, char_pos: usize) {
        self.cursor = char_pos.min(self.char_len());
        self.selection_anchor = None;
    }

    pub fn set_selection(&mut self, anchor: usize, cursor: usize) {
        let max = self.char_len();
        self.selection_anchor = Some(anchor.min(max));
        self.cursor = cursor.min(max);
    }

    pub fn select_all(&mut self) {
        let len = self.char_len();
        self.selection_anchor = Some(0);
        self.cursor = len;
    }

    /// Return 1-based `(line, col)` and status-bar metadata for the current cursor.
    pub fn status_bar(&self) -> StatusBarInfo {
        let (line, col) = self.line_col_at(self.cursor);
        StatusBarInfo {
            line,
            col,
            encoding: self.encoding,
            line_ending: self.line_ending,
            word_wrap: self.word_wrap,
        }
    }

    /// Total number of lines in the document (always >= 1).
    pub fn line_count(&self) -> usize {
        self.text.chars().filter(|&c| c == '\n').count() + 1
    }

    /// Go To Line (`Ctrl+G`), 1-based line index. Places caret at column 1 of that line.
    pub fn go_to_line(&mut self, target_line: usize) -> Result<(usize, usize), NotepadError> {
        let total = self.line_count();
        if target_line == 0 || target_line > total {
            return Err(NotepadError::LineOutOfRange {
                requested: target_line,
                total_lines: total,
            });
        }
        let mut current_line = 1usize;
        let mut char_idx = 0usize;
        for ch in self.text.chars() {
            if current_line == target_line {
                break;
            }
            char_idx += 1;
            if ch == '\n' {
                current_line += 1;
            }
        }
        self.cursor = char_idx;
        self.selection_anchor = None;
        Ok((target_line, 1))
    }

    /// Insert text at the caret (replacing any active selection).
    pub fn insert_text(&mut self, input: &str) {
        self.push_undo();
        let normalized = normalize_newlines(input);
        let (start, end) = self.selection().unwrap_or((self.cursor, self.cursor));
        let start_b = self.char_to_byte(start);
        let end_b = self.char_to_byte(end);
        self.text.replace_range(start_b..end_b, &normalized);
        self.cursor = start + normalized.chars().count();
        self.selection_anchor = None;
        self.modified = true;
    }

    /// Time/Date (`F5`) inserts a formatted timestamp at the caret.
    pub fn insert_time_date(&mut self, formatted_timestamp: &str) {
        self.insert_text(formatted_timestamp);
    }

    /// Delete active selection, returning true if anything was deleted.
    pub fn delete_selection(&mut self) -> bool {
        let Some((start, end)) = self.selection() else {
            return false;
        };
        self.push_undo();
        let start_b = self.char_to_byte(start);
        let end_b = self.char_to_byte(end);
        self.text.replace_range(start_b..end_b, "");
        self.cursor = start;
        self.selection_anchor = None;
        self.modified = true;
        true
    }

    /// Backspace key behavior.
    pub fn backspace(&mut self) -> bool {
        if self.delete_selection() {
            return true;
        }
        if self.cursor == 0 {
            return false;
        }
        self.push_undo();
        let start_b = self.char_to_byte(self.cursor - 1);
        let end_b = self.char_to_byte(self.cursor);
        self.text.replace_range(start_b..end_b, "");
        self.cursor -= 1;
        self.modified = true;
        true
    }

    /// Delete key behavior.
    pub fn delete_forward(&mut self) -> bool {
        if self.delete_selection() {
            return true;
        }
        if self.cursor >= self.char_len() {
            return false;
        }
        self.push_undo();
        let start_b = self.char_to_byte(self.cursor);
        let end_b = self.char_to_byte(self.cursor + 1);
        self.text.replace_range(start_b..end_b, "");
        self.modified = true;
        true
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        self.redo_stack.push(self.snapshot());
        self.restore(prev);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        self.undo_stack.push(self.snapshot());
        self.restore(next);
        true
    }

    /// Find `needle` using Notepad search semantics and select the match.
    pub fn find(&mut self, needle: &str, options: FindOptions) -> Option<(usize, usize)> {
        if needle.is_empty() {
            return None;
        }
        self.last_find_query = needle.to_string();
        self.last_find_options = options;

        let haystack: Vec<char> = self.text.chars().collect();
        let query: Vec<char> = needle.chars().collect();
        if query.len() > haystack.len() {
            return None;
        }

        let found = if options.search_up {
            let start_pos = self.selection().map(|(s, _)| s).unwrap_or(self.cursor);
            find_backward(&haystack, &query, start_pos, options.match_case, options.wrap_around)
        } else {
            let start_pos = self.selection().map(|(_, e)| e).unwrap_or(self.cursor);
            find_forward(&haystack, &query, start_pos, options.match_case, options.wrap_around)
        };

        if let Some((start, end)) = found {
            self.selection_anchor = Some(start);
            self.cursor = end;
        }
        found
    }

    /// Repeat the last `find` call (`F3`).
    pub fn find_next(&mut self) -> Option<(usize, usize)> {
        let query = self.last_find_query.clone();
        let opts = self.last_find_options;
        self.find(&query, opts)
    }

    /// Notepad Replace (`Ctrl+H`): if the current selection matches `needle`,
    /// replaces it and advances to the next match; otherwise selects the next match.
    /// Returns true if a replacement occurred.
    pub fn replace(&mut self, needle: &str, replacement: &str, options: FindOptions) -> bool {
        if needle.is_empty() {
            return false;
        }
        let selected = self.selected_text();
        let matches_sel = if options.match_case {
            selected == needle
        } else {
            chars_eq_ignore_case(&selected.chars().collect::<Vec<_>>(), &needle.chars().collect::<Vec<_>>())
        };

        if matches_sel {
            self.insert_text(replacement);
            let _ = self.find(needle, options);
            true
        } else {
            let _ = self.find(needle, options);
            false
        }
    }

    /// Replace all occurrences of `needle` with `replacement` in one undo step.
    /// Returns the number of replacements performed.
    pub fn replace_all(&mut self, needle: &str, replacement: &str, match_case: bool) -> usize {
        if needle.is_empty() {
            return 0;
        }
        let haystack: Vec<char> = self.text.chars().collect();
        let query: Vec<char> = needle.chars().collect();
        if query.len() > haystack.len() {
            return 0;
        }

        let mut new_text = String::with_capacity(self.text.len());
        let mut count = 0usize;
        let mut i = 0usize;
        while i < haystack.len() {
            if i + query.len() <= haystack.len()
                && slice_matches(&haystack[i..i + query.len()], &query, match_case)
            {
                new_text.push_str(replacement);
                i += query.len();
                count += 1;
            } else {
                new_text.push(haystack[i]);
                i += 1;
            }
        }

        if count > 0 {
            self.push_undo();
            self.text = normalize_newlines(&new_text);
            self.cursor = self.cursor.min(self.char_len());
            self.selection_anchor = None;
            self.modified = true;
        }
        count
    }

    fn snapshot(&self) -> UndoSnapshot {
        UndoSnapshot {
            text: self.text.clone(),
            cursor: self.cursor,
            selection_anchor: self.selection_anchor,
        }
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(self.snapshot());
        self.redo_stack.clear();
    }

    fn restore(&mut self, snap: UndoSnapshot) {
        self.text = snap.text;
        self.cursor = snap.cursor;
        self.selection_anchor = snap.selection_anchor;
        self.modified = true;
    }

    fn char_to_byte(&self, char_idx: usize) -> usize {
        self.text
            .char_indices()
            .nth(char_idx)
            .map(|(b, _)| b)
            .unwrap_or(self.text.len())
    }

    fn slice_chars(&self, start: usize, end: usize) -> &str {
        let s = self.char_to_byte(start);
        let e = self.char_to_byte(end);
        &self.text[s..e]
    }

    fn line_col_at(&self, char_idx: usize) -> (usize, usize) {
        let mut line = 1usize;
        let mut col = 1usize;
        for (i, ch) in self.text.chars().enumerate() {
            if i == char_idx {
                break;
            }
            if ch == '\n' {
                line += 1;
                col = 1;
            } else {
                col += 1;
            }
        }
        (line, col)
    }
}

fn chars_eq_ignore_case(a: &[char], b: &[char]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .all(|(&x, &y)| x.to_lowercase().eq(y.to_lowercase()))
}

fn slice_matches(window: &[char], query: &[char], match_case: bool) -> bool {
    if match_case {
        window == query
    } else {
        chars_eq_ignore_case(window, query)
    }
}

fn find_forward(
    haystack: &[char],
    query: &[char],
    start: usize,
    match_case: bool,
    wrap_around: bool,
) -> Option<(usize, usize)> {
    let qlen = query.len();
    let max_start = haystack.len().checked_sub(qlen)?;
    let clamped_start = start.min(haystack.len());

    for i in clamped_start..=max_start {
        if slice_matches(&haystack[i..i + qlen], query, match_case) {
            return Some((i, i + qlen));
        }
    }
    if wrap_around {
        let wrap_end = clamped_start.min(max_start + 1);
        for i in 0..wrap_end {
            if slice_matches(&haystack[i..i + qlen], query, match_case) {
                return Some((i, i + qlen));
            }
        }
    }
    None
}

fn find_backward(
    haystack: &[char],
    query: &[char],
    start: usize,
    match_case: bool,
    wrap_around: bool,
) -> Option<(usize, usize)> {
    let qlen = query.len();
    let max_start = haystack.len().checked_sub(qlen)?;
    if start > 0 {
        let first_candidate = (start - 1).min(max_start);
        for i in (0..=first_candidate).rev() {
            if slice_matches(&haystack[i..i + qlen], query, match_case) {
                return Some((i, i + qlen));
            }
        }
    }
    if wrap_around {
        let lower = start.min(max_start + 1);
        for i in (lower..=max_start).rev() {
            if slice_matches(&haystack[i..i + qlen], query, match_case) {
                return Some((i, i + qlen));
            }
        }
    }
    None
}

// ============================================================================
// WordPadEngine (wordpad.exe / write.exe): RTF 1.x + Win 3.1 .WRI
// ============================================================================

/// RGB entry in an RTF `\colortbl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RtfColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

/// Font entry in an RTF `\fonttbl`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RtfFont {
    pub index: u16,
    pub family: String,
    pub name: String,
}

/// Paragraph horizontal alignment (`\ql`, `\qc`, `\qr`, `\qj`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ParagraphAlign {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

/// Character formatting attributes for a text run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CharFormat {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    /// Font size in half-points (RTF `\fsN`, default 24 = 12pt).
    pub font_size_half_pt: u16,
    /// 1-based index into color table (0 = auto/default).
    pub color_index: u16,
    /// Index into font table (`\fN`).
    pub font_index: u16,
}

impl Default for CharFormat {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            font_size_half_pt: 24,
            color_index: 0,
            font_index: 0,
        }
    }
}

/// Contiguous run of characters sharing identical formatting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextRun {
    pub text: String,
    pub format: CharFormat,
}

/// Rich text paragraph with alignment and formatted runs.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Paragraph {
    pub align: ParagraphAlign,
    pub runs: Vec<TextRun>,
}

impl Paragraph {
    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for run in &self.runs {
            out.push_str(&run.text);
        }
        out
    }

    pub fn push_text(&mut self, text: &str, format: CharFormat) {
        if text.is_empty() {
            return;
        }
        if let Some(last) = self.runs.last_mut()
            && last.format == format
        {
            last.text.push_str(text);
            return;
        }
        self.runs.push(TextRun {
            text: text.to_string(),
            format,
        });
    }
}

/// In-memory representation of a WordPad rich text document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichDocument {
    pub fonts: Vec<RtfFont>,
    pub colors: Vec<RtfColor>,
    pub paragraphs: Vec<Paragraph>,
}

impl Default for RichDocument {
    fn default() -> Self {
        Self {
            fonts: vec![RtfFont {
                index: 0,
                family: "fswiss".to_string(),
                name: "Calibri".to_string(),
            }],
            colors: vec![RtfColor { r: 0, g: 0, b: 0 }],
            paragraphs: vec![Paragraph::default()],
        }
    }
}

impl RichDocument {
    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for (i, para) in self.paragraphs.iter().enumerate() {
            if i > 0 {
                out.push('\n');
            }
            out.push_str(&para.plain_text());
        }
        out
    }
}

/// Errors produced by RTF or `.WRI` parsing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WordPadError {
    InvalidRtfHeader,
    UnbalancedBraces,
    InvalidWriHeader,
    TruncatedWriFile,
}

impl fmt::Display for WordPadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRtfHeader => write!(f, "Invalid RTF header: expected {{\\rtf1"),
            Self::UnbalancedBraces => write!(f, "Unbalanced braces in RTF stream"),
            Self::InvalidWriHeader => write!(f, "Invalid Windows Write (.WRI) header"),
            Self::TruncatedWriFile => write!(f, "Truncated Windows Write (.WRI) file"),
        }
    }
}

/// Token emitted by the RTF 1.x lexer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RtfToken {
    GroupStart,
    GroupEnd,
    ControlWord { name: String, param: Option<i32> },
    ControlSymbol(char),
    HexByte(u8),
    Text(String),
}

/// Tokenize an RTF 1.x source string into a flat token stream.
pub fn tokenize_rtf(input: &str) -> Result<Vec<RtfToken>, WordPadError> {
    let bytes = input.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0usize;
    let mut depth = 0i32;

    while i < bytes.len() {
        match bytes[i] {
            b'{' => {
                depth += 1;
                tokens.push(RtfToken::GroupStart);
                i += 1;
            }
            b'}' => {
                depth -= 1;
                if depth < 0 {
                    return Err(WordPadError::UnbalancedBraces);
                }
                tokens.push(RtfToken::GroupEnd);
                i += 1;
            }
            b'\r' | b'\n' => {
                // Bare CR/LF in RTF source are ignored per RTF 1.x spec.
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                if next == b'\'' {
                    // Hex escape \'xx
                    if i + 2 < bytes.len()
                        && let (Some(hi), Some(lo)) =
                            (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2]))
                    {
                        tokens.push(RtfToken::HexByte((hi << 4) | lo));
                        i += 3;
                        continue;
                    }
                    tokens.push(RtfToken::ControlSymbol('\''));
                    i += 1;
                } else if next.is_ascii_alphabetic() {
                    let name_start = i;
                    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let name = std::str::from_utf8(&bytes[name_start..i])
                        .unwrap_or("")
                        .to_string();

                    let param = if i < bytes.len()
                        && (bytes[i] == b'-' || bytes[i].is_ascii_digit())
                    {
                        let num_start = i;
                        if bytes[i] == b'-' {
                            i += 1;
                        }
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                        std::str::from_utf8(&bytes[num_start..i])
                            .ok()
                            .and_then(|s| s.parse::<i32>().ok())
                    } else {
                        None
                    };

                    // A single space delimits a control word and is consumed.
                    if i < bytes.len() && bytes[i] == b' ' {
                        i += 1;
                    }

                    tokens.push(RtfToken::ControlWord { name, param });
                } else {
                    // Control symbol such as \\, \{, \}, \~, \*, \-, \_
                    tokens.push(RtfToken::ControlSymbol(next as char));
                    i += 1;
                }
            }
            _ => {
                let start = i;
                while i < bytes.len()
                    && !matches!(bytes[i], b'{' | b'}' | b'\\' | b'\r' | b'\n')
                {
                    i += 1;
                }
                let text = std::str::from_utf8(&bytes[start..i])
                    .unwrap_or("")
                    .to_string();
                if !text.is_empty() {
                    tokens.push(RtfToken::Text(text));
                }
            }
        }
    }

    if depth != 0 {
        return Err(WordPadError::UnbalancedBraces);
    }
    Ok(tokens)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RtfDestination {
    Body,
    FontTable,
    ColorTable,
    Skip,
}

#[derive(Debug, Clone)]
struct RtfGroupState {
    format: CharFormat,
    align: ParagraphAlign,
    uc: usize,
    dest: RtfDestination,
}

/// Parse an RTF 1.x document into a `RichDocument`.
pub fn parse_rtf(input: &str) -> Result<RichDocument, WordPadError> {
    let tokens = tokenize_rtf(input)?;
    let has_rtf_header = matches!(
        (tokens.first(), tokens.get(1)),
        (
            Some(RtfToken::GroupStart),
            Some(RtfToken::ControlWord { name, .. })
        ) if name == "rtf"
    );
    if !has_rtf_header {
        return Err(WordPadError::InvalidRtfHeader);
    }

    let mut doc = RichDocument {
        fonts: Vec::new(),
        colors: Vec::new(),
        paragraphs: vec![Paragraph::default()],
    };

    let mut state = RtfGroupState {
        format: CharFormat::default(),
        align: ParagraphAlign::Left,
        uc: 1,
        dest: RtfDestination::Body,
    };
    let mut stack: Vec<RtfGroupState> = Vec::new();
    let mut skip_fallback_chars: usize = 0;

    // Temporary builders for \fonttbl and \colortbl
    let mut cur_font_idx: Option<u16> = None;
    let mut cur_font_family = String::new();
    let mut cur_font_name = String::new();

    let mut cur_r: u8 = 0;
    let mut cur_g: u8 = 0;
    let mut cur_b: u8 = 0;
    let mut has_color_component = false;

    for token in tokens {
        match token {
            RtfToken::GroupStart => {
                stack.push(state.clone());
            }
            RtfToken::GroupEnd => {
                if state.dest == RtfDestination::FontTable {
                    flush_font(
                        &mut doc.fonts,
                        &mut cur_font_idx,
                        &mut cur_font_family,
                        &mut cur_font_name,
                    );
                }
                if let Some(prev) = stack.pop() {
                    state = prev;
                }
                skip_fallback_chars = 0;
            }
            RtfToken::ControlSymbol(sym) => match sym {
                '*' => {
                    state.dest = RtfDestination::Skip;
                }
                '\\' | '{' | '}' => {
                    if state.dest == RtfDestination::Body {
                        if skip_fallback_chars > 0 {
                            skip_fallback_chars -= 1;
                        } else {
                            let mut buf = [0u8; 4];
                            let s = sym.encode_utf8(&mut buf);
                            append_body_text(&mut doc, s, state.format, state.align);
                        }
                    }
                }
                '~' => {
                    if state.dest == RtfDestination::Body {
                        if skip_fallback_chars > 0 {
                            skip_fallback_chars -= 1;
                        } else {
                            append_body_text(&mut doc, "\u{00A0}", state.format, state.align);
                        }
                    }
                }
                '_' => {
                    if state.dest == RtfDestination::Body {
                        if skip_fallback_chars > 0 {
                            skip_fallback_chars -= 1;
                        } else {
                            append_body_text(&mut doc, "-", state.format, state.align);
                        }
                    }
                }
                _ => {}
            },
            RtfToken::HexByte(byte) => {
                if state.dest == RtfDestination::Body {
                    if skip_fallback_chars > 0 {
                        skip_fallback_chars -= 1;
                    } else {
                        let ch = decode_cp1252_byte(byte);
                        let mut buf = [0u8; 4];
                        let s = ch.encode_utf8(&mut buf);
                        append_body_text(&mut doc, s, state.format, state.align);
                    }
                }
            }
            RtfToken::ControlWord { name, param } => match state.dest {
                RtfDestination::Skip => {}
                RtfDestination::FontTable => match name.as_str() {
                    "f" => {
                        flush_font(
                            &mut doc.fonts,
                            &mut cur_font_idx,
                            &mut cur_font_family,
                            &mut cur_font_name,
                        );
                        cur_font_idx = Some(param.unwrap_or(0).max(0) as u16);
                    }
                    "fnil" | "froman" | "fswiss" | "fmodern" | "fscript" | "fdecor" | "ftech"
                    | "fbidi" => {
                        cur_font_family = name;
                    }
                    _ => {}
                },
                RtfDestination::ColorTable => match name.as_str() {
                    "red" => {
                        cur_r = param.unwrap_or(0).clamp(0, 255) as u8;
                        has_color_component = true;
                    }
                    "green" => {
                        cur_g = param.unwrap_or(0).clamp(0, 255) as u8;
                        has_color_component = true;
                    }
                    "blue" => {
                        cur_b = param.unwrap_or(0).clamp(0, 255) as u8;
                        has_color_component = true;
                    }
                    _ => {}
                },
                RtfDestination::Body => match name.as_str() {
                    "fonttbl" => {
                        state.dest = RtfDestination::FontTable;
                    }
                    "colortbl" => {
                        state.dest = RtfDestination::ColorTable;
                        cur_r = 0;
                        cur_g = 0;
                        cur_b = 0;
                        has_color_component = false;
                    }
                    "stylesheet" | "info" | "pict" | "header" | "footer" | "headerl"
                    | "headerr" | "footerl" | "footerr" | "generator" | "listtable"
                    | "listoverridetable" => {
                        state.dest = RtfDestination::Skip;
                    }
                    "b" => {
                        state.format.bold = param.unwrap_or(1) != 0;
                    }
                    "i" => {
                        state.format.italic = param.unwrap_or(1) != 0;
                    }
                    "ul" => {
                        state.format.underline = param.unwrap_or(1) != 0;
                    }
                    "ulnone" => {
                        state.format.underline = false;
                    }
                    "fs" => {
                        if let Some(sz) = param
                            && sz > 0
                        {
                            state.format.font_size_half_pt = sz.min(u16::MAX as i32) as u16;
                        }
                    }
                    "cf" => {
                        state.format.color_index = param.unwrap_or(0).max(0) as u16;
                    }
                    "f" => {
                        state.format.font_index = param.unwrap_or(0).max(0) as u16;
                    }
                    "plain" => {
                        state.format = CharFormat::default();
                    }
                    "pard" => {
                        state.align = ParagraphAlign::Left;
                        if let Some(p) = doc.paragraphs.last_mut()
                            && p.runs.is_empty()
                        {
                            p.align = ParagraphAlign::Left;
                        }
                    }
                    "ql" => {
                        state.align = ParagraphAlign::Left;
                        if let Some(p) = doc.paragraphs.last_mut() {
                            p.align = ParagraphAlign::Left;
                        }
                    }
                    "qc" => {
                        state.align = ParagraphAlign::Center;
                        if let Some(p) = doc.paragraphs.last_mut() {
                            p.align = ParagraphAlign::Center;
                        }
                    }
                    "qr" => {
                        state.align = ParagraphAlign::Right;
                        if let Some(p) = doc.paragraphs.last_mut() {
                            p.align = ParagraphAlign::Right;
                        }
                    }
                    "qj" => {
                        state.align = ParagraphAlign::Justify;
                        if let Some(p) = doc.paragraphs.last_mut() {
                            p.align = ParagraphAlign::Justify;
                        }
                    }
                    "par" => {
                        doc.paragraphs.push(Paragraph {
                            align: state.align,
                            runs: Vec::new(),
                        });
                    }
                    "tab" => {
                        append_body_text(&mut doc, "\t", state.format, state.align);
                    }
                    "line" => {
                        append_body_text(&mut doc, "\n", state.format, state.align);
                    }
                    "uc" => {
                        state.uc = param.unwrap_or(1).max(0) as usize;
                    }
                    "u" => {
                        if let Some(code) = param {
                            // RTF \uN encodes a signed 16-bit UTF-16 code unit (negative values wrap +65536).
                            let cp = if code < 0 {
                                (code + 65536) as u32
                            } else {
                                code as u32
                            };
                            if let Some(ch) = char::from_u32(cp) {
                                let mut buf = [0u8; 4];
                                let s = ch.encode_utf8(&mut buf);
                                append_body_text(&mut doc, s, state.format, state.align);
                            }
                            skip_fallback_chars = state.uc;
                        }
                    }
                    _ => {}
                },
            },
            RtfToken::Text(txt) => match state.dest {
                RtfDestination::Skip => {}
                RtfDestination::FontTable => {
                    for part in txt.split_inclusive(';') {
                        if let Some(stripped) = part.strip_suffix(';') {
                            cur_font_name.push_str(stripped);
                            flush_font(
                                &mut doc.fonts,
                                &mut cur_font_idx,
                                &mut cur_font_family,
                                &mut cur_font_name,
                            );
                        } else {
                            cur_font_name.push_str(part);
                        }
                    }
                }
                RtfDestination::ColorTable => {
                    for ch in txt.chars() {
                        if ch == ';' {
                            if has_color_component {
                                doc.colors.push(RtfColor {
                                    r: cur_r,
                                    g: cur_g,
                                    b: cur_b,
                                });
                            } else if !doc.colors.is_empty() {
                                doc.colors.push(RtfColor::default());
                            }
                            // Note: leading empty `;` in RTF colortbl is color index 0 (auto);
                            // user colors are 1-based (`\cf1` -> `doc.colors[0]`).
                            cur_r = 0;
                            cur_g = 0;
                            cur_b = 0;
                            has_color_component = false;
                        }
                    }
                }
                RtfDestination::Body => {
                    let mut chars = txt.chars();
                    while skip_fallback_chars > 0 && chars.next().is_some() {
                        skip_fallback_chars -= 1;
                    }
                    let rest: String = chars.collect();
                    if !rest.is_empty() {
                        append_body_text(&mut doc, &rest, state.format, state.align);
                    }
                }
            },
        }
    }

    // Remove trailing empty paragraph produced by a terminal `\par` when there is prior content.
    if doc.paragraphs.len() > 1
        && doc
            .paragraphs
            .last()
            .is_some_and(|p| p.runs.is_empty())
    {
        doc.paragraphs.pop();
    }

    Ok(doc)
}

fn flush_font(
    fonts: &mut Vec<RtfFont>,
    cur_idx: &mut Option<u16>,
    cur_family: &mut String,
    cur_name: &mut String,
) {
    let trimmed = cur_name.trim().to_string();
    if let Some(index) = cur_idx.take()
        && !trimmed.is_empty()
    {
        fonts.push(RtfFont {
            index,
            family: if cur_family.is_empty() {
                "fnil".to_string()
            } else {
                cur_family.clone()
            },
            name: trimmed,
        });
    }
    cur_family.clear();
    cur_name.clear();
}

fn append_body_text(
    doc: &mut RichDocument,
    text: &str,
    format: CharFormat,
    align: ParagraphAlign,
) {
    if doc.paragraphs.is_empty() {
        doc.paragraphs.push(Paragraph {
            align,
            runs: Vec::new(),
        });
    }
    if let Some(para) = doc.paragraphs.last_mut() {
        para.align = align;
        para.push_text(text, format);
    }
}

/// Serialize a `RichDocument` into a standards-compliant RTF 1.x string.
pub fn serialize_rtf(doc: &RichDocument) -> String {
    let mut out = String::from("{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1");

    // Font table
    if !doc.fonts.is_empty() {
        out.push_str("{\\fonttbl");
        for font in &doc.fonts {
            out.push_str(&format!(
                "{{\\f{}\\{} {};}}",
                font.index, font.family, font.name
            ));
        }
        out.push('}');
    }

    // Color table (leading `;` reserves index 0 for auto color)
    if !doc.colors.is_empty() {
        out.push_str("{\\colortbl;");
        for color in &doc.colors {
            out.push_str(&format!(
                "\\red{}\\green{}\\blue{};",
                color.r, color.g, color.b
            ));
        }
        out.push('}');
    }

    for (idx, para) in doc.paragraphs.iter().enumerate() {
        out.push_str("\\pard\\plain");
        match para.align {
            ParagraphAlign::Left => out.push_str("\\ql"),
            ParagraphAlign::Center => out.push_str("\\qc"),
            ParagraphAlign::Right => out.push_str("\\qr"),
            ParagraphAlign::Justify => out.push_str("\\qj"),
        }

        let mut active = CharFormat::default();
        let mut need_space = true;

        for run in &para.runs {
            let mut wrote_ctrl = false;
            if run.format.font_index != active.font_index {
                out.push_str(&format!("\\f{}", run.format.font_index));
                wrote_ctrl = true;
            }
            if run.format.font_size_half_pt != active.font_size_half_pt {
                out.push_str(&format!("\\fs{}", run.format.font_size_half_pt));
                wrote_ctrl = true;
            }
            if run.format.color_index != active.color_index {
                out.push_str(&format!("\\cf{}", run.format.color_index));
                wrote_ctrl = true;
            }
            if run.format.bold != active.bold {
                out.push_str(if run.format.bold { "\\b" } else { "\\b0" });
                wrote_ctrl = true;
            }
            if run.format.italic != active.italic {
                out.push_str(if run.format.italic { "\\i" } else { "\\i0" });
                wrote_ctrl = true;
            }
            if run.format.underline != active.underline {
                out.push_str(if run.format.underline {
                    "\\ul"
                } else {
                    "\\ulnone"
                });
                wrote_ctrl = true;
            }
            if wrote_ctrl || need_space {
                out.push(' ');
                need_space = false;
            }
            active = run.format;

            for ch in run.text.chars() {
                match ch {
                    '\\' => out.push_str("\\\\"),
                    '{' => out.push_str("\\{"),
                    '}' => out.push_str("\\}"),
                    '\t' => out.push_str("\\tab "),
                    '\n' => out.push_str("\\line "),
                    c if (c as u32) < 0x80 => out.push(c),
                    c => {
                        if let Some(cp1252) = encode_cp1252_char(c) {
                            out.push_str(&format!("\\'{:02x}", cp1252));
                        } else {
                            let code = c as u32;
                            if code <= 0xFFFF {
                                let signed = code as i16;
                                out.push_str(&format!("\\u{}?", signed));
                            } else {
                                // Emit UTF-16 surrogate pair as two \uN? sequences.
                                let mut buf = [0u16; 2];
                                for &unit in c.encode_utf16(&mut buf).iter() {
                                    out.push_str(&format!("\\u{}?", unit as i16));
                                }
                            }
                        }
                    }
                }
            }
        }

        if idx + 1 < doc.paragraphs.len() {
            out.push_str("\\par");
        }
    }

    out.push('}');
    out
}

// ============================================================================
// Windows 3.1 Write (.WRI) binary header & text decoder
// ============================================================================

/// Standard Windows 3.0/3.1 Write file signature (no OLE objects).
pub const WRI_IDENT_STD: u16 = 0xBE31;
/// Windows 3.1 Write file signature (with OLE objects).
pub const WRI_IDENT_OLE: u16 = 0xBE32;
/// Fixed page size in Windows Write `.WRI` files (128 bytes).
pub const WRI_PAGE_SIZE: usize = 128;

/// Parsed 128-byte page 0 header of a Windows 3.1 `.WRI` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriHeader {
    pub ident: u16,
    pub dty: u16,
    pub tool: u16,
    pub has_ole: bool,
    /// Byte offset of end of text stream (text begins at offset 0x80).
    pub fc_mac: u32,
    pub pn_para: u16,
    pub pn_fntb: u16,
    pub pn_sep: u16,
    pub pn_setb: u16,
    pub pn_bftb: u16,
    pub pn_mac: u16,
}

/// Decoded Windows 3.1 `.WRI` document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriDocument {
    pub header: WriHeader,
    pub font_names: Vec<String>,
    pub text: String,
}

/// Parse a Windows 3.1 `.WRI` binary file, decoding its header, font table,
/// and CP1252 text body.
pub fn parse_wri(bytes: &[u8]) -> Result<WriDocument, WordPadError> {
    if bytes.len() < WRI_PAGE_SIZE {
        return Err(WordPadError::TruncatedWriFile);
    }

    let ident = u16::from_le_bytes([bytes[0x00], bytes[0x01]]);
    if ident != WRI_IDENT_STD && ident != WRI_IDENT_OLE {
        return Err(WordPadError::InvalidWriHeader);
    }
    let dty = u16::from_le_bytes([bytes[0x02], bytes[0x03]]);
    let tool = u16::from_le_bytes([bytes[0x04], bytes[0x05]]);
    let fc_mac = u32::from_le_bytes([bytes[0x0E], bytes[0x0F], bytes[0x10], bytes[0x11]]);
    let pn_para = u16::from_le_bytes([bytes[0x12], bytes[0x13]]);
    let pn_fntb = u16::from_le_bytes([bytes[0x14], bytes[0x15]]);
    let pn_sep = u16::from_le_bytes([bytes[0x16], bytes[0x17]]);
    let pn_setb = u16::from_le_bytes([bytes[0x18], bytes[0x19]]);
    let pn_bftb = u16::from_le_bytes([bytes[0x1A], bytes[0x1B]]);
    let pn_mac = u16::from_le_bytes([bytes[0x60], bytes[0x61]]);

    let text_end = fc_mac as usize;
    if text_end < WRI_PAGE_SIZE || text_end > bytes.len() {
        return Err(WordPadError::TruncatedWriFile);
    }

    let raw_text = decode_cp1252(&bytes[WRI_PAGE_SIZE..text_end]);
    let text = normalize_newlines(&raw_text);

    // Optional font name table (FFNTB) at page `pn_fntb` when distinct from `pn_mac`.
    let mut font_names = Vec::new();
    if pn_fntb > 0 && pn_fntb < pn_mac {
        let fntb_offset = (pn_fntb as usize) * WRI_PAGE_SIZE;
        if fntb_offset + 2 <= bytes.len() {
            let count = u16::from_le_bytes([bytes[fntb_offset], bytes[fntb_offset + 1]]) as usize;
            let mut pos = fntb_offset + 2;
            for _ in 0..count {
                if pos + 2 > bytes.len() {
                    break;
                }
                let entry_len = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]) as usize;
                pos += 2;
                if entry_len == 0 || entry_len == 0xFFFF || pos + entry_len > bytes.len() {
                    break;
                }
                // First byte of FFN entry is font family code; NUL-terminated name follows.
                if entry_len > 1 {
                    let name_slice = &bytes[pos + 1..pos + entry_len];
                    let end = name_slice
                        .iter()
                        .position(|&b| b == 0)
                        .unwrap_or(name_slice.len());
                    font_names.push(decode_cp1252(&name_slice[..end]));
                }
                pos += entry_len;
            }
        }
    }

    Ok(WriDocument {
        header: WriHeader {
            ident,
            dty,
            tool,
            has_ole: ident == WRI_IDENT_OLE,
            fc_mac,
            pn_para,
            pn_fntb,
            pn_sep,
            pn_setb,
            pn_bftb,
            pn_mac,
        },
        font_names,
        text,
    })
}

/// Core state machine for Windows `wordpad.exe` / `write.exe`.
#[derive(Debug, Clone, Default)]
pub struct WordPadEngine {
    doc: RichDocument,
    current_format: CharFormat,
    current_align: ParagraphAlign,
    modified: bool,
}

impl WordPadEngine {
    pub fn new() -> Self {
        Self {
            doc: RichDocument::default(),
            current_format: CharFormat::default(),
            current_align: ParagraphAlign::Left,
            modified: false,
        }
    }

    pub fn document(&self) -> &RichDocument {
        &self.doc
    }

    pub fn is_modified(&self) -> bool {
        self.modified
    }

    pub fn plain_text(&self) -> String {
        self.doc.plain_text()
    }

    /// Open an RTF 1.x string.
    pub fn open_rtf(&mut self, rtf: &str) -> Result<(), WordPadError> {
        self.doc = parse_rtf(rtf)?;
        self.modified = false;
        Ok(())
    }

    /// Save the active document to an RTF 1.x string.
    pub fn save_rtf(&mut self) -> String {
        self.modified = false;
        serialize_rtf(&self.doc)
    }

    /// Open a Windows 3.1 `.WRI` binary file into WordPad.
    pub fn open_wri(&mut self, bytes: &[u8]) -> Result<WriHeader, WordPadError> {
        let wri = parse_wri(bytes)?;
        let fonts = if wri.font_names.is_empty() {
            RichDocument::default().fonts
        } else {
            wri.font_names
                .into_iter()
                .enumerate()
                .map(|(idx, name)| RtfFont {
                    index: idx as u16,
                    family: "fnil".to_string(),
                    name,
                })
                .collect()
        };

        let mut paragraphs = Vec::new();
        for line in wri.text.split('\n') {
            let mut para = Paragraph::default();
            if !line.is_empty() {
                para.push_text(line, CharFormat::default());
            }
            paragraphs.push(para);
        }
        if paragraphs.is_empty() {
            paragraphs.push(Paragraph::default());
        }

        self.doc = RichDocument {
            fonts,
            colors: vec![RtfColor::default()],
            paragraphs,
        };
        self.modified = false;
        Ok(wri.header)
    }

    pub fn set_format(&mut self, format: CharFormat) {
        self.current_format = format;
    }

    pub fn set_alignment(&mut self, align: ParagraphAlign) {
        self.current_align = align;
        if let Some(p) = self.doc.paragraphs.last_mut() {
            p.align = align;
        }
        self.modified = true;
    }

    pub fn append_text(&mut self, text: &str) {
        for (i, part) in text.split('\n').enumerate() {
            if i > 0 {
                self.doc.paragraphs.push(Paragraph {
                    align: self.current_align,
                    runs: Vec::new(),
                });
            }
            if let Some(p) = self.doc.paragraphs.last_mut() {
                p.align = self.current_align;
                p.push_text(part, self.current_format);
            }
        }
        self.modified = true;
    }
}
