//! `comdlg32.dll` Common Dialogs.
//!
//! Implements `OpenFileName` filter parsing and wildcard matching,
//! `GetOpenFileName`/`GetSaveFileName` dialog state, `ChooseColor` (16 custom
//! colors + RGB), `ChooseFont` (`LOGFONT` + point size), and `FindReplaceText`
//! (`FINDMSGSTRING`).

use super::{ColorRef, Hwnd, rgb};

// -----------------------------------------------------------------------------
// Win32 Common Dialog constants
// -----------------------------------------------------------------------------

pub const OFN_READONLY: u32 = 0x0000_0001;
pub const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
pub const OFN_HIDEREADONLY: u32 = 0x0000_0004;
pub const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
pub const OFN_ALLOWMULTISELECT: u32 = 0x0000_0200;
pub const OFN_EXTENSIONDIFFERENT: u32 = 0x0000_0400;
pub const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
pub const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
pub const OFN_CREATEPROMPT: u32 = 0x0000_2000;
pub const OFN_EXPLORER: u32 = 0x0008_0000;

pub const CC_RGBINIT: u32 = 0x0000_0001;
pub const CC_FULLOPEN: u32 = 0x0000_0002;
pub const CC_PREVENTFULLOPEN: u32 = 0x0000_0004;
pub const CC_SOLIDCOLOR: u32 = 0x0000_0080;
pub const CC_ANYCOLOR: u32 = 0x0000_0100;

pub const CF_SCREENFONTS: u32 = 0x0000_0001;
pub const CF_INITTOLOGFONTSTRUCT: u32 = 0x0000_0040;
pub const CF_EFFECTS: u32 = 0x0000_0100;
pub const CF_FIXEDPITCHONLY: u32 = 0x0000_4000;
pub const CF_LIMITSIZE: u32 = 0x0000_2000;

pub const FINDMSGSTRING: &str = "commdlg_FindReplace";

pub const FR_DOWN: u32 = 0x0000_0001;
pub const FR_WHOLEWORD: u32 = 0x0000_0002;
pub const FR_MATCHCASE: u32 = 0x0000_0004;
pub const FR_FINDNEXT: u32 = 0x0000_0008;
pub const FR_REPLACE: u32 = 0x0000_0010;
pub const FR_REPLACEALL: u32 = 0x0000_0020;
pub const FR_DIALOGTERM: u32 = 0x0000_0040;

/// Extended error codes returned by `CommDlgExtendedError`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(u32)]
pub enum CommDlgError {
    #[default]
    None = 0,
    StructSize = 0x0001,
    Initialization = 0x0002,
    NoFonts = 0x2002,
    InvalidFilename = 0x3002,
    BufferTooSmall = 0x3003,
    DialogFailure = 0xFFFF,
}

// -----------------------------------------------------------------------------
// OpenFileName filter parser & wildcard matcher
// -----------------------------------------------------------------------------

/// A single filter entry from an `OPENFILENAME.lpstrFilter` string.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFilter {
    pub description: String,
    pub patterns: Vec<String>,
}

/// Parses a Win32 double-NUL-terminated filter string such as
/// `"Text Files\0*.txt\0All Files\0*.*\0\0"`.
pub fn parse_filter_string(raw: &str) -> Vec<FileFilter> {
    let mut parts = Vec::new();
    for segment in raw.split('\0') {
        if segment.is_empty() {
            // Double NUL terminates the filter table.
            break;
        }
        parts.push(segment);
    }
    let mut filters = Vec::new();
    let mut iter = parts.into_iter();
    while let (Some(desc), Some(spec)) = (iter.next(), iter.next()) {
        let patterns = spec
            .split(';')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(ToString::to_string)
            .collect();
        filters.push(FileFilter {
            description: desc.to_string(),
            patterns,
        });
    }
    filters
}

