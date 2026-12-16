//! 1:1 port of Windows NT 5.1 `notepad.exe` state, file encoding, search/replace,
//! status bar math, word wrap, `.LOG` auto-timestamp, and single-level undo.

use super::rc::{
    load_string, CCHKEYMAX, IDS_CFS, IDS_FOOTER, IDS_HEADER, IDS_LINEERROR, IDS_LINETOOLARGE,
    IDS_NN, IDS_NOTEPAD, IDS_SCBC, IDS_UNTITLED,
};

/// File encoding enum matching `NP_FILETYPE` in `notepad.h`.
// PORT-REF: notepad.exe:notepad.h:NP_FILETYPE
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum NpFileType {
    FtUnknown = -1,
    FtAnsi = 0,
    FtUnicode = 1,
    FtUnicodeBe = 2,
    FtUtf8 = 3,
}

// PORT-REF: notepad.exe:npfile.c:BOM_UTF8
pub const BOM_UTF8: [u8; 3] = [0xEF, 0xBB, 0xBF];
// PORT-REF: notepad.exe:notepad.h:BOM_UTF8_HALF
pub const BOM_UTF8_HALF: u16 = 0xBBEF;
pub const BOM_UTF8_2HALF: u8 = 0xBF;
// PORT-REF: notepad.exe:npfile.c:SaveFile
pub const BYTE_ORDER_MARK: u16 = 0xFEFF;
pub const REVERSE_BYTE_ORDER_MARK: u16 = 0xFFFE;

/// Swaps the two bytes of each UTF-16 code unit.
// PORT-REF: notepad.exe:npfile.c:ReverseEndian
pub fn reverse_endian(units: &mut [u16]) {
    for unit in units.iter_mut() {
        *unit = ((*unit << 8) & 0xFF00) | ((*unit >> 8) & 0x00FF);
    }
}

/// Checks whether a byte stream is valid non-ASCII UTF-8.
/// Returns `false` for pure 7-bit ASCII so ANSI code page handling is preserved.
// PORT-REF: notepad.exe:nputf.c:IsTextUTF8
pub fn is_text_utf8(input: &[u8]) -> bool {
    let mut octets: u32 = 0;
    let mut all_ascii = true;

    for &byte in input {
        if (byte & 0x80) != 0 {
            all_ascii = false;
        }

        if octets == 0 {
            if byte >= 0x80 {
                let mut chr = byte;
                while (chr & 0x80) != 0 {
                    chr <<= 1;
                    octets += 1;
                }
                octets -= 1;
                if octets == 0 {
                    return false;
                }
            }
        } else {
            if (byte & 0xC0) != 0x80 {
                return false;
            }
            octets -= 1;
        }
    }

    if octets > 0 {
        return false;
    }

    if all_ascii {
        return false;
    }

    true
}

/// Heuristic UTF-16LE detection matching `IsInputTextUnicode` / Win32 `IsTextUnicode`.
// PORT-REF: notepad.exe:nputf.c:IsInputTextUnicode
pub fn is_input_text_unicode(input: &[u8]) -> bool {
    if input.len() < 2 || (input.len() & 1) != 0 {
        return false;
    }

    let first_u16 = u16::from_le_bytes([input[0], input[1]]);
    if first_u16 == BYTE_ORDER_MARK {
        return true;
    }
    if first_u16 == REVERSE_BYTE_ORDER_MARK || first_u16 == 0xFFFF {
        return false;
    }

    let sample_len = input.len().min(256) & !1;
    let units = sample_len / 2;
    let mut odd_nuls: usize = 0;
    let mut even_nuls: usize = 0;
    let mut ascii_wide_chars: usize = 0;

    for pair in input[..sample_len].chunks_exact(2) {
        let lo = pair[0];
        let hi = pair[1];
        if hi == 0 {
            odd_nuls += 1;
            if lo == 0x09 || lo == 0x0A || lo == 0x0D || (0x20..=0x7E).contains(&lo) {
                ascii_wide_chars += 1;
            }
        }
        if lo == 0 {
            even_nuls += 1;
        }
    }

    // Standard UTF-16LE ASCII text has high bytes == 0 and low bytes in printable/whitespace ASCII.
    if odd_nuls > 0 && even_nuls == 0 && ascii_wide_chars * 2 >= units {
        return true;
    }

    false
}

/// Determines file encoding from raw file bytes (BOM first, then heuristics).
// PORT-REF: notepad.exe:notepad.c:fDetermineFileType
pub fn determine_file_type(bytes: &[u8]) -> NpFileType {
    if bytes.len() <= 1 {
        return NpFileType::FtAnsi;
    }

    let first_word = u16::from_le_bytes([bytes[0], bytes[1]]);
    match first_word {
        BYTE_ORDER_MARK => NpFileType::FtUnicode,
        REVERSE_BYTE_ORDER_MARK => NpFileType::FtUnicodeBe,
        BOM_UTF8_HALF => {
            if bytes.len() > 2 && bytes[2] == BOM_UTF8_2HALF {
                NpFileType::FtUtf8
            } else if is_input_text_unicode(bytes) {
                NpFileType::FtUnicode
            } else if is_text_utf8(bytes) {
                NpFileType::FtUtf8
            } else {
                NpFileType::FtAnsi
            }
        }
        _ => {
            if is_input_text_unicode(bytes) {
                NpFileType::FtUnicode
            } else if is_text_utf8(bytes) {
                NpFileType::FtUtf8
            } else {
                NpFileType::FtAnsi
            }
        }
    }
}

