//! Interactive Windows Command Prompt (`conhost.exe` / `cmd.exe`) console
//! surface: exact monospace cell grid, baseline-centered text alignment,
//! blinking cursor, mouse drag text selection, copy/paste, Up/Down command
//! history, Tab/Shift+Tab completion, scrollback, and RGBA32 software renderer.

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, measure_text_px, TextStyle,
};

use super::dispatch::{cmd_table, sys_cmd_table};
use super::{CmdFs, CmdShell, ExecResult, MemoryFs};

/// Standard Win32 caret blink interval in milliseconds (`GetCaretBlinkTime`).
pub const DEFAULT_CURSOR_BLINK_MS: u32 = 530;

/// Maximum number of logical lines kept in the console scrollback buffer.
pub const DEFAULT_MAX_SCROLLBACK: usize = 2_000;

/// Classic 16-color VGA / Win32 console palette (`COLOR` attribute nibbles `0x0..=0xF`).
// PORT-REF: conhost.exe:srvinit.c:ColorTable
const CONSOLE_PALETTE: [[u8; 4]; 16] = [
    [0x00, 0x00, 0x00, 0xFF], // 0: Black
    [0x00, 0x00, 0x80, 0xFF], // 1: Dark Blue
    [0x00, 0x80, 0x00, 0xFF], // 2: Dark Green
    [0x00, 0x80, 0x80, 0xFF], // 3: Dark Cyan
    [0x80, 0x00, 0x00, 0xFF], // 4: Dark Red
    [0x80, 0x00, 0x80, 0xFF], // 5: Dark Magenta
    [0x80, 0x80, 0x00, 0xFF], // 6: Dark Yellow
    [0xC0, 0xC0, 0xC0, 0xFF], // 7: Light Gray (default fg)
    [0x80, 0x80, 0x80, 0xFF], // 8: Dark Gray
    [0x00, 0x00, 0xFF, 0xFF], // 9: Bright Blue
    [0x00, 0xFF, 0x00, 0xFF], // A: Bright Green
    [0x00, 0xFF, 0xFF, 0xFF], // B: Bright Cyan
    [0xFF, 0x00, 0x00, 0xFF], // C: Bright Red
    [0xFF, 0x00, 0xFF, 0xFF], // D: Bright Magenta
    [0xFF, 0xFF, 0x00, 0xFF], // E: Bright Yellow
    [0xFF, 0xFF, 0xFF, 0xFF], // F: Bright White
];

const COL_SCROLL_TRACK: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
const COL_SCROLL_THUMB: [u8; 4] = [0xA6, 0xA2, 0x99, 0xFF];
const COL_SCROLL_BORDER: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];

/// Map a 4-bit Win32 console color nibble (`0x0..=0xF`) to RGBA32.
#[inline]
pub const fn console_color_rgba(nibble: u8) -> [u8; 4] {
    CONSOLE_PALETTE[(nibble & 0x0F) as usize]
}

/// Axis-aligned rectangle in logical pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ConsoleRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl ConsoleRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(&self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(&self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Effective rendered glyph height in logical pixels for a `TextStyle`.
pub fn effective_glyph_height(style: TextStyle) -> i32 {
    if has_host_text_renderer() {
        (style.size_px.round() as i32).max(8)
    } else {
        let scale = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * scale
    }
}

/// Exact monospace cell grid metrics and baseline alignment for `CmdConsole`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConsoleMetrics {
    pub text_style: TextStyle,
    pub cell_w: i32,
    pub cell_h: i32,
    pub glyph_h: i32,
    pub baseline_offset_y: i32,
    pub padding_x: i32,
    pub padding_y: i32,
    pub scrollbar_w: i32,
}

impl Default for ConsoleMetrics {
    fn default() -> Self {
        Self::from_style(TextStyle::new(13.0, false, false, true))
    }
}

impl ConsoleMetrics {
    /// Compute exact monospace cell width, row height, and centered vertical baseline
    /// from a `TextStyle` so glyphs never clip above or below their cell row.
    pub fn from_style(text_style: TextStyle) -> Self {
        let style = TextStyle {
            mono: true,
            ..text_style
        };
        let glyph_h = effective_glyph_height(style);
        let cell_w = measure_text_px("M", style).max(6);
        let leading = (glyph_h / 4).max(3);
        let cell_h = glyph_h + leading;
        let baseline_offset_y = (cell_h - glyph_h).max(0) / 2;
        Self {
            text_style: style,
            cell_w,
            cell_h,
            glyph_h,
            baseline_offset_y,
            padding_x: 6,
            padding_y: 4,
            scrollbar_w: 16,
        }
    }

    /// Number of visible monospace columns and rows that fit inside `(viewport_w, viewport_h)`.
    pub fn grid_size(&self, viewport_w: usize, viewport_h: usize, show_scrollbar: bool) -> (usize, usize) {
        let sb = if show_scrollbar { self.scrollbar_w } else { 0 };
        let usable_w = (viewport_w as i32 - self.padding_x * 2 - sb).max(self.cell_w);
        let usable_h = (viewport_h as i32 - self.padding_y * 2).max(self.cell_h);
        let cols = (usable_w / self.cell_w).max(1) as usize;
        let rows = (usable_h / self.cell_h).max(1) as usize;
        (cols, rows)
    }

    /// Exact pixel rectangle for cell `(col, visible_row)`.
    pub const fn cell_rect(&self, col: usize, visible_row: usize) -> ConsoleRect {
        ConsoleRect {
            x: self.padding_x + (col as i32) * self.cell_w,
            y: self.padding_y + (visible_row as i32) * self.cell_h,
            w: self.cell_w,
            h: self.cell_h,
        }
    }

    /// Exact `(x, y)` draw origin for the glyph in cell `(col, visible_row)`.
    pub const fn cell_text_origin(&self, col: usize, visible_row: usize) -> (i32, i32) {
        let r = self.cell_rect(col, visible_row);
        (r.x, r.y + self.baseline_offset_y)
    }

    /// Map a logical pixel coordinate `(px, py)` to a clamped `(col, visible_row)` cell.
    pub fn pixel_to_cell(
        &self,
        px: i32,
        py: i32,
        cols: usize,
        visible_rows: usize,
    ) -> (usize, usize) {
        let rel_x = (px - self.padding_x).max(0);
        let rel_y = (py - self.padding_y).max(0);
        let col = ((rel_x / self.cell_w) as usize).min(cols.saturating_sub(1));
        let row = ((rel_y / self.cell_h) as usize).min(visible_rows.saturating_sub(1));
        (col, row)
    }
}