/// Case-insensitive Windows filename wildcard matcher supporting `*` and `?`.
///
/// Matches Windows behavior where `*.*` matches any filename, including names
/// without a dot.
pub fn match_wildcard(pattern: &str, filename: &str) -> bool {
    // Strip directory prefix if the caller passed a full path.
    let base = filename
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(filename);

    if pattern == "*" || pattern == "*.*" {
        return !base.is_empty();
    }

    let p: Vec<char> = pattern.chars().map(|c| c.to_ascii_lowercase()).collect();
    let s: Vec<char> = base.chars().map(|c| c.to_ascii_lowercase()).collect();
    let (mut pi, mut si) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_si: usize = 0;

    while si < s.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            pi += 1;
            star_si = si;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_si += 1;
            si = star_si;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Returns `true` if `filename` matches at least one pattern in `filter`.
pub fn matches_filter(filter: &FileFilter, filename: &str) -> bool {
    filter
        .patterns
        .iter()
        .any(|pat| match_wildcard(pat, filename))
}

// -----------------------------------------------------------------------------
// GetOpenFileName / GetSaveFileName state
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileDialogKind {
    Open,
    Save,
}

/// Rust representation of `OPENFILENAME`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFileNameRequest {
    pub hwnd_owner: Hwnd,
    pub filters: Vec<FileFilter>,
    /// 1-based index into `filters`, matching `OPENFILENAME.nFilterIndex`.
    pub filter_index: usize,
    pub initial_file: String,
    pub initial_dir: String,
    pub title: String,
    pub default_ext: String,
    pub flags: u32,
    pub max_file_len: usize,
}

impl Default for OpenFileNameRequest {
    fn default() -> Self {
        Self {
            hwnd_owner: 0,
            filters: Vec::new(),
            filter_index: 1,
            initial_file: String::new(),
            initial_dir: "C:\\".to_string(),
            title: String::new(),
            default_ext: String::new(),
            flags: OFN_EXPLORER,
            max_file_len: 260,
        }
    }
}

/// Output populated when `GetOpenFileName` / `GetSaveFileName` succeeds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFileNameResult {
    /// Selected paths (1 entry for single-select, 1+ for `OFN_ALLOWMULTISELECT`).
    pub paths: Vec<String>,
    /// 1-based active filter index chosen by the user.
    pub filter_index: usize,
    /// Character offset of the filename portion in `paths[0]`.
    pub file_offset: usize,
    /// Character offset of the file extension in `paths[0]` (0 if none).
    pub file_extension: usize,
    /// Updated `OPENFILENAME.Flags` (e.g. `OFN_EXTENSIONDIFFERENT`).
    pub flags: u32,
}

/// Interactive state machine for an active Open or Save file dialog.
#[derive(Debug, Clone)]
pub struct FileDialogState {
    pub kind: FileDialogKind,
    pub request: OpenFileNameRequest,
    pub current_dir: String,
    pub file_name_input: String,
    pub active_filter_index: usize,
    pub selected_files: Vec<String>,
}

impl FileDialogState {
    pub fn new(kind: FileDialogKind, request: OpenFileNameRequest) -> Self {
        let current_dir = if request.initial_dir.is_empty() {
            "C:\\".to_string()
        } else {
            request.initial_dir.clone()
        };
        let active_filter_index = if request.filters.is_empty() {
            0
        } else {
            request.filter_index.clamp(1, request.filters.len())
        };
        let file_name_input = request.initial_file.clone();
        Self {
            kind,
            request,
            current_dir,
            file_name_input,
            active_filter_index,
            selected_files: Vec::new(),
        }
    }

