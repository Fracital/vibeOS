//! 1:1 `#![forbid(unsafe_code)]` Rust rewrite of `recomp-c/thirdparty/notepadpp_c.c`.
//!
//! Authentic Notepad++ / Scintilla implementation modeling:
//! - Window classes, HWNDs (`main_hwnd`, `scintilla_hwnd`, `tab_hwnd`, `status_hwnd`, `find_dlg_hwnd`),
//!   Notepad++ `IDM_*` menu commands, and `SCI_*` Scintilla messages
//! - Multi-tab document manager (open/close/switch/pin/dirty-dot/split-view)
//! - Line-indexed UTF-8 buffer with Undo/Redo transaction stack, bookmarks, and
//!   brace-depth / indentation code folding (`[-]`/`[+]`)
//! - Tokenizing syntax lexers for C/C++, Rust, JavaScript/TypeScript, Python,
//!   HTML/XML, JSON, and Batch/CMD
//! - Find, Replace, Replace All, Find in Files, Go To Line, Macro record/replay,
//!   and status bar formatting
//! - Full HWND + Heap Memory Snapshot/Resume (`"NPPH"` magic + IEEE 802.3 CRC-32)
//! - Crisp Classic/Dark RGBA32 renderer with built-in 5x7 bitmap font

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* Window classes, snapshot header, menu IDs, and Scintilla messages         */
/* ------------------------------------------------------------------------- */

pub const NPP_CLASS_MAIN: &str = "Notepad++";
pub const NPP_CLASS_SCINTILLA: &str = "Scintilla";
pub const NPP_CLASS_TAB: &str = "SysTabControl32";
pub const NPP_CLASS_STATUSBAR: &str = "msctls_statusbar32";
pub const NPP_CLASS_FINDDLG: &str = "#32770";

pub const NPP_SNAPSHOT_MAGIC: [u8; 4] = *b"NPPH";
pub const NPP_SNAPSHOT_VERSION: u32 = 1;

/* Notepad++ menu command IDs (menuCmdID.h) */
pub const IDM_FILE_NEW: u32 = 41001;
pub const IDM_FILE_OPEN: u32 = 41002;
pub const IDM_FILE_CLOSE: u32 = 41003;
pub const IDM_FILE_CLOSEALL: u32 = 41004;
pub const IDM_FILE_SAVE: u32 = 41006;
pub const IDM_FILE_SAVEAS: u32 = 41008;
pub const IDM_FILE_EXIT: u32 = 41011;

pub const IDM_EDIT_CUT: u32 = 42001;
pub const IDM_EDIT_COPY: u32 = 42002;
pub const IDM_EDIT_UNDO: u32 = 42003;
pub const IDM_EDIT_REDO: u32 = 42004;
pub const IDM_EDIT_PASTE: u32 = 42005;
pub const IDM_EDIT_DELETE: u32 = 42006;
pub const IDM_EDIT_SELECTALL: u32 = 42007;

pub const IDM_MACRO_STARTRECORDINGMACRO: u32 = 42018;
pub const IDM_MACRO_STOPRECORDINGMACRO: u32 = 42019;
pub const IDM_MACRO_PLAYBACKRECORDEDMACRO: u32 = 42021;

pub const IDM_SEARCH_FIND: u32 = 43001;
pub const IDM_SEARCH_FINDNEXT: u32 = 43002;
pub const IDM_SEARCH_REPLACE: u32 = 43003;
pub const IDM_SEARCH_GOTOLINE: u32 = 43004;
pub const IDM_SEARCH_TOGGLE_BOOKMARK: u32 = 43005;
pub const IDM_SEARCH_NEXT_BOOKMARK: u32 = 43006;
pub const IDM_SEARCH_PREV_BOOKMARK: u32 = 43007;
pub const IDM_SEARCH_FINDINFILES: u32 = 43013;

pub const IDM_VIEW_CLONE_TO_OTHER_VIEW: u32 = 44010;
pub const IDM_VIEW_FOLD_CURRENT: u32 = 44029;
pub const IDM_VIEW_UNFOLD_CURRENT: u32 = 44030;
pub const IDM_VIEW_DARKMODE: u32 = 44099;

/* Scintilla message constants (Scintilla.h) */
pub const SCI_ADDTEXT: u32 = 2001;
pub const SCI_GETLENGTH: u32 = 2006;
pub const SCI_GETCURRENTPOS: u32 = 2008;
pub const SCI_GETANCHOR: u32 = 2009;
pub const SCI_REDO: u32 = 2011;
pub const SCI_CANREDO: u32 = 2016;
pub const SCI_GOTOLINE: u32 = 2024;
pub const SCI_GOTOPOS: u32 = 2025;
pub const SCI_GETEOLMODE: u32 = 2030;
pub const SCI_SETEOLMODE: u32 = 2031;
pub const SCI_MARKERADD: u32 = 2043;
pub const SCI_MARKERDELETE: u32 = 2044;
pub const SCI_MARKERGET: u32 = 2046;
pub const SCI_SETSEL: u32 = 2160;
pub const SCI_LINESCROLL: u32 = 2168;
pub const SCI_CANUNDO: u32 = 2174;
pub const SCI_UNDO: u32 = 2176;
pub const SCI_SETTEXT: u32 = 2181;
pub const SCI_GETTEXT: u32 = 2182;
pub const SCI_SETOVERTYPE: u32 = 2186;
pub const SCI_GETOVERTYPE: u32 = 2187;
pub const SCI_TOGGLEFOLD: u32 = 2231;
pub const SCI_STARTRECORD: u32 = 3001;
pub const SCI_STOPRECORD: u32 = 3002;

/* ------------------------------------------------------------------------- */
/* Enumerations and core data types                                          */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum SyntaxLang {
    PlainText = 0,
    Cpp = 1,
    Rust = 2,
    JsTs = 3,
    Python = 4,
    HtmlXml = 5,
    Json = 6,
    Batch = 7,
}