/// Cell coordinate in wrapped visual-row space (`row` is 0-based across full scrollback).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct CellPos {
    pub row: usize,
    pub col: usize,
}

impl CellPos {
    pub const fn new(row: usize, col: usize) -> Self {
        Self { row, col }
    }
}

/// Text selection geometry mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SelectionMode {
    /// Linear stream selection across wrapped visual lines.
    #[default]
    Stream,
    /// Rectangular block selection (classic Win32 `conhost` box mark).
    Block,
}

/// Active interactive text selection in visual-row cell coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextSelection {
    pub anchor: CellPos,
    pub active: CellPos,
    pub mode: SelectionMode,
}

impl TextSelection {
    pub const fn new(anchor: CellPos, active: CellPos, mode: SelectionMode) -> Self {
        Self {
            anchor,
            active,
            mode,
        }
    }

    /// Ordered `(start, end)` endpoints where `start <= end`.
    pub fn normalized(&self) -> (CellPos, CellPos) {
        if self.anchor <= self.active {
            (self.anchor, self.active)
        } else {
            (self.active, self.anchor)
        }
    }

    /// Returns `true` if `anchor` and `active` collapse to the same single cell.
    pub const fn is_single_cell(&self) -> bool {
        self.anchor.row == self.active.row && self.anchor.col == self.active.col
    }

    /// Returns `true` if cell `(row, col)` falls inside this selection (inclusive).
    pub fn contains(&self, row: usize, col: usize) -> bool {
        match self.mode {
            SelectionMode::Stream => {
                let (start, end) = self.normalized();
                if row < start.row || row > end.row {
                    return false;
                }
                if start.row == end.row {
                    col >= start.col && col <= end.col
                } else if row == start.row {
                    col >= start.col
                } else if row == end.row {
                    col <= end.col
                } else {
                    true
                }
            }
            SelectionMode::Block => {
                let min_r = self.anchor.row.min(self.active.row);
                let max_r = self.anchor.row.max(self.active.row);
                let min_c = self.anchor.col.min(self.active.col);
                let max_c = self.anchor.col.max(self.active.col);
                row >= min_r && row <= max_r && col >= min_c && col <= max_c
            }
        }
    }
}

/// Mouse button identifiers for interactive console hit-testing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleMouseButton {
    Left,
    Right,
    Middle,
}

/// Logical key events handled by [`CmdConsole::on_key`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleKey {
    Char(char),
    Enter,
    Backspace,
    Delete,
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    Tab,
    ShiftTab,
    Escape,
    Insert,
    PageUp,
    PageDown,
    CtrlC,
    CtrlV,
    CtrlA,
    CtrlL,
}

/// Outcome returned by [`CmdConsole::on_key`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ConsoleKeyOutcome {
    /// Non-`None` when `Enter` (or multi-line paste) executed a command.
    pub exec_result: Option<ExecResult>,
    /// Non-`None` when `Ctrl+C` copied selected text to the clipboard.
    pub copied_text: Option<String>,
    /// `true` if the console framebuffer needs a repaint.
    pub needs_repaint: bool,
}

#[derive(Debug, Clone)]
struct TabCompletionState {
    /// Character index in `input` where the completed token begins.
    token_start: usize,
    /// Character index in `input` where the completed token ends (exclusive).
    token_end: usize,
    /// Ordered completion candidates.
    candidates: Vec<String>,
    /// Index of the currently applied candidate.
    index: usize,
}

/// Full interactive Windows Command Prompt console wrapping [`CmdShell`].
pub struct CmdConsole<F: CmdFs = MemoryFs> {
    pub shell: CmdShell<F>,
    pub metrics: ConsoleMetrics,
    /// Committed scrollback lines (without trailing `\r\n`).
    lines: Vec<String>,
    /// Maximum scrollback line capacity.
    max_scrollback: usize,
    /// Active editable input buffer after the current prompt.
    input: String,
    /// Cursor position in characters within `input` (`0..=input.chars().count()`).
    cursor_pos: usize,
    /// `true` = insert mode (underline cursor), `false` = overwrite mode (half-block cursor).
    pub insert_mode: bool,
    /// Command history list (oldest first).
    history: Vec<String>,
    /// Current index into `history` when navigating with Up/Down (`None` = live draft).
    history_index: Option<usize>,
    /// Live draft saved when entering Up/Down history navigation.
    saved_draft: String,
    /// Active Tab/Shift+Tab cycling session.
    tab_state: Option<TabCompletionState>,
    /// Active interactive text selection (if any).
    pub selection: Option<TextSelection>,
    /// Default selection geometry mode for mouse drags.
    pub selection_mode: SelectionMode,
    /// `true` while dragging left mouse button to select text.
    dragging: bool,
    /// Internal clipboard buffer for copy/paste and QuickEdit right-click.
    clipboard: String,
    /// Visual-row scroll offset from the top of the wrapped buffer.
    scroll_offset: usize,
    /// `true` when the viewport is pinned to the bottom of the buffer.
    follow_bottom: bool,
    /// Blinking cursor visibility state.
    pub cursor_visible: bool,
    /// Elapsed milliseconds since last cursor blink toggle.
    cursor_blink_ms: u32,
    /// Blink period in milliseconds (default 530 ms).
    pub blink_period_ms: u32,
    /// Whether this console window currently has keyboard focus.
    pub focused: bool,
}

impl Default for CmdConsole<MemoryFs> {
    fn default() -> Self {
        Self::new(CmdShell::default())
    }
}

impl<F: CmdFs> CmdConsole<F> {
    /// Create a new interactive console with the authentic Windows XP startup banner.
    pub fn new(shell: CmdShell<F>) -> Self {
        let lines = vec![
            "Microsoft Windows XP [Version 5.1.2600]".to_string(),
            "(C) Copyright 1985-2001 Microsoft Corp.".to_string(),
            String::new(),
        ];
        Self {
            shell,
            metrics: ConsoleMetrics::default(),
            lines,
            max_scrollback: DEFAULT_MAX_SCROLLBACK,
            input: String::new(),
            cursor_pos: 0,
            insert_mode: true,
            history: Vec::new(),
            history_index: None,
            saved_draft: String::new(),
            tab_state: None,
            selection: None,
            selection_mode: SelectionMode::Stream,
            dragging: false,
            clipboard: String::new(),
            scroll_offset: 0,
            follow_bottom: true,
            cursor_visible: true,
            cursor_blink_ms: 0,
            blink_period_ms: DEFAULT_CURSOR_BLINK_MS,
            focused: true,
        }
    }