    /// Filters a directory listing using the currently selected filter.
    pub fn filter_entries<'a>(&self, entries: &'a [&str]) -> Vec<&'a str> {
        if self.active_filter_index == 0 {
            return entries.to_vec();
        }
        let Some(filter) = self.request.filters.get(self.active_filter_index - 1) else {
            return entries.to_vec();
        };
        entries
            .iter()
            .copied()
            .filter(|name| matches_filter(filter, name))
            .collect()
    }

    /// Finalizes a selection, applying `default_ext` on Save if no extension is present,
    /// and computing `file_offset`, `file_extension`, and `OFN_EXTENSIONDIFFERENT`.
    pub fn confirm(&self, chosen_paths: Vec<String>) -> Result<OpenFileNameResult, CommDlgError> {
        if chosen_paths.is_empty() {
            return Err(CommDlgError::InvalidFilename);
        }
        let mut normalized = Vec::with_capacity(chosen_paths.len());
        for raw in chosen_paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(CommDlgError::InvalidFilename);
            }
            let mut path = if trimmed.contains('\\') || trimmed.contains('/') || trimmed.contains(':') {
                trimmed.to_string()
            } else if self.current_dir.ends_with('\\') || self.current_dir.ends_with('/') {
                format!("{}{}", self.current_dir, trimmed)
            } else {
                format!("{}\\{}", self.current_dir, trimmed)
            };

            if self.kind == FileDialogKind::Save && !self.request.default_ext.is_empty() {
                let file_part = path.rsplit(['\\', '/']).next().unwrap_or("");
                if !file_part.contains('.') {
                    let ext = self.request.default_ext.trim_start_matches('.');
                    if !ext.is_empty() {
                        path.push('.');
                        path.push_str(ext);
                    }
                }
            }
            normalized.push(path);
        }

        let first = &normalized[0];
        if first.len() + 1 > self.request.max_file_len {
            return Err(CommDlgError::BufferTooSmall);
        }

        let file_offset = first
            .rfind(['\\', '/'])
            .map_or(0, |pos| pos + 1);
        let file_part = &first[file_offset..];
        let file_extension = file_part
            .rfind('.')
            .map_or(0, |dot| file_offset + dot + 1);

        let mut flags = self.request.flags;
        if !self.request.default_ext.is_empty() {
            let expected = self.request.default_ext.trim_start_matches('.');
            let actual = if file_extension > 0 {
                &first[file_extension..]
            } else {
                ""
            };
            if !actual.eq_ignore_ascii_case(expected) {
                flags |= OFN_EXTENSIONDIFFERENT;
            }
        }

        Ok(OpenFileNameResult {
            paths: normalized,
            filter_index: self.active_filter_index,
            file_offset,
            file_extension,
            flags,
        })
    }
}

// -----------------------------------------------------------------------------
// ChooseColor
// -----------------------------------------------------------------------------

/// State for `ChooseColorA` / `ChooseColorW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseColorState {
    pub hwnd_owner: Hwnd,
    pub rgb_result: ColorRef,
    pub custom_colors: [ColorRef; 16],
    pub flags: u32,
}

impl Default for ChooseColorState {
    fn default() -> Self {
        Self {
            hwnd_owner: 0,
            rgb_result: rgb(0, 0, 0),
            custom_colors: [rgb(255, 255, 255); 16],
            flags: CC_ANYCOLOR,
        }
    }
}

impl ChooseColorState {
    pub fn new(initial: ColorRef, custom_colors: [ColorRef; 16], flags: u32) -> Self {
        let rgb_result = if (flags & CC_RGBINIT) != 0 {
            initial
        } else {
            rgb(0, 0, 0)
        };
        Self {
            hwnd_owner: 0,
            rgb_result,
            custom_colors,
            flags,
        }
    }

    pub fn set_custom_color(&mut self, slot: usize, color: ColorRef) -> bool {
        if let Some(entry) = self.custom_colors.get_mut(slot) {
            *entry = color & 0x00FF_FFFF;
            true
        } else {
            false
        }
    }

    pub fn select_color(&mut self, color: ColorRef) {
        self.rgb_result = color & 0x00FF_FFFF;
    }
}

// -----------------------------------------------------------------------------
// ChooseFont (`LOGFONT` + point size)
// -----------------------------------------------------------------------------

