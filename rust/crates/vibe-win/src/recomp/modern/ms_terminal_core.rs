//! 1:1 `#![forbid(unsafe_code)]` Rust port of `microsoft/terminal` core subsystems
//! (`recomp-c/terminal/ms_terminal_vt_buffer.c`).
//!
//! Models `microsoft/terminal`:
//! - `src/terminal/parser/stateMachine.cpp`: Paul Williams VT500 / xterm / Win32-Input
//!   `StateMachine` parser (CSI, ESC, OSC, DCS, SOS/PM/APC, UTF-8, C0 controls)
//! - `src/buffer/out/textBuffer.cpp` and `src/cascadia/TerminalCore/Terminal.cpp`:
//!   ring-buffered `TextBuffer`, alternate screen buffer (`?1049h/l`), scrollback history,
//!   soft-wrap reflow on resize, and text selection extraction
//! - `src/renderer/atlas/`: software Atlas RGBA32 renderer with Windows Terminal Mica tab
//!   strip, Cascadia Mono / Consolas monospace cell rendering via `draw_text_rgba32`,
//!   selection highlight, cursor overlay, and scrollbar.

#![forbid(unsafe_code)]

use std::collections::VecDeque;

use crate::ported::text_render::{draw_text_rgba32, TextStyle};

// ---------------------------------------------------------------------------
// Constants & Cell Attribute Bitflags
// ---------------------------------------------------------------------------

pub const MAX_CSI_PARAMS: usize = 16;
pub const MAX_INTERMEDIATES: usize = 4;
pub const MAX_OSC_LEN: usize = 512;
pub const DEFAULT_SCROLLBACK: usize = 1024;
pub const TAB_STRIP_HEIGHT: usize = 34;
pub const SCROLLBAR_WIDTH: usize = 12;

pub const ATTR_BOLD: u16 = 1 << 0;
pub const ATTR_DIM: u16 = 1 << 1;
pub const ATTR_ITALIC: u16 = 1 << 2;
pub const ATTR_UNDERLINE: u16 = 1 << 3;
pub const ATTR_BLINK: u16 = 1 << 4;
pub const ATTR_INVERSE: u16 = 1 << 5;
pub const ATTR_INVISIBLE: u16 = 1 << 6;
pub const ATTR_STRIKETHROUGH: u16 = 1 << 7;
pub const ATTR_DOUBLE_UNDERLINE: u16 = 1 << 8;

// ---------------------------------------------------------------------------
// Parser State & Configuration Enums
// ---------------------------------------------------------------------------

/// Paul Williams / `microsoft/terminal` VT500 state machine states.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParserState {
    Ground,
    Escape,
    EscapeIntermediate,
    CsiEntry,
    CsiParam,
    CsiIntermediate,
    CsiIgnore,
    OscString,
    DcsEntry,
    DcsParam,
    DcsIgnore,
    DcsPassthrough,
    SosPmApcString,
}

/// Built-in Windows Terminal color schemes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColorSchemeId {
    Campbell,
    OneHalfDark,
    Vintage,
}

/// Cursor geometry shapes matching `microsoft/terminal` `CursorType`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CursorShape {
    Bar,
    Vintage,
    Underscore,
    FilledBox,
    EmptyBox,
}

/// Color scheme palette (exact RGB values from `microsoft/terminal` `defaults.json`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ColorScheme {
    pub name: &'static str,
    pub foreground: [u8; 4],
    pub background: [u8; 4],
    pub cursor_color: [u8; 4],
    pub selection_bg: [u8; 4],
    pub palette: [[u8; 4]; 16],
}

impl ColorScheme {
    pub const fn from_id(id: ColorSchemeId) -> Self {
        match id {
            ColorSchemeId::Campbell => Self {
                name: "Campbell",
                foreground: [0xCC, 0xCC, 0xCC, 0xFF],
                background: [0x0C, 0x0C, 0x0C, 0xFF],
                cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
                selection_bg: [0x26, 0x4F, 0x78, 0xFF],
                palette: [
                    [0x0C, 0x0C, 0x0C, 0xFF],
                    [0xC5, 0x0F, 0x1F, 0xFF],
                    [0x13, 0xA1, 0x0E, 0xFF],
                    [0xC1, 0x9C, 0x00, 0xFF],
                    [0x00, 0x37, 0xDA, 0xFF],
                    [0x88, 0x17, 0x98, 0xFF],
                    [0x3A, 0x96, 0xDD, 0xFF],
                    [0xCC, 0xCC, 0xCC, 0xFF],
                    [0x76, 0x76, 0x76, 0xFF],
                    [0xE7, 0x48, 0x56, 0xFF],
                    [0x16, 0xC6, 0x0C, 0xFF],
                    [0xF9, 0xF1, 0xA5, 0xFF],
                    [0x3B, 0x78, 0xFF, 0xFF],
                    [0xB4, 0x00, 0x9E, 0xFF],
                    [0x61, 0xD6, 0xD6, 0xFF],
                    [0xF2, 0xF2, 0xF2, 0xFF],
                ],
            },
            ColorSchemeId::OneHalfDark => Self {
                name: "One Half Dark",
                foreground: [0xDC, 0xDF, 0xE4, 0xFF],
                background: [0x28, 0x2C, 0x34, 0xFF],
                cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
                selection_bg: [0x47, 0x4E, 0x5D, 0xFF],
                palette: [
                    [0x28, 0x2C, 0x34, 0xFF],
                    [0xE0, 0x6C, 0x75, 0xFF],
                    [0x98, 0xC3, 0x79, 0xFF],
                    [0xE5, 0xC0, 0x7B, 0xFF],
                    [0x61, 0xAF, 0xEF, 0xFF],
                    [0xC6, 0x78, 0xDD, 0xFF],
                    [0x56, 0xB6, 0xC2, 0xFF],
                    [0xDC, 0xDF, 0xE4, 0xFF],
                    [0x5A, 0x63, 0x74, 0xFF],
                    [0xE0, 0x6C, 0x75, 0xFF],
                    [0x98, 0xC3, 0x79, 0xFF],
                    [0xE5, 0xC0, 0x7B, 0xFF],
                    [0x61, 0xAF, 0xEF, 0xFF],
                    [0xC6, 0x78, 0xDD, 0xFF],
                    [0x56, 0xB6, 0xC2, 0xFF],
                    [0xDC, 0xDF, 0xE4, 0xFF],
                ],
            },
            ColorSchemeId::Vintage => Self {
                name: "Vintage",
                foreground: [0xC0, 0xC0, 0xC0, 0xFF],
                background: [0x00, 0x00, 0x00, 0xFF],
                cursor_color: [0xFF, 0xFF, 0xFF, 0xFF],
                selection_bg: [0x3F, 0x3F, 0x3F, 0xFF],
                palette: [
                    [0x00, 0x00, 0x00, 0xFF],
                    [0x80, 0x00, 0x00, 0xFF],
                    [0x00, 0x80, 0x00, 0xFF],
                    [0x80, 0x80, 0x00, 0xFF],
                    [0x00, 0x00, 0x80, 0xFF],
                    [0x80, 0x00, 0x80, 0xFF],
                    [0x00, 0x80, 0x80, 0xFF],
                    [0xC0, 0xC0, 0xC0, 0xFF],
                    [0x80, 0x80, 0x80, 0xFF],
                    [0xFF, 0x00, 0x00, 0xFF],
                    [0x00, 0xFF, 0x00, 0xFF],
                    [0xFF, 0xFF, 0x00, 0xFF],
                    [0x00, 0x00, 0xFF, 0xFF],
                    [0xFF, 0x00, 0xFF, 0xFF],
                    [0x00, 0xFF, 0xFF, 0xFF],
                    [0xFF, 0xFF, 0xFF, 0xFF],
                ],
            },
        }
    }

    pub fn resolve_256(&self, index: u8) -> [u8; 4] {
        if index < 16 {
            return self.palette[index as usize];
        }
        if index < 232 {
            let idx = index - 16;
            let r = idx / 36;
            let g = (idx / 6) % 6;
            let b = idx % 6;
            let cv = |c: u8| if c == 0 { 0 } else { 55 + c * 40 };
            return [cv(r), cv(g), cv(b), 0xFF];
        }
        let gray = 8 + (index - 232) * 10;
        [gray, gray, gray, 0xFF]
    }
}

// ---------------------------------------------------------------------------
// TextBuffer Data Structures
// ---------------------------------------------------------------------------

/// Single terminal grid cell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cell {
    pub ch: char,
    pub fg: [u8; 4],
    pub bg: [u8; 4],
    pub attrs: u16,
    pub wide_trail: bool,
    pub hyperlink_id: u16,
}

impl Cell {
    pub fn blank(scheme: &ColorScheme) -> Self {
        Self {
            ch: ' ',
            fg: scheme.foreground,
            bg: scheme.background,
            attrs: 0,
            wide_trail: false,
            hyperlink_id: 0,
        }
    }
}

/// Single row inside the ring-buffered `TextBuffer`.
#[derive(Debug, Clone)]
pub struct Row {
    pub cells: Vec<Cell>,
    pub wrapped: bool,
}

impl Row {
    pub fn new(cols: usize, blank: Cell) -> Self {
        Self {
            cells: vec![blank; cols],
            wrapped: false,
        }
    }

    pub fn fill(&mut self, blank: Cell) {
        for cell in &mut self.cells {
            *cell = blank;
        }
        self.wrapped = false;
    }

    fn trimmed_len(&self) -> usize {
        if self.wrapped {
            return self.cells.len();
        }
        let mut len = self.cells.len();
        while len > 0 && self.cells[len - 1].ch == ' ' && self.cells[len - 1].attrs == 0 {
            len -= 1;
        }
        len
    }
}

/// Logical coordinate anchor for text selection (0-based from top of scrollback + viewport).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct SelectionAnchor {
    pub row: usize,
    pub col: usize,
}