/// Decodes raw file bytes into a Rust string and resolved `NpFileType`.
/// Mirrors `LoadFile` BOM stripping, endian reversal, and NUL-to-space scrubbing.
// PORT-REF: notepad.exe:npfile.c:LoadFile
pub fn decode_file_bytes(bytes: &[u8], type_flag: NpFileType) -> (String, NpFileType) {
    let resolved = if type_flag == NpFileType::FtUnknown {
        determine_file_type(bytes)
    } else {
        type_flag
    };

    let decoded = match resolved {
        NpFileType::FtUnicode => {
            let slice = if bytes.len() >= 2
                && u16::from_le_bytes([bytes[0], bytes[1]]) == BYTE_ORDER_MARK
            {
                &bytes[2..]
            } else {
                bytes
            };
            let mut units = Vec::with_capacity(slice.len() / 2);
            for chunk in slice.chunks_exact(2) {
                units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
            String::from_utf16_lossy(&units)
        }
        NpFileType::FtUnicodeBe => {
            let slice = if bytes.len() >= 2
                && u16::from_le_bytes([bytes[0], bytes[1]]) == REVERSE_BYTE_ORDER_MARK
            {
                &bytes[2..]
            } else {
                bytes
            };
            let mut units = Vec::with_capacity(slice.len() / 2);
            for chunk in slice.chunks_exact(2) {
                units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
            }
            reverse_endian(&mut units);
            String::from_utf16_lossy(&units)
        }
        NpFileType::FtUtf8 => {
            let slice = if bytes.len() >= 3 && bytes[..3] == BOM_UTF8 {
                &bytes[3..]
            } else {
                bytes
            };
            String::from_utf8_lossy(slice).into_owned()
        }
        NpFileType::FtAnsi | NpFileType::FtUnknown => {
            // Single-byte ANSI (Latin-1 / CP1252 subset).
            bytes.iter().map(|&b| b as char).collect()
        }
    };

    // Replace embedded NUL characters with spaces, matching npfile.c lines 784-788.
    let scrubbed: String = decoded
        .chars()
        .map(|c| if c == '\0' { ' ' } else { c })
        .collect();

    (scrubbed, resolved)
}

/// Encodes text into bytes for the requested `NpFileType`, writing the exact BOM.
// PORT-REF: notepad.exe:npfile.c:SaveFile
pub fn encode_file_bytes(text: &str, file_type: NpFileType) -> Vec<u8> {
    match file_type {
        NpFileType::FtUnicode => {
            let mut out = Vec::with_capacity(2 + text.len() * 2);
            out.extend_from_slice(&BYTE_ORDER_MARK.to_le_bytes());
            for unit in text.encode_utf16() {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out
        }
        NpFileType::FtUnicodeBe => {
            let mut units: Vec<u16> = text.encode_utf16().collect();
            reverse_endian(&mut units);
            let mut out = Vec::with_capacity(2 + units.len() * 2);
            out.extend_from_slice(&REVERSE_BYTE_ORDER_MARK.to_le_bytes());
            for unit in units {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out
        }
        NpFileType::FtUtf8 => {
            let mut out = Vec::with_capacity(3 + text.len());
            out.extend_from_slice(&BOM_UTF8);
            out.extend_from_slice(text.as_bytes());
            out
        }
        NpFileType::FtAnsi | NpFileType::FtUnknown => {
            text.chars()
                .map(|c| {
                    let cp = c as u32;
                    if cp <= 0xFF {
                        cp as u8
                    } else {
                        b'?'
                    }
                })
                .collect()
        }
    }
}

/// Extracts filename portion from a path containing `\` or `:`.
// PORT-REF: notepad.exe:notepad.c:PFileInPath
pub fn p_file_in_path(path: &str) -> &str {
    match path.rfind(['\\', ':', '/']) {
        Some(idx) => &path[idx + 1..],
        None => path,
    }
}

/// Appends `.txt` if the filename has no extension after the last path separator.
// PORT-REF: notepad.exe:npfile.c:AddExt
pub fn add_ext(path: &str) -> String {
    let fname = p_file_in_path(path);
    if fname.contains('.') {
        path.to_string()
    } else {
        format!("{path}.txt")
    }
}

/// Replaces the first `%%` merge marker in `src` with `merge`.
// PORT-REF: notepad.exe:notepad.c:MergeStrings
pub fn merge_strings(src: &str, merge: Option<&str>) -> String {
    if let Some(pos) = src.find("%%") {
        let mut out = String::with_capacity(src.len() + merge.map_or(0, str::len));
        out.push_str(&src[..pos]);
        if let Some(m) = merge {
            out.push_str(m);
        }
        out.push_str(&src[pos + 2..]);
        out
    } else {
        src.to_string()
    }
}

/// Formats a Win32-style `H:MM AM/PM M/D/YYYY` timestamp matching `npdate.c`.
// PORT-REF: notepad.exe:npdate.c:InsertDateTime
pub fn format_date_time(hour24: u8, minute: u8, month: u8, day: u8, year: u16) -> String {
    let (hour12, meridiem) = match hour24 {
        0 => (12, "AM"),
        1..=11 => (hour24, "AM"),
        12 => (12, "PM"),
        _ => (hour24 - 12, "PM"),
    };
    format!("{hour12}:{minute:02} {meridiem} {month}/{day}/{year}")
}

/// Forward string scan matching `npmisc.c:ForwardScan`.
// PORT-REF: notepad.exe:npmisc.c:ForwardScan
pub fn forward_scan(source: &[char], search: &[char], case_sensitive: bool) -> Option<usize> {
    if search.is_empty() || search.len() > source.len() {
        return None;
    }

    let first_u: char = search[0].to_uppercase().next().unwrap_or(search[0]);
    let first_l: char = search[0].to_lowercase().next().unwrap_or(search[0]);
    let max_start = source.len() - search.len();

    for idx in 0..=max_start {
        let ch = source[idx];
        if case_sensitive {
            if ch != search[0] {
                continue;
            }
            if source[idx..idx + search.len()] == *search {
                return Some(idx);
            }
        } else {
            if ch != first_u && ch != first_l {
                continue;
            }
            if chars_eq_ignore_case(&source[idx..idx + search.len()], search) {
                return Some(idx);
            }
        }
    }

    None
}

/// Reverse string scan matching `npmisc.c:ReverseScan`.
// PORT-REF: notepad.exe:npmisc.c:ReverseScan
pub fn reverse_scan(
    source: &[char],
    last: usize,
    search: &[char],
    case_sensitive: bool,
) -> Option<usize> {
    if search.is_empty() || source.is_empty() {
        return None;
    }

    let first_u: char = search[0].to_uppercase().next().unwrap_or(search[0]);
    let first_l: char = search[0].to_lowercase().next().unwrap_or(search[0]);
    let mut cursor = last.min(source.len());

    while cursor > 0 {
        cursor -= 1;
        let ch = source[cursor];
        if case_sensitive {
            if ch != search[0] {
                continue;
            }
            if cursor + search.len() <= source.len()
                && source[cursor..cursor + search.len()] == *search
            {
                return Some(cursor);
            }
        } else {
            if ch != first_u && ch != first_l {
                continue;
            }
            if cursor + search.len() <= source.len()
                && chars_eq_ignore_case(&source[cursor..cursor + search.len()], search)
            {
                return Some(cursor);
            }
        }
    }

    None
}

fn chars_eq_ignore_case(a: &[char], b: &[char]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .all(|(ca, cb)| ca.to_lowercase().eq(cb.to_lowercase()))
}

/// Action deferred while waiting for the user to answer the dirty-save prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PendingAction {
    Close,
    New,
    Open,
}

/// User response to the Save Changes (`MB_YESNOCANCEL`) prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptResponse {
    Yes,
    No,
    Cancel,
}

/// Dialog or alert requested by `NPCommand` / `CheckSave`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DialogRequest {
    SaveChangesPrompt {
        filename: String,
        message: String,
        action: PendingAction,
    },
    OpenFile,
    SaveAs {
        default_name: String,
        encoding: NpFileType,
    },
    Find,
    Replace,
    Goto {
        current_line: usize,
    },
    Font,
    PageSetup,
    Print,
    About,
    HelpTopics,
    Alert {
        caption: String,
        message: String,
    },
}