/// Rust representation of Win32 `LOGFONT`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogFont {
    pub lf_height: i32,
    pub lf_width: i32,
    pub lf_escapement: i32,
    pub lf_orientation: i32,
    pub lf_weight: i32,
    pub lf_italic: bool,
    pub lf_underline: bool,
    pub lf_strike_out: bool,
    pub lf_char_set: u8,
    pub lf_out_precision: u8,
    pub lf_clip_precision: u8,
    pub lf_quality: u8,
    pub lf_pitch_and_family: u8,
    pub lf_face_name: String,
}

impl Default for LogFont {
    fn default() -> Self {
        Self {
            lf_height: -13,
            lf_width: 0,
            lf_escapement: 0,
            lf_orientation: 0,
            lf_weight: 400, // FW_NORMAL
            lf_italic: false,
            lf_underline: false,
            lf_strike_out: false,
            lf_char_set: 1, // DEFAULT_CHARSET
            lf_out_precision: 0,
            lf_clip_precision: 0,
            lf_quality: 0,
            lf_pitch_and_family: 0,
            lf_face_name: "MS Shell Dlg".to_string(),
        }
    }
}

impl LogFont {
    /// Converts a point size in 1/10th-point units (e.g. `120` for 12 pt) into a
    /// negative `lfHeight` at the given DPI (typically 96).
    pub fn point_size_to_lf_height(point_size_tenths: i32, dpi: i32) -> i32 {
        let dpi = dpi.max(1);
        -((point_size_tenths * dpi + 360) / 720)
    }

    /// Converts a `lfHeight` into 1/10th-point units at the given DPI (typically 96).
    pub fn lf_height_to_point_size(lf_height: i32, dpi: i32) -> i32 {
        let dpi = dpi.max(1);
        (lf_height.abs() * 720 + dpi / 2) / dpi
    }
}

/// State for `ChooseFontA` / `ChooseFontW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseFontState {
    pub hwnd_owner: Hwnd,
    pub log_font: LogFont,
    /// Point size in 1/10th-point units (e.g. `100` = 10pt).
    pub point_size: i32,
    pub flags: u32,
    pub rgb_colors: ColorRef,
    pub size_min: i32,
    pub size_max: i32,
    pub dpi: i32,
}

impl Default for ChooseFontState {
    fn default() -> Self {
        Self {
            hwnd_owner: 0,
            log_font: LogFont::default(),
            point_size: 100,
            flags: CF_SCREENFONTS,
            rgb_colors: rgb(0, 0, 0),
            size_min: 6,
            size_max: 72,
            dpi: 96,
        }
    }
}

impl ChooseFontState {
    pub fn set_font(&mut self, face_name: impl Into<String>, point_size_pt: i32, weight: i32) {
        let clamped_pt = if (self.flags & CF_LIMITSIZE) != 0 {
            point_size_pt.clamp(self.size_min, self.size_max)
        } else {
            point_size_pt.max(1)
        };
        self.point_size = clamped_pt * 10;
        self.log_font.lf_face_name = face_name.into();
        self.log_font.lf_weight = weight;
        self.log_font.lf_height = LogFont::point_size_to_lf_height(self.point_size, self.dpi);
    }
}

// -----------------------------------------------------------------------------
// FindReplaceText (`FINDMSGSTRING`)
// -----------------------------------------------------------------------------

/// Result of a find or replace operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindReplaceResult {
    pub found: bool,
    pub match_start: usize,
    pub match_end: usize,
    pub replaced_count: usize,
    pub text: String,
}

/// State for `FindTextA/W` and `ReplaceTextA/W` (`FINDREPLACE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindReplaceState {
    pub hwnd_owner: Hwnd,
    pub flags: u32,
    pub find_what: String,
    pub replace_with: String,
    pub message_id: u32,
}