/// Saved cursor state for `DECSC`/`DECRC` and alternate screen transitions.
#[derive(Debug, Clone, Copy)]
pub struct SavedCursor {
    pub row: usize,
    pub col: usize,
    pub fg: [u8; 4],
    pub bg: [u8; 4],
    pub attrs: u16,
    pub origin_mode: bool,
    pub auto_wrap: bool,
    pub wrap_pending: bool,
}

/// Ring-buffered terminal text buffer with scrollback and scroll margins.
#[derive(Debug, Clone)]
pub struct TextBuffer {
    pub rows: VecDeque<Row>,
    pub max_scrollback: usize,
    pub cols: usize,
    pub viewport_rows: usize,
    pub cursor_row: usize,
    pub cursor_col: usize,
    pub wrap_pending: bool,
    pub scroll_top: usize,
    pub scroll_bottom: usize,
    pub scroll_offset: usize,
    pub saved: SavedCursor,
}

impl TextBuffer {
    pub fn new(cols: usize, viewport_rows: usize, max_scrollback: usize, scheme: &ColorScheme) -> Self {
        let cols = cols.max(1);
        let viewport_rows = viewport_rows.max(1);
        let blank = Cell::blank(scheme);
        let mut rows = VecDeque::with_capacity(viewport_rows + max_scrollback.min(256));
        for _ in 0..viewport_rows {
            rows.push_back(Row::new(cols, blank));
        }
        Self {
            rows,
            max_scrollback,
            cols,
            viewport_rows,
            cursor_row: 0,
            cursor_col: 0,
            wrap_pending: false,
            scroll_top: 0,
            scroll_bottom: viewport_rows - 1,
            scroll_offset: 0,
            saved: SavedCursor {
                row: 0,
                col: 0,
                fg: scheme.foreground,
                bg: scheme.background,
                attrs: 0,
                origin_mode: false,
                auto_wrap: true,
                wrap_pending: false,
            },
        }
    }

    pub fn history_len(&self) -> usize {
        self.rows.len().saturating_sub(self.viewport_rows)
    }

    pub fn total_rows(&self) -> usize {
        self.rows.len()
    }

    pub fn viewport_row(&self, vp_row: usize) -> Option<&Row> {
        let idx = self.history_len() + vp_row;
        self.rows.get(idx)
    }

    pub fn viewport_row_mut(&mut self, vp_row: usize) -> Option<&mut Row> {
        let idx = self.history_len() + vp_row;
        self.rows.get_mut(idx)
    }

    pub fn logical_row(&self, logical_idx: usize) -> Option<&Row> {
        self.rows.get(logical_idx)
    }

    pub fn clear_viewport(&mut self, blank: Cell) {
        let base = self.history_len();
        for r in 0..self.viewport_rows {
            if let Some(row) = self.rows.get_mut(base + r) {
                row.fill(blank);
            }
        }
    }

    pub fn clear_scrollback(&mut self) {
        let hist = self.history_len();
        for _ in 0..hist {
            self.rows.pop_front();
        }
        self.scroll_offset = 0;
    }

    pub fn scroll_up_region(&mut self, top: usize, bottom: usize, count: usize, blank: Cell, push_history: bool) {
        if top > bottom || bottom >= self.viewport_rows || count == 0 {
            return;
        }
        if push_history && top == 0 && bottom == self.viewport_rows - 1 {
            let max_rows = self.viewport_rows + self.max_scrollback;
            for _ in 0..count {
                self.rows.push_back(Row::new(self.cols, blank));
                while self.rows.len() > max_rows {
                    self.rows.pop_front();
                }
            }
            return;
        }

        let region_len = bottom - top + 1;
        let count = count.min(region_len);
        let base = self.history_len();

        for r in top..=(bottom - count) {
            let src = self.rows[base + r + count].clone();
            self.rows[base + r] = src;
        }
        for r in (bottom + 1 - count)..=bottom {
            self.rows[base + r].fill(blank);
        }
    }

    pub fn scroll_down_region(&mut self, top: usize, bottom: usize, count: usize, blank: Cell) {
        if top > bottom || bottom >= self.viewport_rows || count == 0 {
            return;
        }
        let region_len = bottom - top + 1;
        let count = count.min(region_len);
        let base = self.history_len();

        for r in ((top + count)..=bottom).rev() {
            let src = self.rows[base + r - count].clone();
            self.rows[base + r] = src;
        }
        for r in top..(top + count) {
            self.rows[base + r].fill(blank);
        }
    }
}

// ---------------------------------------------------------------------------
// VT StateMachine
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct StateMachine {
    pub state: ParserState,
    pub params: [u16; MAX_CSI_PARAMS],
    pub param_has_value: [bool; MAX_CSI_PARAMS],
    pub param_count: usize,
    pub intermediates: [u8; MAX_INTERMEDIATES],
    pub intermediate_count: usize,
    pub private_marker: u8,
    pub osc_buf: Vec<u8>,
    pub osc_esc_seen: bool,
    utf8_buf: [u8; 4],
    utf8_len: usize,
    utf8_expected: usize,
}

impl Default for StateMachine {
    fn default() -> Self {
        Self {
            state: ParserState::Ground,
            params: [0; MAX_CSI_PARAMS],
            param_has_value: [false; MAX_CSI_PARAMS],
            param_count: 0,
            intermediates: [0; MAX_INTERMEDIATES],
            intermediate_count: 0,
            private_marker: 0,
            osc_buf: Vec::with_capacity(128),
            osc_esc_seen: false,
            utf8_buf: [0; 4],
            utf8_len: 0,
            utf8_expected: 0,
        }
    }
}

impl StateMachine {
    fn clear_params(&mut self) {
        self.params = [0; MAX_CSI_PARAMS];
        self.param_has_value = [false; MAX_CSI_PARAMS];
        self.param_count = 0;
        self.intermediate_count = 0;
        self.private_marker = 0;
    }

    fn param_or(&self, idx: usize, default: usize) -> usize {
        if idx >= self.param_count || !self.param_has_value[idx] || self.params[idx] == 0 {
            default
        } else {
            self.params[idx] as usize
        }
    }

    fn param_raw(&self, idx: usize, default: usize) -> usize {
        if idx >= self.param_count || !self.param_has_value[idx] {
            default
        } else {
            self.params[idx] as usize
        }
    }
}

// ---------------------------------------------------------------------------
// Tab Metadata for Mica Tab Strip
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct TerminalTab {
    pub title: String,
    pub profile_name: String,
    pub active: bool,
}

// ---------------------------------------------------------------------------
// TerminalCore
// ---------------------------------------------------------------------------

/// Complete `microsoft/terminal` core host: VT parser, dual buffers, modes,
/// OSC metadata, text selection, Mica tab strip, and RGBA32 Atlas renderer.
#[derive(Debug, Clone)]
pub struct MsTerminalCore {
    pub parser: StateMachine,
    pub main_buf: TextBuffer,
    pub alt_buf: TextBuffer,
    pub using_alt_buffer: bool,

    pub scheme_id: ColorSchemeId,
    pub scheme: ColorScheme,

    // Current SGR pen
    pub pen_fg: [u8; 4],
    pub pen_bg: [u8; 4],
    pub pen_attrs: u16,
    pub active_hyperlink_id: u16,

    // DECSET / DECRST modes
    pub cursor_visible: bool,
    pub cursor_blink: bool,
    pub cursor_blink_on: bool,
    pub cursor_shape: CursorShape,
    pub auto_wrap: bool,
    pub origin_mode: bool,
    pub app_cursor_keys: bool,
    pub mouse_x10: bool,
    pub mouse_button_event: bool,
    pub mouse_any_event: bool,
    pub mouse_sgr_mode: bool,
    pub bracketed_paste: bool,

    // OSC metadata
    pub title: String,
    pub cwd: String,
    pub hyperlinks: Vec<String>,

    // Text selection
    pub selection: Option<(SelectionAnchor, SelectionAnchor)>,

    // Mica tab strip state
    pub tabs: Vec<TerminalTab>,
    pub active_tab: usize,
}

impl MsTerminalCore {
    pub fn new(cols: usize, rows: usize, scrollback: usize, scheme_id: ColorSchemeId) -> Self {
        let scheme = ColorScheme::from_id(scheme_id);
        let main_buf = TextBuffer::new(cols, rows, scrollback, &scheme);
        let alt_buf = TextBuffer::new(cols, rows, 0, &scheme);
        Self {
            parser: StateMachine::default(),
            main_buf,
            alt_buf,
            using_alt_buffer: false,
            scheme_id,
            scheme,
            pen_fg: scheme.foreground,
            pen_bg: scheme.background,
            pen_attrs: 0,
            active_hyperlink_id: 0,
            cursor_visible: true,
            cursor_blink: true,
            cursor_blink_on: true,
            cursor_shape: CursorShape::Bar,
            auto_wrap: true,
            origin_mode: false,
            app_cursor_keys: false,
            mouse_x10: false,
            mouse_button_event: false,
            mouse_any_event: false,
            mouse_sgr_mode: false,
            bracketed_paste: false,
            title: String::from("Windows PowerShell"),
            cwd: String::new(),
            hyperlinks: Vec::new(),
            selection: None,
            tabs: vec![TerminalTab {
                title: String::from("Windows PowerShell"),
                profile_name: String::from("PowerShell"),
                active: true,
            }],
            active_tab: 0,
        }
    }

    pub fn active_buf(&self) -> &TextBuffer {
        if self.using_alt_buffer {
            &self.alt_buf
        } else {
            &self.main_buf
        }
    }

    pub fn active_buf_mut(&mut self) -> &mut TextBuffer {
        if self.using_alt_buffer {
            &mut self.alt_buf
        } else {
            &mut self.main_buf
        }
    }

    pub fn set_color_scheme(&mut self, id: ColorSchemeId) {
        self.scheme_id = id;
        self.scheme = ColorScheme::from_id(id);
        self.pen_fg = self.scheme.foreground;
        self.pen_bg = self.scheme.background;
    }