impl SyntaxLang {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Cpp,
            2 => Self::Rust,
            3 => Self::JsTs,
            4 => Self::Python,
            5 => Self::HtmlXml,
            6 => Self::Json,
            7 => Self::Batch,
            _ => Self::PlainText,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::PlainText => "Normal text file",
            Self::Cpp => "C++",
            Self::Rust => "Rust",
            Self::JsTs => "JavaScript/TypeScript",
            Self::Python => "Python",
            Self::HtmlXml => "HTML/XML",
            Self::Json => "JSON",
            Self::Batch => "Batch",
        }
    }

    pub fn detect_from_filename(filename: &str) -> Self {
        let ext = match filename.rsplit('.').next() {
            Some(e) if filename.contains('.') && !e.is_empty() => e.to_ascii_lowercase(),
            _ => return Self::PlainText,
        };
        match ext.as_str() {
            "c" | "h" | "cpp" | "hpp" | "cc" | "cxx" => Self::Cpp,
            "rs" => Self::Rust,
            "js" | "ts" | "jsx" | "tsx" | "mjs" => Self::JsTs,
            "py" | "pyw" => Self::Python,
            "html" | "htm" | "xml" | "svg" => Self::HtmlXml,
            "json" => Self::Json,
            "bat" | "cmd" => Self::Batch,
            _ => Self::PlainText,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum TokenKind {
    Default = 0,
    Keyword = 1,
    TypeName = 2,
    String = 3,
    Comment = 4,
    Number = 5,
    Preprocessor = 6,
    Operator = 7,
    Tag = 8,
    Attribute = 9,
    Variable = 10,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyntaxToken {
    pub start: usize,
    pub end: usize,
    pub kind: TokenKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum EolMode {
    Crlf = 0,
    Lf = 1,
}

impl EolMode {
    pub fn from_u8(v: u8) -> Self {
        if v == 1 { Self::Lf } else { Self::Crlf }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Crlf => "CRLF",
            Self::Lf => "LF",
        }
    }

    pub fn bytes(self) -> &'static str {
        match self {
            Self::Crlf => "\r\n",
            Self::Lf => "\n",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum NppTheme {
    Classic = 0,
    Dark = 1,
}

impl NppTheme {
    pub fn from_u8(v: u8) -> Self {
        if v == 1 { Self::Dark } else { Self::Classic }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UndoEntry {
    pub offset: usize,
    pub removed: String,
    pub inserted: String,
    pub caret_before: usize,
    pub anchor_before: usize,
    pub caret_after: usize,
    pub anchor_after: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MacroOp {
    InsertText(String),
    DeleteBack,
    DeleteForward,
    MoveCaret(isize),
    NewLine,
    Tab,
    ToggleBookmark,
    ReplaceSelection(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindMatch {
    pub tab_id: u32,
    pub title: String,
    pub line_1based: usize,
    pub col_1based: usize,
    pub byte_offset: usize,
    pub preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScintillaDocument {
    pub id: u32,
    pub title: String,
    pub path: String,
    pub buf: String,
    pub line_starts: Vec<usize>,
    pub caret: usize,
    pub anchor: usize,
    pub scroll_line: usize,
    pub scroll_col: usize,
    pub bookmarks: Vec<usize>,
    pub folded_lines: Vec<usize>,
    pub undo_stack: Vec<UndoEntry>,
    pub redo_stack: Vec<UndoEntry>,
    pub lang: SyntaxLang,
    pub eol_mode: EolMode,
    pub dirty: bool,
    pub pinned: bool,
    pub overtype: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotepadPpApp {
    pub main_hwnd: u32,
    pub scintilla_hwnd: u32,
    pub tab_hwnd: u32,
    pub status_hwnd: u32,
    pub find_dlg_hwnd: u32,

    pub tabs: Vec<ScintillaDocument>,
    pub active_tab: usize,
    pub next_tab_id: u32,

    pub split_view: bool,
    pub secondary_tab: usize,
    pub secondary_focused: bool,

    pub theme: NppTheme,
    pub find_dlg_open: bool,
    pub find_query: String,
    pub replace_text: String,
    pub find_match_case: bool,
    pub find_whole_word: bool,

    pub macro_recording: bool,
    pub macro_ops: Vec<MacroOp>,

    pub clipboard: String,
}

/* ------------------------------------------------------------------------- */
/* ScintillaDocument implementation                                          */
/* ------------------------------------------------------------------------- */

fn clamp_char_boundary(s: &str, mut pos: usize) -> usize {
    if pos >= s.len() {
        return s.len();
    }
    while pos > 0 && !s.is_char_boundary(pos) {
        pos -= 1;
    }
    pos
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$'
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

impl ScintillaDocument {
    pub fn new(id: u32, title: &str, text: &str) -> Self {
        let lang = SyntaxLang::detect_from_filename(title);
        let eol_mode = if text.contains('\n') && !text.contains("\r\n") {
            EolMode::Lf
        } else {
            EolMode::Crlf
        };
        let mut doc = Self {
            id,
            title: title.to_string(),
            path: String::new(),
            buf: text.to_string(),
            line_starts: Vec::new(),
            caret: 0,
            anchor: 0,
            scroll_line: 0,
            scroll_col: 0,
            bookmarks: Vec::new(),
            folded_lines: Vec::new(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            lang,
            eol_mode,
            dirty: false,
            pinned: false,
            overtype: false,
        };
        doc.rebuild_line_index();
        doc
    }

    pub fn rebuild_line_index(&mut self) {
        self.line_starts.clear();
        self.line_starts.push(0);
        for (idx, b) in self.buf.bytes().enumerate() {
            if b == b'\n' {
                self.line_starts.push(idx + 1);
            }
        }
    }

    pub fn line_count(&self) -> usize {
        self.line_starts.len().max(1)
    }

    pub fn line_span(&self, line: usize) -> (usize, usize) {
        if line >= self.line_starts.len() {
            return (self.buf.len(), self.buf.len());
        }
        let s = self.line_starts[line];
        let mut e = if line + 1 < self.line_starts.len() {
            self.line_starts[line + 1]
        } else {
            self.buf.len()
        };
        let bytes = self.buf.as_bytes();
        while e > s && (bytes[e - 1] == b'\n' || bytes[e - 1] == b'\r') {
            e -= 1;
        }
        (s, e)
    }

    pub fn line_str(&self, line: usize) -> &str {
        let (s, e) = self.line_span(line);
        &self.buf[s..e]
    }

    pub fn line_from_offset(&self, offset: usize) -> usize {
        if self.line_starts.is_empty() {
            return 0;
        }
        match self.line_starts.binary_search(&offset) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        }
    }

    pub fn selected_range(&self) -> (usize, usize) {
        if self.anchor <= self.caret {
            (self.anchor, self.caret)
        } else {
            (self.caret, self.anchor)
        }
    }

    pub fn selected_text(&self) -> &str {
        let (s, e) = self.selected_range();
        let s = clamp_char_boundary(&self.buf, s);
        let e = clamp_char_boundary(&self.buf, e);
        &self.buf[s..e]
    }

    fn replace_raw(&mut self, start: usize, end: usize, ins: &str) {
        let s = clamp_char_boundary(&self.buf, start);
        let e = clamp_char_boundary(&self.buf, end).max(s);
        self.buf.replace_range(s..e, ins);
        self.rebuild_line_index();
    }

    pub fn edit_range(&mut self, start: usize, end: usize, ins: &str) {
        let (raw_s, raw_e) = if start <= end { (start, end) } else { (end, start) };
        let s = clamp_char_boundary(&self.buf, raw_s);
        let e = clamp_char_boundary(&self.buf, raw_e).max(s);
        let removed = self.buf[s..e].to_string();
        let caret_before = self.caret;
        let anchor_before = self.anchor;

        self.replace_raw(s, e, ins);
        self.caret = s + ins.len();
        self.anchor = self.caret;
        self.dirty = true;

        self.undo_stack.push(UndoEntry {
            offset: s,
            removed,
            inserted: ins.to_string(),
            caret_before,
            anchor_before,
            caret_after: self.caret,
            anchor_after: self.anchor,
        });
        self.redo_stack.clear();
    }

    pub fn set_text(&mut self, text: &str) {
        let len = self.buf.len();
        self.edit_range(0, len, text);
        self.caret = 0;
        self.anchor = 0;
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        let Some(entry) = self.undo_stack.pop() else {
            return false;
        };
        self.replace_raw(
            entry.offset,
            entry.offset + entry.inserted.len(),
            &entry.removed,
        );
        self.caret = entry.caret_before.min(self.buf.len());
        self.anchor = entry.anchor_before.min(self.buf.len());
        self.dirty = true;
        self.redo_stack.push(entry);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(entry) = self.redo_stack.pop() else {
            return false;
        };
        self.replace_raw(
            entry.offset,
            entry.offset + entry.removed.len(),
            &entry.inserted,
        );
        self.caret = entry.caret_after.min(self.buf.len());
        self.anchor = entry.anchor_after.min(self.buf.len());
        self.dirty = true;
        self.undo_stack.push(entry);
        true
    }

    pub fn toggle_bookmark(&mut self, line: usize) {
        if let Some(pos) = self.bookmarks.iter().position(|&l| l == line) {
            self.bookmarks.remove(pos);
        } else {
            self.bookmarks.push(line);
            self.bookmarks.sort_unstable();
        }
    }

    pub fn has_bookmark(&self, line: usize) -> bool {
        self.bookmarks.binary_search(&line).is_ok()
    }

    pub fn next_bookmark_line(&self, current_line: usize) -> Option<usize> {
        if self.bookmarks.is_empty() {
            return None;
        }
        self.bookmarks
            .iter()
            .copied()
            .find(|&l| l > current_line)
            .or_else(|| self.bookmarks.first().copied())
    }

    pub fn prev_bookmark_line(&self, current_line: usize) -> Option<usize> {
        if self.bookmarks.is_empty() {
            return None;
        }
        self.bookmarks
            .iter()
            .copied()
            .rev()
            .find(|&l| l < current_line)
            .or_else(|| self.bookmarks.last().copied())
    }

    /// Computes the closing line (inclusive) of a foldable block starting at `header_line`.
    /// Supports brace-depth folding (`{` / `}`) and Python colon+indentation folding.
    pub fn fold_end_line(&self, header_line: usize) -> Option<usize> {
        if header_line >= self.line_count() {
            return None;
        }
        let header = self.line_str(header_line);
        let mut opens: isize = 0;
        let mut closes: isize = 0;
        for b in header.bytes() {
            if b == b'{' {
                opens += 1;
            } else if b == b'}' {
                closes += 1;
            }
        }
        if opens > closes {
            let mut depth = opens - closes;
            for ln in (header_line + 1)..self.line_count() {
                for b in self.line_str(ln).bytes() {
                    if b == b'{' {
                        depth += 1;
                    } else if b == b'}' {
                        depth -= 1;
                    }
                }
                if depth <= 0 {
                    return Some(ln);
                }
            }
            return Some(self.line_count().saturating_sub(1));
        }
        if self.lang == SyntaxLang::Python {
            let trimmed = header.trim_end();
            if trimmed.ends_with(':') {
                let base_indent = header
                    .bytes()
                    .take_while(|&b| b == b' ' || b == b'\t')
                    .count();
                let mut last_body = None;
                for ln in (header_line + 1)..self.line_count() {
                    let s = self.line_str(ln);
                    if s.trim().is_empty() {
                        continue;
                    }
                    let indent = s.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
                    if indent > base_indent {
                        last_body = Some(ln);
                    } else {
                        break;
                    }
                }
                return last_body;
            }
        }
        None
    }

    pub fn is_fold_header(&self, line: usize) -> bool {
        self.fold_end_line(line).is_some()
    }

    pub fn is_line_folded(&self, line: usize) -> bool {
        self.folded_lines.binary_search(&line).is_ok()
    }

    pub fn is_line_hidden(&self, line: usize) -> bool {
        for &hdr in &self.folded_lines {
            if hdr < line
                && let Some(end_ln) = self.fold_end_line(hdr)
                && line <= end_ln
            {
                return true;
            }
        }
        false
    }

    pub fn toggle_fold(&mut self, line: usize) -> bool {
        if !self.is_fold_header(line) {
            return false;
        }
        if let Some(pos) = self.folded_lines.iter().position(|&l| l == line) {
            self.folded_lines.remove(pos);
        } else {
            self.folded_lines.push(line);
            self.folded_lines.sort_unstable();
        }
        true
    }

    pub fn unfold_containing(&mut self, line: usize) {
        let mut to_remove = Vec::new();
        for &hdr in &self.folded_lines {
            if hdr < line
                && let Some(end_ln) = self.fold_end_line(hdr)
                && line <= end_ln
            {
                to_remove.push(hdr);
            }
        }
        self.folded_lines.retain(|l| !to_remove.contains(l));
    }
}

/* ------------------------------------------------------------------------- */
/* Tokenizing syntax lexers (7 languages)                                    */
/* ------------------------------------------------------------------------- */

const CPP_KEYWORDS: &[&str] = &[
    "auto", "break", "case", "const", "continue", "default", "do", "else", "enum", "extern",
    "for", "goto", "if", "inline", "namespace", "return", "sizeof", "static", "struct", "switch",
    "template", "typedef", "union", "using", "virtual", "volatile", "while", "class", "public",
    "private", "protected", "nullptr", "true", "false",
];

const CPP_TYPES: &[&str] = &[
    "void", "bool", "char", "short", "int", "long", "float", "double", "signed", "unsigned",
    "size_t", "uint8_t", "uint16_t", "uint32_t", "uint64_t", "int32_t", "int64_t",
];

const RUST_KEYWORDS: &[&str] = &[
    "as", "async", "await", "break", "const", "continue", "crate", "else", "enum", "extern",
    "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
    "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type",
    "unsafe", "use", "where", "while",
];

const RUST_TYPES: &[&str] = &[
    "bool", "char", "str", "u8", "u16", "u32", "u64", "u128", "usize", "i8", "i16", "i32", "i64",
    "i128", "isize", "f32", "f64", "String", "Vec", "Option", "Result",
];

const JSTS_KEYWORDS: &[&str] = &[
    "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "delete",
    "do", "else", "export", "extends", "false", "finally", "for", "function", "if", "import", "in",
    "instanceof", "interface", "let", "new", "null", "of", "return", "static", "super", "switch",
    "this", "throw", "true", "try", "type", "typeof", "undefined", "var", "void", "while", "yield",
];

const PY_KEYWORDS: &[&str] = &[
    "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue",
    "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import",
    "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while",
    "with", "yield",
];

const BATCH_KEYWORDS: &[&str] = &[
    "echo", "off", "on", "set", "setlocal", "endlocal", "if", "else", "for", "in", "do", "goto",
    "call", "exit", "start", "cd", "dir", "copy", "del", "mkdir", "rmdir", "exist", "not",
    "defined", "errorlevel", "pause",
];

pub fn lex_line(lang: SyntaxLang, line: &str) -> Vec<SyntaxToken> {
    let mut out = Vec::new();
    let bytes = line.as_bytes();
    let len = bytes.len();
    if len == 0 {
        return out;
    }
    if lang == SyntaxLang::PlainText {
        out.push(SyntaxToken {
            start: 0,
            end: len,
            kind: TokenKind::Default,
        });
        return out;
    }

    if lang == SyntaxLang::HtmlXml {
        let mut i = 0;
        while i < len {
            if i + 4 <= len && &bytes[i..i + 4] == b"<!--" {
                let s = i;
                i += 4;
                while i + 3 <= len && &bytes[i..i + 3] != b"-->" {
                    i += 1;
                }
                i = if i + 3 <= len { i + 3 } else { len };
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind: TokenKind::Comment,
                });
            } else if bytes[i] == b'<' {
                let s = i;
                i += 1;
                if i < len && matches!(bytes[i], b'/' | b'!' | b'?') {
                    i += 1;
                }
                while i < len
                    && (bytes[i].is_ascii_alphanumeric()
                        || matches!(bytes[i], b'-' | b':' | b'_'))
                {
                    i += 1;
                }
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind: TokenKind::Tag,
                });
                while i < len && bytes[i] != b'>' {
                    if bytes[i].is_ascii_whitespace() {
                        let ws = i;
                        while i < len && bytes[i].is_ascii_whitespace() {
                            i += 1;
                        }
                        out.push(SyntaxToken {
                            start: ws,
                            end: i,
                            kind: TokenKind::Default,
                        });
                    } else if bytes[i] == b'"' || bytes[i] == b'\'' {
                        let q = bytes[i];
                        let qs = i;
                        i += 1;
                        while i < len && bytes[i] != q {
                            i += 1;
                        }
                        if i < len {
                            i += 1;
                        }
                        out.push(SyntaxToken {
                            start: qs,
                            end: i,
                            kind: TokenKind::String,
                        });
                    } else if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
                        let as_ = i;
                        i += 1;
                        while i < len
                            && (bytes[i].is_ascii_alphanumeric()
                                || matches!(bytes[i], b'-' | b':' | b'_'))
                        {
                            i += 1;
                        }
                        out.push(SyntaxToken {
                            start: as_,
                            end: i,
                            kind: TokenKind::Attribute,
                        });
                    } else {
                        out.push(SyntaxToken {
                            start: i,
                            end: i + 1,
                            kind: TokenKind::Operator,
                        });
                        i += 1;
                    }
                }
                if i < len && bytes[i] == b'>' {
                    out.push(SyntaxToken {
                        start: i,
                        end: i + 1,
                        kind: TokenKind::Tag,
                    });
                    i += 1;
                }
            } else {
                let s = i;
                while i < len && bytes[i] != b'<' {
                    i += 1;
                }
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind: TokenKind::Default,
                });
            }
        }
        return out;
    }

    if lang == SyntaxLang::Batch {
        let mut p = 0;
        while p < len && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if p + 2 <= len && &bytes[p..p + 2] == b"::" {
            out.push(SyntaxToken {
                start: 0,
                end: len,
                kind: TokenKind::Comment,
            });
            return out;
        }
        if p + 3 <= len
            && line[p..p + 3].eq_ignore_ascii_case("rem")
            && (p + 3 == len || bytes[p + 3].is_ascii_whitespace())
        {
            out.push(SyntaxToken {
                start: 0,
                end: len,
                kind: TokenKind::Comment,
            });
            return out;
        }
        let mut i = 0;
        while i < len {
            if bytes[i] == b'%' {
                let s = i;
                i += 1;
                while i < len && bytes[i] != b'%' && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < len && bytes[i] == b'%' {
                    i += 1;
                }
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind: TokenKind::Variable,
                });
            } else if bytes[i] == b'"' {
                let s = i;
                i += 1;
                while i < len && bytes[i] != b'"' {
                    i += 1;
                }
                if i < len {
                    i += 1;
                }
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind: TokenKind::String,
                });
            } else if bytes[i].is_ascii_alphabetic() {
                let s = i;
                i += 1;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let word = &line[s..i];
                let kind = if BATCH_KEYWORDS
                    .iter()
                    .any(|kw| kw.eq_ignore_ascii_case(word))
                {
                    TokenKind::Keyword
                } else {
                    TokenKind::Default
                };
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind,
                });
            } else if bytes[i].is_ascii_digit() {
                let s = i;
                i += 1;
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                out.push(SyntaxToken {
                    start: s,
                    end: i,
                    kind: TokenKind::Number,
                });
            } else {
                let kind = if matches!(bytes[i], b'@' | b'=' | b'|' | b'>' | b'<') {
                    TokenKind::Operator
                } else {
                    TokenKind::Default
                };
                out.push(SyntaxToken {
                    start: i,
                    end: i + 1,
                    kind,
                });
                i += 1;
            }
        }
        return out;
    }

    /* C/C++, Rust, JS/TS, Python, JSON */
    if lang == SyntaxLang::Cpp {
        let trimmed_start = bytes.iter().take_while(|b| b.is_ascii_whitespace()).count();
        if trimmed_start < len && bytes[trimmed_start] == b'#' {
            if trimmed_start > 0 {
                out.push(SyntaxToken {
                    start: 0,
                    end: trimmed_start,
                    kind: TokenKind::Default,
                });
            }
            out.push(SyntaxToken {
                start: trimmed_start,
                end: len,
                kind: TokenKind::Preprocessor,
            });
            return out;
        }
    }

    let mut i = 0;
    while i < len {
        let c = bytes[i];
        if c.is_ascii_whitespace() {
            let s = i;
            i += 1;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            out.push(SyntaxToken {
                start: s,
                end: i,
                kind: TokenKind::Default,
            });
        } else if lang == SyntaxLang::Python && c == b'#' {
            out.push(SyntaxToken {
                start: i,
                end: len,
                kind: TokenKind::Comment,
            });
            break;
        } else if !matches!(lang, SyntaxLang::Python | SyntaxLang::Json)
            && i + 1 < len
            && c == b'/'
            && bytes[i + 1] == b'/'
        {
            out.push(SyntaxToken {
                start: i,
                end: len,
                kind: TokenKind::Comment,
            });
            break;
        } else if !matches!(lang, SyntaxLang::Python | SyntaxLang::Json)
            && i + 1 < len
            && c == b'/'
            && bytes[i + 1] == b'*'
        {
            let s = i;
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = if i + 1 < len { i + 2 } else { len };
            out.push(SyntaxToken {
                start: s,
                end: i,
                kind: TokenKind::Comment,
            });
        } else if lang == SyntaxLang::Rust
            && c == b'#'
            && i + 1 < len
            && (bytes[i + 1] == b'[' || bytes[i + 1] == b'!')
        {
            let s = i;
            i += 1;
            while i < len && bytes[i] != b']' {
                i += 1;
            }
            if i < len {
                i += 1;
            }
            out.push(SyntaxToken {
                start: s,
                end: i,
                kind: TokenKind::Preprocessor,
            });
        } else if c == b'"'
            || (c == b'\'' && lang != SyntaxLang::Json)
            || (c == b'`' && lang == SyntaxLang::JsTs)
        {
            let q = c;
            let s = i;
            i += 1;
            while i < len && bytes[i] != q {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if i < len {
                i += 1;
            }
            let mut kind = TokenKind::String;
            if lang == SyntaxLang::Json {
                let mut peek = i;
                while peek < len && bytes[peek].is_ascii_whitespace() {
                    peek += 1;
                }
                if peek < len && bytes[peek] == b':' {
                    kind = TokenKind::Attribute;
                }
            }
            out.push(SyntaxToken {
                start: s,
                end: i,
                kind,
            });
        } else if c.is_ascii_digit()
            || (c == b'-' && lang == SyntaxLang::Json && i + 1 < len && bytes[i + 1].is_ascii_digit())
        {
            let s = i;
            i += 1;
            while i < len
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.' || bytes[i] == b'_')
            {
                i += 1;
            }
            out.push(SyntaxToken {
                start: s,
                end: i,
                kind: TokenKind::Number,
            });
        } else if is_ident_start(c) {
            let s = i;
            i += 1;
            while i < len && is_ident_char(bytes[i]) {
                i += 1;
            }
            let word = &line[s..i];
            let kind = match lang {
                SyntaxLang::Cpp => {
                    if CPP_KEYWORDS.contains(&word) {
                        TokenKind::Keyword
                    } else if CPP_TYPES.contains(&word) {
                        TokenKind::TypeName
                    } else {
                        TokenKind::Default
                    }
                }
                SyntaxLang::Rust => {
                    if RUST_KEYWORDS.contains(&word) {
                        TokenKind::Keyword
                    } else if RUST_TYPES.contains(&word) {
                        TokenKind::TypeName
                    } else {
                        TokenKind::Default
                    }
                }
                SyntaxLang::JsTs => {
                    if JSTS_KEYWORDS.contains(&word) {
                        TokenKind::Keyword
                    } else {
                        TokenKind::Default
                    }
                }
                SyntaxLang::Python => {
                    if PY_KEYWORDS.contains(&word) {
                        TokenKind::Keyword
                    } else {
                        TokenKind::Default
                    }
                }
                SyntaxLang::Json => {
                    if matches!(word, "true" | "false" | "null") {
                        TokenKind::Keyword
                    } else {
                        TokenKind::Default
                    }
                }
                _ => TokenKind::Default,
            };
            out.push(SyntaxToken {
                start: s,
                end: i,
                kind,
            });
        } else {
            out.push(SyntaxToken {
                start: i,
                end: i + 1,
                kind: TokenKind::Operator,
            });
            i += 1;
        }
    }

    out
}

/* ------------------------------------------------------------------------- */
/* NotepadPpApp implementation                                               */
/* ------------------------------------------------------------------------- */

fn match_at(hay: &[u8], pos: usize, needle: &[u8], match_case: bool, whole_word: bool) -> bool {
    if needle.is_empty() || pos + needle.len() > hay.len() {
        return false;
    }
    for i in 0..needle.len() {
        let a = hay[pos + i];
        let b = needle[i];
        let eq = if match_case {
            a == b
        } else {
            a.eq_ignore_ascii_case(&b)
        };
        if !eq {
            return false;
        }
    }
    if whole_word {
        if pos > 0 && is_ident_char(hay[pos - 1]) {
            return false;
        }
        if pos + needle.len() < hay.len() && is_ident_char(hay[pos + needle.len()]) {
            return false;
        }
    }
    true
}

impl Default for NotepadPpApp {
    fn default() -> Self {
        Self::new()
    }
}

impl NotepadPpApp {
    pub fn new() -> Self {
        let mut app = Self {
            main_hwnd: 0x0007_0001,
            scintilla_hwnd: 0x0007_0002,
            tab_hwnd: 0x0007_0003,
            status_hwnd: 0x0007_0004,
            find_dlg_hwnd: 0x0007_0005,
            tabs: Vec::new(),
            active_tab: 0,
            next_tab_id: 1,
            split_view: false,
            secondary_tab: 0,
            secondary_focused: false,
            theme: NppTheme::Classic,
            find_dlg_open: false,
            find_query: String::new(),
            replace_text: String::new(),
            find_match_case: false,
            find_whole_word: false,
            macro_recording: false,
            macro_ops: Vec::new(),
            clipboard: String::new(),
        };
        app.open_tab("new 1", "");
        app
    }

    pub fn open_tab(&mut self, title: &str, text: &str) -> u32 {
        let id = self.next_tab_id;
        self.next_tab_id = self.next_tab_id.wrapping_add(1);
        self.tabs.push(ScintillaDocument::new(id, title, text));
        self.active_tab = self.tabs.len() - 1;
        id
    }

    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() || self.tabs[index].pinned {
            return false;
        }
        self.tabs.remove(index);
        if self.tabs.is_empty() {
            self.open_tab("new 1", "");
        } else {
            if self.active_tab >= self.tabs.len() {
                self.active_tab = self.tabs.len() - 1;
            }
            if self.secondary_tab >= self.tabs.len() {
                self.secondary_tab = self.tabs.len() - 1;
            }
        }
        true
    }

    pub fn switch_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        if self.split_view && self.secondary_focused {
            self.secondary_tab = index;
        } else {
            self.active_tab = index;
        }
        true
    }

    pub fn pin_tab(&mut self, index: usize, pinned: bool) -> bool {
        if let Some(tab) = self.tabs.get_mut(index) {
            tab.pinned = pinned;
            true
        } else {
            false
        }
    }

    pub fn toggle_split_view(&mut self) {
        self.split_view = !self.split_view;
        if self.split_view && self.tabs.len() > 1 && self.secondary_tab == self.active_tab {
            self.secondary_tab = (self.active_tab + 1) % self.tabs.len();
        }
        if !self.split_view {
            self.secondary_focused = false;
        }
    }

    pub fn active_doc_index(&self) -> usize {
        if self.tabs.is_empty() {
            return 0;
        }
        let idx = if self.split_view && self.secondary_focused {
            self.secondary_tab
        } else {
            self.active_tab
        };
        idx.min(self.tabs.len() - 1)
    }

    pub fn active_doc(&self) -> &ScintillaDocument {
        let idx = self.active_doc_index();
        &self.tabs[idx]
    }

    pub fn active_doc_mut(&mut self) -> &mut ScintillaDocument {
        let idx = self.active_doc_index();
        &mut self.tabs[idx]
    }

    pub fn insert_text(&mut self, text: &str) {
        let rec = self.macro_recording;
        let doc = self.active_doc_mut();
        let (s, mut e) = doc.selected_range();
        if s == e && doc.overtype && s < doc.buf.len() {
            let next_b = doc.buf.as_bytes()[s];
            if next_b != b'\n' && next_b != b'\r' {
                e = clamp_char_boundary(&doc.buf, (s + text.len()).min(doc.buf.len()));
            }
        }
        doc.edit_range(s, e, text);
        if rec {
            self.macro_ops.push(MacroOp::InsertText(text.to_string()));
        }
    }

    pub fn backspace(&mut self) {
        let rec = self.macro_recording;
        let doc = self.active_doc_mut();
        let (s, e) = doc.selected_range();
        if s != e {
            doc.edit_range(s, e, "");
        } else if doc.caret > 0 {
            let prev = clamp_char_boundary(&doc.buf, doc.caret - 1);
            doc.edit_range(prev, doc.caret, "");
        }
        if rec {
            self.macro_ops.push(MacroOp::DeleteBack);
        }
    }

    pub fn delete_forward(&mut self) {
        let rec = self.macro_recording;
        let doc = self.active_doc_mut();
        let (s, e) = doc.selected_range();
        if s != e {
            doc.edit_range(s, e, "");
        } else if doc.caret < doc.buf.len() {
            let mut next = doc.caret + 1;
            while next < doc.buf.len() && !doc.buf.is_char_boundary(next) {
                next += 1;
            }
            doc.edit_range(doc.caret, next, "");
        }
        if rec {
            self.macro_ops.push(MacroOp::DeleteForward);
        }
    }

    pub fn insert_newline(&mut self) {
        let rec = self.macro_recording;
        let eol = self.active_doc().eol_mode.bytes();
        let doc = self.active_doc_mut();
        let (s, e) = doc.selected_range();
        doc.edit_range(s, e, eol);
        if rec {
            self.macro_ops.push(MacroOp::NewLine);
        }
    }

    pub fn move_caret(&mut self, delta: isize) {
        let rec = self.macro_recording;
        let doc = self.active_doc_mut();
        let target = if delta < 0 {
            doc.caret.saturating_sub(delta.unsigned_abs())
        } else {
            doc.caret.saturating_add(delta as usize).min(doc.buf.len())
        };
        let pos = clamp_char_boundary(&doc.buf, target);
        doc.caret = pos;
        doc.anchor = pos;
        if rec {
            self.macro_ops.push(MacroOp::MoveCaret(delta));
        }
    }

    pub fn cut(&mut self) {
        let selected = self.active_doc().selected_text().to_string();
        if !selected.is_empty() {
            self.clipboard = selected;
            let doc = self.active_doc_mut();
            let (s, e) = doc.selected_range();
            doc.edit_range(s, e, "");
        }
    }

    pub fn copy(&mut self) {
        let selected = self.active_doc().selected_text().to_string();
        if !selected.is_empty() {
            self.clipboard = selected;
        }
    }

    pub fn paste(&mut self) {
        if !self.clipboard.is_empty() {
            let text = self.clipboard.clone();
            self.insert_text(&text);
        }
    }

    pub fn select_all(&mut self) {
        let doc = self.active_doc_mut();
        doc.anchor = 0;
        doc.caret = doc.buf.len();
    }

    pub fn find_next(&mut self, query: &str, match_case: bool, whole_word: bool) -> bool {
        if query.is_empty() {
            return false;
        }
        self.find_query = query.to_string();
        self.find_match_case = match_case;
        self.find_whole_word = whole_word;

        let doc = self.active_doc_mut();
        let hay = doc.buf.as_bytes();
        let needle = query.as_bytes();
        if needle.len() > hay.len() {
            return false;
        }
        let start = doc.caret.min(hay.len());
        for pos in start..=(hay.len() - needle.len()) {
            if match_at(hay, pos, needle, match_case, whole_word) {
                doc.anchor = pos;
                doc.caret = pos + needle.len();
                let ln = doc.line_from_offset(pos);
                doc.unfold_containing(ln);
                return true;
            }
        }
        for pos in 0..start.min(hay.len() - needle.len() + 1) {
            if match_at(hay, pos, needle, match_case, whole_word) {
                doc.anchor = pos;
                doc.caret = pos + needle.len();
                let ln = doc.line_from_offset(pos);
                doc.unfold_containing(ln);
                return true;
            }
        }
        false
    }

    pub fn replace_current(
        &mut self,
        query: &str,
        replacement: &str,
        match_case: bool,
        whole_word: bool,
    ) -> bool {
        self.find_query = query.to_string();
        self.replace_text = replacement.to_string();
        let matches_sel = {
            let doc = self.active_doc();
            let sel = doc.selected_text();
            if match_case {
                sel == query
            } else {
                sel.eq_ignore_ascii_case(query)
            }
        };
        if matches_sel && !query.is_empty() {
            let doc = self.active_doc_mut();
            let (s, e) = doc.selected_range();
            doc.edit_range(s, e, replacement);
            return true;
        }
        if self.find_next(query, match_case, whole_word) {
            let doc = self.active_doc_mut();
            let (s, e) = doc.selected_range();
            doc.edit_range(s, e, replacement);
            return true;
        }
        false
    }

    pub fn replace_all(
        &mut self,
        query: &str,
        replacement: &str,
        match_case: bool,
        whole_word: bool,
    ) -> usize {
        if query.is_empty() {
            return 0;
        }
        self.find_query = query.to_string();
        self.replace_text = replacement.to_string();
        let doc = self.active_doc_mut();
        let mut count = 0;
        let mut pos = 0;
        let needle = query.as_bytes();
        while pos + needle.len() <= doc.buf.len() {
            if match_at(doc.buf.as_bytes(), pos, needle, match_case, whole_word) {
                doc.edit_range(pos, pos + needle.len(), replacement);
                pos += replacement.len();
                count += 1;
            } else {
                pos += 1;
            }
        }
        count
    }

    pub fn find_in_files(&self, query: &str, match_case: bool, whole_word: bool) -> Vec<FindMatch> {
        let mut results = Vec::new();
        if query.is_empty() {
            return results;
        }
        let needle = query.as_bytes();
        for doc in &self.tabs {
            let hay = doc.buf.as_bytes();
            let mut pos = 0;
            while pos + needle.len() <= hay.len() {
                if match_at(hay, pos, needle, match_case, whole_word) {
                    let ln = doc.line_from_offset(pos);
                    let (ls, le) = doc.line_span(ln);
                    results.push(FindMatch {
                        tab_id: doc.id,
                        title: doc.title.clone(),
                        line_1based: ln + 1,
                        col_1based: (pos - ls) + 1,
                        byte_offset: pos,
                        preview: doc.buf[ls..le].to_string(),
                    });
                    pos += needle.len();
                } else {
                    pos += 1;
                }
            }
        }
        results
    }

    pub fn goto_line(&mut self, line_1based: usize) {
        let doc = self.active_doc_mut();
        let ln = line_1based.saturating_sub(1).min(doc.line_count() - 1);
        doc.unfold_containing(ln);
        let offset = doc.line_starts[ln];
        doc.caret = offset;
        doc.anchor = offset;
        doc.scroll_line = ln;
    }

    pub fn macro_start(&mut self) {
        self.macro_ops.clear();
        self.macro_recording = true;
    }

    pub fn macro_stop(&mut self) {
        self.macro_recording = false;
    }

    pub fn macro_playback(&mut self) {
        if self.macro_recording || self.macro_ops.is_empty() {
            return;
        }
        let ops = self.macro_ops.clone();
        for op in ops {
            match op {
                MacroOp::InsertText(ref s) => {
                    let doc = self.active_doc_mut();
                    let (a, b) = doc.selected_range();
                    doc.edit_range(a, b, s);
                }
                MacroOp::DeleteBack => {
                    let doc = self.active_doc_mut();
                    let (a, b) = doc.selected_range();
                    if a != b {
                        doc.edit_range(a, b, "");
                    } else if doc.caret > 0 {
                        let prev = clamp_char_boundary(&doc.buf, doc.caret - 1);
                        doc.edit_range(prev, doc.caret, "");
                    }
                }
                MacroOp::DeleteForward => {
                    let doc = self.active_doc_mut();
                    let (a, b) = doc.selected_range();
                    if a != b {
                        doc.edit_range(a, b, "");
                    } else if doc.caret < doc.buf.len() {
                        let mut next = doc.caret + 1;
                        while next < doc.buf.len() && !doc.buf.is_char_boundary(next) {
                            next += 1;
                        }
                        doc.edit_range(doc.caret, next, "");
                    }
                }
                MacroOp::MoveCaret(delta) => {
                    let doc = self.active_doc_mut();
                    let target = if delta < 0 {
                        doc.caret.saturating_sub(delta.unsigned_abs())
                    } else {
                        doc.caret.saturating_add(delta as usize).min(doc.buf.len())
                    };
                    let pos = clamp_char_boundary(&doc.buf, target);
                    doc.caret = pos;
                    doc.anchor = pos;
                }
                MacroOp::NewLine => {
                    let eol = self.active_doc().eol_mode.bytes();
                    let doc = self.active_doc_mut();
                    let (a, b) = doc.selected_range();
                    doc.edit_range(a, b, eol);
                }
                MacroOp::Tab => {
                    let doc = self.active_doc_mut();
                    let (a, b) = doc.selected_range();
                    doc.edit_range(a, b, "    ");
                }
                MacroOp::ToggleBookmark => {
                    let doc = self.active_doc_mut();
                    let ln = doc.line_from_offset(doc.caret);
                    doc.toggle_bookmark(ln);
                }
                MacroOp::ReplaceSelection(ref s) => {
                    let doc = self.active_doc_mut();
                    let (a, b) = doc.selected_range();
                    doc.edit_range(a, b, s);
                }
            }
        }
    }

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_FILE_NEW => {
                let name = format!("new {}", self.next_tab_id);
                self.open_tab(&name, "");
                true
            }
            IDM_FILE_CLOSE => {
                let idx = self.active_doc_index();
                self.close_tab(idx)
            }
            IDM_FILE_SAVE => {
                self.active_doc_mut().dirty = false;
                true
            }
            IDM_EDIT_CUT => {
                self.cut();
                true
            }
            IDM_EDIT_COPY => {
                self.copy();
                true
            }
            IDM_EDIT_PASTE => {
                self.paste();
                true
            }
            IDM_EDIT_UNDO => self.active_doc_mut().undo(),
            IDM_EDIT_REDO => self.active_doc_mut().redo(),
            IDM_EDIT_DELETE => {
                self.delete_forward();
                true
            }
            IDM_EDIT_SELECTALL => {
                self.select_all();
                true
            }
            IDM_SEARCH_FIND => {
                self.find_dlg_open = true;
                true
            }
            IDM_SEARCH_FINDNEXT => {
                let q = self.find_query.clone();
                self.find_next(&q, self.find_match_case, self.find_whole_word)
            }
            IDM_SEARCH_TOGGLE_BOOKMARK => {
                let rec = self.macro_recording;
                let doc = self.active_doc_mut();
                let ln = doc.line_from_offset(doc.caret);
                doc.toggle_bookmark(ln);
                if rec {
                    self.macro_ops.push(MacroOp::ToggleBookmark);
                }
                true
            }
            IDM_SEARCH_NEXT_BOOKMARK => {
                let cur = self.active_doc().line_from_offset(self.active_doc().caret);
                if let Some(ln) = self.active_doc().next_bookmark_line(cur) {
                    self.goto_line(ln + 1);
                    true
                } else {
                    false
                }
            }
            IDM_SEARCH_PREV_BOOKMARK => {
                let cur = self.active_doc().line_from_offset(self.active_doc().caret);
                if let Some(ln) = self.active_doc().prev_bookmark_line(cur) {
                    self.goto_line(ln + 1);
                    true
                } else {
                    false
                }
            }
            IDM_VIEW_CLONE_TO_OTHER_VIEW => {
                self.toggle_split_view();
                true
            }
            IDM_VIEW_FOLD_CURRENT | IDM_VIEW_UNFOLD_CURRENT => {
                let ln = self.active_doc().line_from_offset(self.active_doc().caret);
                self.active_doc_mut().toggle_fold(ln)
            }
            IDM_VIEW_DARKMODE => {
                self.theme = match self.theme {
                    NppTheme::Classic => NppTheme::Dark,
                    NppTheme::Dark => NppTheme::Classic,
                };
                true
            }
            IDM_MACRO_STARTRECORDINGMACRO => {
                self.macro_start();
                true
            }
            IDM_MACRO_STOPRECORDINGMACRO => {
                self.macro_stop();
                true
            }
            IDM_MACRO_PLAYBACKRECORDEDMACRO => {
                self.macro_playback();
                true
            }
            _ => false,
        }
    }

    pub fn send_scintilla(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            SCI_GETLENGTH => self.active_doc().buf.len() as isize,
            SCI_GETCURRENTPOS => self.active_doc().caret as isize,
            SCI_GETANCHOR => self.active_doc().anchor as isize,
            SCI_GOTOPOS => {
                let doc = self.active_doc_mut();
                let pos = clamp_char_boundary(&doc.buf, wparam);
                doc.caret = pos;
                doc.anchor = pos;
                0
            }
            SCI_GOTOLINE => {
                self.goto_line(wparam + 1);
                0
            }
            SCI_SETSEL => {
                let doc = self.active_doc_mut();
                let anchor = clamp_char_boundary(&doc.buf, wparam);
                let caret = if lparam < 0 {
                    doc.buf.len()
                } else {
                    clamp_char_boundary(&doc.buf, lparam as usize)
                };
                doc.anchor = anchor;
                doc.caret = caret;
                0
            }
            SCI_CANUNDO => isize::from(self.active_doc().can_undo()),
            SCI_CANREDO => isize::from(self.active_doc().can_redo()),
            SCI_UNDO => isize::from(self.active_doc_mut().undo()),
            SCI_REDO => isize::from(self.active_doc_mut().redo()),
            SCI_TOGGLEFOLD => isize::from(self.active_doc_mut().toggle_fold(wparam)),
            SCI_MARKERADD => {
                let doc = self.active_doc_mut();
                if !doc.has_bookmark(wparam) {
                    doc.toggle_bookmark(wparam);
                }
                1
            }
            SCI_MARKERDELETE => {
                let doc = self.active_doc_mut();
                if doc.has_bookmark(wparam) {
                    doc.toggle_bookmark(wparam);
                }
                0
            }
            SCI_MARKERGET => isize::from(self.active_doc().has_bookmark(wparam)),
            SCI_GETEOLMODE => self.active_doc().eol_mode as isize,
            SCI_SETEOLMODE => {
                self.active_doc_mut().eol_mode = EolMode::from_u8(wparam as u8);
                0
            }
            SCI_GETOVERTYPE => isize::from(self.active_doc().overtype),
            SCI_SETOVERTYPE => {
                self.active_doc_mut().overtype = wparam != 0;
                0
            }
            SCI_LINESCROLL => {
                let doc = self.active_doc_mut();
                let max_ln = doc.line_count().saturating_sub(1);
                let next_ln = if lparam < 0 {
                    doc.scroll_line.saturating_sub(lparam.unsigned_abs())
                } else {
                    doc.scroll_line.saturating_add(lparam as usize).min(max_ln)
                };
                doc.scroll_line = next_ln;
                doc.scroll_col = wparam;
                0
            }
            SCI_STARTRECORD => {
                self.macro_start();
                0
            }
            SCI_STOPRECORD => {
                self.macro_stop();
                0
            }
            _ => 0,
        }
    }

    pub fn status_bar_text(&self) -> String {
        let doc = self.active_doc();
        let ln = doc.line_from_offset(doc.caret);
        let ls = doc.line_starts.get(ln).copied().unwrap_or(0);
        let col = doc.caret.saturating_sub(ls) + 1;
        let (sel_s, sel_e) = doc.selected_range();
        let sel_len = sel_e.saturating_sub(sel_s);
        let rec_tag = if self.macro_recording { " | REC" } else { "" };
        format!(
            "{} | Ln: {}  Col: {}  Sel: {} | {} | UTF-8 | {}{}",
            doc.lang.display_name(),
            ln + 1,
            col,
            sel_len,
            doc.eol_mode.label(),
            if doc.overtype { "OVR" } else { "INS" },
            rec_tag
        )
    }
}