impl Default for FindReplaceState {
    fn default() -> Self {
        Self {
            hwnd_owner: 0,
            flags: FR_DOWN,
            find_what: String::new(),
            replace_with: String::new(),
            message_id: 0xC100,
        }
    }
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_whole_word_match(haystack: &str, start: usize, end: usize) -> bool {
    let bytes = haystack.as_bytes();
    let left_ok = start == 0 || !is_word_byte(bytes[start - 1]);
    let right_ok = end >= bytes.len() || !is_word_byte(bytes[end]);
    left_ok && right_ok
}

impl FindReplaceState {
    pub fn match_case(&self) -> bool {
        (self.flags & FR_MATCHCASE) != 0
    }

    pub fn whole_word(&self) -> bool {
        (self.flags & FR_WHOLEWORD) != 0
    }

    pub fn search_down(&self) -> bool {
        (self.flags & FR_DOWN) != 0
    }

    /// Finds the next occurrence starting from `cursor` (byte offset), respecting
    /// `FR_DOWN`, `FR_MATCHCASE`, and `FR_WHOLEWORD`.
    pub fn find_next(&self, haystack: &str, cursor: usize) -> Option<(usize, usize)> {
        if self.find_what.is_empty() {
            return None;
        }
        let cursor = cursor.min(haystack.len());
        let (hay_cmp, needle_cmp) = if self.match_case() {
            (haystack.to_string(), self.find_what.clone())
        } else {
            (haystack.to_ascii_lowercase(), self.find_what.to_ascii_lowercase())
        };
        let nlen = needle_cmp.len();

        if self.search_down() {
            let mut offset = cursor;
            while offset + nlen <= hay_cmp.len() {
                if let Some(rel) = hay_cmp[offset..].find(&needle_cmp) {
                    let start = offset + rel;
                    let end = start + nlen;
                    if !self.whole_word() || is_whole_word_match(haystack, start, end) {
                        return Some((start, end));
                    }
                    offset = start + 1;
                } else {
                    break;
                }
            }
            None
        } else {
            let mut limit = cursor;
            while limit >= nlen {
                if let Some(start) = hay_cmp[..limit].rfind(&needle_cmp) {
                    let end = start + nlen;
                    if !self.whole_word() || is_whole_word_match(haystack, start, end) {
                        return Some((start, end));
                    }
                    if start == 0 {
                        break;
                    }
                    limit = start;
                } else {
                    break;
                }
            }
            None
        }
    }

    /// Replaces the next match from `cursor`.
    pub fn replace_once(&self, haystack: &str, cursor: usize) -> FindReplaceResult {
        if let Some((start, end)) = self.find_next(haystack, cursor) {
            let mut out = String::with_capacity(haystack.len() + self.replace_with.len());
            out.push_str(&haystack[..start]);
            out.push_str(&self.replace_with);
            out.push_str(&haystack[end..]);
            FindReplaceResult {
                found: true,
                match_start: start,
                match_end: start + self.replace_with.len(),
                replaced_count: 1,
                text: out,
            }
        } else {
            FindReplaceResult {
                found: false,
                match_start: 0,
                match_end: 0,
                replaced_count: 0,
                text: haystack.to_string(),
            }
        }
    }