    pub fn toggle_cursor_blink(&mut self) {
        if self.cursor_blink {
            self.cursor_blink_on = !self.cursor_blink_on;
        } else {
            self.cursor_blink_on = true;
        }
    }

    pub fn add_tab(&mut self, title: &str, profile: &str) {
        for tab in &mut self.tabs {
            tab.active = false;
        }
        self.tabs.push(TerminalTab {
            title: title.to_string(),
            profile_name: profile.to_string(),
            active: true,
        });
        self.active_tab = self.tabs.len() - 1;
    }

    pub fn select_tab(&mut self, idx: usize) {
        if idx < self.tabs.len() {
            for (i, tab) in self.tabs.iter_mut().enumerate() {
                tab.active = i == idx;
            }
            self.active_tab = idx;
        }
    }

    pub fn close_tab(&mut self, idx: usize) {
        if self.tabs.len() <= 1 || idx >= self.tabs.len() {
            return;
        }
        self.tabs.remove(idx);
        if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        self.select_tab(self.active_tab);
    }

    pub fn scroll_view_up(&mut self, lines: usize) {
        let buf = self.active_buf_mut();
        let max_scroll = buf.history_len();
        buf.scroll_offset = (buf.scroll_offset + lines).min(max_scroll);
    }

    pub fn scroll_view_down(&mut self, lines: usize) {
        let buf = self.active_buf_mut();
        buf.scroll_offset = buf.scroll_offset.saturating_sub(lines);
    }

    pub fn scroll_to_bottom(&mut self) {
        self.active_buf_mut().scroll_offset = 0;
    }

    /// Feeds raw UTF-8 / VT byte stream into the `StateMachine`.
    pub fn process_bytes(&mut self, data: &[u8]) {
        for &b in data {
            self.feed_byte(b);
        }
    }

    /// Convenience wrapper for feeding a Rust `&str`.
    pub fn process_str(&mut self, s: &str) {
        self.process_bytes(s.as_bytes());
    }

    fn erase_cell(&self) -> Cell {
        Cell {
            ch: ' ',
            fg: self.pen_fg,
            bg: self.pen_bg,
            attrs: 0,
            wide_trail: false,
            hyperlink_id: 0,
        }
    }

    fn save_cursor(&mut self) {
        let fg = self.pen_fg;
        let bg = self.pen_bg;
        let attrs = self.pen_attrs;
        let origin_mode = self.origin_mode;
        let auto_wrap = self.auto_wrap;
        let buf = self.active_buf_mut();
        buf.saved = SavedCursor {
            row: buf.cursor_row,
            col: buf.cursor_col,
            fg,
            bg,
            attrs,
            origin_mode,
            auto_wrap,
            wrap_pending: buf.wrap_pending,
        };
    }

    fn restore_cursor(&mut self) {
        let saved = self.active_buf().saved;
        let buf = self.active_buf_mut();
        buf.cursor_row = saved.row.min(buf.viewport_rows - 1);
        buf.cursor_col = saved.col.min(buf.cols - 1);
        buf.wrap_pending = saved.wrap_pending;
        self.pen_fg = saved.fg;
        self.pen_bg = saved.bg;
        self.pen_attrs = saved.attrs;
        self.origin_mode = saved.origin_mode;
        self.auto_wrap = saved.auto_wrap;
    }

    fn enter_alt_buffer(&mut self) {
        if self.using_alt_buffer {
            return;
        }
        self.save_cursor();
        self.using_alt_buffer = true;
        let blank = Cell::blank(&self.scheme);
        self.alt_buf.clear_viewport(blank);
        self.alt_buf.cursor_row = 0;
        self.alt_buf.cursor_col = 0;
        self.alt_buf.wrap_pending = false;
        self.alt_buf.scroll_top = 0;
        self.alt_buf.scroll_bottom = self.alt_buf.viewport_rows - 1;
        self.alt_buf.scroll_offset = 0;
    }

    fn leave_alt_buffer(&mut self) {
        if !self.using_alt_buffer {
            return;
        }
        self.using_alt_buffer = false;
        self.restore_cursor();
    }

    fn linefeed(&mut self) {
        let blank = self.erase_cell();
        let push_history = !self.using_alt_buffer;
        let buf = self.active_buf_mut();
        buf.wrap_pending = false;
        if buf.cursor_row == buf.scroll_bottom {
            let top = buf.scroll_top;
            let bot = buf.scroll_bottom;
            buf.scroll_up_region(top, bot, 1, blank, push_history);
        } else if buf.cursor_row + 1 < buf.viewport_rows {
            buf.cursor_row += 1;
        }
    }

    fn reverse_index(&mut self) {
        let blank = self.erase_cell();
        let buf = self.active_buf_mut();
        buf.wrap_pending = false;
        if buf.cursor_row == buf.scroll_top {
            let top = buf.scroll_top;
            let bot = buf.scroll_bottom;
            buf.scroll_down_region(top, bot, 1, blank);
        } else if buf.cursor_row > 0 {
            buf.cursor_row -= 1;
        }
    }

    fn print_char(&mut self, ch: char) {
        let is_wide = is_east_asian_wide(ch);
        let auto_wrap = self.auto_wrap;

        if self.active_buf().wrap_pending {
            if auto_wrap {
                let row_idx = self.active_buf().cursor_row;
                if let Some(row) = self.active_buf_mut().viewport_row_mut(row_idx) {
                    row.wrapped = true;
                }
                self.active_buf_mut().cursor_col = 0;
                self.linefeed();
            } else {
                self.active_buf_mut().wrap_pending = false;
            }
        }

        // If a wide character does not fit in the last column, wrap first.
        if is_wide && self.active_buf().cursor_col + 1 >= self.active_buf().cols && auto_wrap {
            let row_idx = self.active_buf().cursor_row;
            if let Some(row) = self.active_buf_mut().viewport_row_mut(row_idx) {
                row.wrapped = true;
            }
            self.active_buf_mut().cursor_col = 0;
            self.linefeed();
        }

        let fg = self.pen_fg;
        let bg = self.pen_bg;
        let attrs = self.pen_attrs;
        let hyperlink_id = self.active_hyperlink_id;

        let buf = self.active_buf_mut();
        let r = buf.cursor_row;
        let c = buf.cursor_col;
        let cols = buf.cols;

        if let Some(row) = buf.viewport_row_mut(r) {
            row.cells[c] = Cell {
                ch,
                fg,
                bg,
                attrs,
                wide_trail: false,
                hyperlink_id,
            };
            if is_wide && c + 1 < cols {
                row.cells[c + 1] = Cell {
                    ch: ' ',
                    fg,
                    bg,
                    attrs,
                    wide_trail: true,
                    hyperlink_id,
                };
            }
        }

        let step = if is_wide { 2 } else { 1 };
        if c + step < cols {
            buf.cursor_col = c + step;
        } else if auto_wrap {
            buf.cursor_col = cols - 1;
            buf.wrap_pending = true;
        } else {
            buf.cursor_col = cols - 1;
        }
        buf.scroll_offset = 0;
    }

    fn execute_c0(&mut self, b: u8) {
        match b {
            0x08 => {
                // BS
                let buf = self.active_buf_mut();
                buf.wrap_pending = false;
                if buf.cursor_col > 0 {
                    buf.cursor_col -= 1;
                }
            }
            0x09 => {
                // HT (8-column tab stops)
                let buf = self.active_buf_mut();
                buf.wrap_pending = false;
                let next_tab = (buf.cursor_col / 8 + 1) * 8;
                buf.cursor_col = next_tab.min(buf.cols - 1);
            }
            0x0A | 0x0B | 0x0C => {
                // LF / VT / FF
                self.linefeed();
            }
            0x0D => {
                // CR
                let buf = self.active_buf_mut();
                buf.wrap_pending = false;
                buf.cursor_col = 0;
            }
            _ => {}
        }
    }

    fn apply_sgr(&mut self) {
        let count = if self.parser.param_count == 0 {
            1
        } else {
            self.parser.param_count
        };
        let params = self.parser.params;

        let mut i = 0;
        while i < count {
            let code = if self.parser.param_count == 0 {
                0
            } else {
                params[i]
            };
            match code {
                0 => {
                    self.pen_fg = self.scheme.foreground;
                    self.pen_bg = self.scheme.background;
                    self.pen_attrs = 0;
                }
                1 => self.pen_attrs |= ATTR_BOLD,
                2 => self.pen_attrs |= ATTR_DIM,
                3 => self.pen_attrs |= ATTR_ITALIC,
                4 => self.pen_attrs |= ATTR_UNDERLINE,
                5 | 6 => self.pen_attrs |= ATTR_BLINK,
                7 => self.pen_attrs |= ATTR_INVERSE,
                8 => self.pen_attrs |= ATTR_INVISIBLE,
                9 => self.pen_attrs |= ATTR_STRIKETHROUGH,
                21 => self.pen_attrs |= ATTR_DOUBLE_UNDERLINE,
                22 => self.pen_attrs &= !(ATTR_BOLD | ATTR_DIM),
                23 => self.pen_attrs &= !ATTR_ITALIC,
                24 => self.pen_attrs &= !(ATTR_UNDERLINE | ATTR_DOUBLE_UNDERLINE),
                25 => self.pen_attrs &= !ATTR_BLINK,
                27 => self.pen_attrs &= !ATTR_INVERSE,
                28 => self.pen_attrs &= !ATTR_INVISIBLE,
                29 => self.pen_attrs &= !ATTR_STRIKETHROUGH,
                30..=37 => {
                    self.pen_fg = self.scheme.palette[(code - 30) as usize];
                }
                38 => {
                    if i + 2 < count && params[i + 1] == 5 {
                        self.pen_fg = self.scheme.resolve_256(params[i + 2] as u8);
                        i += 2;
                    } else if i + 4 < count && params[i + 1] == 2 {
                        self.pen_fg = [
                            params[i + 2] as u8,
                            params[i + 3] as u8,
                            params[i + 4] as u8,
                            0xFF,
                        ];
                        i += 4;
                    }
                }
                39 => self.pen_fg = self.scheme.foreground,
                40..=47 => {
                    self.pen_bg = self.scheme.palette[(code - 40) as usize];
                }
                48 => {
                    if i + 2 < count && params[i + 1] == 5 {
                        self.pen_bg = self.scheme.resolve_256(params[i + 2] as u8);
                        i += 2;
                    } else if i + 4 < count && params[i + 1] == 2 {
                        self.pen_bg = [
                            params[i + 2] as u8,
                            params[i + 3] as u8,
                            params[i + 4] as u8,
                            0xFF,
                        ];
                        i += 4;
                    }
                }
                49 => self.pen_bg = self.scheme.background,
                90..=97 => {
                    self.pen_fg = self.scheme.palette[8 + (code - 90) as usize];
                }
                100..=107 => {
                    self.pen_bg = self.scheme.palette[8 + (code - 100) as usize];
                }
                _ => {}
            }
            i += 1;
        }
    }