/// Modeless Find/Replace state matching `FINDREPLACE FR`, `fCase`, and `fReverse`.
// PORT-REF: notepad.exe:npmisc.c:fCase
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindReplaceState {
    pub search: String,
    pub replace: String,
    pub case_sensitive: bool,
    pub reverse: bool,
    pub dialog_open: bool,
    pub is_replace_dialog: bool,
}

impl Default for FindReplaceState {
    fn default() -> Self {
        Self {
            search: String::new(),
            replace: String::new(),
            case_sensitive: false,
            reverse: false,
            dialog_open: false,
            is_replace_dialog: false,
        }
    }
}

/// Single-level undo buffer matching the Win32 multiline Edit control (`EM_UNDO`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UndoSnapshot {
    pub text: String,
    pub sel_start: usize,
    pub sel_end: usize,
}

/// Computed menu enable/check flags from `NpResetMenu`.
// PORT-REF: notepad.exe:notepad.c:NpResetMenu
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuEnableState {
    pub undo_enabled: bool,
    pub cut_enabled: bool,
    pub copy_enabled: bool,
    pub paste_enabled: bool,
    pub clear_enabled: bool,
    pub select_all_enabled: bool,
    pub goto_enabled: bool,
    pub word_wrap_checked: bool,
    pub status_bar_checked: bool,
    pub status_bar_enabled: bool,
}

/// Complete Notepad application state mirroring `notepad.c` globals.
// PORT-REF: notepad.exe:notepad.c:hwndNP
#[derive(Debug, Clone)]
pub struct NotepadState {
    pub text: String,
    pub sel_start: usize,
    pub sel_end: usize,
    pub sel_anchor: usize,
    pub caret_pos: usize,
    pub is_dragging: bool,
    pub active_menu: Option<usize>,
    pub hovered_menu: Option<usize>,
    pub hovered_dropdown_item: Option<usize>,
    pub scroll_x: i32,
    pub scroll_y: i32,
    pub caret_visible: bool,
    pub modified: bool,
    pub untitled: bool,
    pub file_name: String,
    pub window_title: String,
    pub opened_as: NpFileType,
    pub save_as: NpFileType,
    pub word_wrap: bool,
    pub status_bar: bool,
    pub last_status_bar: bool,
    pub status_bar_enabled: bool,
    pub select_all_grayed: bool,
    pub status_line: usize,
    pub status_col: usize,
    pub status_text: String,
    pub clipboard: Option<String>,
    pub undo_buffer: Option<UndoSnapshot>,
    pub find_replace: FindReplaceState,
    pub page_header: String,
    pub page_footer: String,
    pub font_name: String,
    pub font_point_size: i32,
    pub client_width: i32,
    pub client_height: i32,
    pub status_height: i32,
    pub closed: bool,
    pub pending_dialog: Option<DialogRequest>,
    pub deferred_after_save: Option<PendingAction>,
    pub last_alert: Option<(String, String)>,
}

impl Default for NotepadState {
    fn default() -> Self {
        Self::new()
    }
}