    /// Replaces every matching occurrence from start to end.
    pub fn replace_all(&self, haystack: &str) -> FindReplaceResult {
        if self.find_what.is_empty() {
            return FindReplaceResult {
                found: false,
                match_start: 0,
                match_end: 0,
                replaced_count: 0,
                text: haystack.to_string(),
            };
        }
        let mut forward = self.clone();
        forward.flags |= FR_DOWN;
        let mut out = String::with_capacity(haystack.len());
        let mut pos = 0usize;
        let mut count = 0usize;
        let mut last_start = 0usize;
        let mut last_end = 0usize;

        while let Some((start, end)) = forward.find_next(haystack, pos) {
            out.push_str(&haystack[pos..start]);
            last_start = out.len();
            out.push_str(&self.replace_with);
            last_end = out.len();
            pos = end;
            count += 1;
        }
        out.push_str(&haystack[pos..]);
        FindReplaceResult {
            found: count > 0,
            match_start: last_start,
            match_end: last_end,
            replaced_count: count,
            text: out,
        }
    }
}

// -----------------------------------------------------------------------------
// CommonDialogs Coordinator
// -----------------------------------------------------------------------------

/// Top-level `comdlg32.dll` coordinator holding dialog state and `CommDlgExtendedError`.
#[derive(Debug, Clone)]
pub struct CommonDialogs {
    pub last_error: CommDlgError,
    pub find_msg_id: u32,
    pub custom_colors: [ColorRef; 16],
    pub active_find_replace: Option<FindReplaceState>,
}

impl Default for CommonDialogs {
    fn default() -> Self {
        Self {
            last_error: CommDlgError::None,
            find_msg_id: 0xC100,
            custom_colors: [rgb(255, 255, 255); 16],
            active_find_replace: None,
        }
    }
}

impl CommonDialogs {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn comm_dlg_extended_error(&self) -> u32 {
        self.last_error as u32
    }

    /// Runs `GetOpenFileName` with a caller-provided selection callback.
    pub fn get_open_file_name<F>(
        &mut self,
        request: OpenFileNameRequest,
        picker: F,
    ) -> Option<OpenFileNameResult>
    where
        F: FnOnce(&mut FileDialogState) -> Option<Vec<String>>,
    {
        self.last_error = CommDlgError::None;
        let mut state = FileDialogState::new(FileDialogKind::Open, request);
        let chosen = picker(&mut state)?;
        match state.confirm(chosen) {
            Ok(res) => Some(res),
            Err(err) => {
                self.last_error = err;
                None
            }
        }
    }

    /// Runs `GetSaveFileName` with a caller-provided selection callback.
    pub fn get_save_file_name<F>(
        &mut self,
        request: OpenFileNameRequest,
        picker: F,
    ) -> Option<OpenFileNameResult>
    where
        F: FnOnce(&mut FileDialogState) -> Option<Vec<String>>,
    {
        self.last_error = CommDlgError::None;
        let mut state = FileDialogState::new(FileDialogKind::Save, request);
        let chosen = picker(&mut state)?;
        match state.confirm(chosen) {
            Ok(res) => Some(res),
            Err(err) => {
                self.last_error = err;
                None
            }
        }
    }

    /// Runs `ChooseColor` and persists updated custom colors.
    pub fn choose_color<F>(
        &mut self,
        initial: ColorRef,
        flags: u32,
        picker: F,
    ) -> Option<ChooseColorState>
    where
        F: FnOnce(&mut ChooseColorState) -> bool,
    {
        self.last_error = CommDlgError::None;
        let mut state = ChooseColorState::new(initial, self.custom_colors, flags);
        if picker(&mut state) {
            self.custom_colors = state.custom_colors;
            Some(state)
        } else {
            None
        }
    }

    /// Runs `ChooseFont`.
    pub fn choose_font<F>(
        &mut self,
        mut state: ChooseFontState,
        picker: F,
    ) -> Option<ChooseFontState>
    where
        F: FnOnce(&mut ChooseFontState) -> bool,
    {
        self.last_error = CommDlgError::None;
        if picker(&mut state) {
            Some(state)
        } else {
            None
        }
    }

    /// Opens a modeless `FindText` / `ReplaceText` session.
    pub fn open_find_replace(&mut self, mut state: FindReplaceState) -> u32 {
        state.message_id = self.find_msg_id;
        self.active_find_replace = Some(state);
        self.find_msg_id
    }
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_parser_and_wildcard_matching() {
        let raw = "Text Files\0*.txt;*.log\0All Files\0*.*\0\0";
        let filters = parse_filter_string(raw);
        assert_eq!(filters.len(), 2);
        assert_eq!(filters[0].description, "Text Files");
        assert_eq!(filters[0].patterns, vec!["*.txt", "*.log"]);
        assert_eq!(filters[1].description, "All Files");
        assert_eq!(filters[1].patterns, vec!["*.*"]);

        assert!(matches_filter(&filters[0], "NOTES.TXT"));
        assert!(matches_filter(&filters[0], "C:\\Logs\\boot.log"));
        assert!(!matches_filter(&filters[0], "image.png"));
        assert!(matches_filter(&filters[1], "Makefile"));
        assert!(match_wildcard("file_?.dat", "FILE_7.DAT"));
        assert!(!match_wildcard("file_?.dat", "file_12.dat"));
    }