    fn set_private_mode(&mut self, mode: u16, enable: bool) {
        match mode {
            1 => self.app_cursor_keys = enable,
            6 => {
                self.origin_mode = enable;
                let buf = self.active_buf_mut();
                buf.cursor_row = if enable { buf.scroll_top } else { 0 };
                buf.cursor_col = 0;
                buf.wrap_pending = false;
            }
            7 => self.auto_wrap = enable,
            12 => {
                self.cursor_blink = enable;
                if !enable {
                    self.cursor_blink_on = true;
                }
            }
            25 => self.cursor_visible = enable,
            1000 => self.mouse_x10 = enable,
            1002 => self.mouse_button_event = enable,
            1003 => self.mouse_any_event = enable,
            1006 => self.mouse_sgr_mode = enable,
            1049 => {
                if enable {
                    self.enter_alt_buffer();
                } else {
                    self.leave_alt_buffer();
                }
            }
            2004 => self.bracketed_paste = enable,
            _ => {}
        }
    }

    fn dispatch_csi(&mut self, final_byte: u8) {
        if self.parser.private_marker == b'?' {
            if final_byte == b'h' || final_byte == b'l' {
                let enable = final_byte == b'h';
                let count = self.parser.param_count;
                let params = self.parser.params;
                for i in 0..count {
                    self.set_private_mode(params[i], enable);
                }
            }
            return;
        }

        let blank = self.erase_cell();
        let push_history = !self.using_alt_buffer;

        match final_byte {
            b'A' => {
                // CUU - Cursor Up
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let limit = if buf.cursor_row >= buf.scroll_top {
                    buf.scroll_top
                } else {
                    0
                };
                buf.cursor_row = buf.cursor_row.saturating_sub(n).max(limit);
                buf.wrap_pending = false;
            }
            b'B' => {
                // CUD - Cursor Down
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let limit = if buf.cursor_row <= buf.scroll_bottom {
                    buf.scroll_bottom
                } else {
                    buf.viewport_rows - 1
                };
                buf.cursor_row = (buf.cursor_row + n).min(limit);
                buf.wrap_pending = false;
            }
            b'C' => {
                // CUF - Cursor Forward
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                buf.cursor_col = (buf.cursor_col + n).min(buf.cols - 1);
                buf.wrap_pending = false;
            }
            b'D' => {
                // CUB - Cursor Backward
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                buf.cursor_col = buf.cursor_col.saturating_sub(n);
                buf.wrap_pending = false;
            }
            b'E' => {
                // CNL - Cursor Next Line
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                buf.cursor_row = (buf.cursor_row + n).min(buf.viewport_rows - 1);
                buf.cursor_col = 0;
                buf.wrap_pending = false;
            }
            b'F' => {
                // CPL - Cursor Previous Line
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                buf.cursor_row = buf.cursor_row.saturating_sub(n);
                buf.cursor_col = 0;
                buf.wrap_pending = false;
            }
            b'G' => {
                // CHA - Cursor Horizontal Absolute
                let col = self.parser.param_or(0, 1) - 1;
                let buf = self.active_buf_mut();
                buf.cursor_col = col.min(buf.cols - 1);
                buf.wrap_pending = false;
            }
            b'd' => {
                // VPA - Vertical Position Absolute
                let row = self.parser.param_or(0, 1) - 1;
                let buf = self.active_buf_mut();
                buf.cursor_row = row.min(buf.viewport_rows - 1);
                buf.wrap_pending = false;
            }
            b'H' | b'f' => {
                // CUP / HVP - Cursor Position
                let row = self.parser.param_or(0, 1) - 1;
                let col = self.parser.param_or(1, 1) - 1;
                let origin = self.origin_mode;
                let buf = self.active_buf_mut();
                buf.cursor_row = if origin {
                    (buf.scroll_top + row).min(buf.scroll_bottom)
                } else {
                    row.min(buf.viewport_rows - 1)
                };
                buf.cursor_col = col.min(buf.cols - 1);
                buf.wrap_pending = false;
            }
            b'J' => {
                // ED - Erase in Display
                let mode = self.parser.param_raw(0, 0);
                let buf = self.active_buf_mut();
                let cr = buf.cursor_row;
                let cc = buf.cursor_col;
                let cols = buf.cols;
                let vp = buf.viewport_rows;
                match mode {
                    0 => {
                        if let Some(row) = buf.viewport_row_mut(cr) {
                            for c in cc..cols {
                                row.cells[c] = blank;
                            }
                        }
                        for r in (cr + 1)..vp {
                            if let Some(row) = buf.viewport_row_mut(r) {
                                row.fill(blank);
                            }
                        }
                    }
                    1 => {
                        for r in 0..cr {
                            if let Some(row) = buf.viewport_row_mut(r) {
                                row.fill(blank);
                            }
                        }
                        if let Some(row) = buf.viewport_row_mut(cr) {
                            for c in 0..=cc.min(cols - 1) {
                                row.cells[c] = blank;
                            }
                        }
                    }
                    2 => {
                        buf.clear_viewport(blank);
                    }
                    3 => {
                        buf.clear_viewport(blank);
                        if push_history {
                            buf.clear_scrollback();
                        }
                    }
                    _ => {}
                }
            }
            b'K' => {
                // EL - Erase in Line
                let mode = self.parser.param_raw(0, 0);
                let buf = self.active_buf_mut();
                let cr = buf.cursor_row;
                let cc = buf.cursor_col;
                let cols = buf.cols;
                if let Some(row) = buf.viewport_row_mut(cr) {
                    match mode {
                        0 => {
                            for c in cc..cols {
                                row.cells[c] = blank;
                            }
                        }
                        1 => {
                            for c in 0..=cc.min(cols - 1) {
                                row.cells[c] = blank;
                            }
                        }
                        2 => row.fill(blank),
                        _ => {}
                    }
                }
            }
            b'L' => {
                // IL - Insert Lines
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                if buf.cursor_row >= buf.scroll_top && buf.cursor_row <= buf.scroll_bottom {
                    let cr = buf.cursor_row;
                    let bot = buf.scroll_bottom;
                    buf.scroll_down_region(cr, bot, n, blank);
                }
            }
            b'M' => {
                // DL - Delete Lines
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                if buf.cursor_row >= buf.scroll_top && buf.cursor_row <= buf.scroll_bottom {
                    let cr = buf.cursor_row;
                    let bot = buf.scroll_bottom;
                    buf.scroll_up_region(cr, bot, n, blank, false);
                }
            }
            b'@' => {
                // ICH - Insert Characters
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let cr = buf.cursor_row;
                let cc = buf.cursor_col;
                let cols = buf.cols;
                if let Some(row) = buf.viewport_row_mut(cr) {
                    let n = n.min(cols.saturating_sub(cc));
                    for c in (cc + n..cols).rev() {
                        row.cells[c] = row.cells[c - n];
                    }
                    for c in cc..(cc + n) {
                        row.cells[c] = blank;
                    }
                }
            }
            b'P' => {
                // DCH - Delete Characters
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let cr = buf.cursor_row;
                let cc = buf.cursor_col;
                let cols = buf.cols;
                if let Some(row) = buf.viewport_row_mut(cr) {
                    let n = n.min(cols.saturating_sub(cc));
                    for c in cc..(cols - n) {
                        row.cells[c] = row.cells[c + n];
                    }
                    for c in (cols - n)..cols {
                        row.cells[c] = blank;
                    }
                }
            }
            b'X' => {
                // ECH - Erase Characters
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let cr = buf.cursor_row;
                let cc = buf.cursor_col;
                let cols = buf.cols;
                if let Some(row) = buf.viewport_row_mut(cr) {
                    for c in cc..(cc + n).min(cols) {
                        row.cells[c] = blank;
                    }
                }
            }
            b'S' => {
                // SU - Scroll Up
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let top = buf.scroll_top;
                let bot = buf.scroll_bottom;
                buf.scroll_up_region(top, bot, n, blank, push_history);
            }
            b'T' => {
                // SD - Scroll Down
                let n = self.parser.param_or(0, 1);
                let buf = self.active_buf_mut();
                let top = buf.scroll_top;
                let bot = buf.scroll_bottom;
                buf.scroll_down_region(top, bot, n, blank);
            }
            b'm' => {
                self.apply_sgr();
            }
            b'r' => {
                // DECSTBM - Set Top and Bottom Margins
                let vp = self.active_buf().viewport_rows;
                let top = self.parser.param_or(0, 1) - 1;
                let bot = (self.parser.param_or(1, vp) - 1).min(vp - 1);
                let origin = self.origin_mode;
                let buf = self.active_buf_mut();
                if top < bot {
                    buf.scroll_top = top;
                    buf.scroll_bottom = bot;
                } else {
                    buf.scroll_top = 0;
                    buf.scroll_bottom = vp - 1;
                }
                buf.cursor_row = if origin { buf.scroll_top } else { 0 };
                buf.cursor_col = 0;
                buf.wrap_pending = false;
            }
            b's' => self.save_cursor(),
            b'u' => self.restore_cursor(),
            _ => {}
        }
    }