/* ------------------------------------------------------------------------- */
/* NPPH + CRC-32 HWND + Heap Memory Snapshot / Restore                       */
/* ------------------------------------------------------------------------- */

fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320u32 & mask);
        }
    }
    !crc
}

fn push_u8(out: &mut Vec<u8>, v: u8) {
    out.push(v);
}

fn push_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_str(out: &mut Vec<u8>, s: &str) {
    push_u32(out, s.len() as u32);
    out.extend_from_slice(s.as_bytes());
}

fn read_u8(buf: &[u8], pos: &mut usize) -> Result<u8, &'static str> {
    if *pos + 1 > buf.len() {
        return Err("snapshot truncated (u8)");
    }
    let v = buf[*pos];
    *pos += 1;
    Ok(v)
}

fn read_u32(buf: &[u8], pos: &mut usize) -> Result<u32, &'static str> {
    if *pos + 4 > buf.len() {
        return Err("snapshot truncated (u32)");
    }
    let v = u32::from_le_bytes([buf[*pos], buf[*pos + 1], buf[*pos + 2], buf[*pos + 3]]);
    *pos += 4;
    Ok(v)
}

fn read_str(buf: &[u8], pos: &mut usize) -> Result<String, &'static str> {
    let len = read_u32(buf, pos)? as usize;
    if *pos + len > buf.len() {
        return Err("snapshot truncated (string)");
    }
    let slice = &buf[*pos..*pos + len];
    *pos += len;
    String::from_utf8(slice.to_vec()).map_err(|_| "snapshot invalid utf-8")
}