    #[test]
    fn open_and_save_file_name_dialogs() {
        let mut dlg = CommonDialogs::new();
        let req = OpenFileNameRequest {
            filters: parse_filter_string("Text Files\0*.txt\0All Files\0*.*\0\0"),
            filter_index: 1,
            initial_dir: "C:\\Users\\vida".to_string(),
            default_ext: "txt".to_string(),
            ..OpenFileNameRequest::default()
        };

        let saved = dlg
            .get_save_file_name(req.clone(), |state| {
                assert_eq!(
                    state.filter_entries(&["a.txt", "b.exe", "c.TXT"]),
                    vec!["a.txt", "c.TXT"]
                );
                Some(vec!["notes".to_string()])
            })
            .unwrap();
        assert_eq!(saved.paths, vec!["C:\\Users\\vida\\notes.txt"]);
        assert_eq!(&saved.paths[0][saved.file_offset..], "notes.txt");
        assert_eq!(&saved.paths[0][saved.file_extension..], "txt");
        assert_eq!(saved.flags & OFN_EXTENSIONDIFFERENT, 0);

        let opened = dlg
            .get_open_file_name(req, |_| Some(vec!["C:\\Docs\\report.md".to_string()]))
            .unwrap();
        assert_ne!(opened.flags & OFN_EXTENSIONDIFFERENT, 0);
    }

    #[test]
    fn choose_color_and_choose_font() {
        let mut dlg = CommonDialogs::new();
        let color = dlg
            .choose_color(rgb(10, 20, 30), CC_RGBINIT, |st| {
                assert_eq!(st.rgb_result, rgb(10, 20, 30));
                assert!(st.set_custom_color(3, rgb(255, 0, 128)));
                st.select_color(rgb(255, 0, 128));
                true
            })
            .unwrap();
        assert_eq!(color.rgb_result, rgb(255, 0, 128));
        assert_eq!(dlg.custom_colors[3], rgb(255, 0, 128));

        let mut cf = ChooseFontState::default();
        cf.flags |= CF_LIMITSIZE;
        cf.size_min = 8;
        cf.size_max = 24;
        let chosen = dlg
            .choose_font(cf, |st| {
                st.set_font("Consolas", 36, 700); // clamped to 24pt
                true
            })
            .unwrap();
        assert_eq!(chosen.point_size, 240);
        assert_eq!(chosen.log_font.lf_face_name, "Consolas");
        assert_eq!(chosen.log_font.lf_height, -32);
        assert_eq!(LogFont::lf_height_to_point_size(-32, 96), 240);
    }

    #[test]
    fn find_and_replace_text() {
        let mut fr = FindReplaceState {
            flags: FR_DOWN | FR_WHOLEWORD,
            find_what: "cat".to_string(),
            replace_with: "fox".to_string(),
            ..FindReplaceState::default()
        };
        let text = "The catalog has a Cat and another cat.";
        let m1 = fr.find_next(text, 0).unwrap();
        assert_eq!(&text[m1.0..m1.1], "Cat");

        // Backward search from end.
        fr.flags &= !FR_DOWN;
        let m_back = fr.find_next(text, text.len()).unwrap();
        assert_eq!(&text[m_back.0..m_back.1], "cat");
        assert_eq!(m_back.0, 34);

        let all = fr.replace_all(text);
        assert_eq!(all.replaced_count, 2);
        assert_eq!(all.text, "The catalog has a fox and another fox.");
    }
}