    fn dispatch_osc(&mut self) {
        let raw = String::from_utf8_lossy(&self.parser.osc_buf).into_owned();
        let Some((cmd_str, payload)) = raw.split_once(';') else {
            return;
        };
        let Ok(cmd) = cmd_str.parse::<u16>() else {
            return;
        };
        match cmd {
            0 | 2 => {
                self.title = payload.to_string();
                if let Some(tab) = self.tabs.get_mut(self.active_tab) {
                    tab.title = payload.to_string();
                }
            }
            7 => {
                self.cwd = payload.to_string();
            }
            8 => {
                // OSC 8 ; params ; uri
                if let Some((_params, uri)) = payload.split_once(';') {
                    if uri.is_empty() {
                        self.active_hyperlink_id = 0;
                    } else {
                        self.hyperlinks.push(uri.to_string());
                        self.active_hyperlink_id = self.hyperlinks.len() as u16;
                    }
                }
            }
            _ => {}
        }
    }

    fn full_reset(&mut self) {
        self.using_alt_buffer = false;
        self.pen_fg = self.scheme.foreground;
        self.pen_bg = self.scheme.background;
        self.pen_attrs = 0;
        self.active_hyperlink_id = 0;
        self.origin_mode = false;
        self.auto_wrap = true;
        self.cursor_visible = true;
        let blank = Cell::blank(&self.scheme);
        self.main_buf.clear_viewport(blank);
        self.main_buf.cursor_row = 0;
        self.main_buf.cursor_col = 0;
        self.main_buf.wrap_pending = false;
        self.main_buf.scroll_top = 0;
        self.main_buf.scroll_bottom = self.main_buf.viewport_rows - 1;
    }

    fn feed_byte(&mut self, b: u8) {
        // Anywhere transitions (Paul Williams VT500)
        if b == 0x18 || b == 0x1A {
            self.parser.state = ParserState::Ground;
            self.parser.utf8_expected = 0;
            self.parser.utf8_len = 0;
            return;
        }
        if b == 0x1B {
            if self.parser.state == ParserState::OscString {
                self.parser.osc_esc_seen = true;
                return;
            }
            self.parser.state = ParserState::Escape;
            self.parser.intermediate_count = 0;
            self.parser.utf8_expected = 0;
            self.parser.utf8_len = 0;
            return;
        }

        match self.parser.state {
            ParserState::Ground => {
                if b < 0x20 {
                    self.parser.utf8_expected = 0;
                    self.parser.utf8_len = 0;
                    self.execute_c0(b);
                } else if b < 0x7F {
                    self.parser.utf8_expected = 0;
                    self.parser.utf8_len = 0;
                    self.print_char(b as char);
                } else if b >= 0x80 {
                    self.feed_utf8_byte(b);
                }
            }
            ParserState::Escape => {
                if b < 0x20 {
                    self.execute_c0(b);
                } else if (0x20..=0x2F).contains(&b) {
                    if self.parser.intermediate_count < MAX_INTERMEDIATES {
                        let idx = self.parser.intermediate_count;
                        self.parser.intermediates[idx] = b;
                        self.parser.intermediate_count += 1;
                    }
                    self.parser.state = ParserState::EscapeIntermediate;
                } else if b == b'[' {
                    self.parser.clear_params();
                    self.parser.state = ParserState::CsiEntry;
                } else if b == b']' {
                    self.parser.osc_buf.clear();
                    self.parser.osc_esc_seen = false;
                    self.parser.state = ParserState::OscString;
                } else if b == b'P' {
                    self.parser.clear_params();
                    self.parser.state = ParserState::DcsEntry;
                } else if b == b'X' || b == b'^' || b == b'_' {
                    self.parser.state = ParserState::SosPmApcString;
                } else {
                    match b {
                        b'7' => self.save_cursor(),
                        b'8' => self.restore_cursor(),
                        b'D' => self.linefeed(),
                        b'E' => {
                            self.active_buf_mut().cursor_col = 0;
                            self.linefeed();
                        }
                        b'M' => self.reverse_index(),
                        b'c' => self.full_reset(),
                        _ => {}
                    }
                    self.parser.state = ParserState::Ground;
                }
            }
            ParserState::EscapeIntermediate => {
                if b < 0x20 {
                    self.execute_c0(b);
                } else if (0x20..=0x2F).contains(&b) {
                    if self.parser.intermediate_count < MAX_INTERMEDIATES {
                        let idx = self.parser.intermediate_count;
                        self.parser.intermediates[idx] = b;
                        self.parser.intermediate_count += 1;
                    }
                } else if (0x30..=0x7E).contains(&b) {
                    self.parser.state = ParserState::Ground;
                }
            }
            ParserState::CsiEntry => {
                if b < 0x20 {
                    self.execute_c0(b);
                } else if (0x20..=0x2F).contains(&b) {
                    if self.parser.intermediate_count < MAX_INTERMEDIATES {
                        let idx = self.parser.intermediate_count;
                        self.parser.intermediates[idx] = b;
                        self.parser.intermediate_count += 1;
                    }
                    self.parser.state = ParserState::CsiIntermediate;
                } else if b.is_ascii_digit() {
                    self.parser.param_count = 1;
                    self.parser.params[0] = (b - b'0') as u16;
                    self.parser.param_has_value[0] = true;
                    self.parser.state = ParserState::CsiParam;
                } else if b == b';' {
                    self.parser.param_count = 2;
                    self.parser.state = ParserState::CsiParam;
                } else if matches!(b, b'?' | b'>' | b'<' | b'=') {
                    self.parser.private_marker = b;
                    self.parser.state = ParserState::CsiParam;
                } else if b == b':' {
                    self.parser.state = ParserState::CsiIgnore;
                } else if (0x40..=0x7E).contains(&b) {
                    self.dispatch_csi(b);
                    self.parser.state = ParserState::Ground;
                }
            }
            ParserState::CsiParam => {
                if b < 0x20 {
                    self.execute_c0(b);
                } else if b.is_ascii_digit() {
                    if self.parser.param_count == 0 {
                        self.parser.param_count = 1;
                    }
                    let idx = self.parser.param_count - 1;
                    if idx < MAX_CSI_PARAMS {
                        let val = (self.parser.params[idx] as u32) * 10 + (b - b'0') as u32;
                        self.parser.params[idx] = val.min(u16::MAX as u32) as u16;
                        self.parser.param_has_value[idx] = true;
                    }
                } else if b == b';' || b == b':' {
                    if self.parser.param_count == 0 {
                        self.parser.param_count = 1;
                    }
                    if self.parser.param_count < MAX_CSI_PARAMS {
                        self.parser.param_count += 1;
                    }
                } else if (0x20..=0x2F).contains(&b) {
                    if self.parser.intermediate_count < MAX_INTERMEDIATES {
                        let idx = self.parser.intermediate_count;
                        self.parser.intermediates[idx] = b;
                        self.parser.intermediate_count += 1;
                    }
                    self.parser.state = ParserState::CsiIntermediate;
                } else if (0x3C..=0x3F).contains(&b) {
                    self.parser.state = ParserState::CsiIgnore;
                } else if (0x40..=0x7E).contains(&b) {
                    self.dispatch_csi(b);
                    self.parser.state = ParserState::Ground;
                }
            }
            ParserState::CsiIntermediate => {
                if b < 0x20 {
                    self.execute_c0(b);
                } else if (0x20..=0x2F).contains(&b) {
                    if self.parser.intermediate_count < MAX_INTERMEDIATES {
                        let idx = self.parser.intermediate_count;
                        self.parser.intermediates[idx] = b;
                        self.parser.intermediate_count += 1;
                    }
                } else if (0x30..=0x3F).contains(&b) {
                    self.parser.state = ParserState::CsiIgnore;
                } else if (0x40..=0x7E).contains(&b) {
                    self.dispatch_csi(b);
                    self.parser.state = ParserState::Ground;
                }
            }
            ParserState::CsiIgnore => {
                if b < 0x20 {
                    self.execute_c0(b);
                } else if (0x40..=0x7E).contains(&b) {
                    self.parser.state = ParserState::Ground;
                }
            }
            ParserState::OscString => {
                if self.parser.osc_esc_seen {
                    self.parser.osc_esc_seen = false;
                    if b == b'\\' {
                        self.dispatch_osc();
                        self.parser.state = ParserState::Ground;
                        return;
                    }
                    self.parser.state = ParserState::Escape;
                    return;
                }
                if b == 0x07 {
                    self.dispatch_osc();
                    self.parser.state = ParserState::Ground;
                } else if b >= 0x20 && self.parser.osc_buf.len() < MAX_OSC_LEN {
                    self.parser.osc_buf.push(b);
                }
            }
            ParserState::DcsEntry => {
                if (0x30..=0x3F).contains(&b) {
                    self.parser.state = ParserState::DcsParam;
                } else if (0x40..=0x7E).contains(&b) {
                    self.parser.state = ParserState::DcsPassthrough;
                }
            }
            ParserState::DcsParam => {
                if (0x40..=0x7E).contains(&b) {
                    self.parser.state = ParserState::DcsPassthrough;
                }
            }
            ParserState::DcsIgnore | ParserState::DcsPassthrough | ParserState::SosPmApcString => {
                if b == 0x9C {
                    self.parser.state = ParserState::Ground;
                }
            }
        }
    }

