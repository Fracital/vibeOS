//! Windows XP (NT 5.1) Notepad (`notepad.exe`) state machine and RGBA32 renderer.
//!
//! Reference files studied under `/home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/accesory/notepad/`:
//! - `notepad.c`, `notepad.h`, `notepad.rc`, `npdate.c`, `npfile.c`, `npmisc.c`.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::gfx::{
    RgbaCanvas, COLOR_3DFACE, COLOR_3DHIGHLIGHT, COLOR_3DSHADOW, COLOR_ACTIVECAPTION,
    COLOR_HIGHLIGHT, COLOR_HIGHLIGHTTEXT, COLOR_WINDOW, COLOR_WINDOWTEXT,
};

/// Top-level Notepad menus matching `ID_MENUBAR` in `notepad.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotepadMenu {
    File,
    Edit,
    Format,
    View,
    Help,
}

impl NotepadMenu {
    pub const ALL: [NotepadMenu; 5] = [
        NotepadMenu::File,
        NotepadMenu::Edit,
        NotepadMenu::Format,
        NotepadMenu::View,
        NotepadMenu::Help,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            NotepadMenu::File => "File",
            NotepadMenu::Edit => "Edit",
            NotepadMenu::Format => "Format",
            NotepadMenu::View => "View",
            NotepadMenu::Help => "Help",
        }
    }

    pub const fn items(self) -> &'static [&'static str] {
        match self {
            NotepadMenu::File => &[
                "New\tCtrl+N",
                "Open...\tCtrl+O",
                "Save\tCtrl+S",
                "Save As...",
                "Page Setup...",
                "Print...\tCtrl+P",
                "Exit",
            ],
            NotepadMenu::Edit => &[
                "Undo\tCtrl+Z",
                "Cut\tCtrl+X",
                "Copy\tCtrl+C",
                "Paste\tCtrl+V",
                "Delete\tDel",
                "Find...\tCtrl+F",
                "Find Next\tF3",
                "Replace...\tCtrl+H",
                "Go To...\tCtrl+G",
                "Select All\tCtrl+A",
                "Time/Date\tF5",
            ],
            NotepadMenu::Format => &["Word Wrap", "Font..."],
            NotepadMenu::View => &["Status Bar"],
            NotepadMenu::Help => &["Help Topics", "About Notepad"],
        }
    }
}

/// File encoding matching `NP_FILETYPE` in `notepad.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotepadEncoding {
    Ansi,
    Unicode,
    UnicodeBigEndian,
    Utf8,
}

/// Errors produced by Notepad commands (matching `IDS_LINETOOLARGE`, `IDS_CFS`, etc.).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotepadError {
    LineOutOfRange,
    DisabledInWordWrap,
    NotFound(String),
}

/// Action deferred while the dirty-save prompt (`IDS_SCBC`) is open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotepadPendingAction {
    New,
    Open {
        filename: String,
        content: String,
        encoding: NotepadEncoding,
    },
    Exit,
}

/// User response to the "Do you want to save the changes?" prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirtyPromptChoice {
    Save,
    DontSave,
    Cancel,
}

/// State of the dirty-save confirmation dialog (`CheckSave` in `npfile.c`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DirtyPromptState {
    None,
    Asking(NotepadPendingAction),
}

/// Find / Replace dialog state (`FR` in `notepad.c`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FindReplaceState {
    pub query: String,
    pub replace_with: String,
    pub match_case: bool,
    pub search_up: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UndoSnapshot {
    text: String,
    cursor: usize,
    selection_anchor: Option<usize>,
}