impl NotepadPpApp {
    pub fn save_heap_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(512);
        out.extend_from_slice(&NPP_SNAPSHOT_MAGIC);
        push_u32(&mut out, NPP_SNAPSHOT_VERSION);

        /* HWNDs */
        push_u32(&mut out, self.main_hwnd);
        push_u32(&mut out, self.scintilla_hwnd);
        push_u32(&mut out, self.tab_hwnd);
        push_u32(&mut out, self.status_hwnd);
        push_u32(&mut out, self.find_dlg_hwnd);

        /* Global state */
        push_u32(&mut out, self.active_tab as u32);
        push_u32(&mut out, self.next_tab_id);
        push_u8(&mut out, u8::from(self.split_view));
        push_u32(&mut out, self.secondary_tab as u32);
        push_u8(&mut out, u8::from(self.secondary_focused));
        push_u8(&mut out, self.theme as u8);
        push_u8(&mut out, u8::from(self.find_dlg_open));
        push_str(&mut out, &self.find_query);
        push_str(&mut out, &self.replace_text);
        push_u8(&mut out, u8::from(self.find_match_case));
        push_u8(&mut out, u8::from(self.find_whole_word));
        push_str(&mut out, &self.clipboard);

        /* Open tabs */
        push_u32(&mut out, self.tabs.len() as u32);
        for doc in &self.tabs {
            push_u32(&mut out, doc.id);
            push_str(&mut out, &doc.title);
            push_str(&mut out, &doc.path);
            push_str(&mut out, &doc.buf);
            push_u32(&mut out, doc.caret as u32);
            push_u32(&mut out, doc.anchor as u32);
            push_u32(&mut out, doc.scroll_line as u32);
            push_u32(&mut out, doc.scroll_col as u32);
            push_u8(&mut out, doc.lang as u8);
            push_u8(&mut out, doc.eol_mode as u8);
            push_u8(&mut out, u8::from(doc.dirty));
            push_u8(&mut out, u8::from(doc.pinned));
            push_u8(&mut out, u8::from(doc.overtype));

            push_u32(&mut out, doc.bookmarks.len() as u32);
            for &bm in &doc.bookmarks {
                push_u32(&mut out, bm as u32);
            }
            push_u32(&mut out, doc.folded_lines.len() as u32);
            for &fl in &doc.folded_lines {
                push_u32(&mut out, fl as u32);
            }
            push_u32(&mut out, doc.undo_stack.len() as u32);
            for u in &doc.undo_stack {
                push_u32(&mut out, u.offset as u32);
                push_str(&mut out, &u.removed);
                push_str(&mut out, &u.inserted);
                push_u32(&mut out, u.caret_before as u32);
                push_u32(&mut out, u.anchor_before as u32);
                push_u32(&mut out, u.caret_after as u32);
                push_u32(&mut out, u.anchor_after as u32);
            }
            push_u32(&mut out, doc.redo_stack.len() as u32);
            for r in &doc.redo_stack {
                push_u32(&mut out, r.offset as u32);
                push_str(&mut out, &r.removed);
                push_str(&mut out, &r.inserted);
                push_u32(&mut out, r.caret_before as u32);
                push_u32(&mut out, r.anchor_before as u32);
                push_u32(&mut out, r.caret_after as u32);
                push_u32(&mut out, r.anchor_after as u32);
            }
        }