    fn feed_utf8_byte(&mut self, b: u8) {
        if (b & 0xE0) == 0xC0 {
            self.parser.utf8_buf[0] = b;
            self.parser.utf8_len = 1;
            self.parser.utf8_expected = 2;
        } else if (b & 0xF0) == 0xE0 {
            self.parser.utf8_buf[0] = b;
            self.parser.utf8_len = 1;
            self.parser.utf8_expected = 3;
        } else if (b & 0xF8) == 0xF0 {
            self.parser.utf8_buf[0] = b;
            self.parser.utf8_len = 1;
            self.parser.utf8_expected = 4;
        } else if (b & 0xC0) == 0x80 && self.parser.utf8_expected > self.parser.utf8_len {
            let idx = self.parser.utf8_len;
            self.parser.utf8_buf[idx] = b;
            self.parser.utf8_len += 1;
            if self.parser.utf8_len == self.parser.utf8_expected {
                let len = self.parser.utf8_len;
                let slice = self.parser.utf8_buf;
                self.parser.utf8_len = 0;
                self.parser.utf8_expected = 0;
                if let Ok(s) = std::str::from_utf8(&slice[..len]) {
                    if let Some(ch) = s.chars().next() {
                        self.print_char(ch);
                    }
                }
            }
        } else {
            self.parser.utf8_len = 0;
            self.parser.utf8_expected = 0;
        }
    }

    // -----------------------------------------------------------------------
    // Resize with Soft-Wrap Reflow
    // -----------------------------------------------------------------------

    /// Resizes the terminal viewport, unwrapping soft-wrapped logical lines
    /// and re-wrapping them to `new_cols`.
    pub fn resize(&mut self, new_cols: usize, new_rows: usize) {
        let new_cols = new_cols.max(1);
        let new_rows = new_rows.max(1);
        let blank = Cell::blank(&self.scheme);

        // Trim trailing completely empty viewport rows below the cursor so reflow
        // does not inflate scrollback with blank lines.
        let old_hist = self.main_buf.history_len();
        let cursor_logical = old_hist + self.main_buf.cursor_row;
        let mut content_end = self.main_buf.rows.len();
        while content_end > cursor_logical + 1 {
            if let Some(row) = self.main_buf.rows.get(content_end - 1) {
                if row.trimmed_len() == 0 && !row.wrapped {
                    content_end -= 1;
                    continue;
                }
            }
            break;
        }

        let mut reflowed: VecDeque<Row> = VecDeque::new();
        let mut r = 0;
        while r < content_end {
            let mut logical_cells: Vec<Cell> = Vec::new();
            while r < content_end {
                let row = &self.main_buf.rows[r];
                let len = row.trimmed_len();
                for c in 0..len {
                    if !row.cells[c].wide_trail {
                        logical_cells.push(row.cells[c]);
                    }
                }
                let was_wrapped = row.wrapped;
                r += 1;
                if !was_wrapped {
                    break;
                }
            }

            if logical_cells.is_empty() {
                reflowed.push_back(Row::new(new_cols, blank));
                continue;
            }

            let mut cur_row = Row::new(new_cols, blank);
            let mut col = 0;
            for cell in logical_cells {
                if col >= new_cols {
                    cur_row.wrapped = true;
                    reflowed.push_back(cur_row);
                    cur_row = Row::new(new_cols, blank);
                    col = 0;
                }
                cur_row.cells[col] = cell;
                col += 1;
            }
            cur_row.wrapped = false;
            reflowed.push_back(cur_row);
        }

        while reflowed.len() < new_rows {
            reflowed.push_back(Row::new(new_cols, blank));
        }

        let max_rows = new_rows + self.main_buf.max_scrollback;
        while reflowed.len() > max_rows {
            reflowed.pop_front();
        }

        self.main_buf.rows = reflowed;
        self.main_buf.cols = new_cols;
        self.main_buf.viewport_rows = new_rows;
        self.main_buf.scroll_top = 0;
        self.main_buf.scroll_bottom = new_rows - 1;
        self.main_buf.cursor_row = self.main_buf.cursor_row.min(new_rows - 1);
        self.main_buf.cursor_col = self.main_buf.cursor_col.min(new_cols - 1);
        self.main_buf.wrap_pending = false;
        self.main_buf.scroll_offset = self
            .main_buf
            .scroll_offset
            .min(self.main_buf.history_len());

        // Alternate screen buffer does not keep scrollback; rebuild cleanly.
        self.alt_buf = TextBuffer::new(new_cols, new_rows, 0, &self.scheme);
    }

    // -----------------------------------------------------------------------
    // Text Selection & Extraction
    // -----------------------------------------------------------------------

    pub fn set_selection(&mut self, start: SelectionAnchor, end: SelectionAnchor) {
        self.selection = Some((start, end));
    }

    pub fn clear_selection(&mut self) {
        self.selection = None;
    }

    fn normalized_selection(&self) -> Option<(SelectionAnchor, SelectionAnchor)> {
        self.selection.map(|(a, b)| if a <= b { (a, b) } else { (b, a) })
    }

    pub fn is_cell_selected(&self, logical_row: usize, col: usize) -> bool {
        let Some((a, b)) = self.normalized_selection() else {
            return false;
        };
        if logical_row < a.row || logical_row > b.row {
            return false;
        }
        if logical_row == a.row && logical_row == b.row {
            col >= a.col && col <= b.col
        } else if logical_row == a.row {
            col >= a.col
        } else if logical_row == b.row {
            col <= b.col
        } else {
            true
        }
    }

    /// Extracts selected text from the active `TextBuffer`, joining soft-wrapped
    /// rows without inserting spurious newlines.
    pub fn extract_selected_text(&self) -> String {
        let Some((a, b)) = self.normalized_selection() else {
            return String::new();
        };
        let buf = self.active_buf();
        let mut out = String::new();

        for r in a.row..=b.row {
            let Some(row) = buf.logical_row(r) else {
                continue;
            };
            let c_start = if r == a.row {
                a.col.min(buf.cols.saturating_sub(1))
            } else {
                0
            };
            let mut c_end = if r == b.row {
                b.col.min(buf.cols.saturating_sub(1))
            } else {
                buf.cols.saturating_sub(1)
            };

            if r < b.row && !row.wrapped {
                while c_end > c_start && row.cells[c_end].ch == ' ' {
                    c_end -= 1;
                }
                if c_end == c_start && row.cells[c_end].ch == ' ' {
                    out.push('\n');
                    continue;
                }
            }

            for c in c_start..=c_end {
                let cell = &row.cells[c];
                if !cell.wide_trail {
                    out.push(cell.ch);
                }
            }
            if r < b.row && !row.wrapped {
                out.push('\n');
            }
        }
        out
    }

    /// Helper to read a viewport line as a trimmed string (useful for diagnostics and tests).
    pub fn viewport_line_text(&self, vp_row: usize) -> String {
        let Some(row) = self.active_buf().viewport_row(vp_row) else {
            return String::new();
        };
        let s: String = row
            .cells
            .iter()
            .filter(|c| !c.wide_trail)
            .map(|c| c.ch)
            .collect();
        s.trim_end().to_string()
    }

    // -----------------------------------------------------------------------
    // Software Atlas RGBA32 Renderer (AtlasEngine)
    // -----------------------------------------------------------------------

    /// Renders the Windows Terminal Mica tab strip, monospace cell grid,
    /// selection highlight, cursor overlay, and scrollbar into an RGBA32 framebuffer.
    pub fn render_rgba32(
        &self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        cell_w: usize,
        cell_h: usize,
    ) {
        if width == 0 || height == 0 || cell_w == 0 || cell_h == 0 {
            return;
        }
        if rgba.len() < width * height * 4 {
            return;
        }

        // 1. Clear surface with scheme background
        fill_rect(rgba, width, height, 0, 0, width as i32, height as i32, self.scheme.background);

        // 2. Authentic Windows Terminal Mica tab strip
        self.render_mica_tab_strip(rgba, width, height);

        // 3. Monospace cell grid (Cascadia Mono / Consolas via draw_text_rgba32)
        let buf = self.active_buf();
        let history = buf.history_len();
        let clamped_scroll = buf.scroll_offset.min(history);
        let top_logical = history - clamped_scroll;

        let grid_x0: i32 = 6;
        let grid_y0: i32 = TAB_STRIP_HEIGHT as i32 + 4;
        let grid_max_x = (width.saturating_sub(SCROLLBAR_WIDTH)) as i32;
        let font_size = ((cell_h as f32) * 0.78).clamp(10.0, 24.0);
        let mut ch_buf = [0u8; 4];

        for vr in 0..buf.viewport_rows {
            let logical_r = top_logical + vr;
            let Some(row) = buf.logical_row(logical_r) else {
                break;
            };
            let py = grid_y0 + (vr * cell_h) as i32;
            if py >= height as i32 {
                break;
            }

            for c in 0..buf.cols {
                let cell = &row.cells[c];
                let px = grid_x0 + (c * cell_w) as i32;
                if px >= grid_max_x {
                    break;
                }

                let mut fg = cell.fg;
                let mut bg = cell.bg;

                if (cell.attrs & ATTR_INVERSE) != 0 {
                    std::mem::swap(&mut fg, &mut bg);
                }
                if (cell.attrs & ATTR_DIM) != 0 {
                    fg[0] = ((fg[0] as u16 * 165) / 255) as u8;
                    fg[1] = ((fg[1] as u16 * 165) / 255) as u8;
                    fg[2] = ((fg[2] as u16 * 165) / 255) as u8;
                }
                if self.is_cell_selected(logical_r, c) {
                    bg = self.scheme.selection_bg;
                }

                fill_rect(rgba, width, height, px, py, cell_w as i32, cell_h as i32, bg);

                if !cell.wide_trail && cell.ch != ' ' && (cell.attrs & ATTR_INVISIBLE) == 0 {
                    let s = cell.ch.encode_utf8(&mut ch_buf);
                    let style = TextStyle::new(
                        font_size,
                        (cell.attrs & ATTR_BOLD) != 0,
                        (cell.attrs & ATTR_ITALIC) != 0,
                        true,
                    );
                    draw_text_rgba32(
                        rgba,
                        width,
                        px + 1,
                        py + 2,
                        s,
                        fg,
                        style,
                        (px + cell_w as i32).min(grid_max_x),
                    );
                }

                if (cell.attrs & ATTR_UNDERLINE) != 0 {
                    fill_rect(rgba, width, height, px, py + cell_h as i32 - 2, cell_w as i32, 1, fg);
                }
                if (cell.attrs & ATTR_DOUBLE_UNDERLINE) != 0 {
                    fill_rect(rgba, width, height, px, py + cell_h as i32 - 3, cell_w as i32, 1, fg);
                    fill_rect(rgba, width, height, px, py + cell_h as i32 - 1, cell_w as i32, 1, fg);
                }
                if (cell.attrs & ATTR_STRIKETHROUGH) != 0 {
                    fill_rect(rgba, width, height, px, py + (cell_h as i32) / 2, cell_w as i32, 1, fg);
                }
            }
        }

        // 4. Cursor overlay
        if self.cursor_visible
            && (!self.cursor_blink || self.cursor_blink_on)
            && clamped_scroll == 0
        {
            let cx = grid_x0 + (buf.cursor_col * cell_w) as i32;
            let cy = grid_y0 + (buf.cursor_row * cell_h) as i32;
            let cc = self.scheme.cursor_color;
            match self.cursor_shape {
                CursorShape::Bar => {
                    fill_rect(rgba, width, height, cx, cy, 2, cell_h as i32, cc);
                }
                CursorShape::Vintage => {
                    let h = (cell_h as i32 / 4).max(3);
                    fill_rect(rgba, width, height, cx, cy + cell_h as i32 - h, cell_w as i32, h, cc);
                }
                CursorShape::Underscore => {
                    fill_rect(rgba, width, height, cx, cy + cell_h as i32 - 2, cell_w as i32, 2, cc);
                }
                CursorShape::FilledBox => {
                    fill_rect(rgba, width, height, cx, cy, cell_w as i32, cell_h as i32, cc);
                }
                CursorShape::EmptyBox => {
                    fill_rect(rgba, width, height, cx, cy, cell_w as i32, 1, cc);
                    fill_rect(rgba, width, height, cx, cy + cell_h as i32 - 1, cell_w as i32, 1, cc);
                    fill_rect(rgba, width, height, cx, cy, 1, cell_h as i32, cc);
                    fill_rect(rgba, width, height, cx + cell_w as i32 - 1, cy, 1, cell_h as i32, cc);
                }
            }
        }

        // 5. Scrollbar track and proportional thumb
        self.render_scrollbar(rgba, width, height, history, clamped_scroll);
    }