impl NotepadState {
    /// Initializes a fresh Untitled Notepad instance matching `NPInit`.
    // PORT-REF: notepad.exe:notepad.c:hwndNP
    pub fn new() -> Self {
        let untitled = load_string(IDS_UNTITLED).to_string();
        let mut state = Self {
            text: String::new(),
            sel_start: 0,
            sel_end: 0,
            sel_anchor: 0,
            caret_pos: 0,
            is_dragging: false,
            active_menu: None,
            hovered_menu: None,
            hovered_dropdown_item: None,
            scroll_x: 0,
            scroll_y: 0,
            caret_visible: true,
            modified: false,
            untitled: true,
            file_name: untitled.clone(),
            window_title: String::new(),
            opened_as: NpFileType::FtAnsi,
            save_as: NpFileType::FtAnsi,
            word_wrap: false,
            status_bar: false,
            last_status_bar: false,
            status_bar_enabled: true,
            select_all_grayed: false,
            status_line: 1,
            status_col: 1,
            status_text: "   Ln 1, Col 1  ".to_string(),
            clipboard: None,
            undo_buffer: None,
            find_replace: FindReplaceState::default(),
            page_header: load_string(IDS_HEADER).to_string(),
            page_footer: load_string(IDS_FOOTER).to_string(),
            font_name: "Lucida Console".to_string(),
            font_point_size: 120,
            client_width: 640,
            client_height: 480,
            status_height: 20,
            closed: false,
            pending_dialog: None,
            deferred_after_save: None,
            last_alert: None,
        };
        state.set_title(&untitled);
        state
    }

    /// Returns total character count in the edit buffer.
    pub fn char_len(&self) -> usize {
        self.text.chars().count()
    }

    fn char_to_byte_index(&self, char_idx: usize) -> usize {
        self.text
            .char_indices()
            .nth(char_idx)
            .map_or(self.text.len(), |(byte_idx, _)| byte_idx)
    }

    /// Sets the selection range (clamped to buffer length) and updates status bar.
    /// Preserves drag/keyboard direction via `sel_anchor` (`start`) and `caret_pos` (`end`).
    pub fn set_selection(&mut self, start: usize, end: usize) {
        let len = self.char_len();
        let s = start.min(len);
        let e = end.min(len);
        self.sel_anchor = s;
        self.caret_pos = e;
        if s <= e {
            self.sel_start = s;
            self.sel_end = e;
        } else {
            self.sel_start = e;
            self.sel_end = s;
        }
        if self.sel_start == self.sel_end {
            self.select_all_grayed = false;
        }
        self.update_status_bar(false);
    }

    /// Extends or shrinks the active selection from `sel_anchor` to `target`.
    pub fn extend_selection_to(&mut self, target: usize) {
        let len = self.char_len();
        let anchor = self.sel_anchor.min(len);
        let caret = target.min(len);
        self.sel_anchor = anchor;
        self.caret_pos = caret;
        self.sel_start = anchor.min(caret);
        self.sel_end = anchor.max(caret);
        if self.sel_start == 0 && self.sel_end == len && len > 0 {
            self.select_all_grayed = true;
        } else {
            self.select_all_grayed = false;
        }
        self.update_status_bar(false);
    }

    /// Selects the word (or contiguous whitespace/symbol run) containing `char_idx`.
    pub fn select_word_at(&mut self, char_idx: usize) {
        let chars: Vec<char> = self.text.chars().collect();
        if chars.is_empty() {
            self.set_selection(0, 0);
            return;
        }
        let pos = char_idx.min(chars.len().saturating_sub(1));
        let classify = |c: char| -> u8 {
            if c.is_alphanumeric() || c == '_' {
                1
            } else if c == '\r' || c == '\n' {
                2
            } else if c.is_whitespace() {
                3
            } else {
                4
            }
        };
        let kind = classify(chars[pos]);
        if kind == 2 {
            self.set_selection(pos, pos);
            return;
        }
        let mut start = pos;
        while start > 0 && classify(chars[start - 1]) == kind {
            start -= 1;
        }
        let mut end = pos + 1;
        while end < chars.len() && classify(chars[end]) == kind {
            end += 1;
        }
        self.set_selection(start, end);
    }

    /// Returns the char index at the end of `zero_based_line`, before any `\r\n` or `\n`.
    pub fn line_content_end(&self, zero_based_line: usize) -> usize {
        let chars: Vec<char> = self.text.chars().collect();
        let Some(start) = self.line_index(zero_based_line) else {
            return chars.len();
        };
        let mut end = start;
        while end < chars.len() && chars[end] != '\n' {
            end += 1;
        }
        if end > start && chars[end - 1] == '\r' {
            end -= 1;
        }
        end
    }

    /// Moves one character left from `pos`, treating `\r\n` as a single unit.
    pub fn prev_char_boundary(&self, pos: usize) -> usize {
        let chars: Vec<char> = self.text.chars().collect();
        let p = pos.min(chars.len());
        if p == 0 {
            return 0;
        }
        let mut next = p - 1;
        if next > 0 && chars[next] == '\n' && chars[next - 1] == '\r' {
            next -= 1;
        }
        next
    }

    /// Moves one character right from `pos`, treating `\r\n` as a single unit.
    pub fn next_char_boundary(&self, pos: usize) -> usize {
        let chars: Vec<char> = self.text.chars().collect();
        let p = pos.min(chars.len());
        if p >= chars.len() {
            return chars.len();
        }
        let mut next = p + 1;
        if chars[p] == '\r' && next < chars.len() && chars[next] == '\n' {
            next += 1;
        }
        next
    }

    /// Moves left to the start of the previous word (for Ctrl+Left).
    pub fn prev_word_boundary(&self, pos: usize) -> usize {
        let chars: Vec<char> = self.text.chars().collect();
        let mut p = pos.min(chars.len());
        while p > 0 && chars[p - 1].is_whitespace() {
            p -= 1;
        }
        if p == 0 {
            return 0;
        }
        let is_word = chars[p - 1].is_alphanumeric() || chars[p - 1] == '_';
        while p > 0 {
            let c = chars[p - 1];
            if c.is_whitespace() {
                break;
            }
            let c_word = c.is_alphanumeric() || c == '_';
            if c_word != is_word {
                break;
            }
            p -= 1;
        }
        p
    }