        /* Macro buffer */
        push_u8(&mut out, u8::from(self.macro_recording));
        push_u32(&mut out, self.macro_ops.len() as u32);
        for op in &self.macro_ops {
            match op {
                MacroOp::InsertText(s) => {
                    push_u8(&mut out, 0);
                    push_u32(&mut out, 0);
                    push_str(&mut out, s);
                }
                MacroOp::DeleteBack => {
                    push_u8(&mut out, 1);
                    push_u32(&mut out, 0);
                    push_str(&mut out, "");
                }
                MacroOp::DeleteForward => {
                    push_u8(&mut out, 2);
                    push_u32(&mut out, 0);
                    push_str(&mut out, "");
                }
                MacroOp::MoveCaret(delta) => {
                    push_u8(&mut out, 3);
                    push_u32(&mut out, (*delta as i32) as u32);
                    push_str(&mut out, "");
                }
                MacroOp::NewLine => {
                    push_u8(&mut out, 4);
                    push_u32(&mut out, 0);
                    push_str(&mut out, "");
                }
                MacroOp::Tab => {
                    push_u8(&mut out, 5);
                    push_u32(&mut out, 0);
                    push_str(&mut out, "");
                }
                MacroOp::ToggleBookmark => {
                    push_u8(&mut out, 6);
                    push_u32(&mut out, 0);
                    push_str(&mut out, "");
                }
                MacroOp::ReplaceSelection(s) => {
                    push_u8(&mut out, 7);
                    push_u32(&mut out, 0);
                    push_str(&mut out, s);
                }
            }
        }