    fn render_mica_tab_strip(&self, rgba: &mut [u8], width: usize, height: usize) {
        let strip_h = TAB_STRIP_HEIGHT as i32;
        // Mica base header tint
        fill_rect(rgba, width, height, 0, 0, width as i32, strip_h, [0x20, 0x20, 0x24, 0xFF]);
        // Subtle 1px bottom divider
        fill_rect(rgba, width, height, 0, strip_h - 1, width as i32, 1, [0x30, 0x30, 0x36, 0xFF]);

        let ui_style = TextStyle::new(11.0, false, false, false);
        let mut tab_x: i32 = 8;
        let tab_w: i32 = 180;

        for (idx, tab) in self.tabs.iter().enumerate() {
            let active = idx == self.active_tab;
            let bg = if active {
                self.scheme.background
            } else {
                [0x26, 0x26, 0x2B, 0xFF]
            };
            let fg = if active {
                [0xF2, 0xF2, 0xF2, 0xFF]
            } else {
                [0xB4, 0xB4, 0xBC, 0xFF]
            };

            fill_rect(rgba, width, height, tab_x, 6, tab_w, strip_h - 6, bg);
            // Active tab top accent bar (Windows 11 accent blue)
            if active {
                fill_rect(rgba, width, height, tab_x, 6, tab_w, 2, [0x60, 0xCD, 0xFF, 0xFF]);
            }
            draw_text_rgba32(
                rgba,
                width,
                tab_x + 10,
                14,
                &tab.title,
                fg,
                ui_style,
                tab_x + tab_w - 24,
            );
            // Per-tab close 'x'
            draw_text_rgba32(
                rgba,
                width,
                tab_x + tab_w - 16,
                14,
                "x",
                fg,
                ui_style,
                tab_x + tab_w - 4,
            );
            tab_x += tab_w + 4;
        }

        // New tab '+' button
        fill_rect(rgba, width, height, tab_x + 2, 10, 22, 20, [0x2C, 0x2C, 0x32, 0xFF]);
        draw_text_rgba32(
            rgba,
            width,
            tab_x + 9,
            15,
            "+",
            [0xE6, 0xE6, 0xEC, 0xFF],
            ui_style,
            tab_x + 24,
        );

        // Profile dropdown chevron 'v'
        fill_rect(rgba, width, height, tab_x + 26, 10, 18, 20, [0x2C, 0x2C, 0x32, 0xFF]);
        draw_text_rgba32(
            rgba,
            width,
            tab_x + 31,
            15,
            "v",
            [0xC8, 0xC8, 0xD0, 0xFF],
            ui_style,
            tab_x + 44,
        );

        // Window caption buttons (-, [], X) on the right
        if width > 138 {
            let cap_x = width as i32 - 138;
            draw_text_rgba32(rgba, width, cap_x + 18, 13, "_", [0xD8, 0xD8, 0xE0, 0xFF], ui_style, cap_x + 42);
            draw_text_rgba32(rgba, width, cap_x + 62, 13, "[]", [0xD8, 0xD8, 0xE0, 0xFF], ui_style, cap_x + 88);
            draw_text_rgba32(rgba, width, cap_x + 110, 13, "X", [0xF0, 0x78, 0x78, 0xFF], ui_style, width as i32 - 4);
        }
    }

    fn render_scrollbar(
        &self,
        rgba: &mut [u8],
        width: usize,
        height: usize,
        history: usize,
        clamped_scroll: usize,
    ) {
        if width <= SCROLLBAR_WIDTH || height <= TAB_STRIP_HEIGHT {
            return;
        }
        let sb_x = (width - SCROLLBAR_WIDTH) as i32;
        let sb_y = TAB_STRIP_HEIGHT as i32;
        let sb_h = (height - TAB_STRIP_HEIGHT) as i32;

        fill_rect(
            rgba,
            width,
            height,
            sb_x,
            sb_y,
            SCROLLBAR_WIDTH as i32,
            sb_h,
            [0x18, 0x18, 0x1C, 0xFF],
        );

        let buf = self.active_buf();
        let total = buf.total_rows().max(1);
        let thumb_h = ((buf.viewport_rows * sb_h as usize) / total)
            .max(20)
            .min(sb_h as usize) as i32;
        let travel = sb_h - thumb_h;
        let thumb_y = if history == 0 {
            sb_y + travel
        } else {
            sb_y + (((history - clamped_scroll) * travel as usize) / history) as i32
        };

        fill_rect(
            rgba,
            width,
            height,
            sb_x + 2,
            thumb_y,
            (SCROLLBAR_WIDTH - 4) as i32,
            thumb_h,
            [0x5A, 0x5A, 0x62, 0xFF],
        );
    }
}

// ---------------------------------------------------------------------------
// Pixel & Unicode Helpers
// ---------------------------------------------------------------------------

fn fill_rect(
    rgba: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    color: [u8; 4],
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(width as i32).max(0) as usize;
    let y1 = (y + h).min(height as i32).max(0) as usize;

    for py in y0..y1 {
        let row_base = py * width * 4;
        for px in x0..x1 {
            let off = row_base + px * 4;
            rgba[off] = color[0];
            rgba[off + 1] = color[1];
            rgba[off + 2] = color[2];
            rgba[off + 3] = color[3];
        }
    }
}

