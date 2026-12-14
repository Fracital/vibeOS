//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/notepad_xp_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) Notepad (`NOTEPAD.EXE`, 69120 bytes,
//! x86, PE entry RVA `0x739D`), modeling:
//! - Exact NT 5.1 Win32 messages, menu command IDs (Menu 1), dialog IDs,
//!   control IDs, edit styles, and CommDlg Find/Replace flags
//! - `NPWndProc` message dispatch and `NPCommand` / `NPInitMenuPopup`
//! - Single-level toggle undo, selection, clipboard, BOM detection, and `.LOG`
//! - Find, FindNext, Replace, and ReplaceAll (`FR_DOWN`, `FR_MATCHCASE`, no wrap)
//! - GoTo Line (1-based line navigation, disabled during Word Wrap)
//! - Word Wrap toggle (style recreation, status bar suppression, visual wrap)
//! - Page Setup header/footer token expansion (`&f`, `&p`, `&d`, `&t`, `&l`, `&c`, `&r`, `&&`)

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* PE metadata and window class constants                                    */
/* ------------------------------------------------------------------------- */

pub const NP_PE_FILE_NAME: &str = "NOTEPAD.EXE";
pub const NP_PE_IMAGE_BYTES: u32 = 69_120;
pub const NP_PE_ENTRY_RVA: u32 = 0x739D;
pub const NP_CLASS_MAIN: &str = "Notepad";
pub const NP_CLASS_EDIT: &str = "Edit";
pub const NP_CLASS_STATUSBAR: &str = "msctls_statusbar32";
pub const NP_UNTITLED_NAME: &str = "Untitled";
pub const NP_DEFAULT_HEADER: &str = "&f";
pub const NP_DEFAULT_FOOTER: &str = "Page &p";

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUERYENDSESSION: u32 = 0x0011;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_DROPFILES: u32 = 0x0233;
pub const WM_CUT: u32 = 0x0300;
pub const WM_COPY: u32 = 0x0301;
pub const WM_PASTE: u32 = 0x0302;
pub const WM_CLEAR: u32 = 0x0303;
pub const WM_UNDO: u32 = 0x0304;
pub const WM_USER: u32 = 0x0400;
pub const WM_FINDMSGSTRING: u32 = 0xC001;

/* ------------------------------------------------------------------------- */
/* Win32 virtual key constants                                               */
/* ------------------------------------------------------------------------- */

pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_F3: u32 = 0x72;
pub const VK_F5: u32 = 0x74;

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 NOTEPAD.EXE menu command IDs (RT_MENU resource 1)        */
/* ------------------------------------------------------------------------- */

pub const ID_FILE_NEW: u32 = 1;
pub const ID_FILE_OPEN: u32 = 2;
pub const ID_FILE_SAVE: u32 = 3;
pub const ID_FILE_SAVEAS: u32 = 4;
pub const ID_FILE_PAGESETUP: u32 = 5;
pub const ID_FILE_PRINT: u32 = 6;
pub const ID_FILE_EXIT: u32 = 7;

pub const ID_EDIT_UNDO: u32 = 16;
pub const ID_EDIT_FIND: u32 = 21;
pub const ID_EDIT_FINDNEXT: u32 = 22;
pub const ID_EDIT_REPLACE: u32 = 23;
pub const ID_EDIT_GOTO: u32 = 24;
pub const ID_EDIT_SELECTALL: u32 = 25;
pub const ID_EDIT_TIMEDATE: u32 = 26;
pub const ID_EDIT_CUT: u32 = 768;
pub const ID_EDIT_COPY: u32 = 769;
pub const ID_EDIT_PASTE: u32 = 770;
pub const ID_EDIT_DELETE: u32 = 771;

pub const ID_VIEW_STATUSBAR: u32 = 27;

pub const ID_FORMAT_WORDWRAP: u32 = 32;
pub const ID_FORMAT_FONT: u32 = 33;

pub const ID_HELP_TOPICS: u32 = 64;
pub const ID_HELP_ABOUT: u32 = 65;

/* ------------------------------------------------------------------------- */
/* Child control IDs, dialog resource IDs, and dialog control IDs            */
/* ------------------------------------------------------------------------- */

pub const ID_EDIT: u32 = 15;
pub const ID_STATUSBAR: u32 = 1025;

pub const IDD_PRINT_ABORT: u32 = 11;
pub const IDD_PAGE_SETUP: u32 = 12;
pub const IDD_GOTO: u32 = 14;

pub const IDC_PRINT_FILE: u32 = 20;
pub const IDC_PRINT_PAGE: u32 = 21;
pub const IDC_HEADER_EDIT: u32 = 30;
pub const IDC_FOOTER_EDIT: u32 = 31;
pub const IDC_ENCODING_COMBO: u32 = 257;
pub const IDC_GOTO_LINE_EDIT: u32 = 258;
pub const IDC_MARGIN_LEFT: u32 = 1155;
pub const IDC_MARGIN_TOP: u32 = 1156;
pub const IDC_MARGIN_RIGHT: u32 = 1157;
pub const IDC_MARGIN_BOTTOM: u32 = 1158;
pub const IDC_ORIENT_PORTRAIT: u32 = 1056;
pub const IDC_ORIENT_LANDSCAPE: u32 = 1057;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;

/* ------------------------------------------------------------------------- */
/* Edit control notification codes and window styles                         */
/* ------------------------------------------------------------------------- */

pub const EN_CHANGE: u32 = 0x0300;
pub const EN_UPDATE: u32 = 0x0400;
pub const EN_ERRSPACE: u32 = 0x0500;
pub const EN_MAXTEXT: u32 = 0x0501;

pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_HSCROLL: u32 = 0x0010_0000;
pub const ES_MULTILINE: u32 = 0x0004;
pub const ES_AUTOVSCROLL: u32 = 0x0040;
pub const ES_AUTOHSCROLL: u32 = 0x0080;
pub const ES_NOHIDESEL: u32 = 0x0100;
pub const SBARS_SIZEGRIP: u32 = 0x0100;

/* ------------------------------------------------------------------------- */
/* CommDlg Find/Replace flags (FR_*)                                         */
/* ------------------------------------------------------------------------- */

pub const FR_DOWN: u32 = 0x0000_0001;
pub const FR_WHOLEWORD: u32 = 0x0000_0002;
pub const FR_MATCHCASE: u32 = 0x0000_0004;
pub const FR_FINDNEXT: u32 = 0x0000_0008;
pub const FR_REPLACE: u32 = 0x0000_0010;
pub const FR_REPLACEALL: u32 = 0x0000_0020;
pub const FR_DIALOGTERM: u32 = 0x0000_0040;

/* ------------------------------------------------------------------------- */
/* Menu popup indices and menu state flags                                   */
/* ------------------------------------------------------------------------- */

pub const NP_MENU_FILE: u32 = 0;
pub const NP_MENU_EDIT: u32 = 1;
pub const NP_MENU_FORMAT: u32 = 2;
pub const NP_MENU_VIEW: u32 = 3;
pub const NP_MENU_HELP: u32 = 4;

pub const NP_MF_ENABLED: u32 = 0x0000;
pub const NP_MF_GRAYED: u32 = 0x0001;
pub const NP_MF_CHECKED: u32 = 0x0008;