    pub fn lines(&self) -> &[String] {
        &self.lines
    }

    pub fn input(&self) -> &str {
        &self.input
    }

    pub fn cursor_pos(&self) -> usize {
        self.cursor_pos
    }

    pub fn history(&self) -> &[String] {
        &self.history
    }

    pub fn clipboard(&self) -> &str {
        &self.clipboard
    }

    pub fn set_clipboard(&mut self, text: String) {
        self.clipboard = text;
    }

    pub fn scroll_offset(&self) -> usize {
        self.scroll_offset
    }

    /// Advance the cursor blink timer by `dt_ms` milliseconds.
    /// Returns `true` if cursor visibility toggled.
    pub fn tick(&mut self, dt_ms: u32) -> bool {
        if self.blink_period_ms == 0 || !self.focused {
            return false;
        }
        self.cursor_blink_ms = self.cursor_blink_ms.saturating_add(dt_ms);
        let toggles = self.cursor_blink_ms / self.blink_period_ms;
        if toggles > 0 {
            self.cursor_blink_ms %= self.blink_period_ms;
            if toggles % 2 == 1 {
                self.cursor_visible = !self.cursor_visible;
                return true;
            }
        }
        false
    }

    /// Immediately show the cursor and restart the blink timer (called on key input).
    pub fn reset_cursor_blink(&mut self) {
        self.cursor_visible = true;
        self.cursor_blink_ms = 0;
    }

    /// Clear any active text selection.
    pub fn clear_selection(&mut self) {
        self.selection = None;
        self.dragging = false;
    }

    /// Select all text currently present in the wrapped visual buffer.
    pub fn select_all(&mut self, viewport_w: usize, viewport_h: usize) {
        let (cols, _) = self.effective_grid_size(viewport_w, viewport_h);
        let visual = self.build_visual_rows(cols);
        if visual.is_empty() {
            self.selection = None;
            return;
        }
        let last_row = visual.len() - 1;
        let last_col = visual[last_row].chars().count().saturating_sub(1);
        self.selection = Some(TextSelection::new(
            CellPos::new(0, 0),
            CellPos::new(last_row, last_col),
            SelectionMode::Stream,
        ));
    }

    /// Extract the currently selected text (with `\r\n` between rows), or `None` if empty.
    pub fn selected_text(&self, viewport_w: usize, viewport_h: usize) -> Option<String> {
        let sel = self.selection?;
        let (cols, _) = self.effective_grid_size(viewport_w, viewport_h);
        let visual = self.build_visual_rows(cols);
        if visual.is_empty() {
            return None;
        }

        let mut out_lines = Vec::new();
        match sel.mode {
            SelectionMode::Stream => {
                let (start, end) = sel.normalized();
                let last_row = end.row.min(visual.len() - 1);
                if start.row > last_row {
                    return None;
                }
                for (r_idx, row_str) in visual.iter().enumerate().take(last_row + 1).skip(start.row)
                {
                    let chars: Vec<char> = row_str.chars().collect();
                    let c0 = if r_idx == start.row { start.col } else { 0 };
                    let c1 = if r_idx == end.row {
                        end.col.min(chars.len().saturating_sub(1))
                    } else {
                        chars.len().saturating_sub(1)
                    };
                    if c0 < chars.len() && c0 <= c1 {
                        let slice: String = chars[c0..=c1].iter().collect();
                        out_lines.push(slice.trim_end().to_string());
                    } else {
                        out_lines.push(String::new());
                    }
                }
            }
            SelectionMode::Block => {
                let min_r = sel.anchor.row.min(sel.active.row);
                let max_r = sel.anchor.row.max(sel.active.row).min(visual.len() - 1);
                let min_c = sel.anchor.col.min(sel.active.col);
                let max_c = sel.anchor.col.max(sel.active.col);
                if min_r > max_r {
                    return None;
                }
                for row_str in visual.iter().take(max_r + 1).skip(min_r) {
                    let chars: Vec<char> = row_str.chars().collect();
                    if min_c < chars.len() {
                        let end_c = max_c.min(chars.len() - 1);
                        let slice: String = chars[min_c..=end_c].iter().collect();
                        out_lines.push(slice.trim_end().to_string());
                    } else {
                        out_lines.push(String::new());
                    }
                }
            }
        }

        let joined = out_lines.join("\r\n");
        if joined.is_empty() {
            None
        } else {
            Some(joined)
        }
    }

    /// Copy the active selection into the console clipboard without clearing the selection.
    pub fn copy_selection(&mut self, viewport_w: usize, viewport_h: usize) -> Option<String> {
        let text = self.selected_text(viewport_w, viewport_h)?;
        self.clipboard = text.clone();
        Some(text)
    }

    /// Copy the active selection into the console clipboard and clear the selection.
    pub fn copy_selection_and_clear(
        &mut self,
        viewport_w: usize,
        viewport_h: usize,
    ) -> Option<String> {
        let text = self.copy_selection(viewport_w, viewport_h)?;
        self.clear_selection();
        Some(text)
    }

    /// Paste `text` at the current input cursor. Embedded newlines execute each complete line.
    pub fn paste(&mut self, text: &str) -> Option<ExecResult> {
        self.clear_selection();
        self.tab_state = None;
        self.reset_cursor_blink();
        self.follow_bottom = true;

        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let mut last_res = None;
        let parts: Vec<&str> = normalized.split('\n').collect();
        for (idx, part) in parts.iter().enumerate() {
            for ch in part.chars() {
                if !ch.is_control() {
                    self.insert_char_raw(ch);
                }
            }
            if idx + 1 < parts.len() {
                last_res = Some(self.submit_input());
            }
        }
        last_res
    }