        let crc = crc32_ieee(&out);
        push_u32(&mut out, crc);
        out
    }

    pub fn restore_heap_snapshot(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < 12 {
            return Err("snapshot too short");
        }
        if bytes[0..4] != NPP_SNAPSHOT_MAGIC {
            return Err("invalid NPPH magic");
        }
        let payload_len = bytes.len() - 4;
        let stored_crc = u32::from_le_bytes([
            bytes[payload_len],
            bytes[payload_len + 1],
            bytes[payload_len + 2],
            bytes[payload_len + 3],
        ]);
        if crc32_ieee(&bytes[..payload_len]) != stored_crc {
            return Err("CRC-32 mismatch");
        }

        let payload = &bytes[..payload_len];
        let mut pos = 4usize;
        let version = read_u32(payload, &mut pos)?;
        if version != NPP_SNAPSHOT_VERSION {
            return Err("unsupported NPPH version");
        }

        let main_hwnd = read_u32(payload, &mut pos)?;
        let scintilla_hwnd = read_u32(payload, &mut pos)?;
        let tab_hwnd = read_u32(payload, &mut pos)?;
        let status_hwnd = read_u32(payload, &mut pos)?;
        let find_dlg_hwnd = read_u32(payload, &mut pos)?;

        let active_tab = read_u32(payload, &mut pos)? as usize;
        let next_tab_id = read_u32(payload, &mut pos)?;
        let split_view = read_u8(payload, &mut pos)? != 0;
        let secondary_tab = read_u32(payload, &mut pos)? as usize;
        let secondary_focused = read_u8(payload, &mut pos)? != 0;
        let theme = NppTheme::from_u8(read_u8(payload, &mut pos)?);
        let find_dlg_open = read_u8(payload, &mut pos)? != 0;
        let find_query = read_str(payload, &mut pos)?;
        let replace_text = read_str(payload, &mut pos)?;
        let find_match_case = read_u8(payload, &mut pos)? != 0;
        let find_whole_word = read_u8(payload, &mut pos)? != 0;
        let clipboard = read_str(payload, &mut pos)?;

        let tab_count = read_u32(payload, &mut pos)? as usize;
        let mut tabs = Vec::with_capacity(tab_count);
        for _ in 0..tab_count {
            let id = read_u32(payload, &mut pos)?;
            let title = read_str(payload, &mut pos)?;
            let path = read_str(payload, &mut pos)?;
            let buf = read_str(payload, &mut pos)?;
            let caret = read_u32(payload, &mut pos)? as usize;
            let anchor = read_u32(payload, &mut pos)? as usize;
            let scroll_line = read_u32(payload, &mut pos)? as usize;
            let scroll_col = read_u32(payload, &mut pos)? as usize;
            let lang = SyntaxLang::from_u8(read_u8(payload, &mut pos)?);
            let eol_mode = EolMode::from_u8(read_u8(payload, &mut pos)?);
            let dirty = read_u8(payload, &mut pos)? != 0;
            let pinned = read_u8(payload, &mut pos)? != 0;
            let overtype = read_u8(payload, &mut pos)? != 0;

            let bm_count = read_u32(payload, &mut pos)? as usize;
            let mut bookmarks = Vec::with_capacity(bm_count);
            for _ in 0..bm_count {
                bookmarks.push(read_u32(payload, &mut pos)? as usize);
            }
            let fl_count = read_u32(payload, &mut pos)? as usize;
            let mut folded_lines = Vec::with_capacity(fl_count);
            for _ in 0..fl_count {
                folded_lines.push(read_u32(payload, &mut pos)? as usize);
            }

            let undo_count = read_u32(payload, &mut pos)? as usize;
            let mut undo_stack = Vec::with_capacity(undo_count);
            for _ in 0..undo_count {
                undo_stack.push(UndoEntry {
                    offset: read_u32(payload, &mut pos)? as usize,
                    removed: read_str(payload, &mut pos)?,
                    inserted: read_str(payload, &mut pos)?,
                    caret_before: read_u32(payload, &mut pos)? as usize,
                    anchor_before: read_u32(payload, &mut pos)? as usize,
                    caret_after: read_u32(payload, &mut pos)? as usize,
                    anchor_after: read_u32(payload, &mut pos)? as usize,
                });
            }

            let redo_count = read_u32(payload, &mut pos)? as usize;
            let mut redo_stack = Vec::with_capacity(redo_count);
            for _ in 0..redo_count {
                redo_stack.push(UndoEntry {
                    offset: read_u32(payload, &mut pos)? as usize,
                    removed: read_str(payload, &mut pos)?,
                    inserted: read_str(payload, &mut pos)?,
                    caret_before: read_u32(payload, &mut pos)? as usize,
                    anchor_before: read_u32(payload, &mut pos)? as usize,
                    caret_after: read_u32(payload, &mut pos)? as usize,
                    anchor_after: read_u32(payload, &mut pos)? as usize,
                });
            }

            let mut doc = ScintillaDocument {
                id,
                title,
                path,
                buf,
                line_starts: Vec::new(),
                caret,
                anchor,
                scroll_line,
                scroll_col,
                bookmarks,
                folded_lines,
                undo_stack,
                redo_stack,
                lang,
                eol_mode,
                dirty,
                pinned,
                overtype,
            };
            doc.rebuild_line_index();
            tabs.push(doc);
        }

        let macro_recording = read_u8(payload, &mut pos)? != 0;
        let macro_count = read_u32(payload, &mut pos)? as usize;
        let mut macro_ops = Vec::with_capacity(macro_count);
        for _ in 0..macro_count {
            let kind = read_u8(payload, &mut pos)?;
            let delta = read_u32(payload, &mut pos)? as i32;
            let text = read_str(payload, &mut pos)?;
            let op = match kind {
                0 => MacroOp::InsertText(text),
                1 => MacroOp::DeleteBack,
                2 => MacroOp::DeleteForward,
                3 => MacroOp::MoveCaret(delta as isize),
                4 => MacroOp::NewLine,
                5 => MacroOp::Tab,
                6 => MacroOp::ToggleBookmark,
                7 => MacroOp::ReplaceSelection(text),
                _ => return Err("unknown macro op kind"),
            };
            macro_ops.push(op);
        }

        if pos != payload_len {
            return Err("trailing bytes in NPPH payload");
        }
        if tabs.is_empty() {
            return Err("snapshot contains zero tabs");
        }

        Ok(Self {
            main_hwnd,
            scintilla_hwnd,
            tab_hwnd,
            status_hwnd,
            find_dlg_hwnd,
            active_tab: active_tab.min(tabs.len() - 1),
            next_tab_id,
            split_view,
            secondary_tab: secondary_tab.min(tabs.len() - 1),
            secondary_focused,
            theme,
            find_dlg_open,
            find_query,
            replace_text,
            find_match_case,
            find_whole_word,
            macro_recording,
            macro_ops,
            clipboard,
            tabs,
        })
    }
}

/* ------------------------------------------------------------------------- */
/* Crisp RGBA32 Renderer with built-in 5x7 ASCII bitmap font                 */
/* ------------------------------------------------------------------------- */

fn glyph_5x7(ch: u8) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        b'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        b'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        b'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        b'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        b'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        b'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        b'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0E],
        b'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        b'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        b'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        b'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        b'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        b'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        b'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        b'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        b'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        b'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        b'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        b'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        b'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        b'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        b'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        b'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        b'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        b'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        b'0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        b'1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        b'2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        b'3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        b'4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        b'5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        b'6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        b'7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        b'8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        b'9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        b'.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        b',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        b':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        b';' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x08],
        b'-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        b'+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        b'=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        b'/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        b'\\' => [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
        b'(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        b')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        b'{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        b'}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        b'[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        b']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        b'<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        b'>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        b'"' => [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00],
        b'\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        b'#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        b'%' => [0x19, 0x1A, 0x02, 0x04, 0x08, 0x0B, 0x13],
        b'|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        b'_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        b'!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        b'*' => [0x00, 0x15, 0x0E, 0x1F, 0x0E, 0x15, 0x00],
        _ => [0x00; 7],
    }
}

struct Canvas {
    w: usize,
    h: usize,
    pixels: Vec<u8>,
}

impl Canvas {
    fn new(w: u32, h: u32) -> Self {
        let uw = w as usize;
        let uh = h as usize;
        Self {
            w: uw,
            h: uh,
            pixels: vec![0u8; uw.saturating_mul(uh).saturating_mul(4)],
        }
    }

    fn set_px(&mut self, x: i32, y: i32, rgba: u32) {
        if x < 0 || y < 0 || (x as usize) >= self.w || (y as usize) >= self.h {
            return;
        }
        let idx = ((y as usize) * self.w + (x as usize)) * 4;
        self.pixels[idx] = ((rgba >> 24) & 0xFF) as u8;
        self.pixels[idx + 1] = ((rgba >> 16) & 0xFF) as u8;
        self.pixels[idx + 2] = ((rgba >> 8) & 0xFF) as u8;
        self.pixels[idx + 3] = (rgba & 0xFF) as u8;
    }