    /// Moves right to the start of the next word (for Ctrl+Right).
    pub fn next_word_boundary(&self, pos: usize) -> usize {
        let chars: Vec<char> = self.text.chars().collect();
        let len = chars.len();
        let mut p = pos.min(len);
        if p < len && !chars[p].is_whitespace() {
            let is_word = chars[p].is_alphanumeric() || chars[p] == '_';
            while p < len {
                let c = chars[p];
                if c.is_whitespace() {
                    break;
                }
                let c_word = c.is_alphanumeric() || c == '_';
                if c_word != is_word {
                    break;
                }
                p += 1;
            }
        }
        while p < len && chars[p].is_whitespace() {
            p += 1;
        }
        p
    }

    /// Returns the currently selected substring.
    pub fn selected_text(&self) -> &str {
        let start = self.char_to_byte_index(self.sel_start);
        let end = self.char_to_byte_index(self.sel_end);
        &self.text[start..end]
    }

    /// Sets the window caption and resets status bar line/column to `1, 1`.
    // PORT-REF: notepad.exe:notepad.c:SetTitle
    pub fn set_title(&mut self, name: &str) {
        let display = if name == load_string(IDS_UNTITLED) {
            name
        } else {
            p_file_in_path(name)
        };
        self.window_title = format!("{display}{}", load_string(IDS_NOTEPAD));
        self.status_line = 1;
        self.status_col = 1;
        self.status_text = "   Ln 1, Col 1  ".to_string();
    }

    /// Returns the 0-based line number containing `char_idx` (`EM_LINEFROMCHAR`).
    // PORT-REF: notepad.exe:notepad.c:UpdateStatusBar
    pub fn line_from_char(&self, char_idx: usize) -> usize {
        let clamped = char_idx.min(self.char_len());
        let mut line = 0usize;
        for (idx, ch) in self.text.chars().enumerate() {
            if idx >= clamped {
                break;
            }
            if ch == '\n' {
                line += 1;
            }
        }
        line
    }

    /// Returns the character index of the start of `zero_based_line` (`EM_LINEINDEX`).
    // PORT-REF: notepad.exe:notepad.c:GotoAndScrollInView
    pub fn line_index(&self, zero_based_line: usize) -> Option<usize> {
        if zero_based_line == 0 {
            return Some(0);
        }
        let mut current_line = 0usize;
        for (idx, ch) in self.text.chars().enumerate() {
            if ch == '\n' {
                current_line += 1;
                if current_line == zero_based_line {
                    return Some(idx + 1);
                }
            }
        }
        None
    }

    /// Returns the total number of lines in the document (`EM_GETLINECOUNT`).
    // PORT-REF: notepad.exe:notepad.c:GotoDlgProc
    pub fn line_count(&self) -> usize {
        self.text.chars().filter(|&c| c == '\n').count() + 1
    }

    /// Computes 1-based `Ln X, Col Y` from the active caret position and formats status bar text.
    // PORT-REF: notepad.exe:notepad.c:UpdateStatusBar
    pub fn update_status_bar(&mut self, force: bool) {
        let caret = if self.sel_start == self.sel_end {
            self.caret_pos = self.sel_start;
            self.sel_start
        } else {
            self.caret_pos.clamp(self.sel_start, self.sel_end)
        };
        let zero_line = self.line_from_char(caret);
        let line_start = self.line_index(zero_line).unwrap_or(0);
        let line_num = zero_line + 1;
        let col_num = caret.saturating_sub(line_start) + 1;

        if force || col_num != self.status_col || line_num != self.status_line {
            self.status_text = format!("   Ln {line_num}, Col {col_num}  ");
        }
        self.status_line = line_num;
        self.status_col = col_num;
    }

    /// Parses a 1-based line number string from the Go To dialog and jumps to that line.
    pub fn goto_line_from_str(&mut self, input: &str) -> Result<(), String> {
        let trimmed = input.trim();
        let Ok(line_num) = trimmed.parse::<usize>() else {
            let err = load_string(IDS_LINETOOLARGE).to_string();
            self.raise_alert(load_string(IDS_LINEERROR), &err);
            return Err(err);
        };
        self.goto_line(line_num)
    }

    /// Moves the caret to the start of a 1-based line number (`GotoDlgProc` + `GotoAndScrollInView`).
    // PORT-REF: notepad.exe:notepad.c:GotoAndScrollInView
    pub fn goto_line(&mut self, one_based_line: usize) -> Result<(), String> {
        if one_based_line == 0 {
            let err = load_string(IDS_LINETOOLARGE).to_string();
            self.raise_alert(load_string(IDS_LINEERROR), &err);
            return Err(err);
        }
        if let Some(char_idx) = self.line_index(one_based_line - 1) {
            self.set_selection(char_idx, char_idx);
            Ok(())
        } else {
            let err = load_string(IDS_LINETOOLARGE).to_string();
            self.raise_alert(load_string(IDS_LINEERROR), &err);
            Err(err)
        }
    }

    /// Records a single-level undo snapshot before mutating the buffer.
    fn record_undo(&mut self) {
        self.undo_buffer = Some(UndoSnapshot {
            text: self.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        });
    }

    /// Replaces the current selection with `replacement`, recording undo and setting `modified`.
    pub fn replace_selection_text(&mut self, replacement: &str) {
        self.record_undo();
        let start_byte = self.char_to_byte_index(self.sel_start);
        let end_byte = self.char_to_byte_index(self.sel_end);
        self.text.replace_range(start_byte..end_byte, replacement);
        let new_pos = self.sel_start + replacement.chars().count();
        self.sel_start = new_pos;
        self.sel_end = new_pos;
        self.sel_anchor = new_pos;
        self.caret_pos = new_pos;
        self.modified = true;
        self.select_all_grayed = false;
        self.update_status_bar(false);
    }