fn is_east_asian_wide(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x1100..=0x115F
            | 0x2E80..=0xA4CF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE10..=0xFE19
            | 0xFE30..=0xFE6F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x20000..=0x2FFFD
            | 0x30000..=0x3FFFD
    )
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csi_cursor_movement_and_editing() {
        let mut term = MsTerminalCore::new(40, 10, 100, ColorSchemeId::Campbell);
        term.process_str("\x1b[3;5HHello");
        assert_eq!(term.active_buf().cursor_row, 2);
        assert_eq!(term.active_buf().cursor_col, 9);
        assert_eq!(term.viewport_line_text(2), "    Hello");

        // CUU, CUB, CUD, CUF, CHA, CNL, CPL
        term.process_str("\x1b[1A\x1b[2DX");
        assert_eq!(term.active_buf().cursor_row, 1);
        assert_eq!(term.active_buf().cursor_col, 8);
        assert_eq!(term.active_buf().viewport_row(1).unwrap().cells[7].ch, 'X');

        term.process_str("\x1b[2B\x1b[1GWorld");
        assert_eq!(term.active_buf().cursor_row, 3);
        assert_eq!(term.viewport_line_text(3), "World");

        // ICH & DCH
        term.process_str("\x1b[4;1H\x1b[2@AB");
        assert_eq!(term.viewport_line_text(3), "ABWorld");
        term.process_str("\x1b[4;1H\x1b[2P");
        assert_eq!(term.viewport_line_text(3), "World");

        // EL (erase right)
        term.process_str("\x1b[4;3H\x1b[0K");
        assert_eq!(term.viewport_line_text(3), "Wo");
    }

    #[test]
    fn sgr_truecolor_256_and_attributes() {
        let mut term = MsTerminalCore::new(40, 5, 100, ColorSchemeId::Campbell);
        // 24-bit TrueColor fg (12, 200, 99) + bg (30, 40, 50) + bold + italic + underline
        term.process_str("\x1b[1;3;4;38;2;12;200;99;48;2;30;40;50mA");
        // 256-color index 196 (bright red in 6x6x6 cube: 255, 0, 0) + strikethrough
        term.process_str("\x1b[0;9;38;5;196mB");
        // Standard bright green (92) + inverse (7)
        term.process_str("\x1b[0;7;92mC");
        // Reset
        term.process_str("\x1b[0mD");

        let row = term.active_buf().viewport_row(0).unwrap();
        let a = row.cells[0];
        assert_eq!(a.ch, 'A');
        assert_eq!(a.fg, [12, 200, 99, 0xFF]);
        assert_eq!(a.bg, [30, 40, 50, 0xFF]);
        assert_eq!(a.attrs & (ATTR_BOLD | ATTR_ITALIC | ATTR_UNDERLINE), ATTR_BOLD | ATTR_ITALIC | ATTR_UNDERLINE);

        let b = row.cells[1];
        assert_eq!(b.ch, 'B');
        assert_eq!(b.fg, [255, 0, 0, 0xFF]);
        assert_ne!(b.attrs & ATTR_STRIKETHROUGH, 0);

        let c = row.cells[2];
        assert_eq!(c.ch, 'C');
        assert_eq!(c.fg, ColorScheme::from_id(ColorSchemeId::Campbell).palette[10]);
        assert_ne!(c.attrs & ATTR_INVERSE, 0);

        let d = row.cells[3];
        assert_eq!(d.ch, 'D');
        assert_eq!(d.fg, ColorScheme::from_id(ColorSchemeId::Campbell).foreground);
        assert_eq!(d.attrs, 0);
    }

    #[test]
    fn alternate_screen_buffer_preserves_main_state() {
        let mut term = MsTerminalCore::new(40, 8, 100, ColorSchemeId::OneHalfDark);
        term.process_str("Main line 1\r\nMain line 2");
        let saved_row = term.active_buf().cursor_row;
        let saved_col = term.active_buf().cursor_col;

        // Enter alternate screen (?1049h)
        term.process_str("\x1b[?1049h");
        assert!(term.using_alt_buffer);
        assert_eq!(term.viewport_line_text(0), "");
        term.process_str("Alt screen UI");
        assert_eq!(term.viewport_line_text(0), "Alt screen UI");

        // Leave alternate screen (?1049l)
        term.process_str("\x1b[?1049l");
        assert!(!term.using_alt_buffer);
        assert_eq!(term.viewport_line_text(0), "Main line 1");
        assert_eq!(term.viewport_line_text(1), "Main line 2");
        assert_eq!(term.active_buf().cursor_row, saved_row);
        assert_eq!(term.active_buf().cursor_col, saved_col);
    }

    #[test]
    fn decset_modes_and_osc_title_cwd_hyperlinks() {
        let mut term = MsTerminalCore::new(60, 10, 100, ColorSchemeId::Campbell);

        // DECSET / DECRST
        term.process_str("\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[?2004h");
        assert!(!term.cursor_visible);
        assert!(term.mouse_x10);
        assert!(term.mouse_sgr_mode);
        assert!(term.bracketed_paste);

        term.process_str("\x1b[?25h\x1b[?1000l\x1b[?2004l");
        assert!(term.cursor_visible);
        assert!(!term.mouse_x10);
        assert!(!term.bracketed_paste);

        // OSC 0 title (BEL terminated)
        term.process_str("\x1b]0;vibeDOS Terminal\x07");
        assert_eq!(term.title, "vibeDOS Terminal");
        assert_eq!(term.tabs[0].title, "vibeDOS Terminal");

        // OSC 2 title (ST terminated)
        term.process_str("\x1b]2;PowerShell 7\x1b\\");
        assert_eq!(term.title, "PowerShell 7");

        // OSC 7 CWD
        term.process_str("\x1b]7;file://localhost/C:/Users/dev\x07");
        assert_eq!(term.cwd, "file://localhost/C:/Users/dev");

        // OSC 8 Hyperlink
        term.process_str("\x1b]8;;https://example.com\x07Link\x1b]8;;\x07 Plain");
        assert_eq!(term.hyperlinks.len(), 1);
        assert_eq!(term.hyperlinks[0], "https://example.com");
        let row = term.active_buf().viewport_row(0).unwrap();
        assert_eq!(row.cells[0].hyperlink_id, 1);
        assert_eq!(row.cells[3].hyperlink_id, 1);
        assert_eq!(row.cells[5].hyperlink_id, 0);
    }

    #[test]
    fn decstbm_scroll_margins_and_decsc_decrc() {
        let mut term = MsTerminalCore::new(20, 6, 50, ColorSchemeId::Vintage);
        for i in 0..6 {
            term.process_str(&format!("\x1b[{};1HLine{}", i + 1, i));
        }

        // Set scroll margins to rows 2..=4 (1-based)
        term.process_str("\x1b[2;4r");
        assert_eq!(term.active_buf().scroll_top, 1);
        assert_eq!(term.active_buf().scroll_bottom, 3);

        // Scroll up 1 line inside margin
        term.process_str("\x1b[1S");
        assert_eq!(term.viewport_line_text(0), "Line0");
        assert_eq!(term.viewport_line_text(1), "Line2");
        assert_eq!(term.viewport_line_text(2), "Line3");
        assert_eq!(term.viewport_line_text(3), "");
        assert_eq!(term.viewport_line_text(4), "Line4");

        // DECSC / DECRC
        term.process_str("\x1b[3;6H\x1b[31m\x1b7\x1b[1;1H\x1b[0m\x1b8Z");
        assert_eq!(term.active_buf().cursor_row, 2);
        assert_eq!(term.active_buf().cursor_col, 6);
        let cell = term.active_buf().viewport_row(2).unwrap().cells[5];
        assert_eq!(cell.ch, 'Z');
        assert_eq!(cell.fg, ColorScheme::from_id(ColorSchemeId::Vintage).palette[1]);
    }

    #[test]
    fn scrollback_ring_and_text_selection_extraction() {
        let mut term = MsTerminalCore::new(30, 4, 20, ColorSchemeId::Campbell);
        for i in 0..10 {
            if i > 0 {
                term.process_str("\r\n");
            }
            term.process_str(&format!("Row {:02} payload", i));
        }
        // 10 lines written into 4-row viewport => 6 lines in scrollback
        assert_eq!(term.active_buf().history_len(), 6);
        assert_eq!(term.viewport_line_text(0), "Row 06 payload");
        assert_eq!(term.viewport_line_text(3), "Row 09 payload");

        // Scroll view up into history
        term.scroll_view_up(4);
        assert_eq!(term.active_buf().scroll_offset, 4);

        // Select across scrollback rows 1..=2 (reversed anchor order to test normalization)
        term.set_selection(
            SelectionAnchor { row: 2, col: 5 },
            SelectionAnchor { row: 1, col: 4 },
        );
        assert_eq!(term.extract_selected_text(), "01 payload\nRow 02");

        // ED 3 clears scrollback
        term.process_str("\x1b[3J");
        assert_eq!(term.active_buf().history_len(), 0);
        assert_eq!(term.active_buf().scroll_offset, 0);
    }

    #[test]
    fn resize_reflows_soft_wrapped_lines() {
        let mut term = MsTerminalCore::new(10, 5, 50, ColorSchemeId::Campbell);
        // 15 chars wraps across 2 rows at width 10
        term.process_str("ABCDEFGHIJKLMNO");
        assert_eq!(term.viewport_line_text(0), "ABCDEFGHIJ");
        assert!(term.active_buf().viewport_row(0).unwrap().wrapped);
        assert_eq!(term.viewport_line_text(1), "KLMNO");

        // Widen to 20 columns: soft-wrapped line unwraps back onto 1 row
        term.resize(20, 5);
        assert_eq!(term.viewport_line_text(0), "ABCDEFGHIJKLMNO");
        assert!(!term.active_buf().viewport_row(0).unwrap().wrapped);

        // Narrow to 6 columns: wraps into 3 rows (6 + 6 + 3)
        term.resize(6, 5);
        assert_eq!(term.viewport_line_text(0), "ABCDEF");
        assert_eq!(term.viewport_line_text(1), "GHIJKL");
        assert_eq!(term.viewport_line_text(2), "MNO");
    }

    #[test]
    fn software_atlas_rgba32_renders_chrome_cells_selection_and_cursor() {
        let mut term = MsTerminalCore::new(40, 12, 100, ColorSchemeId::Campbell);
        term.add_tab("Ubuntu (WSL)", "Ubuntu");
        term.select_tab(0);
        term.process_str("\x1b[38;2;255;128;0mHello Terminal");
        term.set_selection(
            SelectionAnchor { row: 0, col: 0 },
            SelectionAnchor { row: 0, col: 4 },
        );
        term.cursor_shape = CursorShape::FilledBox;

        let width = 400;
        let height = 260;
        let mut rgba = vec![0u8; width * height * 4];
        term.render_rgba32(&mut rgba, width, height, 8, 16);

        // Verify Mica tab strip top-left pixel is rendered (non-zero alpha)
        assert_eq!(rgba[3], 0xFF);
        assert_eq!(&rgba[0..4], &[0x20, 0x20, 0x24, 0xFF]);

        // Verify active tab accent bar at (x=10, y=6)
        let accent_off = (6 * width + 10) * 4;
        assert_eq!(&rgba[accent_off..accent_off + 4], &[0x60, 0xCD, 0xFF, 0xFF]);

        // Verify selected cell background at grid (row=0, col=0) -> px=6, py=38
        let sel_off = (38 * width + 6) * 4;
        assert_eq!(
            &rgba[sel_off..sel_off + 4],
            &ColorScheme::from_id(ColorSchemeId::Campbell).selection_bg
        );

        // Verify filled-box cursor at col=14 -> px = 6 + 14*8 = 118, py = 38
        let cur_off = (38 * width + 118) * 4;
        assert_eq!(&rgba[cur_off..cur_off + 4], &[0xFF, 0xFF, 0xFF, 0xFF]);

        // Verify scrollbar track on far right edge
        let sb_off = ((TAB_STRIP_HEIGHT + 4) * width + (width - 1)) * 4;
        assert_eq!(&rgba[sb_off..sb_off + 4], &[0x18, 0x18, 0x1C, 0xFF]);
    }
}