/// Complete NT 5.1 Notepad state machine.
#[derive(Debug, Clone)]
pub struct NotepadState {
    pub text: String,
    pub filename: Option<String>,
    pub encoding: NotepadEncoding,
    pub dirty: bool,
    /// Caret position as a character index (not byte index).
    pub cursor: usize,
    /// Optional selection anchor (character index).
    pub selection_anchor: Option<usize>,
    pub word_wrap: bool,
    pub status_bar: bool,
    /// Preserves `fLastStatus` when Word Wrap is toggled (`M_WW` in `notepad.c`).
    pub saved_status_bar_before_wrap: bool,
    pub find: FindReplaceState,
    pub dirty_prompt: DirtyPromptState,
    pub should_exit: bool,
    pub clipboard: String,
    undo_stack: Vec<UndoSnapshot>,
}

impl Default for NotepadState {
    fn default() -> Self {
        Self::new()
    }
}

impl NotepadState {
    pub fn new() -> Self {
        Self {
            text: String::new(),
            filename: None,
            encoding: NotepadEncoding::Ansi,
            dirty: false,
            cursor: 0,
            selection_anchor: None,
            word_wrap: false,
            status_bar: true,
            saved_status_bar_before_wrap: true,
            find: FindReplaceState::default(),
            dirty_prompt: DirtyPromptState::None,
            should_exit: false,
            clipboard: String::new(),
            undo_stack: Vec::new(),
        }
    }

    /// Window caption (`"<filename> - Notepad"`, defaulting to `"Untitled - Notepad"`).
    pub fn window_title(&self) -> String {
        let name = self.filename.as_deref().unwrap_or("Untitled");
        format!("{} - Notepad", name)
    }

    /// Exact NT 5.1 `IDS_SCBC` dirty-save prompt message.
    pub fn dirty_prompt_message(&self) -> String {
        let name = self.filename.as_deref().unwrap_or("Untitled");
        format!(
            "The text in the {} file has changed.\n\nDo you want to save the changes?",
            name
        )
    }

    /// Effective Status Bar visibility (hidden when Word Wrap is active).
    pub fn status_bar_visible(&self) -> bool {
        self.status_bar && !self.word_wrap
    }

    /// Whether `View -> Status Bar` is enabled (`M_STATUSBAR` is grayed out in Word Wrap).
    pub fn is_status_bar_menu_enabled(&self) -> bool {
        !self.word_wrap
    }