    /// Single-level undo (`EM_UNDO`): swaps current text/selection with the undo snapshot.
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn undo(&mut self) -> bool {
        if let Some(prev) = self.undo_buffer.take() {
            let current = UndoSnapshot {
                text: core::mem::replace(&mut self.text, prev.text),
                sel_start: self.sel_start,
                sel_end: self.sel_end,
            };
            self.sel_start = prev.sel_start;
            self.sel_end = prev.sel_end;
            self.sel_anchor = prev.sel_start;
            self.caret_pos = prev.sel_end;
            self.undo_buffer = Some(current);
            self.modified = true;
            self.select_all_grayed = false;
            self.update_status_bar(true);
            true
        } else {
            false
        }
    }

    /// Returns whether single-level undo is available (`EM_CANUNDO`).
    pub fn can_undo(&self) -> bool {
        self.undo_buffer.is_some()
    }

    /// Cuts the current selection into the clipboard (`M_CUT`).
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn cut(&mut self) -> bool {
        if self.sel_start == self.sel_end {
            return false;
        }
        self.clipboard = Some(self.selected_text().to_string());
        self.replace_selection_text("");
        true
    }

    /// Copies the current selection into the clipboard (`M_COPY`).
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn copy(&mut self) -> bool {
        if self.sel_start == self.sel_end {
            return false;
        }
        self.clipboard = Some(self.selected_text().to_string());
        true
    }

    /// Pastes clipboard text at the current selection (`M_PASTE`).
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn paste(&mut self) -> bool {
        if let Some(clip) = self.clipboard.clone() {
            self.replace_selection_text(&clip);
            true
        } else {
            false
        }
    }

    /// Deletes the current selection (`M_CLEAR`).
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn clear_selection(&mut self) -> bool {
        if self.sel_start == self.sel_end {
            return false;
        }
        self.replace_selection_text("");
        true
    }

    /// Deletes the selected range, or one character (or `\r\n` pair) forward if no selection exists.
    pub fn delete_key(&mut self) {
        if self.sel_start != self.sel_end {
            self.replace_selection_text("");
        } else if self.sel_start < self.char_len() {
            self.sel_end = self.next_char_boundary(self.sel_start);
            self.replace_selection_text("");
        }
    }

    /// Deletes the selected range, or one character (or `\r\n` pair) backward if no selection exists.
    pub fn backspace(&mut self) {
        if self.sel_start != self.sel_end {
            self.replace_selection_text("");
        } else if self.sel_start > 0 {
            self.sel_start = self.prev_char_boundary(self.sel_start);
            self.replace_selection_text("");
        }
    }

    /// Selects the entire buffer and grays `M_SELECTALL` matching `notepad.c:713-723`.
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn select_all(&mut self) {
        let len = self.char_len();
        self.sel_start = 0;
        self.sel_end = len;
        self.sel_anchor = 0;
        self.caret_pos = len;
        self.select_all_grayed = true;
        self.update_status_bar(false);
    }

    /// Inserts date/time text at the current selection (`npdate.c:InsertDateTime`).
    /// When `crlf` is true (`.LOG` open), wraps the timestamp with `\r\n` on both ends.
    // PORT-REF: notepad.exe:npdate.c:InsertDateTime
    pub fn insert_date_time(&mut self, crlf: bool, formatted_time_date: &str) {
        let mut stamp = String::new();
        if crlf {
            stamp.push_str("\r\n");
        }
        stamp.push_str(formatted_time_date);
        if crlf {
            stamp.push_str("\r\n");
        }
        self.replace_selection_text(&stamp);
    }

    /// Searches forward or backward for `find_replace.search`.
    // PORT-REF: notepad.exe:npmisc.c:Search
    pub fn search(&mut self, is_replace_all: bool) -> bool {
        if self.find_replace.search.is_empty() {
            return false;
        }

        let mut sel_start = self.sel_start;
        let mut sel_end = self.sel_end;
        let was_select_all = self.select_all_grayed;
        if was_select_all {
            sel_start = 0;
            sel_end = 0;
        }

        let source: Vec<char> = self.text.chars().collect();
        let needle: Vec<char> = self.find_replace.search.chars().collect();
        let case_sensitive = self.find_replace.case_sensitive;

        let found = if self.find_replace.reverse {
            let mut line_num = self.line_from_char(sel_start);
            let mut start_idx = self.line_index(line_num).unwrap_or(0);
            let mut end_idx = sel_start;
            let mut matched = None;
            loop {
                let slice = &source[start_idx..];
                let rel_end = end_idx.saturating_sub(start_idx);
                if let Some(rel) = reverse_scan(slice, rel_end, &needle, case_sensitive) {
                    matched = Some(start_idx + rel);
                    break;
                }
                end_idx = start_idx;
                if line_num > 0 {
                    line_num -= 1;
                    start_idx = self.line_index(line_num).unwrap_or(0);
                } else {
                    break;
                }
            }
            matched
        } else {
            forward_scan(&source[sel_end..], &needle, case_sensitive).map(|rel| sel_end + rel)
        };

        if let Some(pos) = found {
            self.sel_start = pos;
            self.sel_end = pos + needle.len();
            self.sel_anchor = pos;
            self.caret_pos = pos + needle.len();
            if was_select_all {
                self.select_all_grayed = false;
            }
            if !is_replace_all {
                self.update_status_bar(true);
            }
            true
        } else {
            if !is_replace_all {
                let msg = merge_strings(load_string(IDS_CFS), Some(&self.find_replace.search));
                self.raise_alert(load_string(IDS_NN), &msg);
            }
            false
        }
    }