    fn fill_rect(&mut self, x: i32, y: i32, rw: i32, rh: i32, rgba: u32) {
        if rw <= 0 || rh <= 0 {
            return;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = (x + rw).min(self.w as i32);
        let y1 = (y + rh).min(self.h as i32);
        let r = ((rgba >> 24) & 0xFF) as u8;
        let g = ((rgba >> 16) & 0xFF) as u8;
        let b = ((rgba >> 8) & 0xFF) as u8;
        let a = (rgba & 0xFF) as u8;
        for py in y0..y1 {
            for px in x0..x1 {
                let idx = ((py as usize) * self.w + (px as usize)) * 4;
                self.pixels[idx] = r;
                self.pixels[idx + 1] = g;
                self.pixels[idx + 2] = b;
                self.pixels[idx + 3] = a;
            }
        }
    }

    fn draw_text(&mut self, mut x: i32, y: i32, text: &str, max_x: i32, rgba: u32) {
        for ch in text.bytes() {
            if x + 6 > max_x {
                break;
            }
            let rows = glyph_5x7(ch);
            for (ry, &bits) in rows.iter().enumerate() {
                for rx in 0..5 {
                    if (bits & (1 << (4 - rx))) != 0 {
                        self.set_px(x + rx, y + ry as i32, rgba);
                    }
                }
            }
            x += 6;
        }
    }
}

fn token_color(theme: NppTheme, kind: TokenKind) -> u32 {
    match theme {
        NppTheme::Dark => match kind {
            TokenKind::Keyword => 0x569C_D6FF,
            TokenKind::TypeName => 0x4EC9_B0FF,
            TokenKind::String => 0xCE91_78FF,
            TokenKind::Comment => 0x6A99_55FF,
            TokenKind::Number => 0xB5CE_A8FF,
            TokenKind::Preprocessor => 0xC586_C0FF,
            TokenKind::Operator => 0xD4D4_D4FF,
            TokenKind::Tag => 0x569C_D6FF,
            TokenKind::Attribute => 0x9CDC_FEFF,
            TokenKind::Variable => 0xDCDC_AAFF,
            TokenKind::Default => 0xD4D4_D4FF,
        },
        NppTheme::Classic => match kind {
            TokenKind::Keyword => 0x0000_FFFF,
            TokenKind::TypeName => 0x8000_FFFF,
            TokenKind::String => 0x8080_80FF,
            TokenKind::Comment => 0x0080_00FF,
            TokenKind::Number => 0xFF80_00FF,
            TokenKind::Preprocessor => 0x8040_00FF,
            TokenKind::Operator => 0x0000_80FF,
            TokenKind::Tag => 0x0000_FFFF,
            TokenKind::Attribute => 0xFF00_00FF,
            TokenKind::Variable => 0x8000_80FF,
            TokenKind::Default => 0x0000_00FF,
        },
    }
}

impl NotepadPpApp {
    fn render_editor_pane(
        &self,
        canvas: &mut Canvas,
        doc: &ScintillaDocument,
        x0: i32,
        y0: i32,
        pane_w: i32,
        pane_h: i32,
        focused: bool,
    ) {
        let dark = self.theme == NppTheme::Dark;
        let bg_editor = if dark { 0x1E1E_1EFF } else { 0xFFFF_FFFF };
        let bg_gutter = if dark { 0x2525_26FF } else { 0xE4E4_E4FF };
        let bg_active_line = if dark { 0x2A2D_2EFF } else { 0xE8E8_FFFF };
        let bg_selection = if dark { 0x264F_78FF } else { 0xC0C0_C0FF };
        let border = if dark { 0x3F3F_46FF } else { 0xBDBD_BDFF };
        let gutter_fg = if dark { 0x8585_85FF } else { 0x6060_60FF };
        let caret_col = if dark { 0xAEAF_ADFF } else { 0x0000_00FF };

        canvas.fill_rect(x0, y0, pane_w, pane_h, bg_editor);
        let gutter_w = 58.min(pane_w);
        canvas.fill_rect(x0, y0, gutter_w, pane_h, bg_gutter);
        canvas.fill_rect(x0 + gutter_w, y0, 1, pane_h, border);

        let caret_line = doc.line_from_offset(doc.caret);
        let (sel_s, sel_e) = doc.selected_range();
        let line_h = 15;
        let mut row_y = y0 + 2;
        let text_x = x0 + gutter_w + 6;
        let max_x = x0 + pane_w - 4;

        for ln in doc.scroll_line..doc.line_count() {
            if row_y + line_h > y0 + pane_h {
                break;
            }
            if doc.is_line_hidden(ln) {
                continue;
            }
            if ln == caret_line {
                canvas.fill_rect(
                    x0 + gutter_w + 1,
                    row_y,
                    pane_w - gutter_w - 1,
                    line_h,
                    bg_active_line,
                );
            }
            if doc.has_bookmark(ln) {
                canvas.fill_rect(x0 + 4, row_y + 4, 7, 7, 0x42A5_F5FF);
            }
            let ln_label = format!("{:>4}", ln + 1);
            canvas.draw_text(x0 + 14, row_y + 4, &ln_label, x0 + 42, gutter_fg);

            if doc.is_fold_header(ln) {
                let bx = x0 + 44;
                let by = row_y + 3;
                canvas.fill_rect(bx, by, 9, 9, border);
                canvas.fill_rect(bx + 1, by + 1, 7, 7, bg_gutter);
                canvas.fill_rect(bx + 2, by + 4, 5, 1, gutter_fg);
                if doc.is_line_folded(ln) {
                    canvas.fill_rect(bx + 4, by + 2, 1, 5, gutter_fg);
                }
            }

            let (ls, le) = doc.line_span(ln);
            if sel_s < sel_e && sel_e > ls && sel_s < le {
                let hl_s = sel_s.max(ls) - ls;
                let hl_e = sel_e.min(le) - ls;
                let sx = text_x + (hl_s.saturating_sub(doc.scroll_col) as i32) * 6;
                let sw = ((hl_e - hl_s) as i32) * 6;
                canvas.fill_rect(sx, row_y, sw.min(max_x - sx), line_h, bg_selection);
            }

            let line_text = &doc.buf[ls..le];
            let tokens = lex_line(doc.lang, line_text);
            for tok in tokens {
                let vis_start = tok.start.saturating_sub(doc.scroll_col);
                let tx = text_x + (vis_start as i32) * 6;
                if tx >= max_x {
                    break;
                }
                let slice_start = tok.start.max(doc.scroll_col).min(tok.end);
                let col = token_color(self.theme, tok.kind);
                canvas.draw_text(tx, row_y + 4, &line_text[slice_start..tok.end], max_x, col);
            }

            if focused && ln == caret_line {
                let caret_col_idx = doc.caret.saturating_sub(ls);
                if caret_col_idx >= doc.scroll_col {
                    let cx = text_x + ((caret_col_idx - doc.scroll_col) as i32) * 6;
                    if cx < max_x {
                        let cw = if doc.overtype { 6 } else { 2 };
                        canvas.fill_rect(cx, row_y + 1, cw, line_h - 2, caret_col);
                    }
                }
            }

            row_y += line_h;
        }
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut canvas = Canvas::new(width, height);
        if width == 0 || height == 0 {
            return canvas.pixels;
        }
        let w = width as i32;
        let h = height as i32;
        let dark = self.theme == NppTheme::Dark;

        let bg_chrome = if dark { 0x2D2D_30FF } else { 0xF0F0_F0FF };
        let fg_chrome = if dark { 0xE0E0_E0FF } else { 0x1E1E_1EFF };
        let bg_tab_active = if dark { 0x1E1E_1EFF } else { 0xFFFF_FFFF };
        let bg_tab_idle = if dark { 0x3333_37FF } else { 0xDCDC_DCFF };
        let border = if dark { 0x3F3F_46FF } else { 0xBDBD_BDFF };
        let accent = if dark { 0x007A_CCFF } else { 0xF794_1DFF };

        /* Menu bar (0..22) */
        canvas.fill_rect(0, 0, w, 22, bg_chrome);
        canvas.draw_text(
            8,
            7,
            "File  Edit  Search  View  Encoding  Language  Macro  Run  Help",
            w - 4,
            fg_chrome,
        );
        canvas.fill_rect(0, 21, w, 1, border);

        /* Icon toolbar (22..48) */
        canvas.fill_rect(0, 22, w, 26, bg_chrome);
        let icon_colors: [u32; 10] = [
            0x4CAF_50FF, // New
            0xFFB3_00FF, // Open
            0x2196_F3FF, // Save
            0xE539_35FF, // Cut
            0x42A5_F5FF, // Copy
            0xAB47_BCFF, // Paste
            0x26A6_9AFF, // Undo
            0x26A6_9AFF, // Redo
            0xFFA7_26FF, // Find
            if self.macro_recording {
                0xFF17_44FF
            } else {
                0x66BB_6AFF
            }, // Macro
        ];
        for (i, &col) in icon_colors.iter().enumerate() {
            let ix = 8 + (i as i32) * 24;
            if ix + 16 > w {
                break;
            }
            canvas.fill_rect(ix, 27, 16, 16, border);
            canvas.fill_rect(ix + 2, 29, 12, 12, col);
        }
        canvas.fill_rect(0, 47, w, 1, border);

        /* Multi-tab bar (48..72) */
        canvas.fill_rect(0, 48, w, 24, bg_chrome);
        let mut tx = 4;
        for (idx, tab) in self.tabs.iter().enumerate() {
            let active = idx == self.active_tab;
            let tw = 120;
            if tx >= w {
                break;
            }
            canvas.fill_rect(tx, 50, tw, 22, if active { bg_tab_active } else { bg_tab_idle });
            if active {
                canvas.fill_rect(tx, 50, tw, 3, accent);
            }
            /* Dirty dot (red if dirty, blue if clean) */
            let dot_col = if tab.dirty { 0xE539_35FF } else { 0x2196_F3FF };
            canvas.fill_rect(tx + 6, 58, 6, 6, dot_col);
            let label = if tab.pinned {
                format!("*{}", tab.title)
            } else {
                tab.title.clone()
            };
            canvas.draw_text(tx + 16, 57, &label, tx + tw - 18, fg_chrome);
            /* Close 'x' button */
            canvas.draw_text(tx + tw - 12, 57, "x", tx + tw - 2, fg_chrome);
            tx += tw + 2;
        }
        canvas.fill_rect(0, 71, w, 1, border);

        /* Editor area (72..h-22) */
        let editor_top = 72;
        let status_top = (h - 22).max(editor_top);
        let editor_h = status_top - editor_top;
        if editor_h > 0 && !self.tabs.is_empty() {
            if self.split_view {
                let left_w = (w / 2).saturating_sub(1);
                let right_x = left_w + 2;
                let right_w = w - right_x;
                self.render_editor_pane(
                    &mut canvas,
                    &self.tabs[self.active_tab],
                    0,
                    editor_top,
                    left_w,
                    editor_h,
                    !self.secondary_focused,
                );
                canvas.fill_rect(left_w, editor_top, 2, editor_h, border);
                self.render_editor_pane(
                    &mut canvas,
                    &self.tabs[self.secondary_tab],
                    right_x,
                    editor_top,
                    right_w,
                    editor_h,
                    self.secondary_focused,
                );
            } else {
                self.render_editor_pane(
                    &mut canvas,
                    &self.tabs[self.active_tab],
                    0,
                    editor_top,
                    w,
                    editor_h,
                    true,
                );
            }
        }

        /* Status bar */
        if status_top < h {
            canvas.fill_rect(0, status_top, w, 1, border);
            canvas.fill_rect(0, status_top + 1, w, h - status_top - 1, bg_chrome);
            let status = self.status_bar_text();
            canvas.draw_text(8, status_top + 7, &status, w - 6, fg_chrome);
        }

        canvas.pixels
    }
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_syntax_lexers_all_seven_languages() {
        // 1. C/C++
        let cpp_pp = lex_line(SyntaxLang::Cpp, "#include <stdio.h>");
        assert!(cpp_pp.iter().any(|t| t.kind == TokenKind::Preprocessor));
        let cpp_code = lex_line(SyntaxLang::Cpp, "int main() { return 42; } // ok");
        assert!(cpp_code.iter().any(|t| t.kind == TokenKind::TypeName));
        assert!(cpp_code.iter().any(|t| t.kind == TokenKind::Keyword));
        assert!(cpp_code.iter().any(|t| t.kind == TokenKind::Number));
        assert!(cpp_code.iter().any(|t| t.kind == TokenKind::Comment));

        // 2. Rust
        let rs_attr = lex_line(SyntaxLang::Rust, "#[derive(Debug)] pub fn run() -> u32 { 7 }");
        assert!(rs_attr.iter().any(|t| t.kind == TokenKind::Preprocessor));
        assert!(rs_attr.iter().any(|t| t.kind == TokenKind::Keyword));
        assert!(rs_attr.iter().any(|t| t.kind == TokenKind::TypeName));
        assert!(rs_attr.iter().any(|t| t.kind == TokenKind::Number));

        // 3. JavaScript/TypeScript
        let js = lex_line(SyntaxLang::JsTs, "export const msg = `hi`; // js");
        assert!(js.iter().any(|t| t.kind == TokenKind::Keyword));
        assert!(js.iter().any(|t| t.kind == TokenKind::String));
        assert!(js.iter().any(|t| t.kind == TokenKind::Comment));

        // 4. Python
        let py = lex_line(SyntaxLang::Python, "def calc(x): return x + 1 # py");
        assert!(py.iter().any(|t| t.kind == TokenKind::Keyword));
        assert!(py.iter().any(|t| t.kind == TokenKind::Number));
        assert!(py.iter().any(|t| t.kind == TokenKind::Comment));

        // 5. HTML/XML
        let html = lex_line(SyntaxLang::HtmlXml, "<div class=\"box\"><!-- note --></div>");
        assert!(html.iter().any(|t| t.kind == TokenKind::Tag));
        assert!(html.iter().any(|t| t.kind == TokenKind::Attribute));
        assert!(html.iter().any(|t| t.kind == TokenKind::String));
        assert!(html.iter().any(|t| t.kind == TokenKind::Comment));

        // 6. JSON
        let json = lex_line(SyntaxLang::Json, r#"{"enabled": true, "count": -12}"#);
        assert!(json.iter().any(|t| t.kind == TokenKind::Attribute));
        assert!(json.iter().any(|t| t.kind == TokenKind::Keyword));
        assert!(json.iter().any(|t| t.kind == TokenKind::Number));

        // 7. Batch/CMD
        let bat_rem = lex_line(SyntaxLang::Batch, "REM setup script");
        assert_eq!(bat_rem[0].kind, TokenKind::Comment);
        let bat_cmd = lex_line(SyntaxLang::Batch, "@echo off & set PATH=%WINDIR%");
        assert!(bat_cmd.iter().any(|t| t.kind == TokenKind::Keyword));
        assert!(bat_cmd.iter().any(|t| t.kind == TokenKind::Variable));
    }

    #[test]
    fn test_multitab_pin_dirty_undo_redo_and_split_view() {
        let mut app = NotepadPpApp::new();
        assert_eq!(app.tabs.len(), 1);
        app.open_tab("main.rs", "fn main() {}\n");
        assert_eq!(app.active_doc().lang, SyntaxLang::Rust);
        assert!(!app.active_doc().dirty);

        app.insert_text("// header\n");
        assert!(app.active_doc().dirty);
        assert!(app.active_doc().buf.starts_with("// header\n"));
        assert!(app.active_doc().can_undo());

        assert!(app.dispatch_command(IDM_EDIT_UNDO));
        assert_eq!(app.active_doc().buf, "fn main() {}\n");
        assert!(app.active_doc().can_redo());

        assert!(app.dispatch_command(IDM_EDIT_REDO));
        assert!(app.active_doc().buf.starts_with("// header\n"));

        // Pin tab prevents closing
        let idx = app.active_tab;
        assert!(app.pin_tab(idx, true));
        assert!(!app.close_tab(idx));
        assert!(app.pin_tab(idx, false));

        // Split view
        app.toggle_split_view();
        assert!(app.split_view);
        assert_ne!(app.active_tab, app.secondary_tab);
    }

    #[test]
    fn test_code_folding_brace_and_python_and_goto_unfold() {
        let mut app = NotepadPpApp::new();
        app.open_tab(
            "demo.c",
            "int foo() {\n    int a = 1;\n    return a;\n}\nint bar() { return 0; }\n",
        );
        assert_eq!(app.active_doc().fold_end_line(0), Some(3));
        assert!(!app.active_doc().is_line_hidden(1));
        assert!(app.active_doc_mut().toggle_fold(0));
        assert!(app.active_doc().is_line_hidden(1));
        assert!(app.active_doc().is_line_hidden(2));
        assert!(app.active_doc().is_line_hidden(3));
        assert!(!app.active_doc().is_line_hidden(4));

        // Go To Line 2 automatically unfolds line 0
        app.goto_line(2);
        assert!(!app.active_doc().is_line_hidden(1));

        // Python indentation fold
        app.open_tab("script.py", "def hi():\n    print(1)\n    print(2)\nprint(3)\n");
        assert_eq!(app.active_doc().fold_end_line(0), Some(2));
        assert!(app.active_doc_mut().toggle_fold(0));
        assert!(app.active_doc().is_line_hidden(1));
        assert!(app.active_doc().is_line_hidden(2));
        assert!(!app.active_doc().is_line_hidden(3));
    }

    #[test]
    fn test_find_replace_and_find_in_files() {
        let mut app = NotepadPpApp::new();
        app.open_tab("alpha.c", "int alpha = 1;\nint alpha_two = alpha + 2;\n");
        app.open_tab("beta.rs", "let alpha = 99;\n");

        // Whole-word Find in Files across all open tabs
        let matches = app.find_in_files("alpha", true, true);
        assert_eq!(matches.len(), 3);
        assert_eq!(matches[0].title, "alpha.c");
        assert_eq!(matches[0].line_1based, 1);
        assert_eq!(matches[1].line_1based, 2);
        assert_eq!(matches[2].title, "beta.rs");
        assert_eq!(matches[2].line_1based, 1);

        // Replace All on alpha.c
        app.switch_tab(1);
        let replaced = app.replace_all("alpha", "gamma", true, true);
        assert_eq!(replaced, 2);
        assert_eq!(
            app.active_doc().buf,
            "int gamma = 1;\nint alpha_two = gamma + 2;\n"
        );
    }

    #[test]
    fn test_macro_record_stop_and_playback() {
        let mut app = NotepadPpApp::new();
        app.open_tab("notes.txt", "");
        app.dispatch_command(IDM_MACRO_STARTRECORDINGMACRO);
        assert!(app.macro_recording);
        app.insert_text("item");
        app.insert_newline();
        app.dispatch_command(IDM_MACRO_STOPRECORDINGMACRO);
        assert!(!app.macro_recording);
        assert_eq!(app.macro_ops.len(), 2);

        app.dispatch_command(IDM_MACRO_PLAYBACKRECORDEDMACRO);
        app.dispatch_command(IDM_MACRO_PLAYBACKRECORDEDMACRO);
        assert_eq!(app.active_doc().buf, "item\r\nitem\r\nitem\r\n");
    }

    #[test]
    fn test_status_bar_and_scintilla_messages() {
        let mut app = NotepadPpApp::new();
        app.open_tab("hello.rs", "let x = 1;\nlet y = 2;\n");
        app.send_scintilla(SCI_SETOVERTYPE, 1, 0);
        app.send_scintilla(SCI_SETSEL, 0, 5);
        let status = app.status_bar_text();
        assert!(status.contains("Rust"));
        assert!(status.contains("Ln: 1"));
        assert!(status.contains("Col: 6"));
        assert!(status.contains("Sel: 5"));
        assert!(status.contains("LF"));
        assert!(status.contains("UTF-8"));
        assert!(status.contains("OVR"));
    }

    #[test]
    fn test_hwnd_and_heap_snapshot_byte_exact_roundtrip() {
        let mut app = NotepadPpApp::new();
        app.main_hwnd = 0x0011_2233;
        app.scintilla_hwnd = 0x0011_2234;
        app.tab_hwnd = 0x0011_2235;
        app.status_hwnd = 0x0011_2236;
        app.find_dlg_hwnd = 0x0011_2237;
        app.theme = NppTheme::Dark;

        app.open_tab("engine.cpp", "#include <stdint.h>\nint f() {\n    return 7;\n}\n");
        app.insert_text("// top\n");
        app.active_doc_mut().scroll_line = 1;
        app.active_doc_mut().scroll_col = 2;
        app.active_doc_mut().toggle_bookmark(2);
        app.active_doc_mut().toggle_fold(2);
        app.active_doc_mut().pinned = true;

        app.open_tab("config.json", "{\"ok\": true}\n");
        app.toggle_split_view();
        app.find_next("ok", false, false);

        app.macro_start();
        app.insert_text("!");
        app.macro_stop();

        let snap1 = app.save_heap_snapshot();
        assert_eq!(&snap1[0..4], b"NPPH");

        let restored = NotepadPpApp::restore_heap_snapshot(&snap1).expect("valid NPPH snapshot");
        assert_eq!(restored, app);
        assert_eq!(restored.main_hwnd, 0x0011_2233);
        assert_eq!(restored.scintilla_hwnd, 0x0011_2234);
        assert_eq!(restored.tab_hwnd, 0x0011_2235);
        assert_eq!(restored.status_hwnd, 0x0011_2236);
        assert_eq!(restored.find_dlg_hwnd, 0x0011_2237);

        // Byte-exact round-trip check
        let snap2 = restored.save_heap_snapshot();
        assert_eq!(snap1, snap2);

        // Corruption rejection (CRC-32 & magic)
        let mut bad_crc = snap1.clone();
        bad_crc[10] ^= 0xFF;
        assert_eq!(
            NotepadPpApp::restore_heap_snapshot(&bad_crc),
            Err("CRC-32 mismatch")
        );
        let mut bad_magic = snap1;
        bad_magic[0] = b'X';
        assert_eq!(
            NotepadPpApp::restore_heap_snapshot(&bad_magic),
            Err("invalid NPPH magic")
        );
    }

    #[test]
    fn test_rgba32_render_classic_dark_and_split() {
        let mut app = NotepadPpApp::new();
        app.open_tab("app.rs", "pub fn main() {\n    let v = 42;\n}\n");
        app.active_doc_mut().toggle_bookmark(0);
        app.send_scintilla(SCI_SETSEL, 4, 10);

        let classic = app.render_rgba32(640, 360);
        assert_eq!(classic.len(), 640 * 360 * 4);
        assert!(classic.iter().any(|&b| b != 0));

        app.dispatch_command(IDM_VIEW_DARKMODE);
        app.toggle_split_view();
        let dark_split = app.render_rgba32(640, 360);
        assert_eq!(dark_split.len(), 640 * 360 * 4);
        assert_ne!(classic, dark_split);
    }
}