/* ------------------------------------------------------------------------- */
/* Layout and buffer limits                                                  */
/* ------------------------------------------------------------------------- */

pub const NP_STATUSBAR_HEIGHT: i32 = 20;
pub const NP_MAX_TEXT: usize = 65_536;
pub const NP_MAX_FIND: usize = 256;
pub const NP_MAX_PATH: usize = 260;
pub const NP_MAX_TITLE: usize = 300;
pub const NP_MAX_HEADER_FOOTER: usize = 256;
pub const NP_MAX_STATUS_TEXT: usize = 64;
pub const NP_MAX_WRAPPED_LINES: usize = 4096;

pub const NP_DEFAULT_MARGIN_LR: u32 = 750;
pub const NP_DEFAULT_MARGIN_TB: u32 = 1000;

/* ------------------------------------------------------------------------- */
/* Enumerations                                                              */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum NpEncoding {
    Ansi = 0,
    Utf16Le = 1,
    Utf16Be = 2,
    Utf8 = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum NpOrientation {
    Portrait = 1,
    Landscape = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum NpActiveDialog {
    None = 0,
    Find = 1,
    Replace = 2,
    Goto = 3,
    PageSetup = 4,
    Font = 5,
    About = 6,
    SavePrompt = 7,
    Open = 8,
    SaveAs = 9,
    Print = 10,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum NpGotoResult {
    Ok = 0,
    ErrWordWrap = 1,
    ErrRange = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum NpHeaderAlign {
    Left = 0,
    Center = 1,
    Right = 2,
}

/* ------------------------------------------------------------------------- */
/* Structures                                                                */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NpRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NpVisualLine {
    pub start: u32,
    pub length: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NpPageSetup {
    pub header: String,
    pub footer: String,
    pub margin_left: u32,
    pub margin_right: u32,
    pub margin_top: u32,
    pub margin_bottom: u32,
    pub orientation: NpOrientation,
}

impl Default for NpPageSetup {
    fn default() -> Self {
        Self {
            header: NP_DEFAULT_HEADER.to_string(),
            footer: NP_DEFAULT_FOOTER.to_string(),
            margin_left: NP_DEFAULT_MARGIN_LR,
            margin_right: NP_DEFAULT_MARGIN_LR,
            margin_top: NP_DEFAULT_MARGIN_TB,
            margin_bottom: NP_DEFAULT_MARGIN_TB,
            orientation: NpOrientation::Portrait,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NpFormattedBand {
    pub left: String,
    pub center: String,
    pub right: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NpFindReplace {
    pub flags: u32,
    pub find_what: String,
    pub replace_with: String,
}

impl Default for NpFindReplace {
    fn default() -> Self {
        Self {
            flags: FR_DOWN,
            find_what: String::new(),
            replace_with: String::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NpMenuState {
    pub undo_state: u32,
    pub cut_state: u32,
    pub copy_state: u32,
    pub paste_state: u32,
    pub delete_state: u32,
    pub find_state: u32,
    pub findnext_state: u32,
    pub replace_state: u32,
    pub goto_state: u32,
    pub selectall_state: u32,
    pub wordwrap_state: u32,
    pub statusbar_state: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NpState {
    pub text: Vec<u8>,

    pub undo_text: Vec<u8>,
    pub undo_sel_start: u32,
    pub undo_sel_end: u32,
    pub can_undo: bool,

    pub clipboard: Vec<u8>,

    pub sel_start: u32,
    pub sel_end: u32,

    pub file_path: String,
    pub has_file: bool,
    pub dirty: bool,
    pub encoding: NpEncoding,

    pub f_wrap: bool,
    pub f_status: bool,
    pub status_visible: bool,
    pub edit_style: u32,
    pub edit_recreate_count: u32,

    pub client_width: i32,
    pub client_height: i32,
    pub edit_rect: NpRect,
    pub status_rect: NpRect,
    pub active: bool,
    pub edit_focused: bool,
    pub close_requested: bool,
    pub destroyed: bool,
    pub oom_alert: bool,

    pub find: NpFindReplace,
    pub last_search_failed: bool,
    pub last_replace_count: u32,
    pub active_dialog: NpActiveDialog,
    pub pending_save_action: u32,

    pub page_setup: NpPageSetup,
    pub current_date: String,
    pub current_time: String,

    pub window_title: String,
    pub status_text: String,
    pub menu: NpMenuState,
}

impl Default for NpState {
    fn default() -> Self {
        let mut st = Self {
            text: Vec::new(),
            undo_text: Vec::new(),
            undo_sel_start: 0,
            undo_sel_end: 0,
            can_undo: false,
            clipboard: Vec::new(),
            sel_start: 0,
            sel_end: 0,
            file_path: String::new(),
            has_file: false,
            dirty: false,
            encoding: NpEncoding::Ansi,
            f_wrap: false,
            f_status: false,
            status_visible: false,
            edit_style: np_compute_edit_style(false),
            edit_recreate_count: 0,
            client_width: 0,
            client_height: 0,
            edit_rect: NpRect::default(),
            status_rect: NpRect::default(),
            active: false,
            edit_focused: false,
            close_requested: false,
            destroyed: false,
            oom_alert: false,
            find: NpFindReplace::default(),
            last_search_failed: false,
            last_replace_count: 0,
            active_dialog: NpActiveDialog::None,
            pending_save_action: 0,
            page_setup: NpPageSetup::default(),
            current_date: "1/1/2001".to_string(),
            current_time: "12:00 PM".to_string(),
            window_title: String::new(),
            status_text: String::new(),
            menu: NpMenuState::default(),
        };
        np_update_title(&mut st);
        np_update_status_text(&mut st);
        np_update_layout(&mut st);
        st
    }
}

impl NpState {
    pub fn text_str(&self) -> String {
        String::from_utf8_lossy(&self.text).into_owned()
    }
}

/* ------------------------------------------------------------------------- */
/* Small ASCII helpers (1:1 with C11 reference)                              */
/* ------------------------------------------------------------------------- */

fn np_ascii_lower(c: u8) -> u8 {
    if c.is_ascii_uppercase() {
        c + 32
    } else {
        c
    }
}

fn np_chars_equal(a: u8, b: u8, match_case: bool) -> bool {
    if match_case {
        a == b
    } else {
        np_ascii_lower(a) == np_ascii_lower(b)
    }
}

fn np_append_capped(dst: &mut String, cap: usize, src: &str) {
    let max_bytes = cap.saturating_sub(1);
    for b in src.bytes() {
        if dst.len() >= max_bytes {
            break;
        }
        dst.push(b as char);
    }
}

fn np_append_char_capped(dst: &mut String, cap: usize, ch: u8) {
    let max_bytes = cap.saturating_sub(1);
    if dst.len() < max_bytes {
        dst.push(ch as char);
    }
}

fn np_file_basename(path: &str) -> &str {
    if path.is_empty() {
        return NP_UNTITLED_NAME;
    }
    let mut base_idx = 0usize;
    for (idx, b) in path.bytes().enumerate() {
        if b == b'\\' || b == b'/' {
            base_idx = idx + 1;
        }
    }
    let base = &path[base_idx..];
    if base.is_empty() {
        NP_UNTITLED_NAME
    } else {
        base
    }
}

/* ------------------------------------------------------------------------- */
/* Line and column calculation (1-based Ln/Col for status bar and GoTo)      */
/* ------------------------------------------------------------------------- */

pub fn np_count_lines(st: &NpState) -> u32 {
    let mut lines = 1u32;
    let mut i = 0usize;
    let len = st.text.len();
    while i < len {
        if st.text[i] == b'\r' {
            lines += 1;
            if i + 1 < len && st.text[i + 1] == b'\n' {
                i += 2;
                continue;
            }
        } else if st.text[i] == b'\n' {
            lines += 1;
        }
        i += 1;
    }
    lines
}

pub fn np_get_caret_line_col(st: &NpState) -> (u32, u32) {
    let pos = (st.sel_end as usize).min(st.text.len());
    let mut line = 1u32;
    let mut col = 1u32;
    let mut i = 0usize;

    while i < pos {
        if st.text[i] == b'\r' {
            line += 1;
            col = 1;
            if i + 1 < pos && st.text[i + 1] == b'\n' {
                i += 2;
                continue;
            }
        } else if st.text[i] == b'\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
        i += 1;
    }

    (line, col)
}

fn np_update_status_text(st: &mut NpState) {
    let (line, col) = np_get_caret_line_col(st);
    st.status_text = format!("Ln {line}, Col {col}");
}

fn np_update_title(st: &mut NpState) {
    let name = if st.has_file {
        np_file_basename(&st.file_path)
    } else {
        NP_UNTITLED_NAME
    };
    st.window_title = format!("{name} - Notepad");
}

fn np_compute_edit_style(f_wrap: bool) -> u32 {
    let mut base = WS_CHILD | WS_VISIBLE | WS_VSCROLL | ES_MULTILINE | ES_AUTOVSCROLL | ES_NOHIDESEL;
    if !f_wrap {
        base |= WS_HSCROLL | ES_AUTOHSCROLL;
    }
    base
}

fn np_update_layout(st: &mut NpState) {
    let w = st.client_width.max(0);
    let h = st.client_height.max(0);
    let sb_h = if st.status_visible && !st.f_wrap && h >= NP_STATUSBAR_HEIGHT {
        NP_STATUSBAR_HEIGHT
    } else {
        0
    };

    st.edit_rect = NpRect {
        left: 0,
        top: 0,
        right: w,
        bottom: h - sb_h,
    };
    st.status_rect = NpRect {
        left: 0,
        top: h - sb_h,
        right: w,
        bottom: h,
    };
}

/* ------------------------------------------------------------------------- */
/* Initialization and undo snapshot management                               */
/* ------------------------------------------------------------------------- */

pub fn np_init(st: &mut NpState) {
    *st = NpState::default();
}

fn np_save_undo(st: &mut NpState) {
    st.undo_text = st.text.clone();
    st.undo_sel_start = st.sel_start;
    st.undo_sel_end = st.sel_end;
    st.can_undo = true;
}

fn np_normalize_selection(st: &mut NpState) {
    let len = st.text.len() as u32;
    if st.sel_start > len {
        st.sel_start = len;
    }
    if st.sel_end > len {
        st.sel_end = len;
    }
    if st.sel_start > st.sel_end {
        core::mem::swap(&mut st.sel_start, &mut st.sel_end);
    }
}

pub fn np_replace_selection(st: &mut NpState, replacement: &[u8], record_undo: bool) -> bool {
    np_normalize_selection(st);
    let sel_start = st.sel_start as usize;
    let sel_end = st.sel_end as usize;
    let sel_len = sel_end - sel_start;
    let new_len = st.text.len() - sel_len + replacement.len();

    if new_len >= NP_MAX_TEXT {
        st.oom_alert = true;
        return false;
    }

    if record_undo {
        np_save_undo(st);
    }

    st.text.splice(sel_start..sel_end, replacement.iter().copied());
    let new_caret = (sel_start + replacement.len()) as u32;
    st.sel_start = new_caret;
    st.sel_end = new_caret;
    st.dirty = true;
    np_update_status_text(st);
    true
}

pub fn np_undo(st: &mut NpState) -> bool {
    if !st.can_undo {
        return false;
    }

    core::mem::swap(&mut st.text, &mut st.undo_text);
    core::mem::swap(&mut st.sel_start, &mut st.undo_sel_start);
    core::mem::swap(&mut st.sel_end, &mut st.undo_sel_end);

    st.dirty = true;
    np_update_status_text(st);
    true
}

/* ------------------------------------------------------------------------- */
/* Encoding BOM detection and .LOG auto-timestamp                            */
/* ------------------------------------------------------------------------- */

pub fn np_detect_bom(bytes: &[u8]) -> (NpEncoding, usize) {
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return (NpEncoding::Utf8, 3);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        return (NpEncoding::Utf16Le, 2);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        return (NpEncoding::Utf16Be, 2);
    }
    (NpEncoding::Ansi, 0)
}

pub fn np_has_log_header(text: &[u8]) -> bool {
    if text.len() < 4 {
        return false;
    }
    if &text[0..4] != b".LOG" {
        return false;
    }
    if text.len() == 4 {
        return true;
    }
    text[4] == b'\r' || text[4] == b'\n'
}

pub fn np_insert_date_time(st: &mut NpState, prepend_crlf: bool) -> bool {
    let stamp = if prepend_crlf {
        format!("\r\n{} {}\r\n", st.current_time, st.current_date)
    } else {
        format!("{} {}", st.current_time, st.current_date)
    };
    np_replace_selection(st, stamp.as_bytes(), true)
}

pub fn np_load_document(st: &mut NpState, path: &str, text: &[u8], enc: NpEncoding) -> bool {
    if text.len() >= NP_MAX_TEXT {
        st.oom_alert = true;
        return false;
    }
    st.text = text.to_vec();
    st.sel_start = 0;
    st.sel_end = 0;
    st.can_undo = false;
    st.undo_text.clear();
    st.encoding = enc;
    st.dirty = false;
    if !path.is_empty() {
        st.file_path = path.to_string();
        st.has_file = true;
    } else {
        st.file_path.clear();
        st.has_file = false;
    }
    np_update_title(st);

    if np_has_log_header(&st.text) {
        let end = st.text.len() as u32;
        st.sel_start = end;
        st.sel_end = end;
        let _ = np_insert_date_time(st, true);
    } else {
        np_update_status_text(st);
    }
    true
}

/* ------------------------------------------------------------------------- */
/* Find / Replace (authentic NT 5.1 Search, Replace, ReplaceAll)             */
/* ------------------------------------------------------------------------- */

fn np_match_at(haystack: &[u8], pos: usize, needle: &[u8], match_case: bool) -> bool {
    for (i, &nb) in needle.iter().enumerate() {
        if !np_chars_equal(haystack[pos + i], nb, match_case) {
            return false;
        }
    }
    true
}

pub fn np_search(st: &mut NpState) -> bool {
    np_normalize_selection(st);

    let key = st.find.find_what.as_bytes();
    let key_len = key.len();
    let match_case = (st.find.flags & FR_MATCHCASE) != 0;
    let down = (st.find.flags & FR_DOWN) != 0;

    if key_len == 0 || key_len > st.text.len() {
        st.last_search_failed = true;
        return false;
    }

    let found_pos = if down {
        let start = st.sel_end as usize;
        let limit = st.text.len() - key_len;
        if start > limit {
            None
        } else {
            (start..=limit).find(|&pos| np_match_at(&st.text, pos, key, match_case))
        }
    } else {
        let sel_start = st.sel_start as usize;
        if sel_start < key_len {
            None
        } else {
            let max_pos = sel_start - key_len;
            (0..=max_pos)
                .rev()
                .find(|&pos| np_match_at(&st.text, pos, key, match_case))
        }
    };

    if let Some(pos) = found_pos {
        st.sel_start = pos as u32;
        st.sel_end = (pos + key_len) as u32;
        st.last_search_failed = false;
        np_update_status_text(st);
        return true;
    }

    st.last_search_failed = true;
    false
}

pub fn np_replace_one(st: &mut NpState) -> bool {
    let key = st.find.find_what.clone();
    let key_bytes = key.as_bytes();
    let rep = st.find.replace_with.clone();
    let match_case = (st.find.flags & FR_MATCHCASE) != 0;

    np_normalize_selection(st);

    if key_bytes.is_empty() {
        st.last_search_failed = true;
        return false;
    }

    let sel_start = st.sel_start as usize;
    let sel_end = st.sel_end as usize;
    if (sel_end - sel_start) == key_bytes.len()
        && np_match_at(&st.text, sel_start, key_bytes, match_case)
    {
        if !np_replace_selection(st, rep.as_bytes(), true) {
            return false;
        }
        st.find.flags |= FR_DOWN;
        let _ = np_search(st);
        return true;
    }

    st.find.flags |= FR_DOWN;
    np_search(st)
}

pub fn np_replace_all(st: &mut NpState) -> u32 {
    let key_bytes = st.find.find_what.as_bytes();
    let rep_bytes = st.find.replace_with.as_bytes();
    let match_case = (st.find.flags & FR_MATCHCASE) != 0;

    if key_bytes.is_empty() {
        st.last_replace_count = 0;
        return 0;
    }

    let mut out_buf = Vec::with_capacity(st.text.len());
    let mut count = 0u32;
    let mut i = 0usize;
    let len = st.text.len();

    while i < len {
        if i + key_bytes.len() <= len && np_match_at(&st.text, i, key_bytes, match_case) {
            if out_buf.len() + rep_bytes.len() >= NP_MAX_TEXT {
                st.oom_alert = true;
                st.last_replace_count = count;
                return count;
            }
            out_buf.extend_from_slice(rep_bytes);
            i += key_bytes.len();
            count += 1;
        } else {
            if out_buf.len() + 1 >= NP_MAX_TEXT {
                st.oom_alert = true;
                st.last_replace_count = count;
                return count;
            }
            out_buf.push(st.text[i]);
            i += 1;
        }
    }

    if count > 0 {
        np_save_undo(st);
        st.text = out_buf;
        st.sel_start = 0;
        st.sel_end = 0;
        st.dirty = true;
        st.last_search_failed = false;
        np_update_status_text(st);
    }

    st.last_replace_count = count;
    count
}

/* ------------------------------------------------------------------------- */
/* GoTo Line (authentic NT 5.1 GotoDlgProc / line offset lookup)             */
/* ------------------------------------------------------------------------- */

pub fn np_goto_line(st: &mut NpState, target_line: u32) -> NpGotoResult {
    if st.f_wrap {
        return NpGotoResult::ErrWordWrap;
    }

    let total_lines = np_count_lines(st);
    if target_line < 1 || target_line > total_lines {
        return NpGotoResult::ErrRange;
    }

    let mut current_line = 1u32;
    let mut i = 0usize;
    let len = st.text.len();

    while i < len && current_line < target_line {
        if st.text[i] == b'\r' {
            current_line += 1;
            if i + 1 < len && st.text[i + 1] == b'\n' {
                i += 2;
                continue;
            }
        } else if st.text[i] == b'\n' {
            current_line += 1;
        }
        i += 1;
    }

    st.sel_start = i as u32;
    st.sel_end = i as u32;
    np_update_status_text(st);
    NpGotoResult::Ok
}

/* ------------------------------------------------------------------------- */
/* Word Wrap toggle and visual line wrapping                                 */
/* ------------------------------------------------------------------------- */

pub fn np_set_word_wrap(st: &mut NpState, enable: bool) {
    if st.f_wrap == enable {
        return;
    }
    st.f_wrap = enable;
    st.edit_style = np_compute_edit_style(enable);
    st.edit_recreate_count += 1;

    if enable {
        st.status_visible = false;
    } else {
        st.status_visible = st.f_status;
    }
    np_update_layout(st);
}

pub fn np_compute_wrapped_lines(
    st: &NpState,
    max_cols: u32,
    max_lines: usize,
) -> Vec<NpVisualLine> {
    let mut out = Vec::new();
    let wrap_cols = max_cols.max(1) as usize;

    if max_lines == 0 {
        return out;
    }

    let len = st.text.len();
    if len == 0 {
        out.push(NpVisualLine {
            start: 0,
            length: 0,
        });
        return out;
    }

    let mut pos = 0usize;
    while pos <= len && out.len() < max_lines {
        let line_start = pos;
        let mut line_end = pos;

        while line_end < len && st.text[line_end] != b'\r' && st.text[line_end] != b'\n' {
            line_end += 1;
        }

        let (has_eol, next_pos) = if line_end < len {
            if st.text[line_end] == b'\r' && line_end + 1 < len && st.text[line_end + 1] == b'\n' {
                (true, line_end + 2)
            } else {
                (true, line_end + 1)
            }
        } else {
            (false, len + 1)
        };

        if !st.f_wrap {
            out.push(NpVisualLine {
                start: line_start as u32,
                length: (line_end - line_start) as u32,
            });
        } else if line_start == line_end {
            out.push(NpVisualLine {
                start: line_start as u32,
                length: 0,
            });
        } else {
            let mut seg_start = line_start;
            while seg_start < line_end && out.len() < max_lines {
                let rem = line_end - seg_start;
                if rem <= wrap_cols {
                    out.push(NpVisualLine {
                        start: seg_start as u32,
                        length: rem as u32,
                    });
                    seg_start = line_end;
                } else {
                    let mut break_pos = seg_start + wrap_cols;
                    let mut scan = break_pos;
                    let mut found_space = false;
                    while scan > seg_start {
                        let c = st.text[scan - 1];
                        if c == b' ' || c == b'\t' {
                            break_pos = scan;
                            found_space = true;
                            break;
                        }
                        scan -= 1;
                    }
                    if !found_space {
                        break_pos = seg_start + wrap_cols;
                    }
                    out.push(NpVisualLine {
                        start: seg_start as u32,
                        length: (break_pos - seg_start) as u32,
                    });
                    seg_start = break_pos;
                }
            }
        }

        if !has_eol {
            break;
        }
        pos = next_pos;
    }

    out
}

/* ------------------------------------------------------------------------- */
/* Page Setup header/footer token expansion (authentic NT 5.1 TranslateString) */
/* ------------------------------------------------------------------------- */

pub fn np_format_header_footer(
    st: &NpState,
    pattern: &str,
    page_number: u32,
) -> NpFormattedBand {
    let mut band = NpFormattedBand::default();
    let mut align = NpHeaderAlign::Center;
    let bytes = pattern.as_bytes();
    let page_str = page_number.to_string();
    let file_name = if st.has_file {
        np_file_basename(&st.file_path)
    } else {
        NP_UNTITLED_NAME
    };

    let mut i = 0usize;
    while i < bytes.len() {
        let target = match align {
            NpHeaderAlign::Left => &mut band.left,
            NpHeaderAlign::Center => &mut band.center,
            NpHeaderAlign::Right => &mut band.right,
        };

        if bytes[i] == b'&' {
            i += 1;
            if i >= bytes.len() {
                break;
            }
            match np_ascii_lower(bytes[i]) {
                b'l' => align = NpHeaderAlign::Left,
                b'c' => align = NpHeaderAlign::Center,
                b'r' => align = NpHeaderAlign::Right,
                b'f' => np_append_capped(target, NP_MAX_HEADER_FOOTER, file_name),
                b'p' => np_append_capped(target, NP_MAX_HEADER_FOOTER, &page_str),
                b'd' => np_append_capped(target, NP_MAX_HEADER_FOOTER, &st.current_date),
                b't' => np_append_capped(target, NP_MAX_HEADER_FOOTER, &st.current_time),
                b'&' => np_append_char_capped(target, NP_MAX_HEADER_FOOTER, b'&'),
                _ => {
                    // Authentic NT 5.1 TranslateString skips unrecognized &x tokens.
                }
            }
            i += 1;
        } else {
            np_append_char_capped(target, NP_MAX_HEADER_FOOTER, bytes[i]);
            i += 1;
        }
    }

    band
}

pub fn np_render_band_line(band: &NpFormattedBand, line_width: u32) -> String {
    let width = line_width as usize;
    let mut buf = vec![b' '; width];

    for (i, &b) in band.left.as_bytes().iter().enumerate() {
        if i >= width {
            break;
        }
        buf[i] = b;
    }

    let center = band.center.as_bytes();
    if !center.is_empty() {
        let start = if width > center.len() {
            (width - center.len()) / 2
        } else {
            0
        };
        for (i, &b) in center.iter().enumerate() {
            if start + i >= width {
                break;
            }
            buf[start + i] = b;
        }
    }

    let right = band.right.as_bytes();
    if !right.is_empty() {
        let start = width.saturating_sub(right.len());
        for (i, &b) in right.iter().enumerate() {
            if start + i >= width {
                break;
            }
            buf[start + i] = b;
        }
    }

    String::from_utf8_lossy(&buf).into_owned()
}

/* ------------------------------------------------------------------------- */
/* Menu state update (authentic NT 5.1 NPInitMenuPopup)                      */
/* ------------------------------------------------------------------------- */

pub fn np_init_menu_popup(st: &mut NpState, popup_index: u32) {
    np_normalize_selection(st);
    let has_sel = st.sel_start != st.sel_end;
    let has_text = !st.text.is_empty();

    if popup_index == NP_MENU_EDIT {
        st.menu.undo_state = if st.can_undo { NP_MF_ENABLED } else { NP_MF_GRAYED };
        st.menu.cut_state = if has_sel { NP_MF_ENABLED } else { NP_MF_GRAYED };
        st.menu.copy_state = if has_sel { NP_MF_ENABLED } else { NP_MF_GRAYED };
        st.menu.paste_state = if !st.clipboard.is_empty() {
            NP_MF_ENABLED
        } else {
            NP_MF_GRAYED
        };
        st.menu.delete_state = if has_sel { NP_MF_ENABLED } else { NP_MF_GRAYED };
        st.menu.find_state = if has_text { NP_MF_ENABLED } else { NP_MF_GRAYED };
        st.menu.findnext_state = if has_text { NP_MF_ENABLED } else { NP_MF_GRAYED };
        st.menu.replace_state = NP_MF_ENABLED;
        st.menu.goto_state = if st.f_wrap { NP_MF_GRAYED } else { NP_MF_ENABLED };
        st.menu.selectall_state = if has_text { NP_MF_ENABLED } else { NP_MF_GRAYED };
    } else if popup_index == NP_MENU_FORMAT {
        st.menu.wordwrap_state = if st.f_wrap {
            NP_MF_ENABLED | NP_MF_CHECKED
        } else {
            NP_MF_ENABLED
        };
    } else if popup_index == NP_MENU_VIEW {
        if st.f_wrap {
            st.menu.statusbar_state = NP_MF_GRAYED;
        } else {
            st.menu.statusbar_state = if st.f_status {
                NP_MF_ENABLED | NP_MF_CHECKED
            } else {
                NP_MF_ENABLED
            };
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Command dispatcher (authentic NT 5.1 NPCommand)                           */
/* ------------------------------------------------------------------------- */

fn np_reset_new_document(st: &mut NpState) {
    st.text.clear();
    st.undo_text.clear();
    st.can_undo = false;
    st.sel_start = 0;
    st.sel_end = 0;
    st.file_path.clear();
    st.has_file = false;
    st.dirty = false;
    st.encoding = NpEncoding::Ansi;
    st.pending_save_action = 0;
    st.active_dialog = NpActiveDialog::None;
    np_update_title(st);
    np_update_status_text(st);
}

pub fn np_command(st: &mut NpState, wparam: u32, _lparam: isize) -> isize {
    let cmd_id = wparam & 0xFFFF;
    let notify = (wparam >> 16) & 0xFFFF;

    if cmd_id == ID_EDIT {
        if notify == EN_CHANGE {
            st.dirty = true;
            np_update_status_text(st);
        } else if notify == EN_ERRSPACE || notify == EN_MAXTEXT {
            st.oom_alert = true;
        }
        return 0;
    }

    match cmd_id {
        ID_FILE_NEW => {
            if st.dirty {
                st.pending_save_action = ID_FILE_NEW;
                st.active_dialog = NpActiveDialog::SavePrompt;
            } else {
                np_reset_new_document(st);
            }
            0
        }
        ID_FILE_OPEN => {
            if st.dirty {
                st.pending_save_action = ID_FILE_OPEN;
                st.active_dialog = NpActiveDialog::SavePrompt;
            } else {
                st.active_dialog = NpActiveDialog::Open;
            }
            0
        }
        ID_FILE_SAVE => {
            if st.has_file {
                st.dirty = false;
            } else {
                st.active_dialog = NpActiveDialog::SaveAs;
            }
            0
        }
        ID_FILE_SAVEAS => {
            st.active_dialog = NpActiveDialog::SaveAs;
            0
        }
        ID_FILE_PAGESETUP => {
            st.active_dialog = NpActiveDialog::PageSetup;
            0
        }
        ID_FILE_PRINT => {
            st.active_dialog = NpActiveDialog::Print;
            0
        }
        ID_FILE_EXIT => {
            if st.dirty {
                st.pending_save_action = ID_FILE_EXIT;
                st.active_dialog = NpActiveDialog::SavePrompt;
            } else {
                st.close_requested = true;
            }
            0
        }
        ID_EDIT_UNDO => {
            let _ = np_undo(st);
            0
        }
        ID_EDIT_CUT => {
            np_normalize_selection(st);
            if st.sel_start != st.sel_end {
                let s = st.sel_start as usize;
                let e = st.sel_end as usize;
                st.clipboard = st.text[s..e].to_vec();
                let _ = np_replace_selection(st, b"", true);
            }
            0
        }
        ID_EDIT_COPY => {
            np_normalize_selection(st);
            if st.sel_start != st.sel_end {
                let s = st.sel_start as usize;
                let e = st.sel_end as usize;
                st.clipboard = st.text[s..e].to_vec();
            }
            0
        }
        ID_EDIT_PASTE => {
            if !st.clipboard.is_empty() {
                let clip = st.clipboard.clone();
                let _ = np_replace_selection(st, &clip, true);
            }
            0
        }
        ID_EDIT_DELETE => {
            np_normalize_selection(st);
            if st.sel_start != st.sel_end {
                let _ = np_replace_selection(st, b"", true);
            } else if (st.sel_start as usize) < st.text.len() {
                st.sel_end = st.sel_start + 1;
                let _ = np_replace_selection(st, b"", true);
            }
            0
        }
        ID_EDIT_FIND => {
            st.active_dialog = NpActiveDialog::Find;
            0
        }
        ID_EDIT_FINDNEXT => {
            if st.find.find_what.is_empty() {
                st.active_dialog = NpActiveDialog::Find;
            } else {
                let _ = np_search(st);
            }
            0
        }
        ID_EDIT_REPLACE => {
            st.active_dialog = NpActiveDialog::Replace;
            0
        }
        ID_EDIT_GOTO => {
            if !st.f_wrap {
                st.active_dialog = NpActiveDialog::Goto;
            }
            0
        }
        ID_EDIT_SELECTALL => {
            st.sel_start = 0;
            st.sel_end = st.text.len() as u32;
            np_update_status_text(st);
            0
        }
        ID_EDIT_TIMEDATE => {
            let _ = np_insert_date_time(st, false);
            0
        }
        ID_FORMAT_WORDWRAP => {
            np_set_word_wrap(st, !st.f_wrap);
            0
        }
        ID_FORMAT_FONT => {
            st.active_dialog = NpActiveDialog::Font;
            0
        }
        ID_VIEW_STATUSBAR => {
            if !st.f_wrap {
                st.f_status = !st.f_status;
                st.status_visible = st.f_status;
                np_update_layout(st);
            }
            0
        }
        ID_HELP_TOPICS => 0,
        ID_HELP_ABOUT => {
            st.active_dialog = NpActiveDialog::About;
            0
        }
        _ => 1,
    }
}

pub fn np_resolve_save_prompt(st: &mut NpState, button_id: u32) {
    let action = st.pending_save_action;
    st.active_dialog = NpActiveDialog::None;
    st.pending_save_action = 0;

    if button_id == IDCANCEL {
        return;
    }
    if button_id == IDYES {
        if !st.has_file {
            st.active_dialog = NpActiveDialog::SaveAs;
            return;
        }
        st.dirty = false;
    }
    if action == ID_FILE_NEW {
        np_reset_new_document(st);
    } else if action == ID_FILE_OPEN {
        st.active_dialog = NpActiveDialog::Open;
    } else if action == ID_FILE_EXIT {
        st.close_requested = true;
    }
}

/* ------------------------------------------------------------------------- */
/* Exact NPWndProc (NT 5.1 main window procedure)                            */
/* ------------------------------------------------------------------------- */

pub fn np_wnd_proc(st: &mut NpState, msg: u32, wparam: u32, lparam: isize) -> isize {
    if msg == WM_FINDMSGSTRING {
        let flags = st.find.flags;
        if (flags & FR_DIALOGTERM) != 0 {
            st.active_dialog = NpActiveDialog::None;
            st.find.flags &= !FR_DIALOGTERM;
        } else if (flags & FR_FINDNEXT) != 0 {
            let _ = np_search(st);
        } else if (flags & FR_REPLACE) != 0 {
            let _ = np_replace_one(st);
        } else if (flags & FR_REPLACEALL) != 0 {
            let _ = np_replace_all(st);
        }
        return 0;
    }

    match msg {
        WM_CREATE => {
            st.edit_style = np_compute_edit_style(st.f_wrap);
            st.status_visible = st.f_status && !st.f_wrap;
            np_update_title(st);
            np_update_status_text(st);
            np_update_layout(st);
            0
        }
        WM_SIZE => {
            st.client_width = (lparam & 0xFFFF) as i32;
            st.client_height = ((lparam >> 16) & 0xFFFF) as i32;
            np_update_layout(st);
            0
        }
        WM_SETFOCUS => {
            st.edit_focused = true;
            0
        }
        WM_ACTIVATE => {
            st.active = (wparam & 0xFFFF) != 0;
            if st.active {
                st.edit_focused = true;
            }
            0
        }
        WM_INITMENUPOPUP => {
            np_init_menu_popup(st, (lparam & 0xFFFF) as u32);
            0
        }
        WM_COMMAND => np_command(st, wparam, lparam),
        WM_KEYDOWN => {
            if wparam == VK_F3 {
                return np_command(st, ID_EDIT_FINDNEXT, 0);
            }
            if wparam == VK_F5 {
                return np_command(st, ID_EDIT_TIMEDATE, 0);
            }
            if wparam == VK_DELETE {
                return np_command(st, ID_EDIT_DELETE, 0);
            }
            if wparam == VK_BACK {
                np_normalize_selection(st);
                if st.sel_start != st.sel_end {
                    let _ = np_replace_selection(st, b"", true);
                } else if st.sel_start > 0 {
                    let s = st.sel_start as usize;
                    if s >= 2 && st.text[s - 2] == b'\r' && st.text[s - 1] == b'\n' {
                        st.sel_start -= 2;
                    } else {
                        st.sel_start -= 1;
                    }
                    let _ = np_replace_selection(st, b"", true);
                }
                return 0;
            }
            0
        }
        WM_CHAR => {
            if wparam == VK_RETURN {
                let _ = np_replace_selection(st, b"\r\n", true);
                return 0;
            }
            if wparam == VK_TAB {
                let _ = np_replace_selection(st, b"\t", true);
                return 0;
            }
            if (0x20..=0x7E).contains(&wparam) {
                let ch = [wparam as u8];
                let _ = np_replace_selection(st, &ch, true);
                return 0;
            }
            0
        }
        WM_CLOSE => {
            if st.dirty {
                st.pending_save_action = ID_FILE_EXIT;
                st.active_dialog = NpActiveDialog::SavePrompt;
            } else {
                st.close_requested = true;
            }
            0
        }
        WM_QUERYENDSESSION => {
            if st.dirty {
                st.pending_save_action = ID_FILE_EXIT;
                st.active_dialog = NpActiveDialog::SavePrompt;
                0
            } else {
                1
            }
        }
        WM_ENDSESSION => {
            if wparam != 0 {
                st.destroyed = true;
            }
            0
        }
        WM_DESTROY => {
            st.destroyed = true;
            0
        }
        _ => 0,
    }
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn make_lparam(low: i32, high: i32) -> isize {
        ((high as isize & 0xFFFF) << 16) | (low as isize & 0xFFFF)
    }

    #[test]
    fn test_authentic_constants_and_defaults() {
        assert_eq!(NP_PE_FILE_NAME, "NOTEPAD.EXE");
        assert_eq!(NP_PE_IMAGE_BYTES, 69_120);
        assert_eq!(NP_PE_ENTRY_RVA, 0x739D);
        assert_eq!(ID_FILE_NEW, 1);
        assert_eq!(ID_EDIT_UNDO, 16);
        assert_eq!(ID_EDIT_FIND, 21);
        assert_eq!(ID_EDIT_GOTO, 24);
        assert_eq!(ID_VIEW_STATUSBAR, 27);
        assert_eq!(ID_FORMAT_WORDWRAP, 32);
        assert_eq!(ID_EDIT_CUT, 768);
        assert_eq!(ID_EDIT, 15);
        assert_eq!(ID_STATUSBAR, 1025);

        let mut st = NpState::default();
        np_init(&mut st);
        assert_eq!(st.window_title, "Untitled - Notepad");
        assert_eq!(st.status_text, "Ln 1, Col 1");
        assert_eq!(st.page_setup.header, "&f");
        assert_eq!(st.page_setup.footer, "Page &p");
        assert_eq!(st.page_setup.margin_left, 750);
        assert_eq!(st.page_setup.margin_top, 1000);
        assert_eq!(st.page_setup.orientation, NpOrientation::Portrait);
        assert_ne!(st.edit_style & WS_HSCROLL, 0);
        assert_ne!(st.edit_style & ES_AUTOHSCROLL, 0);
    }

    #[test]
    fn test_wndproc_create_size_focus_and_statusbar() {
        let mut st = NpState::default();
        assert_eq!(np_wnd_proc(&mut st, WM_CREATE, 0, 0), 0);
        assert_eq!(np_wnd_proc(&mut st, WM_SIZE, 0, make_lparam(640, 480)), 0);
        assert_eq!(st.edit_rect, NpRect { left: 0, top: 0, right: 640, bottom: 480 });

        // Enable status bar via WM_COMMAND.
        np_wnd_proc(&mut st, WM_COMMAND, ID_VIEW_STATUSBAR, 0);
        assert!(st.f_status);
        assert!(st.status_visible);
        assert_eq!(st.edit_rect.bottom, 460);
        assert_eq!(st.status_rect, NpRect { left: 0, top: 460, right: 640, bottom: 480 });

        // Focus & activation.
        np_wnd_proc(&mut st, WM_ACTIVATE, 1, 0);
        assert!(st.active);
        assert!(st.edit_focused);
        np_wnd_proc(&mut st, WM_ACTIVATE, 0, 0);
        assert!(!st.active);
        np_wnd_proc(&mut st, WM_SETFOCUS, 0, 0);
        assert!(st.edit_focused);
    }

    #[test]
    fn test_typing_crlf_backspace_clipboard_and_undo() {
        let mut st = NpState::default();
        for ch in b"Hi" {
            np_wnd_proc(&mut st, WM_CHAR, *ch as u32, 0);
        }
        np_wnd_proc(&mut st, WM_CHAR, VK_RETURN, 0);
        for ch in b"XP" {
            np_wnd_proc(&mut st, WM_CHAR, *ch as u32, 0);
        }
        assert_eq!(st.text_str(), "Hi\r\nXP");
        assert_eq!(st.status_text, "Ln 2, Col 3");
        assert!(st.dirty);

        // Select all, copy, delete, paste.
        np_wnd_proc(&mut st, WM_COMMAND, ID_EDIT_SELECTALL, 0);
        assert_eq!((st.sel_start, st.sel_end), (0, 6));
        np_wnd_proc(&mut st, WM_COMMAND, ID_EDIT_COPY, 0);
        np_wnd_proc(&mut st, WM_COMMAND, ID_EDIT_DELETE, 0);
        assert_eq!(st.text_str(), "");

        // Single-level toggle Undo restores deleted text, second Undo re-deletes.
        np_wnd_proc(&mut st, WM_COMMAND, ID_EDIT_UNDO, 0);
        assert_eq!(st.text_str(), "Hi\r\nXP");
        np_wnd_proc(&mut st, WM_COMMAND, ID_EDIT_UNDO, 0);
        assert_eq!(st.text_str(), "");

        // Paste clipboard back and test Backspace over CRLF.
        np_wnd_proc(&mut st, WM_COMMAND, ID_EDIT_PASTE, 0);
        assert_eq!(st.text_str(), "Hi\r\nXP");
        st.sel_start = 4;
        st.sel_end = 4;
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_BACK, 0);
        assert_eq!(st.text_str(), "HiXP");
    }

    #[test]
    fn test_find_up_down_case_and_no_wrap() {
        let mut st = NpState::default();
        assert!(np_load_document(&mut st, "test.txt", b"Alpha beta ALPHA alpha", NpEncoding::Ansi));

        // Case-insensitive search down.
        st.find.find_what = "alpha".to_string();
        st.find.flags = FR_DOWN | FR_FINDNEXT;
        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert_eq!((st.sel_start, st.sel_end), (0, 5));
        assert!(!st.last_search_failed);

        // F3 FindNext finds "ALPHA".
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_F3, 0);
        assert_eq!((st.sel_start, st.sel_end), (11, 16));

        // F3 FindNext finds final "alpha".
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_F3, 0);
        assert_eq!((st.sel_start, st.sel_end), (17, 22));

        // Next F3 fails without wrapping around (authentic NT 5.1).
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_F3, 0);
        assert!(st.last_search_failed);
        assert_eq!((st.sel_start, st.sel_end), (17, 22));

        // Upward case-sensitive search for "ALPHA".
        st.find.find_what = "ALPHA".to_string();
        st.find.flags = FR_MATCHCASE | FR_FINDNEXT;
        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert!(!st.last_search_failed);
        assert_eq!((st.sel_start, st.sel_end), (11, 16));

        // Upward again should fail because "Alpha" does not match case.
        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert!(st.last_search_failed);
    }

    #[test]
    fn test_replace_one_and_replace_all() {
        let mut st = NpState::default();
        assert!(np_load_document(&mut st, "doc.txt", b"foo bar FOO baz foo", NpEncoding::Ansi));

        // Replace one (first call selects match, second replaces & advances).
        st.find.find_what = "foo".to_string();
        st.find.replace_with = "qux".to_string();
        st.find.flags = FR_DOWN | FR_MATCHCASE | FR_REPLACE;
        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert_eq!((st.sel_start, st.sel_end), (0, 3));
        assert_eq!(st.text_str(), "foo bar FOO baz foo");

        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert_eq!(st.text_str(), "qux bar FOO baz foo");
        assert_eq!((st.sel_start, st.sel_end), (16, 19));

        // ReplaceAll case-insensitive.
        st.find.find_what = "foo".to_string();
        st.find.replace_with = "Z".to_string();
        st.find.flags = FR_DOWN | FR_REPLACEALL;
        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert_eq!(st.last_replace_count, 2);
        assert_eq!(st.text_str(), "qux bar Z baz Z");

        // Undo reverts the ReplaceAll batch.
        assert!(np_undo(&mut st));
        assert_eq!(st.text_str(), "qux bar FOO baz foo");

        // Dialog termination clears active dialog.
        st.active_dialog = NpActiveDialog::Replace;
        st.find.flags = FR_DIALOGTERM;
        np_wnd_proc(&mut st, WM_FINDMSGSTRING, 0, 0);
        assert_eq!(st.active_dialog, NpActiveDialog::None);
    }

    #[test]
    fn test_goto_line_and_wordwrap_interaction() {
        let mut st = NpState::default();
        assert!(np_load_document(&mut st, "lines.txt", b"one\r\ntwo\nthree\r\nfour", NpEncoding::Ansi));
        assert_eq!(np_count_lines(&st), 4);

        assert_eq!(np_goto_line(&mut st, 3), NpGotoResult::Ok);
        assert_eq!(st.sel_start, 9);
        assert_eq!(np_get_caret_line_col(&st), (3, 1));
        assert_eq!(st.status_text, "Ln 3, Col 1");

        assert_eq!(np_goto_line(&mut st, 0), NpGotoResult::ErrRange);
        assert_eq!(np_goto_line(&mut st, 5), NpGotoResult::ErrRange);

        // Enable Status Bar, then enable Word Wrap: Status Bar hides and GoTo disables.
        np_wnd_proc(&mut st, WM_COMMAND, ID_VIEW_STATUSBAR, 0);
        assert!(st.status_visible);

        np_wnd_proc(&mut st, WM_COMMAND, ID_FORMAT_WORDWRAP, 0);
        assert!(st.f_wrap);
        assert!(!st.status_visible);
        assert_eq!(st.edit_recreate_count, 1);
        assert_eq!(st.edit_style & WS_HSCROLL, 0);
        assert_eq!(np_goto_line(&mut st, 2), NpGotoResult::ErrWordWrap);

        // Menu state reflects Word Wrap restrictions.
        np_wnd_proc(&mut st, WM_INITMENUPOPUP, 0, NP_MENU_EDIT as isize);
        np_wnd_proc(&mut st, WM_INITMENUPOPUP, 0, NP_MENU_FORMAT as isize);
        np_wnd_proc(&mut st, WM_INITMENUPOPUP, 0, NP_MENU_VIEW as isize);
        assert_eq!(st.menu.goto_state, NP_MF_GRAYED);
        assert_eq!(st.menu.wordwrap_state, NP_MF_ENABLED | NP_MF_CHECKED);
        assert_eq!(st.menu.statusbar_state, NP_MF_GRAYED);

        // Disabling Word Wrap restores Status Bar visibility and GoTo.
        np_wnd_proc(&mut st, WM_COMMAND, ID_FORMAT_WORDWRAP, 0);
        assert!(!st.f_wrap);
        assert!(st.status_visible);
        assert_eq!(st.edit_recreate_count, 2);
        assert_ne!(st.edit_style & WS_HSCROLL, 0);
        assert_eq!(np_goto_line(&mut st, 4), NpGotoResult::Ok);
        assert_eq!(np_get_caret_line_col(&st), (4, 1));
    }

    #[test]
    fn test_wordwrap_visual_line_layout() {
        let mut st = NpState::default();
        assert!(np_load_document(
            &mut st,
            "wrap.txt",
            b"hello world supercalifragilistic\r\nend",
            NpEncoding::Ansi
        ));

        // Unwrapped: 2 logical lines.
        let unwrapped = np_compute_wrapped_lines(&st, 10, NP_MAX_WRAPPED_LINES);
        assert_eq!(unwrapped.len(), 2);
        assert_eq!(unwrapped[0], NpVisualLine { start: 0, length: 32 });
        assert_eq!(unwrapped[1], NpVisualLine { start: 34, length: 3 });

        // Wrapped at 10 cols: word-boundary wrap then hard break on long word.
        np_set_word_wrap(&mut st, true);
        let wrapped = np_compute_wrapped_lines(&st, 10, NP_MAX_WRAPPED_LINES);
        let slices: Vec<String> = wrapped
            .iter()
            .map(|l| {
                let s = l.start as usize;
                let e = s + l.length as usize;
                String::from_utf8_lossy(&st.text[s..e]).into_owned()
            })
            .collect();
        assert_eq!(
            slices,
            vec!["hello ", "world ", "supercalif", "ragilistic", "end"]
        );
    }

    #[test]
    fn test_page_setup_header_footer_tokens() {
        let mut st = NpState::default();
        st.file_path = r"C:\Windows\System32\readme.txt".to_string();
        st.has_file = true;
        st.current_date = "10/25/2001".to_string();
        st.current_time = "3:45 PM".to_string();

        // Default header "&f" starts in center alignment.
        let h_default = np_format_header_footer(&st, NP_DEFAULT_HEADER, 1);
        assert_eq!(h_default.left, "");
        assert_eq!(h_default.center, "readme.txt");
        assert_eq!(h_default.right, "");

        // Default footer "Page &p" in center alignment.
        let f_default = np_format_header_footer(&st, NP_DEFAULT_FOOTER, 7);
        assert_eq!(f_default.center, "Page 7");

        // All tokens: &l, &c, &r, &f, &p, &d, &t, &&, case-insensitive, unknown &z skipped.
        let band = np_format_header_footer(
            &st,
            "&l&F && &D&cPage &P&r&T&z",
            42,
        );
        assert_eq!(band.left, "readme.txt & 10/25/2001");
        assert_eq!(band.center, "Page 42");
        assert_eq!(band.right, "3:45 PM");

        // 3-column fixed-width line render.
        let rendered = np_render_band_line(&band, 60);
        assert_eq!(rendered.len(), 60);
        assert!(rendered.starts_with("readme.txt & 10/25/2001"));
        assert!(rendered.ends_with("3:45 PM"));
        assert!(rendered.contains("Page 42"));
    }

    #[test]
    fn test_bom_detection_log_header_and_close_prompt() {
        assert_eq!(np_detect_bom(&[0xEF, 0xBB, 0xBF, b'A']), (NpEncoding::Utf8, 3));
        assert_eq!(np_detect_bom(&[0xFF, 0xFE, b'A', 0]), (NpEncoding::Utf16Le, 2));
        assert_eq!(np_detect_bom(&[0xFE, 0xFF, 0, b'A']), (NpEncoding::Utf16Be, 2));
        assert_eq!(np_detect_bom(b"plain"), (NpEncoding::Ansi, 0));

        let mut st = NpState::default();
        st.current_time = "9:15 AM".to_string();
        st.current_date = "8/24/2001".to_string();
        assert!(np_load_document(&mut st, "journal.txt", b".LOG\r\nEntry 1", NpEncoding::Ansi));
        assert!(st.dirty);
        assert_eq!(st.window_title, "journal.txt - Notepad");
        assert_eq!(st.text_str(), ".LOG\r\nEntry 1\r\n9:15 AM 8/24/2001\r\n");

        // Dirty close triggers save prompt and blocks WM_QUERYENDSESSION.
        assert_eq!(np_wnd_proc(&mut st, WM_QUERYENDSESSION, 0, 0), 0);
        assert_eq!(st.active_dialog, NpActiveDialog::SavePrompt);
        assert!(!st.close_requested);

        // Clicking Cancel aborts close; clicking Yes saves and sets close_requested.
        np_resolve_save_prompt(&mut st, IDCANCEL);
        assert!(!st.close_requested);
        assert!(st.dirty);

        np_wnd_proc(&mut st, WM_CLOSE, 0, 0);
        assert_eq!(st.active_dialog, NpActiveDialog::SavePrompt);
        np_resolve_save_prompt(&mut st, IDYES);
        assert!(!st.dirty);
        assert!(st.close_requested);
    }
}