    /// Whether `Edit -> Go To...` is enabled (`M_GOTO` is disabled in Word Wrap).
    pub fn is_goto_enabled(&self) -> bool {
        !self.word_wrap
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    fn char_len(&self) -> usize {
        self.text.chars().count()
    }

    fn char_to_byte(&self, char_idx: usize) -> usize {
        self.text
            .char_indices()
            .nth(char_idx)
            .map(|(b, _)| b)
            .unwrap_or(self.text.len())
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(UndoSnapshot {
            text: self.text.clone(),
            cursor: self.cursor,
            selection_anchor: self.selection_anchor,
        });
        if self.undo_stack.len() > 64 {
            self.undo_stack.remove(0);
        }
    }

    /// Returns `(start, end)` sorted character indices of the current selection, if non-empty.
    pub fn selection_range(&self) -> Option<(usize, usize)> {
        let anchor = self.selection_anchor?;
        if anchor == self.cursor {
            None
        } else if anchor < self.cursor {
            Some((anchor, self.cursor))
        } else {
            Some((self.cursor, anchor))
        }
    }

    /// Selected text slice.
    pub fn selected_text(&self) -> &str {
        if let Some((s, e)) = self.selection_range() {
            let bs = self.char_to_byte(s);
            let be = self.char_to_byte(e);
            &self.text[bs..be]
        } else {
            ""
        }
    }

    /// Insert text at cursor (replacing active selection) as a single undoable operation.
    pub fn insert_str(&mut self, s: &str) {
        self.push_undo();
        let (start, end) = self.selection_range().unwrap_or((self.cursor, self.cursor));
        let bs = self.char_to_byte(start);
        let be = self.char_to_byte(end);
        self.text.replace_range(bs..be, s);
        self.cursor = start + s.chars().count();
        self.selection_anchor = None;
        self.dirty = true;
    }

    /// Delete selection or character before cursor (`Backspace`).
    pub fn backspace(&mut self) {
        if let Some((start, end)) = self.selection_range() {
            self.push_undo();
            let bs = self.char_to_byte(start);
            let be = self.char_to_byte(end);
            self.text.replace_range(bs..be, "");
            self.cursor = start;
            self.selection_anchor = None;
            self.dirty = true;
        } else if self.cursor > 0 {
            self.push_undo();
            let prev = self.cursor - 1;
            let bs = self.char_to_byte(prev);
            let be = self.char_to_byte(self.cursor);
            self.text.replace_range(bs..be, "");
            self.cursor = prev;
            self.dirty = true;
        }
    }

    pub fn select_all(&mut self) {
        self.selection_anchor = Some(0);
        self.cursor = self.char_len();
    }

    pub fn copy(&mut self) {
        if self.selection_range().is_some() {
            self.clipboard = self.selected_text().to_string();
        }
    }

    pub fn cut(&mut self) {
        if self.selection_range().is_some() {
            self.clipboard = self.selected_text().to_string();
            self.insert_str("");
        }
    }

    pub fn paste(&mut self) {
        if !self.clipboard.is_empty() {
            let clip = self.clipboard.clone();
            self.insert_str(&clip);
        }
    }

    /// Undo the most recent edit (`M_UNDO` / `Ctrl+Z`).
    pub fn undo(&mut self) -> bool {
        if let Some(snap) = self.undo_stack.pop() {
            self.text = snap.text;
            self.cursor = snap.cursor;
            self.selection_anchor = snap.selection_anchor;
            self.dirty = true;
            true
        } else {
            false
        }
    }

    /// Toggle `Format -> Word Wrap` (`M_WW` in `notepad.c`, lines 824-869).
    pub fn toggle_word_wrap(&mut self) {
        self.word_wrap = !self.word_wrap;
        if self.word_wrap {
            self.saved_status_bar_before_wrap = self.status_bar;
            self.status_bar = false;
        } else {
            self.status_bar = self.saved_status_bar_before_wrap;
        }
    }

    /// Toggle `View -> Status Bar` (ignored while Word Wrap is active).
    pub fn toggle_status_bar(&mut self) {
        if !self.word_wrap {
            self.status_bar = !self.status_bar;
        }
    }

    /// Compute 1-based `(line, col)` for the current caret (`UpdateStatusBar` in `notepad.c`).
    pub fn line_and_col(&self) -> (usize, usize) {
        let mut line = 1usize;
        let mut col = 1usize;
        for ch in self.text.chars().take(self.cursor) {
            if ch == '\n' {
                line += 1;
                col = 1;
            } else if ch != '\r' {
                col += 1;
            }
        }
        (line, col)
    }

    /// Exact NT 5.1 status bar string (`IDS_LINECOL = "   Ln %d, Col %d  "`).
    pub fn status_bar_text(&self) -> String {
        let (ln, col) = self.line_and_col();
        format!("   Ln {}, Col {}  ", ln, col)
    }

    /// Total line count (at least 1).
    pub fn line_count(&self) -> usize {
        self.text.chars().filter(|&c| c == '\n').count() + 1
    }

    /// `Edit -> Go To...` (`Ctrl+G`, `GotoAndScrollInView` in `notepad.c`).
    pub fn goto_line(&mut self, line_1based: usize) -> Result<(), NotepadError> {
        if self.word_wrap {
            return Err(NotepadError::DisabledInWordWrap);
        }
        let total = self.line_count();
        if line_1based == 0 || line_1based > total {
            return Err(NotepadError::LineOutOfRange);
        }
        let mut cur_line = 1usize;
        let mut idx = 0usize;
        for ch in self.text.chars() {
            if cur_line == line_1based {
                break;
            }
            idx += 1;
            if ch == '\n' {
                cur_line += 1;
            }
        }
        self.cursor = idx;
        self.selection_anchor = None;
        Ok(())
    }

    /// `Edit -> Time/Date` (`F5`, `InsertDateTime` in `npdate.c`: `"H:MM AM/PM M/D/YYYY"`).
    pub fn insert_time_date(
        &mut self,
        hour_24: u8,
        minute: u8,
        month: u8,
        day: u8,
        year: u16,
        wrap_crlf: bool,
    ) {
        let (ampm, hour_12) = match hour_24 {
            0 => ("AM", 12),
            1..=11 => ("AM", hour_24),
            12 => ("PM", 12),
            _ => ("PM", hour_24 - 12),
        };
        let stamp = if wrap_crlf {
            format!(
                "\r\n{}:{:02} {} {}/{}/{}\r\n",
                hour_12, minute, ampm, month, day, year
            )
        } else {
            format!("{}:{:02} {} {}/{}/{}", hour_12, minute, ampm, month, day, year)
        };
        self.insert_str(&stamp);
    }

    /// `Edit -> Find Next` (`F3`, `Search` in `npmisc.c`).
    pub fn find_next(&mut self) -> Result<(usize, usize), NotepadError> {
        if self.find.query.is_empty() {
            return Err(NotepadError::NotFound(String::new()));
        }
        let haystack: Vec<char> = self.text.chars().collect();
        let needle: Vec<char> = self.find.query.chars().collect();
        let nlen = needle.len();
        if nlen > haystack.len() {
            return Err(NotepadError::NotFound(self.find.query.clone()));
        }

        let match_at = |pos: usize| -> bool {
            for j in 0..nlen {
                let a = haystack[pos + j];
                let b = needle[j];
                if self.find.match_case {
                    if a != b {
                        return false;
                    }
                } else if a.to_ascii_lowercase() != b.to_ascii_lowercase() {
                    return false;
                }
            }
            true
        };

        if self.find.search_up {
            let start = self
                .selection_range()
                .map(|(s, _)| s)
                .unwrap_or(self.cursor);
            if start >= nlen {
                let mut pos = start - nlen;
                loop {
                    if match_at(pos) {
                        self.selection_anchor = Some(pos);
                        self.cursor = pos + nlen;
                        return Ok((pos, pos + nlen));
                    }
                    if pos == 0 {
                        break;
                    }
                    pos -= 1;
                }
            }
        } else {
            let start = self
                .selection_range()
                .map(|(_, e)| e)
                .unwrap_or(self.cursor);
            let limit = haystack.len() - nlen;
            for pos in start..=limit {
                if match_at(pos) {
                    self.selection_anchor = Some(pos);
                    self.cursor = pos + nlen;
                    return Ok((pos, pos + nlen));
                }
            }
        }

        Err(NotepadError::NotFound(self.find.query.clone()))
    }

    /// Replace current selection if it matches `find.query`, then advance to next match.
    pub fn replace_current(&mut self) -> Result<(usize, usize), NotepadError> {
        let sel = self.selected_text();
        let matches = if self.find.match_case {
            sel == self.find.query
        } else {
            sel.eq_ignore_ascii_case(&self.find.query)
        };
        if matches && !self.find.query.is_empty() {
            let repl = self.find.replace_with.clone();
            self.insert_str(&repl);
        }
        self.find_next()
    }

    /// Replace all occurrences of `find.query` with `find.replace_with`, returning count replaced.
    pub fn replace_all(&mut self) -> usize {
        if self.find.query.is_empty() {
            return 0;
        }
        let mut count = 0usize;
        self.cursor = 0;
        self.selection_anchor = None;
        let saved_up = self.find.search_up;
        self.find.search_up = false;
        while self.find_next().is_ok() {
            let repl = self.find.replace_with.clone();
            self.insert_str(&repl);
            count += 1;
        }
        self.find.search_up = saved_up;
        count
    }

    /// Save current document (clears `dirty`).
    pub fn save(&mut self, filename: Option<&str>) {
        if let Some(name) = filename {
            self.filename = Some(name.to_string());
        } else if self.filename.is_none() {
            self.filename = Some("Untitled.txt".to_string());
        }
        self.dirty = false;
    }

    /// Request `File -> New`; opens dirty prompt if modified.
    pub fn request_new(&mut self) {
        if self.dirty {
            self.dirty_prompt = DirtyPromptState::Asking(NotepadPendingAction::New);
        } else {
            self.execute_pending(NotepadPendingAction::New);
        }
    }

    /// Request `File -> Open`; opens dirty prompt if modified.
    pub fn request_open(&mut self, filename: &str, content: &str, encoding: NotepadEncoding) {
        let action = NotepadPendingAction::Open {
            filename: filename.to_string(),
            content: content.to_string(),
            encoding,
        };
        if self.dirty {
            self.dirty_prompt = DirtyPromptState::Asking(action);
        } else {
            self.execute_pending(action);
        }
    }

    /// Request `File -> Exit`; opens dirty prompt if modified.
    pub fn request_exit(&mut self) {
        if self.dirty {
            self.dirty_prompt = DirtyPromptState::Asking(NotepadPendingAction::Exit);
        } else {
            self.should_exit = true;
        }
    }

    /// Resolve the active dirty-save prompt (`Yes` = Save, `No` = DontSave, `Cancel` = abort).
    pub fn respond_dirty_prompt(&mut self, choice: DirtyPromptChoice) {
        let pending = match core::mem::replace(&mut self.dirty_prompt, DirtyPromptState::None) {
            DirtyPromptState::Asking(action) => action,
            DirtyPromptState::None => return,
        };
        match choice {
            DirtyPromptChoice::Cancel => {}
            DirtyPromptChoice::Save => {
                self.save(None);
                self.execute_pending(pending);
            }
            DirtyPromptChoice::DontSave => {
                self.dirty = false;
                self.execute_pending(pending);
            }
        }
    }

    fn execute_pending(&mut self, action: NotepadPendingAction) {
        match action {
            NotepadPendingAction::New => {
                self.text.clear();
                self.filename = None;
                self.encoding = NotepadEncoding::Ansi;
                self.dirty = false;
                self.cursor = 0;
                self.selection_anchor = None;
                self.undo_stack.clear();
            }
            NotepadPendingAction::Open {
                filename,
                content,
                encoding,
            } => {
                self.filename = Some(filename);
                self.text = content;
                self.encoding = encoding;
                self.dirty = false;
                self.cursor = 0;
                self.selection_anchor = None;
                self.undo_stack.clear();
                // NT 5.1 `.LOG` auto-timestamp feature (`LoadFile` in `npfile.c`).
                if self.text.starts_with(".LOG") {
                    self.cursor = self.char_len();
                    self.insert_time_date(12, 0, 1, 1, 2002, true);
                }
            }
            NotepadPendingAction::Exit => {
                self.should_exit = true;
            }
        }
    }
}

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

#[inline]
fn argb_to_rgba(color: u32) -> [u8; 4] {
    [
        ((color >> 16) & 0xFF) as u8,
        ((color >> 8) & 0xFF) as u8,
        (color & 0xFF) as u8,
        ((color >> 24) & 0xFF) as u8,
    ]
}

fn draw_button_aa(
    canvas: &mut RgbaCanvas,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    text_color: u32,
) {
    canvas.fill_rect(x, y, w, h, COLOR_3DFACE);
    canvas.draw_bevel_raised(x, y, w, h);
    let style = TextStyle::regular(11.0);
    let tw = measure_text_px(label, style);
    let tx = x + ((w - tw) / 2).max(2);
    let ty = y + ((h - 11) / 2).max(1);
    let stride = canvas.width as usize;
    draw_text_rgba32(
        &mut canvas.pixels,
        stride,
        tx,
        ty,
        label,
        argb_to_rgba(text_color),
        style,
        x + w - 2,
    );
}

/// Render NT 5.1 Notepad to an RGBA32 pixel buffer (`width * height * 4` bytes).
pub fn render_notepad_rgba32(state: &NotepadState, width: u32, height: u32) -> Vec<u8> {
    let mut canvas = RgbaCanvas::new(width, height, COLOR_3DFACE);
    let w = width as i32;
    let h = height as i32;
    if w < 100 || h < 80 {
        return canvas.pixels;
    }
    let stride = width as usize;
    let ui_style = TextStyle::regular(11.0);
    let mono_style = TextStyle::mono(12.0);

    // Menu bar (`File  Edit  Format  View  Help`).
    let menu_h = 19;
    canvas.fill_rect(0, 0, w, menu_h, COLOR_3DFACE);
    canvas.draw_hline(0, menu_h - 1, w, COLOR_3DSHADOW);
    let mut mx = 6;
    for menu in NotepadMenu::ALL {
        let title = menu.title();
        let tw = measure_text_px(title, ui_style).max((title.len() as i32) * 6);
        draw_text_rgba32(
            &mut canvas.pixels,
            stride,
            mx,
            4,
            title,
            argb_to_rgba(COLOR_WINDOWTEXT),
            ui_style,
            w - 4,
        );
        mx += tw + 12;
    }

    let status_h = if state.status_bar_visible() { 20 } else { 0 };
    let edit_x = 0;
    let edit_y = menu_h;
    let edit_w = w;
    let edit_h = (h - menu_h - status_h).max(20);

    // Sunken white client edit area (`ID_EDIT`).
    canvas.fill_rect(edit_x, edit_y, edit_w, edit_h, COLOR_WINDOW);
    canvas.draw_bevel_sunken(edit_x, edit_y, edit_w, edit_h);

    // Classic right vertical scrollbar (16px wide).
    let sb_w = 16;
    let hsb_h = if state.word_wrap { 0 } else { 16 };
    let text_w = (edit_w - sb_w - 6).max(16);
    let text_h = (edit_h - hsb_h - 6).max(12);

    canvas.fill_rect(edit_x + edit_w - sb_w - 2, edit_y + 2, sb_w, edit_h - 4, COLOR_3DFACE);
    draw_button_aa(&mut canvas, edit_x + edit_w - sb_w - 2, edit_y + 2, sb_w, 14, "^", COLOR_WINDOWTEXT);
    draw_button_aa(
        &mut canvas,
        edit_x + edit_w - sb_w - 2,
        edit_y + edit_h - hsb_h - 16,
        sb_w,
        14,
        "v",
        COLOR_WINDOWTEXT,
    );
    if hsb_h > 0 {
        canvas.fill_rect(edit_x + 2, edit_y + edit_h - hsb_h - 2, edit_w - sb_w - 4, hsb_h, COLOR_3DFACE);
        draw_button_aa(&mut canvas, edit_x + 2, edit_y + edit_h - hsb_h - 2, 14, hsb_h, "<", COLOR_WINDOWTEXT);
        draw_button_aa(
            &mut canvas,
            edit_x + edit_w - sb_w - 16,
            edit_y + edit_h - hsb_h - 2,
            14,
            hsb_h,
            ">",
            COLOR_WINDOWTEXT,
        );
    }

    // Render text lines, selection highlight, and caret via draw_text_rgba32.
    let sel = state.selection_range();
    let char_w = measure_text_px("M", mono_style).max(6);
    let max_cols = (text_w / char_w).max(1) as usize;
    let line_h = 14;
    let mut row = 0i32;
    let mut col = 0usize;
    let mut caret_pos = (edit_x + 5, edit_y + 5);
    let mut char_idx = 0usize;

    for ch in state.text.chars() {
        if char_idx == state.cursor {
            caret_pos = (edit_x + 5 + (col as i32) * char_w, edit_y + 5 + row * line_h);
        }
        if ch == '\r' {
            char_idx += 1;
            continue;
        }
        if ch == '\n' {
            row += 1;
            col = 0;
            char_idx += 1;
            continue;
        }
        if state.word_wrap && col >= max_cols {
            row += 1;
            col = 0;
        }
        let px = edit_x + 5 + (col as i32) * char_w;
        let py = edit_y + 5 + row * line_h;
        if py + line_h < edit_y + 4 + text_h && px + char_w < edit_x + 4 + text_w {
            let in_sel = sel.map(|(s, e)| char_idx >= s && char_idx < e).unwrap_or(false);
            let fg = if in_sel {
                canvas.fill_rect(px, py - 1, char_w, line_h - 1, COLOR_HIGHLIGHT);
                COLOR_HIGHLIGHTTEXT
            } else {
                COLOR_WINDOWTEXT
            };
            let mut buf = [0u8; 4];
            let s = ch.encode_utf8(&mut buf);
            draw_text_rgba32(
                &mut canvas.pixels,
                stride,
                px,
                py,
                s,
                argb_to_rgba(fg),
                mono_style,
                edit_x + 4 + text_w,
            );
        }
        col += 1;
        char_idx += 1;
    }
    if state.cursor >= char_idx {
        caret_pos = (edit_x + 5 + (col as i32) * char_w, edit_y + 5 + row * line_h);
    }
    // Draw visible 1px I-beam caret.
    if caret_pos.1 + 11 < edit_y + edit_h - hsb_h {
        canvas.draw_vline(caret_pos.0, caret_pos.1 - 1, 12, COLOR_WINDOWTEXT);
    }

    // Optional sunken Status Bar (`Ln X, Col Y`).
    if status_h > 0 {
        let sy = h - status_h;
        canvas.fill_rect(0, sy, w, status_h, COLOR_3DFACE);
        canvas.draw_hline(0, sy, w, COLOR_3DHIGHLIGHT);
        let right_w = 130.min(w / 2);
        let left_w = (w - right_w - 6).max(20);
        canvas.draw_bevel_sunken_thin(2, sy + 2, left_w, status_h - 4);
        canvas.draw_bevel_sunken_thin(4 + left_w, sy + 2, right_w, status_h - 4);
        let st = state.status_bar_text();
        draw_text_rgba32(
            &mut canvas.pixels,
            stride,
            8 + left_w,
            sy + 4,
            &st,
            argb_to_rgba(COLOR_WINDOWTEXT),
            ui_style,
            4 + left_w + right_w - 4,
        );
    }

    // Modal dirty-save prompt overlay if active.
    if matches!(state.dirty_prompt, DirtyPromptState::Asking(_)) && w >= 240 && h >= 120 {
        let dw = 230;
        let dh = 84;
        let dx = (w - dw) / 2;
        let dy = (h - dh) / 2;
        canvas.fill_rect(dx, dy, dw, dh, COLOR_3DFACE);
        canvas.draw_bevel_raised(dx, dy, dw, dh);
        canvas.fill_rect(dx + 3, dy + 3, dw - 6, 16, COLOR_ACTIVECAPTION);
        draw_text_rgba32(
            &mut canvas.pixels,
            stride,
            dx + 7,
            dy + 5,
            "Notepad",
            argb_to_rgba(COLOR_HIGHLIGHTTEXT),
            TextStyle::bold(11.0),
            dx + dw - 6,
        );
        draw_text_rgba32(
            &mut canvas.pixels,
            stride,
            dx + 10,
            dy + 26,
            "Save changes before closing?",
            argb_to_rgba(COLOR_WINDOWTEXT),
            ui_style,
            dx + dw - 10,
        );
        draw_button_aa(&mut canvas, dx + 18, dy + 54, 56, 20, "Yes", COLOR_WINDOWTEXT);
        draw_button_aa(&mut canvas, dx + 86, dy + 54, 56, 20, "No", COLOR_WINDOWTEXT);
        draw_button_aa(&mut canvas, dx + 154, dy + 54, 56, 20, "Cancel", COLOR_WINDOWTEXT);
    }

    canvas.pixels
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notepad_menu_structure_matches_nt51() {
        assert_eq!(NotepadMenu::ALL.len(), 5);
        assert_eq!(NotepadMenu::File.title(), "File");
        assert_eq!(NotepadMenu::Edit.title(), "Edit");
        assert_eq!(NotepadMenu::Format.title(), "Format");
        assert_eq!(NotepadMenu::View.title(), "View");
        assert_eq!(NotepadMenu::Help.title(), "Help");
        assert!(NotepadMenu::Edit.items().contains(&"Time/Date\tF5"));
        assert!(NotepadMenu::Edit.items().contains(&"Go To...\tCtrl+G"));
    }

    #[test]
    fn notepad_word_wrap_disables_status_bar_and_goto() {
        let mut np = NotepadState::new();
        assert!(!np.word_wrap);
        assert!(np.status_bar_visible());
        assert!(np.is_goto_enabled());

        np.toggle_word_wrap();
        assert!(np.word_wrap);
        assert!(!np.status_bar_visible());
        assert!(!np.is_status_bar_menu_enabled());
        assert!(!np.is_goto_enabled());
        assert_eq!(np.goto_line(1), Err(NotepadError::DisabledInWordWrap));

        np.toggle_word_wrap();
        assert!(!np.word_wrap);
        assert!(np.status_bar_visible());
        assert!(np.is_goto_enabled());
    }

    #[test]
    fn notepad_editing_undo_find_replace_goto_and_datetime() {
        let mut np = NotepadState::new();
        np.insert_str("Hello world\nSecond line\nHello again");
        assert!(np.dirty);
        assert_eq!(np.line_and_col(), (3, 12));
        assert_eq!(np.status_bar_text(), "   Ln 3, Col 12  ");

        assert!(np.goto_line(2).is_ok());
        assert_eq!(np.line_and_col(), (2, 1));
        assert_eq!(np.goto_line(99), Err(NotepadError::LineOutOfRange));

        np.find.query = "hello".to_string();
        np.find.replace_with = "Hi".to_string();
        np.find.match_case = false;
        let replaced = np.replace_all();
        assert_eq!(replaced, 2);
        assert_eq!(np.text, "Hi world\nSecond line\nHi again");

        assert!(np.undo());
        assert!(np.text.contains("Hello again"));

        np.insert_time_date(14, 5, 12, 13, 2002, false);
        assert!(np.text.contains("2:05 PM 12/13/2002"));
    }

    #[test]
    fn notepad_dirty_save_prompt_state_machine() {
        let mut np = NotepadState::new();
        np.insert_str("unsaved draft");
        np.request_exit();
        assert!(matches!(
            np.dirty_prompt,
            DirtyPromptState::Asking(NotepadPendingAction::Exit)
        ));
        assert!(!np.should_exit);

        np.respond_dirty_prompt(DirtyPromptChoice::Cancel);
        assert_eq!(np.dirty_prompt, DirtyPromptState::None);
        assert!(!np.should_exit);

        np.request_exit();
        np.respond_dirty_prompt(DirtyPromptChoice::Save);
        assert!(!np.dirty);
        assert!(np.should_exit);
    }

    #[test]
    fn notepad_renders_non_blank_rgba32() {
        let mut np = NotepadState::new();
        np.insert_str("Windows XP Notepad\nLine 2");
        np.selection_anchor = Some(0);
        np.cursor = 7;

        let rgba = render_notepad_rgba32(&np, 400, 300);
        assert_eq!(rgba.len(), 400 * 300 * 4);
        let white = rgba
            .chunks_exact(4)
            .filter(|p| p[0] == 0xFF && p[1] == 0xFF && p[2] == 0xFF)
            .count();
        let black = rgba
            .chunks_exact(4)
            .filter(|p| p[0] == 0x00 && p[1] == 0x00 && p[2] == 0x00)
            .count();
        let highlight = rgba
            .chunks_exact(4)
            .filter(|p| p[0] == 0x0A && p[1] == 0x24 && p[2] == 0x6A)
            .count();
        assert!(white > 50_000);
        assert!(black > 200);
        assert!(highlight > 100);
    }
}