    /// Replaces the current selection if it matches `find_replace.search`.
    // PORT-REF: notepad.exe:notepad.c:ReplaceSel
    pub fn replace_sel(&mut self) -> bool {
        let needle: Vec<char> = self.find_replace.search.chars().collect();
        if needle.is_empty() {
            return false;
        }

        let selected: Vec<char> = self.selected_text().chars().collect();
        if selected.len() != needle.len() {
            return false;
        }

        let matches = if self.find_replace.case_sensitive {
            selected == needle
        } else {
            chars_eq_ignore_case(&selected, &needle)
        };

        if matches {
            let start = self.sel_start;
            let replacement = self.find_replace.replace.clone();
            let repl_len = replacement.chars().count();
            self.replace_selection_text(&replacement);
            self.sel_start = start;
            self.sel_end = start + repl_len;
            self.sel_anchor = start;
            self.caret_pos = start + repl_len;
            true
        } else {
            false
        }
    }

    /// Handles `FR_REPLACE`: replaces current match if selected, then searches for next.
    // PORT-REF: notepad.exe:notepad.c:NPWndProc
    pub fn replace_next(&mut self) -> bool {
        let replaced = self.replace_sel();
        let found_next = self.search(false);
        replaced || found_next
    }

    /// Handles `FR_REPLACEALL`: scans from top of file, replaces every occurrence, resets caret to 0.
    // PORT-REF: notepad.exe:notepad.c:NPWndProc
    pub fn replace_all(&mut self) -> usize {
        if self.find_replace.search.is_empty() {
            return 0;
        }

        // Capture a single undo snapshot so Ctrl+Z reverts the entire Replace All.
        let pre_replace_undo = UndoSnapshot {
            text: self.text.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        };

        // Replace All forces forward direction, matching notepad.c:1403-1406.
        self.find_replace.reverse = false;
        self.sel_start = 0;
        self.sel_end = 0;
        self.sel_anchor = 0;
        self.caret_pos = 0;
        self.select_all_grayed = false;

        let mut count = 0usize;
        loop {
            if self.replace_sel() {
                count += 1;
            }
            if !self.search(true) {
                break;
            }
        }

        if count > 0 {
            self.undo_buffer = Some(pre_replace_undo);
        }
        self.sel_start = 0;
        self.sel_end = 0;
        self.sel_anchor = 0;
        self.caret_pos = 0;
        self.update_status_bar(true);
        count
    }

    /// Loads raw file bytes into the editor, handling BOM detection and `.LOG` auto-timestamp.
    // PORT-REF: notepad.exe:npfile.c:LoadFile
    pub fn load_bytes(
        &mut self,
        filename: &str,
        bytes: &[u8],
        type_flag: NpFileType,
        formatted_time_date: &str,
    ) -> bool {
        let (decoded, opened_as) = decode_file_bytes(bytes, type_flag);
        let is_log = decoded.starts_with(".LOG");

        self.text = decoded;
        self.sel_start = 0;
        self.sel_end = 0;
        self.sel_anchor = 0;
        self.caret_pos = 0;
        self.is_dragging = false;
        self.scroll_x = 0;
        self.scroll_y = 0;
        self.modified = false;
        self.untitled = false;
        self.file_name = filename.to_string();
        self.opened_as = opened_as;
        self.save_as = opened_as;
        self.undo_buffer = None;
        self.select_all_grayed = false;
        self.set_title(filename);

        if is_log {
            let end = self.char_len();
            self.sel_start = end;
            self.sel_end = end;
            self.insert_date_time(true, formatted_time_date);
        }

        self.update_status_bar(true);
        true
    }

    /// Encodes the current document for saving and clears the dirty flag.
    // PORT-REF: notepad.exe:npfile.c:SaveFile
    pub fn save_bytes(&mut self, filename: &str, file_type: NpFileType) -> Vec<u8> {
        let effective_type = if file_type == NpFileType::FtUnknown {
            self.opened_as
        } else {
            file_type
        };
        let bytes = encode_file_bytes(&self.text, effective_type);
        self.opened_as = effective_type;
        self.save_as = effective_type;
        self.modified = false;
        self.untitled = false;
        self.file_name = filename.to_string();
        self.set_title(filename);
        bytes
    }

    /// Checks whether unsaved changes require a confirmation prompt (`notepad.c:CheckSave`).
    /// Returns `true` if safe to proceed immediately, or `false` after setting `pending_dialog`.
    // PORT-REF: notepad.exe:notepad.c:CheckSave
    pub fn check_save(&mut self, action: PendingAction) -> bool {
        if self.untitled && self.text.is_empty() {
            return true;
        }
        if !self.modified {
            return true;
        }

        let display_name = if self.untitled {
            load_string(IDS_UNTITLED).to_string()
        } else {
            self.file_name.clone()
        };
        let message = merge_strings(load_string(IDS_SCBC), Some(&display_name));
        self.pending_dialog = Some(DialogRequest::SaveChangesPrompt {
            filename: display_name,
            message,
            action,
        });
        false
    }

    /// Resolves a pending `SaveChangesPrompt`. Returns `true` if the deferred action completed.
    // PORT-REF: notepad.exe:notepad.c:CheckSave
    pub fn resolve_save_prompt(&mut self, response: PromptResponse) -> bool {
        let Some(DialogRequest::SaveChangesPrompt { action, .. }) = self.pending_dialog.take()
        else {
            return false;
        };

        match response {
            PromptResponse::Cancel => {
                self.deferred_after_save = None;
                false
            }
            PromptResponse::Yes => {
                if self.untitled {
                    self.deferred_after_save = Some(action);
                    self.pending_dialog = Some(DialogRequest::SaveAs {
                        default_name: "*.txt".to_string(),
                        encoding: self.opened_as,
                    });
                    return false;
                }
                let fname = self.file_name.clone();
                let _ = self.save_bytes(&fname, self.opened_as);
                self.complete_pending_action(action);
                true
            }
            PromptResponse::No => {
                self.deferred_after_save = None;
                self.complete_pending_action(action);
                true
            }
        }
    }