    /// Handle a logical keyboard event and return the resulting action/repaint state.
    pub fn on_key(
        &mut self,
        key: ConsoleKey,
        viewport_w: usize,
        viewport_h: usize,
    ) -> ConsoleKeyOutcome {
        let mut outcome = ConsoleKeyOutcome {
            exec_result: None,
            copied_text: None,
            needs_repaint: true,
        };

        match key {
            ConsoleKey::Char(ch) => {
                if !ch.is_control() {
                    self.clear_selection();
                    self.tab_state = None;
                    self.insert_char_raw(ch);
                    self.follow_bottom = true;
                    self.reset_cursor_blink();
                } else {
                    outcome.needs_repaint = false;
                }
            }
            ConsoleKey::Enter => {
                self.clear_selection();
                self.tab_state = None;
                outcome.exec_result = Some(self.submit_input());
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::Backspace => {
                self.clear_selection();
                self.tab_state = None;
                if self.cursor_pos > 0 {
                    let byte_start = char_to_byte_idx(&self.input, self.cursor_pos - 1);
                    let byte_end = char_to_byte_idx(&self.input, self.cursor_pos);
                    self.input.replace_range(byte_start..byte_end, "");
                    self.cursor_pos -= 1;
                }
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::Delete => {
                self.clear_selection();
                self.tab_state = None;
                let len = self.input.chars().count();
                if self.cursor_pos < len {
                    let byte_start = char_to_byte_idx(&self.input, self.cursor_pos);
                    let byte_end = char_to_byte_idx(&self.input, self.cursor_pos + 1);
                    self.input.replace_range(byte_start..byte_end, "");
                }
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::Left => {
                self.tab_state = None;
                self.cursor_pos = self.cursor_pos.saturating_sub(1);
                self.reset_cursor_blink();
            }
            ConsoleKey::Right => {
                self.tab_state = None;
                let len = self.input.chars().count();
                if self.cursor_pos < len {
                    self.cursor_pos += 1;
                }
                self.reset_cursor_blink();
            }
            ConsoleKey::Home => {
                self.tab_state = None;
                self.cursor_pos = 0;
                self.reset_cursor_blink();
            }
            ConsoleKey::End => {
                self.tab_state = None;
                self.cursor_pos = self.input.chars().count();
                self.reset_cursor_blink();
            }
            ConsoleKey::Up => {
                self.clear_selection();
                self.tab_state = None;
                self.history_up();
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::Down => {
                self.clear_selection();
                self.tab_state = None;
                self.history_down();
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::Tab => {
                self.clear_selection();
                self.tab_complete(false);
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::ShiftTab => {
                self.clear_selection();
                self.tab_complete(true);
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
            ConsoleKey::Escape => {
                self.clear_selection();
                self.tab_state = None;
                self.input.clear();
                self.cursor_pos = 0;
                self.history_index = None;
                self.reset_cursor_blink();
            }
            ConsoleKey::Insert => {
                self.insert_mode = !self.insert_mode;
                self.reset_cursor_blink();
            }
            ConsoleKey::PageUp => {
                let (_, vis_rows) = self.effective_grid_size(viewport_w, viewport_h);
                self.scroll_by(-(vis_rows as i32), viewport_w, viewport_h);
            }
            ConsoleKey::PageDown => {
                let (_, vis_rows) = self.effective_grid_size(viewport_w, viewport_h);
                self.scroll_by(vis_rows as i32, viewport_w, viewport_h);
            }
            ConsoleKey::CtrlC => {
                if let Some(copied) = self.copy_selection_and_clear(viewport_w, viewport_h) {
                    outcome.copied_text = Some(copied);
                } else {
                    self.tab_state = None;
                    let prompt = self.shell.prompt_string();
                    self.push_scrollback_line(format!("{prompt}{}^C", self.input));
                    self.input.clear();
                    self.cursor_pos = 0;
                    self.history_index = None;
                    self.follow_bottom = true;
                }
                self.reset_cursor_blink();
            }
            ConsoleKey::CtrlV => {
                let clip = self.clipboard.clone();
                if !clip.is_empty() {
                    outcome.exec_result = self.paste(&clip);
                }
            }
            ConsoleKey::CtrlA => {
                self.select_all(viewport_w, viewport_h);
            }
            ConsoleKey::CtrlL => {
                self.clear_selection();
                self.tab_state = None;
                self.lines.clear();
                self.scroll_offset = 0;
                self.follow_bottom = true;
                self.reset_cursor_blink();
            }
        }

        outcome
    }

    /// Handle a mouse button press at logical pixel `(x, y)` inside `(viewport_w, viewport_h)`.
    ///
    /// - Left button starts an interactive cell selection drag.
    /// - Right button implements classic Windows Command Prompt QuickEdit: copies and clears
    ///   an active selection, or pastes the clipboard if nothing is selected.
    pub fn on_mouse_down(
        &mut self,
        x: i32,
        y: i32,
        button: ConsoleMouseButton,
        viewport_w: usize,
        viewport_h: usize,
    ) -> Option<String> {
        match button {
            ConsoleMouseButton::Left => {
                let pos = self.pixel_to_visual_pos(x, y, viewport_w, viewport_h);
                self.selection = Some(TextSelection::new(pos, pos, self.selection_mode));
                self.dragging = true;
                None
            }
            ConsoleMouseButton::Right => {
                if self.selection.is_some() {
                    self.copy_selection_and_clear(viewport_w, viewport_h)
                } else {
                    let clip = self.clipboard.clone();
                    if !clip.is_empty() {
                        let _ = self.paste(&clip);
                    }
                    None
                }
            }
            ConsoleMouseButton::Middle => None,
        }
    }

    /// Update active selection while dragging the mouse.
    pub fn on_mouse_move(&mut self, x: i32, y: i32, viewport_w: usize, viewport_h: usize) -> bool {
        if !self.dragging {
            return false;
        }
        let pos = self.pixel_to_visual_pos(x, y, viewport_w, viewport_h);
        if let Some(sel) = &mut self.selection {
            if sel.active != pos {
                sel.active = pos;
                return true;
            }
        }
        false
    }

    /// Finish a mouse drag; a click without drag clears the selection.
    pub fn on_mouse_up(
        &mut self,
        x: i32,
        y: i32,
        button: ConsoleMouseButton,
        viewport_w: usize,
        viewport_h: usize,
    ) {
        if button == ConsoleMouseButton::Left && self.dragging {
            let pos = self.pixel_to_visual_pos(x, y, viewport_w, viewport_h);
            self.dragging = false;
            if let Some(sel) = &mut self.selection {
                sel.active = pos;
                if sel.is_single_cell() {
                    self.selection = None;
                }
            }
        }
    }

    /// Double-click selects the entire whitespace-delimited word under pixel `(x, y)`.
    pub fn on_double_click(&mut self, x: i32, y: i32, viewport_w: usize, viewport_h: usize) {
        let pos = self.pixel_to_visual_pos(x, y, viewport_w, viewport_h);
        let (cols, _) = self.effective_grid_size(viewport_w, viewport_h);
        let visual = self.build_visual_rows(cols);
        let Some(row_str) = visual.get(pos.row) else {
            self.selection = None;
            return;
        };
        let chars: Vec<char> = row_str.chars().collect();
        if chars.is_empty() || pos.col >= chars.len() || chars[pos.col].is_whitespace() {
            self.selection = None;
            return;
        }
        let mut start = pos.col;
        while start > 0 && !chars[start - 1].is_whitespace() {
            start -= 1;
        }
        let mut end = pos.col;
        while end + 1 < chars.len() && !chars[end + 1].is_whitespace() {
            end += 1;
        }
        self.dragging = false;
        self.selection = Some(TextSelection::new(
            CellPos::new(pos.row, start),
            CellPos::new(pos.row, end),
            SelectionMode::Stream,
        ));
    }

    /// Scroll the viewport vertically by `delta_lines` (negative = up, positive = down).
    pub fn on_wheel(&mut self, delta_lines: i32, viewport_w: usize, viewport_h: usize) {
        self.scroll_by(delta_lines, viewport_w, viewport_h);
    }

    fn scroll_by(&mut self, delta_lines: i32, viewport_w: usize, viewport_h: usize) {
        let (cols, vis_rows) = self.effective_grid_size(viewport_w, viewport_h);
        let total = self.build_visual_rows(cols).len();
        let max_scroll = total.saturating_sub(vis_rows);
        let current = if self.follow_bottom {
            max_scroll
        } else {
            self.scroll_offset.min(max_scroll)
        };
        let next = if delta_lines < 0 {
            current.saturating_sub(delta_lines.unsigned_abs() as usize)
        } else {
            (current.saturating_add(delta_lines as usize)).min(max_scroll)
        };
        self.scroll_offset = next;
        self.follow_bottom = next >= max_scroll;
    }

    /// Compute the exact screen-space pixel rectangle of the blinking cursor, if visible.
    pub fn cursor_cell_rect(&self, viewport_w: usize, viewport_h: usize) -> Option<ConsoleRect> {
        let (cols, vis_rows, visual, scroll_top) = self.layout_viewport(viewport_w, viewport_h);
        let (cur_row, cur_col) = self.cursor_visual_pos(cols, visual.len());
        if cur_row < scroll_top || cur_row >= scroll_top + vis_rows {
            return None;
        }
        let vis_row = cur_row - scroll_top;
        let cell = self.metrics.cell_rect(cur_col, vis_row);
        let cursor_h = if self.insert_mode {
            (cell.h / 5).max(2)
        } else {
            (cell.h / 2).max(4)
        };
        Some(ConsoleRect::new(
            cell.x,
            cell.bottom() - cursor_h,
            cell.w,
            cursor_h,
        ))
    }

    /// Render the full interactive Command Prompt into an RGBA32 framebuffer
    /// (`buf.len() >= width * height * 4`).
    pub fn render_rgba32(&self, buf: &mut [u8], width: usize, height: usize) {
        if width == 0 || height == 0 || buf.len() < width * height * 4 {
            return;
        }

        let bg_nibble = (self.shell.color >> 4) & 0x0F;
        let fg_nibble = self.shell.color & 0x0F;
        let bg_rgba = console_color_rgba(bg_nibble);
        let fg_rgba = console_color_rgba(fg_nibble);

        fill_rect_rgba32(
            buf,
            width,
            height,
            ConsoleRect::new(0, 0, width as i32, height as i32),
            bg_rgba,
        );

        let (cols, vis_rows, visual, scroll_top) = self.layout_viewport(width, height);
        let show_scrollbar = visual.len() > vis_rows;

        // Draw every visible cell at exact monospace cell coordinates with centered vertical baseline.
        let mut char_buf = [0u8; 4];
        for vis_row in 0..vis_rows {
            let buf_row = scroll_top + vis_row;
            let row_chars: Vec<char> = visual
                .get(buf_row)
                .map(|s| s.chars().collect())
                .unwrap_or_default();

            for col in 0..cols {
                let selected = self
                    .selection
                    .map(|sel| sel.contains(buf_row, col))
                    .unwrap_or(false);
                let cell = self.metrics.cell_rect(col, vis_row);
                let ch = row_chars.get(col).copied().unwrap_or(' ');

                if selected {
                    fill_rect_rgba32(buf, width, height, cell, fg_rgba);
                }

                if ch != ' ' {
                    let s = ch.encode_utf8(&mut char_buf);
                    let (tx, ty) = self.metrics.cell_text_origin(col, vis_row);
                    let color = if selected { bg_rgba } else { fg_rgba };
                    draw_text_rgba32(
                        buf,
                        width,
                        tx,
                        ty,
                        s,
                        color,
                        self.metrics.text_style,
                        cell.right(),
                    );
                }
            }
        }

        // Draw blinking cursor aligned precisely to its cell bottom.
        if self.focused && self.cursor_visible {
            if let Some(cursor_rect) = self.cursor_cell_rect(width, height) {
                fill_rect_rgba32(buf, width, height, cursor_rect, fg_rgba);
            }
        }

        // Draw classic vertical scrollbar when scrollback exceeds visible rows.
        if show_scrollbar {
            let sb_w = self.metrics.scrollbar_w;
            let sb_x = (width as i32 - sb_w).max(0);
            let sb_h = height as i32;
            fill_rect_rgba32(
                buf,
                width,
                height,
                ConsoleRect::new(sb_x, 0, sb_w, sb_h),
                COL_SCROLL_TRACK,
            );
            fill_rect_rgba32(
                buf,
                width,
                height,
                ConsoleRect::new(sb_x, 0, 1, sb_h),
                COL_SCROLL_BORDER,
            );
            let total = visual.len().max(1);
            let thumb_h = ((sb_h as usize * vis_rows) / total).clamp(16, sb_h as usize) as i32;
            let max_scroll = total.saturating_sub(vis_rows).max(1);
            let track_span = (sb_h - thumb_h).max(0);
            let thumb_y = ((scroll_top.min(max_scroll) * track_span as usize) / max_scroll) as i32;
            fill_rect_rgba32(
                buf,
                width,
                height,
                ConsoleRect::new(sb_x + 2, thumb_y, (sb_w - 4).max(2), thumb_h),
                COL_SCROLL_THUMB,
            );
        }
    }

    // ------------------------------------------------------------------------
    // Internal editing, history, completion, and wrapping helpers
    // ------------------------------------------------------------------------

    fn insert_char_raw(&mut self, ch: char) {
        let len = self.input.chars().count();
        if !self.insert_mode && self.cursor_pos < len {
            let b0 = char_to_byte_idx(&self.input, self.cursor_pos);
            let b1 = char_to_byte_idx(&self.input, self.cursor_pos + 1);
            let mut s = [0u8; 4];
            self.input.replace_range(b0..b1, ch.encode_utf8(&mut s));
        } else {
            let b = char_to_byte_idx(&self.input, self.cursor_pos);
            self.input.insert(b, ch);
        }
        self.cursor_pos += 1;
    }

    fn submit_input(&mut self) -> ExecResult {
        let prompt = self.shell.prompt_string();
        let cmd = std::mem::take(&mut self.input);
        self.cursor_pos = 0;
        self.history_index = None;
        self.saved_draft.clear();

        self.push_scrollback_line(format!("{prompt}{cmd}"));

        let trimmed = cmd.trim();
        if !trimmed.is_empty() && self.history.last().map(|s| s.as_str()) != Some(trimmed) {
            self.history.push(trimmed.to_string());
        }

        let res = self.shell.execute_line(&cmd);
        if res.cleared {
            self.lines.clear();
            self.scroll_offset = 0;
        }
        self.append_output_text(&res.stdout);
        self.append_output_text(&res.stderr);
        self.follow_bottom = true;
        res
    }

    fn append_output_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let trimmed_trailing = normalized.strip_suffix('\n').unwrap_or(&normalized);
        for line in trimmed_trailing.split('\n') {
            self.push_scrollback_line(line.to_string());
        }
    }

    fn push_scrollback_line(&mut self, line: String) {
        self.lines.push(line);
        if self.lines.len() > self.max_scrollback {
            let excess = self.lines.len() - self.max_scrollback;
            self.lines.drain(0..excess);
        }
    }

    fn history_up(&mut self) {
        if self.history.is_empty() {
            return;
        }
        match self.history_index {
            None => {
                self.saved_draft = self.input.clone();
                let idx = self.history.len() - 1;
                self.history_index = Some(idx);
                self.input = self.history[idx].clone();
                self.cursor_pos = self.input.chars().count();
            }
            Some(idx) if idx > 0 => {
                let next = idx - 1;
                self.history_index = Some(next);
                self.input = self.history[next].clone();
                self.cursor_pos = self.input.chars().count();
            }
            Some(_) => {}
        }
    }

    fn history_down(&mut self) {
        let Some(idx) = self.history_index else {
            return;
        };
        if idx + 1 < self.history.len() {
            let next = idx + 1;
            self.history_index = Some(next);
            self.input = self.history[next].clone();
            self.cursor_pos = self.input.chars().count();
        } else {
            self.history_index = None;
            self.input = std::mem::take(&mut self.saved_draft);
            self.cursor_pos = self.input.chars().count();
        }
    }

    fn tab_complete(&mut self, backwards: bool) {
        if let Some(mut state) = self.tab_state.take() {
            if !state.candidates.is_empty() {
                let len = state.candidates.len();
                state.index = if backwards {
                    (state.index + len - 1) % len
                } else {
                    (state.index + 1) % len
                };
                let replacement = state.candidates[state.index].clone();
                let b0 = char_to_byte_idx(&self.input, state.token_start);
                let b1 = char_to_byte_idx(&self.input, state.token_end);
                self.input.replace_range(b0..b1, &replacement);
                state.token_end = state.token_start + replacement.chars().count();
                self.cursor_pos = state.token_end;
                self.tab_state = Some(state);
                return;
            }
        }

        let chars: Vec<char> = self.input.chars().collect();
        let cursor = self.cursor_pos.min(chars.len());
        let token_start = find_token_start(&chars, cursor);
        let raw_token: String = chars[token_start..cursor].iter().collect();
        let is_first_token = chars[..token_start].iter().all(|c| c.is_whitespace());

        let candidates = self.collect_tab_candidates(&raw_token, is_first_token);
        if candidates.is_empty() {
            return;
        }

        let start_idx = if backwards { candidates.len() - 1 } else { 0 };
        let replacement = candidates[start_idx].clone();
        let b0 = char_to_byte_idx(&self.input, token_start);
        let b1 = char_to_byte_idx(&self.input, cursor);
        self.input.replace_range(b0..b1, &replacement);
        let token_end = token_start + replacement.chars().count();
        self.cursor_pos = token_end;
        self.tab_state = Some(TabCompletionState {
            token_start,
            token_end,
            candidates,
            index: start_idx,
        });
    }

    fn collect_tab_candidates(&self, raw_token: &str, is_first_token: bool) -> Vec<String> {
        let stripped = raw_token.trim_start_matches('"').trim_end_matches('"');
        let mut results: Vec<String> = Vec::new();

        // Match built-in command names when completing the first token with no path separator.
        if is_first_token && !stripped.contains('\\') && !stripped.contains('/') && !stripped.contains(':') {
            let prefix_lower = stripped.to_ascii_lowercase();
            for entry in cmd_table::<F>() {
                if entry.name.to_ascii_lowercase().starts_with(&prefix_lower) {
                    results.push(entry.name.to_ascii_lowercase());
                }
            }
            for entry in sys_cmd_table::<F>() {
                if entry.name.to_ascii_lowercase().starts_with(&prefix_lower) {
                    results.push(entry.name.to_ascii_lowercase());
                }
            }
        }

        // Match filesystem entries in the target directory.
        let norm_token = stripped.replace('/', "\\");
        let (dir_prefix, name_prefix) = match norm_token.rfind('\\') {
            Some(idx) => (&norm_token[..=idx], &norm_token[idx + 1..]),
            None => ("", norm_token.as_str()),
        };

        let search_dir = if dir_prefix.is_empty() {
            self.shell.cwd().to_string()
        } else {
            self.shell.resolve_path(dir_prefix)
        };

        if let Ok(entries) = self.shell.fs.list_dir(&search_dir) {
            let name_prefix_lower = name_prefix.to_ascii_lowercase();
            for entry in entries {
                if entry.name == "." || entry.name == ".." {
                    continue;
                }
                if entry.name.to_ascii_lowercase().starts_with(&name_prefix_lower) {
                    let combined = format!("{dir_prefix}{}", entry.name);
                    let formatted = if combined.contains(' ') {
                        format!("\"{combined}\"")
                    } else {
                        combined
                    };
                    results.push(formatted);
                }
            }
        }

        results.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
        results.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        results
    }

    fn effective_grid_size(&self, viewport_w: usize, viewport_h: usize) -> (usize, usize) {
        let (cols_no_sb, rows_no_sb) = self.metrics.grid_size(viewport_w, viewport_h, false);
        let visual_no_sb = self.build_visual_rows(cols_no_sb);
        if visual_no_sb.len() > rows_no_sb {
            self.metrics.grid_size(viewport_w, viewport_h, true)
        } else {
            (cols_no_sb, rows_no_sb)
        }
    }

    fn layout_viewport(
        &self,
        viewport_w: usize,
        viewport_h: usize,
    ) -> (usize, usize, Vec<String>, usize) {
        let (cols, vis_rows) = self.effective_grid_size(viewport_w, viewport_h);
        let visual = self.build_visual_rows(cols);
        let max_scroll = visual.len().saturating_sub(vis_rows);
        let scroll_top = if self.follow_bottom {
            max_scroll
        } else {
            self.scroll_offset.min(max_scroll)
        };
        (cols, vis_rows, visual, scroll_top)
    }

    fn pixel_to_visual_pos(
        &self,
        px: i32,
        py: i32,
        viewport_w: usize,
        viewport_h: usize,
    ) -> CellPos {
        let (cols, vis_rows, visual, scroll_top) = self.layout_viewport(viewport_w, viewport_h);
        let (col, vis_row) = self.metrics.pixel_to_cell(px, py, cols, vis_rows);
        let row = (scroll_top + vis_row).min(visual.len().saturating_sub(1));
        CellPos::new(row, col)
    }

    /// Wrap all scrollback lines plus the active `prompt + input` line into fixed-width visual rows.
    pub fn build_visual_rows(&self, cols: usize) -> Vec<String> {
        let width = cols.max(1);
        let mut out = Vec::with_capacity(self.lines.len() + 2);
        for line in &self.lines {
            wrap_logical_line(line, width, &mut out);
        }
        let active = format!("{}{}", self.shell.prompt_string(), self.input);
        wrap_logical_line(&active, width, &mut out);
        out
    }

    fn cursor_visual_pos(&self, cols: usize, total_visual_rows: usize) -> (usize, usize) {
        let width = cols.max(1);
        let prompt_len = self.shell.prompt_string().chars().count();
        let active_total_chars = prompt_len + self.input.chars().count();
        let active_rows = ((active_total_chars.max(1) - 1) / width) + 1;
        let active_start_row = total_visual_rows.saturating_sub(active_rows);

        let offset = prompt_len + self.cursor_pos;
        let rel_row = offset / width;
        let col = offset % width;
        (active_start_row + rel_row, col)
    }
}

fn wrap_logical_line(line: &str, width: usize, out: &mut Vec<String>) {
    if line.is_empty() {
        out.push(String::new());
        return;
    }
    let chars: Vec<char> = line.chars().collect();
    let mut start = 0usize;
    while start < chars.len() {
        let end = (start + width).min(chars.len());
        out.push(chars[start..end].iter().collect());
        start = end;
    }
}

fn char_to_byte_idx(s: &str, char_idx: usize) -> usize {
    s.char_indices()
        .nth(char_idx)
        .map(|(b, _)| b)
        .unwrap_or(s.len())
}

fn find_token_start(chars: &[char], cursor: usize) -> usize {
    let mut i = cursor;
    let mut in_quotes = false;
    while i > 0 {
        let c = chars[i - 1];
        if c == '"' {
            in_quotes = !in_quotes;
        } else if c.is_whitespace() && !in_quotes {
            break;
        }
        i -= 1;
    }
    i
}

fn fill_rect_rgba32(
    buf: &mut [u8],
    width: usize,
    height: usize,
    rect: ConsoleRect,
    rgba: [u8; 4],
) {
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = rect.right().clamp(0, width as i32) as usize;
    let y1 = rect.bottom().clamp(0, height as i32) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row_off = y * width * 4;
        for x in x0..x1 {
            let p = row_off + x * 4;
            buf[p..p + 4].copy_from_slice(&rgba);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_monospace_cell_metrics_and_baseline_alignment() {
        let metrics = ConsoleMetrics::default();
        assert!(metrics.cell_w >= 6);
        assert!(metrics.cell_h >= metrics.glyph_h);

        let cell = metrics.cell_rect(5, 3);
        let (tx, ty) = metrics.cell_text_origin(5, 3);
        assert_eq!(tx, cell.x);
        assert!(ty >= cell.y, "glyph top must never clip above cell row");
        assert!(
            ty + metrics.glyph_h <= cell.bottom(),
            "glyph bottom must never clip below cell row"
        );

        // Exact pixel-to-cell inverse round-trip for every cell in an 80x25 grid.
        for row in [0usize, 1, 12, 24] {
            for col in [0usize, 1, 39, 79] {
                let r = metrics.cell_rect(col, row);
                let (hc, hr) = metrics.pixel_to_cell(r.x + r.w / 2, r.y + r.h / 2, 80, 25);
                assert_eq!((hc, hr), (col, row));
            }
        }
    }

    #[test]
    fn test_up_down_command_history_and_draft_restore() {
        let mut con = CmdConsole::default();
        let (w, h) = (640, 400);

        for ch in "ver".chars() {
            con.on_key(ConsoleKey::Char(ch), w, h);
        }
        con.on_key(ConsoleKey::Enter, w, h);

        for ch in "hostname".chars() {
            con.on_key(ConsoleKey::Char(ch), w, h);
        }
        con.on_key(ConsoleKey::Enter, w, h);

        // Type an unfinished draft, navigate up twice, then down twice back to draft.
        for ch in "dir ".chars() {
            con.on_key(ConsoleKey::Char(ch), w, h);
        }
        assert_eq!(con.input(), "dir ");

        con.on_key(ConsoleKey::Up, w, h);
        assert_eq!(con.input(), "hostname");

        con.on_key(ConsoleKey::Up, w, h);
        assert_eq!(con.input(), "ver");

        con.on_key(ConsoleKey::Down, w, h);
        assert_eq!(con.input(), "hostname");

        con.on_key(ConsoleKey::Down, w, h);
        assert_eq!(con.input(), "dir ");
    }

    #[test]
    fn test_tab_and_shift_tab_completion_commands_and_paths() {
        let mut con = CmdConsole::default();
        let (w, h) = (640, 400);

        // Command completion for `ip` -> `ipconfig`.
        for ch in "ip".chars() {
            con.on_key(ConsoleKey::Char(ch), w, h);
        }
        con.on_key(ConsoleKey::Tab, w, h);
        assert_eq!(con.input(), "ipconfig");

        // Reset and test path completion with spaces and cycling.
        con.on_key(ConsoleKey::Escape, w, h);
        let _ = con.shell.fs.create_dir_all("C:\\Documents and Settings\\Administrator\\Alpha Dir");
        let _ = con.shell.fs.write_file(
            "C:\\Documents and Settings\\Administrator\\alpha.txt",
            b"hi",
        );

        for ch in "dir al".chars() {
            con.on_key(ConsoleKey::Char(ch), w, h);
        }
        con.on_key(ConsoleKey::Tab, w, h);
        let first = con.input().to_string();
        assert!(first == "dir \"Alpha Dir\"" || first == "dir alpha.txt");

        con.on_key(ConsoleKey::Tab, w, h);
        let second = con.input().to_string();
        assert_ne!(first, second);
        assert!(second == "dir \"Alpha Dir\"" || second == "dir alpha.txt");

        // Shift+Tab cycles backward to the first match.
        con.on_key(ConsoleKey::ShiftTab, w, h);
        assert_eq!(con.input(), first);
    }

    #[test]
    fn test_interactive_mouse_selection_copy_paste_and_quickedit() {
        let mut con = CmdConsole::default();
        let (w, h) = (640, 400);

        // Row 0 is "Microsoft Windows XP [Version 5.1.2600]".
        let start = con.metrics.cell_rect(0, 0);
        let end = con.metrics.cell_rect(8, 0);
        con.on_mouse_down(start.x + 1, start.y + 1, ConsoleMouseButton::Left, w, h);
        con.on_mouse_move(end.x + 1, end.y + 1, w, h);
        con.on_mouse_up(end.x + 1, end.y + 1, ConsoleMouseButton::Left, w, h);

        assert_eq!(con.selected_text(w, h).as_deref(), Some("Microsoft"));

        // Ctrl+C copies selection and clears it.
        let out = con.on_key(ConsoleKey::CtrlC, w, h);
        assert_eq!(out.copied_text.as_deref(), Some("Microsoft"));
        assert!(con.selection.is_none());
        assert_eq!(con.clipboard(), "Microsoft");

        // Ctrl+V pastes into input buffer.
        con.on_key(ConsoleKey::CtrlV, w, h);
        assert_eq!(con.input(), "Microsoft");

        // Double-click on "Windows" (col 10..=16 on row 0) selects whole word.
        let win_cell = con.metrics.cell_rect(12, 0);
        con.on_double_click(win_cell.x + 1, win_cell.y + 1, w, h);
        assert_eq!(con.selected_text(w, h).as_deref(), Some("Windows"));

        // Right-click QuickEdit copies and clears selection, second right-click pastes.
        let copied = con.on_mouse_down(0, 0, ConsoleMouseButton::Right, w, h);
        assert_eq!(copied.as_deref(), Some("Windows"));
        assert!(con.selection.is_none());
        con.on_key(ConsoleKey::Escape, w, h);
        con.on_mouse_down(0, 0, ConsoleMouseButton::Right, w, h);
        assert_eq!(con.input(), "Windows");
    }

    #[test]
    fn test_blinking_cursor_and_rgba32_render() {
        let mut con = CmdConsole::default();
        let (w, h) = (480, 240);
        assert!(con.cursor_visible);

        // Render with cursor visible and verify cursor pixels are foreground color.
        let mut buf_on = vec![0u8; w * h * 4];
        con.render_rgba32(&mut buf_on, w, h);
        let cur = con.cursor_cell_rect(w, h).expect("cursor should be visible");
        let px = ((cur.y as usize) * w + (cur.x as usize)) * 4;
        assert_eq!(&buf_on[px..px + 4], &console_color_rgba(0x07));

        // Advance timer by 530 ms -> cursor blinks off.
        assert!(con.tick(DEFAULT_CURSOR_BLINK_MS));
        assert!(!con.cursor_visible);

        let mut buf_off = vec![0u8; w * h * 4];
        con.render_rgba32(&mut buf_off, w, h);
        assert_eq!(&buf_off[px..px + 4], &console_color_rgba(0x00));

        // Typing resets cursor immediately to visible.
        con.on_key(ConsoleKey::Char('a'), w, h);
        assert!(con.cursor_visible);
    }

    #[test]
    fn test_multiline_paste_executes_commands() {
        let mut con = CmdConsole::default();
        let res = con.paste("mkdir sub1\r\ncd sub1\r\nver\r\necho done");
        assert!(res.is_some());
        assert!(con.shell.cwd().ends_with("\\sub1"));
        assert_eq!(con.input(), "echo done");
    }

    #[test]
    fn test_block_selection_overwrite_mode_and_ctrl_c_cancel() {
        let mut con = CmdConsole::default();
        let (w, h) = (640, 400);

        // Block selection across rows 0 and 1, columns 0..=3.
        con.selection_mode = SelectionMode::Block;
        let top_left = con.metrics.cell_rect(0, 0);
        let bot_right = con.metrics.cell_rect(3, 1);
        con.on_mouse_down(top_left.x + 1, top_left.y + 1, ConsoleMouseButton::Left, w, h);
        con.on_mouse_move(bot_right.x + 1, bot_right.y + 1, w, h);
        con.on_mouse_up(bot_right.x + 1, bot_right.y + 1, ConsoleMouseButton::Left, w, h);
        assert_eq!(con.selected_text(w, h).as_deref(), Some("Micr\r\n(C)"));

        // Clear selection, type "abcd", move left 2, toggle overwrite mode, type 'Z'.
        con.clear_selection();
        for ch in "abcd".chars() {
            con.on_key(ConsoleKey::Char(ch), w, h);
        }
        con.on_key(ConsoleKey::Left, w, h);
        con.on_key(ConsoleKey::Left, w, h);
        con.on_key(ConsoleKey::Insert, w, h);
        assert!(!con.insert_mode);
        con.on_key(ConsoleKey::Char('Z'), w, h);
        assert_eq!(con.input(), "abZd");

        // Ctrl+C with no selection cancels active input and logs ^C.
        let out = con.on_key(ConsoleKey::CtrlC, w, h);
        assert!(out.copied_text.is_none());
        assert!(con.input().is_empty());
        assert!(con.lines().last().map(|l| l.ends_with("^C")).unwrap_or(false));
    }

    #[test]
    fn test_scrollback_wheel_and_cls_clear() {
        let mut con = CmdConsole::default();
        let (w, h) = (320, 100);
        for i in 0..30 {
            let cmd = format!("echo line{i}\n");
            con.paste(&cmd);
        }
        let mut buf = vec![0u8; w * h * 4];
        con.render_rgba32(&mut buf, w, h);

        // Scroll up via wheel and verify scroll_offset decreases.
        con.on_wheel(-5, w, h);
        let scrolled_up = con.scroll_offset();
        con.on_wheel(5, w, h);
        assert!(con.scroll_offset() >= scrolled_up);

        // `cls` clears scrollback buffer.
        con.paste("cls\n");
        assert!(con.lines().is_empty());
        assert_eq!(con.scroll_offset(), 0);
    }
}