    /// Completes a pending `SaveAs` dialog (auto-appending `.txt` if no extension is provided),
    /// writes the encoded bytes, and executes any deferred `New` / `Open` / `Close` action.
    pub fn complete_save_as(&mut self, filename: &str, file_type: NpFileType) -> Vec<u8> {
        let with_ext = add_ext(filename.trim());
        self.pending_dialog = None;
        let bytes = self.save_bytes(&with_ext, file_type);
        if let Some(action) = self.deferred_after_save.take() {
            self.complete_pending_action(action);
        }
        bytes
    }

    /// Completes a pending `Go To` dialog, moving the caret and clearing `pending_dialog`.
    pub fn submit_goto_dialog(&mut self, input: &str) -> Result<(), String> {
        let res = self.goto_line_from_str(input);
        if res.is_ok() {
            self.pending_dialog = None;
        }
        res
    }

    /// Executes a Find Next submission from the Find dialog.
    pub fn submit_find_next(&mut self, query: &str, case_sensitive: bool, reverse: bool) -> bool {
        self.find_replace.search = query.to_string();
        self.find_replace.case_sensitive = case_sensitive;
        self.find_replace.reverse = reverse;
        self.search(false)
    }

    /// Executes a Replace or Replace All submission from the Replace dialog.
    pub fn submit_replace(
        &mut self,
        query: &str,
        replacement: &str,
        case_sensitive: bool,
        replace_all: bool,
    ) -> usize {
        self.find_replace.search = query.to_string();
        self.find_replace.replace = replacement.to_string();
        self.find_replace.case_sensitive = case_sensitive;
        self.find_replace.reverse = false;
        if replace_all {
            self.replace_all()
        } else if self.replace_next() {
            1
        } else {
            0
        }
    }

    fn complete_pending_action(&mut self, action: PendingAction) {
        match action {
            PendingAction::Close => {
                self.closed = true;
            }
            PendingAction::New => {
                self.new_document(false);
            }
            PendingAction::Open => {
                self.pending_dialog = Some(DialogRequest::OpenFile);
            }
        }
    }

    /// Resets the editor to a fresh Untitled buffer (`npfile.c:New`).
    // PORT-REF: notepad.exe:npfile.c:New
    pub fn new_document(&mut self, check: bool) -> bool {
        if check && !self.check_save(PendingAction::New) {
            return false;
        }
        self.text.clear();
        self.sel_start = 0;
        self.sel_end = 0;
        self.sel_anchor = 0;
        self.caret_pos = 0;
        self.is_dragging = false;
        self.scroll_x = 0;
        self.scroll_y = 0;
        self.modified = false;
        self.untitled = true;
        self.file_name = load_string(IDS_UNTITLED).to_string();
        self.opened_as = NpFileType::FtAnsi;
        self.save_as = NpFileType::FtAnsi;
        self.undo_buffer = None;
        self.select_all_grayed = false;
        self.find_replace.search.clear();
        let untitled = self.file_name.clone();
        self.set_title(&untitled);
        self.update_status_bar(true);
        true
    }

    /// Toggles Word Wrap (`M_WW`).
    /// Exact NT 5.1 behavior: enabling Word Wrap remembers `last_status_bar = status_bar`,
    /// hides and disables Status Bar; disabling Word Wrap re-enables Status Bar and restores
    /// its previous visibility.
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn toggle_word_wrap(&mut self) {
        self.word_wrap = !self.word_wrap;
        if self.word_wrap {
            self.scroll_x = 0;
            self.last_status_bar = self.status_bar;
            if self.status_bar {
                self.toggle_status_bar();
            }
            self.status_bar_enabled = false;
        } else {
            self.status_bar_enabled = true;
            if self.last_status_bar {
                self.toggle_status_bar();
            }
        }
    }

    /// Toggles Status Bar visibility (`M_STATUSBAR`).
    /// Enabling Status Bar is only allowed when Word Wrap is disabled.
    // PORT-REF: notepad.exe:notepad.c:NPCommand
    pub fn toggle_status_bar(&mut self) {
        if self.status_bar {
            self.status_bar = false;
        } else if !self.word_wrap {
            self.status_bar = true;
            self.update_status_bar(true);
        }
    }

    /// Computes enabled/checked menu states matching `notepad.c:NpResetMenu`.
    // PORT-REF: notepad.exe:notepad.c:NpResetMenu
    pub fn reset_menu(&self) -> MenuEnableState {
        let has_sel = self.sel_start != self.sel_end;
        let select_all_enabled = !(self.select_all_grayed && has_sel);
        MenuEnableState {
            undo_enabled: self.can_undo(),
            cut_enabled: has_sel,
            copy_enabled: has_sel,
            paste_enabled: self.clipboard.is_some(),
            clear_enabled: has_sel,
            select_all_enabled,
            goto_enabled: !self.word_wrap,
            word_wrap_checked: self.word_wrap,
            status_bar_checked: self.status_bar,
            status_bar_enabled: self.status_bar_enabled && !self.word_wrap,
        }
    }

    /// Truncates search/replace strings to `CCHKEYMAX - 1` characters, matching `notepad.h`.
    pub fn set_search_string(&mut self, query: &str) {
        self.find_replace.search = query.chars().take(CCHKEYMAX - 1).collect();
    }

    pub fn set_replace_string(&mut self, replacement: &str) {
        self.find_replace.replace = replacement.chars().take(CCHKEYMAX - 1).collect();
    }

    fn raise_alert(&mut self, caption: &str, message: &str) {
        self.last_alert = Some((caption.to_string(), message.to_string()));
        self.pending_dialog = Some(DialogRequest::Alert {
            caption: caption.to_string(),
            message: message.to_string(),
        });
    }
}
