//! `conhost.exe` Console Host implementation.
//!
//! Provides a 2D character cell screen buffer with scrollback ring buffer,
//! 16-color Win32 attributes plus 24-bit RGB truecolor overrides, dirty-row
//! tracking for 60 FPS incremental rendering, input event queues, and Win32
//! Console APIs.

use std::collections::{BTreeMap, VecDeque};

use super::vt100::Vt100Parser;
use super::{Coord, RgbColor, SmallRect};

// Win32 foreground/background attribute flags.
pub const FOREGROUND_BLUE: u16 = 0x0001;
pub const FOREGROUND_GREEN: u16 = 0x0002;
pub const FOREGROUND_RED: u16 = 0x0004;
pub const FOREGROUND_INTENSITY: u16 = 0x0008;
pub const BACKGROUND_BLUE: u16 = 0x0010;
pub const BACKGROUND_GREEN: u16 = 0x0020;
pub const BACKGROUND_RED: u16 = 0x0040;
pub const BACKGROUND_INTENSITY: u16 = 0x0080;
pub const COMMON_LVB_REVERSE_VIDEO: u16 = 0x4000;
pub const COMMON_LVB_UNDERSCORE: u16 = 0x8000;

/// Default Win32 console attribute: light gray on black.
pub const DEFAULT_ATTRIBUTES: u16 = FOREGROUND_RED | FOREGROUND_GREEN | FOREGROUND_BLUE;

// Win32 console input mode flags.
pub const ENABLE_PROCESSED_INPUT: u32 = 0x0001;
pub const ENABLE_LINE_INPUT: u32 = 0x0002;
pub const ENABLE_ECHO_INPUT: u32 = 0x0004;
pub const ENABLE_WINDOW_INPUT: u32 = 0x0008;
pub const ENABLE_MOUSE_INPUT: u32 = 0x0010;
pub const ENABLE_INSERT_MODE: u32 = 0x0020;
pub const ENABLE_QUICK_EDIT_MODE: u32 = 0x0040;
pub const ENABLE_VIRTUAL_TERMINAL_INPUT: u32 = 0x0200;

// Win32 console output mode flags.
pub const ENABLE_PROCESSED_OUTPUT: u32 = 0x0001;
pub const ENABLE_WRAP_AT_EOL_OUTPUT: u32 = 0x0002;
pub const ENABLE_VIRTUAL_TERMINAL_PROCESSING: u32 = 0x0004;
pub const DISABLE_NEWLINE_AUTO_RETURN: u32 = 0x0008;
pub const ENABLE_LVB_GRID_WORLDWIDE: u32 = 0x0010;

// Win32 standard handle constants.
pub const STD_INPUT_HANDLE: i32 = -10;
pub const STD_OUTPUT_HANDLE: i32 = -11;
pub const STD_ERROR_HANDLE: i32 = -12;

/// Default Windows 10/Campbell-style 16-color VGA palette indexed by Win32
/// 4-bit color nibble (bit 0 = blue, bit 1 = green, bit 2 = red, bit 3 = intensity).
pub const WIN32_CONSOLE_PALETTE: [RgbColor; 16] = [
    RgbColor::new(12, 12, 12),    // 0: Black
    RgbColor::new(0, 55, 218),    // 1: Dark Blue
    RgbColor::new(19, 161, 14),   // 2: Dark Green
    RgbColor::new(58, 150, 221),  // 3: Dark Cyan
    RgbColor::new(197, 15, 31),   // 4: Dark Red
    RgbColor::new(136, 23, 152),  // 5: Dark Magenta
    RgbColor::new(193, 156, 0),   // 6: Dark Yellow
    RgbColor::new(204, 204, 204), // 7: Light Gray
    RgbColor::new(118, 118, 118), // 8: Dark Gray
    RgbColor::new(59, 120, 255),  // 9: Bright Blue
    RgbColor::new(22, 198, 12),   // 10: Bright Green
    RgbColor::new(97, 214, 214),  // 11: Bright Cyan
    RgbColor::new(231, 72, 86),   // 12: Bright Red
    RgbColor::new(180, 0, 158),   // 13: Bright Magenta
    RgbColor::new(249, 241, 165), // 14: Bright Yellow
    RgbColor::new(242, 242, 242), // 15: White
];

/// Errors returned by `ConsoleHost` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConsoleError {
    NotAllocated,
    AlreadyAllocated,
    InvalidHandle,
    InvalidParameter(String),
}

/// A single character cell in a `ConsoleScreenBuffer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConsoleCell {
    pub ch: char,
    pub attributes: u16,
    pub fg_rgb: Option<RgbColor>,
    pub bg_rgb: Option<RgbColor>,
    pub bold: bool,
    pub underline: bool,
    pub reverse: bool,
}

impl Default for ConsoleCell {
    fn default() -> Self {
        Self::blank(DEFAULT_ATTRIBUTES)
    }
}

impl ConsoleCell {
    /// Creates a space cell with the given Win32 attribute word.
    pub const fn blank(attributes: u16) -> Self {
        Self {
            ch: ' ',
            attributes,
            fg_rgb: None,
            bg_rgb: None,
            bold: false,
            underline: (attributes & COMMON_LVB_UNDERSCORE) != 0,
            reverse: (attributes & COMMON_LVB_REVERSE_VIDEO) != 0,
        }
    }

    /// Resolves the final foreground RGB color, honoring truecolor overrides and reverse video.
    pub const fn effective_fg_rgb(&self) -> RgbColor {
        let fg = match self.fg_rgb {
            Some(rgb) => rgb,
            None => WIN32_CONSOLE_PALETTE[(self.attributes & 0x000F) as usize],
        };
        let bg = match self.bg_rgb {
            Some(rgb) => rgb,
            None => WIN32_CONSOLE_PALETTE[((self.attributes >> 4) & 0x000F) as usize],
        };
        if self.reverse || (self.attributes & COMMON_LVB_REVERSE_VIDEO) != 0 {
            bg
        } else {
            fg
        }
    }

    /// Resolves the final background RGB color, honoring truecolor overrides and reverse video.
    pub const fn effective_bg_rgb(&self) -> RgbColor {
        let fg = match self.fg_rgb {
            Some(rgb) => rgb,
            None => WIN32_CONSOLE_PALETTE[(self.attributes & 0x000F) as usize],
        };
        let bg = match self.bg_rgb {
            Some(rgb) => rgb,
            None => WIN32_CONSOLE_PALETTE[((self.attributes >> 4) & 0x000F) as usize],
        };
        if self.reverse || (self.attributes & COMMON_LVB_REVERSE_VIDEO) != 0 {
            fg
        } else {
            bg
        }
    }
}

/// Snapshot of buffer geometry, cursor state, and active attributes
/// (`CONSOLE_SCREEN_BUFFER_INFO`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConsoleScreenBufferInfo {
    pub size: Coord,
    pub cursor_position: Coord,
    pub attributes: u16,
    pub window: SmallRect,
    pub maximum_window_size: Coord,
}

/// 2D character grid with viewport, scrollback ring buffer, and dirty-row tracking.
#[derive(Debug, Clone)]
pub struct ConsoleScreenBuffer {
    pub width: u16,
    pub height: u16,
    pub viewport: SmallRect,
    pub cursor: Coord,
    pub cursor_visible: bool,
    pub cursor_size: u32,
    pub current_attributes: u16,
    pub current_fg_rgb: Option<RgbColor>,
    pub current_bg_rgb: Option<RgbColor>,
    pub current_bold: bool,
    pub current_underline: bool,
    pub current_reverse: bool,
    pub scroll_top: u16,
    pub scroll_bottom: u16,
    cells: Vec<ConsoleCell>,
    scrollback: VecDeque<Vec<ConsoleCell>>,
    max_scrollback: usize,
    dirty_rows: Vec<bool>,
}

impl ConsoleScreenBuffer {
    /// Creates a new screen buffer of `width` x `height` cells with `max_scrollback` history lines.
    pub fn new(width: u16, height: u16, max_scrollback: usize) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        let total = usize::from(w) * usize::from(h);
        Self {
            width: w,
            height: h,
            viewport: SmallRect::new(0, 0, (w - 1) as i16, (h - 1) as i16),
            cursor: Coord::new(0, 0),
            cursor_visible: true,
            cursor_size: 25,
            current_attributes: DEFAULT_ATTRIBUTES,
            current_fg_rgb: None,
            current_bg_rgb: None,
            current_bold: false,
            current_underline: false,
            current_reverse: false,
            scroll_top: 0,
            scroll_bottom: h - 1,
            cells: vec![ConsoleCell::blank(DEFAULT_ATTRIBUTES); total],
            scrollback: VecDeque::new(),
            max_scrollback,
            dirty_rows: vec![true; usize::from(h)],
        }
    }

    /// Creates a blank cell styled with the buffer's active attributes and truecolor overrides.
    pub fn current_blank_cell(&self) -> ConsoleCell {
        ConsoleCell {
            ch: ' ',
            attributes: self.current_attributes,
            fg_rgb: self.current_fg_rgb,
            bg_rgb: self.current_bg_rgb,
            bold: self.current_bold,
            underline: self.current_underline,
            reverse: self.current_reverse,
        }
    }

    /// Marks a single row dirty so the renderer repaints it on the next frame.
    pub fn mark_row_dirty(&mut self, y: u16) {
        if let Some(slot) = self.dirty_rows.get_mut(usize::from(y)) {
            *slot = true;
        }
    }

    /// Marks every row in the screen buffer dirty.
    pub fn mark_all_dirty(&mut self) {
        for slot in &mut self.dirty_rows {
            *slot = true;
        }
    }

    /// Returns true if any row has pending changes since the last `take_dirty_rows()`.
    pub fn has_dirty_rows(&self) -> bool {
        self.dirty_rows.iter().any(|&d| d)
    }

    /// Returns sorted indices of all rows modified since the last call and clears the dirty flags.
    pub fn take_dirty_rows(&mut self) -> Vec<u16> {
        let mut rows = Vec::new();
        for (idx, dirty) in self.dirty_rows.iter_mut().enumerate() {
            if *dirty {
                rows.push(idx as u16);
                *dirty = false;
            }
        }
        rows
    }

    /// Returns a reference to the cell at `(x, y)` if in bounds.
    pub fn cell(&self, x: u16, y: u16) -> Option<&ConsoleCell> {
        if x < self.width && y < self.height {
            let idx = usize::from(y) * usize::from(self.width) + usize::from(x);
            self.cells.get(idx)
        } else {
            None
        }
    }

    /// Returns a mutable reference to the cell at `(x, y)` and marks row `y` dirty.
    pub fn cell_mut(&mut self, x: u16, y: u16) -> Option<&mut ConsoleCell> {
        if x < self.width && y < self.height {
            self.mark_row_dirty(y);
            let idx = usize::from(y) * usize::from(self.width) + usize::from(x);
            self.cells.get_mut(idx)
        } else {
            None
        }
    }

    /// Writes a cell at `(x, y)` and marks row `y` dirty if the cell changed.
    pub fn set_cell(&mut self, x: u16, y: u16, cell: ConsoleCell) {
        if x < self.width && y < self.height {
            let idx = usize::from(y) * usize::from(self.width) + usize::from(x);
            if self.cells[idx] != cell {
                self.cells[idx] = cell;
                self.mark_row_dirty(y);
            }
        }
    }

    /// Returns the characters of row `y` as a `String` (trailing spaces preserved).
    pub fn row_text(&self, y: u16) -> String {
        if y >= self.height {
            return String::new();
        }
        let start = usize::from(y) * usize::from(self.width);
        let end = start + usize::from(self.width);
        self.cells[start..end].iter().map(|c| c.ch).collect()
    }

    /// Returns the characters of row `y` with trailing ASCII spaces stripped.
    pub fn row_text_trimmed(&self, y: u16) -> String {
        self.row_text(y).trim_end_matches(' ').to_string()
    }

    /// Returns the scrollback history lines (oldest first).
    pub fn scrollback(&self) -> &VecDeque<Vec<ConsoleCell>> {
        &self.scrollback
    }

    /// Clears the scrollback history ring buffer.
    pub fn clear_scrollback(&mut self) {
        self.scrollback.clear();
    }

    /// Returns the `CONSOLE_SCREEN_BUFFER_INFO` snapshot.
    pub fn info(&self) -> ConsoleScreenBufferInfo {
        ConsoleScreenBufferInfo {
            size: Coord::new(self.width as i16, self.height as i16),
            cursor_position: self.cursor,
            attributes: self.current_attributes,
            window: self.viewport,
            maximum_window_size: Coord::new(self.width as i16, self.height as i16),
        }
    }

    /// Clamps and updates the cursor position.
    pub fn set_cursor_position(&mut self, pos: Coord) {
        let x = pos.x.clamp(0, (self.width - 1) as i16);
        let y = pos.y.clamp(0, (self.height - 1) as i16);
        self.cursor = Coord::new(x, y);
    }

    /// Resets SGR/attribute state to default light gray on black.
    pub fn reset_attributes(&mut self) {
        self.current_attributes = DEFAULT_ATTRIBUTES;
        self.current_fg_rgb = None;
        self.current_bg_rgb = None;
        self.current_bold = false;
        self.current_underline = false;
        self.current_reverse = false;
    }

    /// Resizes the screen buffer, preserving overlapping cell contents.
    pub fn resize(&mut self, new_width: u16, new_height: u16) {
        let nw = new_width.max(1);
        let nh = new_height.max(1);
        let mut new_cells = vec![ConsoleCell::blank(self.current_attributes); usize::from(nw) * usize::from(nh)];
        let copy_w = self.width.min(nw);
        let copy_h = self.height.min(nh);
        for y in 0..copy_h {
            for x in 0..copy_w {
                let old_idx = usize::from(y) * usize::from(self.width) + usize::from(x);
                let new_idx = usize::from(y) * usize::from(nw) + usize::from(x);
                new_cells[new_idx] = self.cells[old_idx];
            }
        }
        self.width = nw;
        self.height = nh;
        self.cells = new_cells;
        self.viewport = SmallRect::new(0, 0, (nw - 1) as i16, (nh - 1) as i16);
        self.scroll_top = 0;
        self.scroll_bottom = nh - 1;
        self.cursor = Coord::new(
            self.cursor.x.clamp(0, (nw - 1) as i16),
            self.cursor.y.clamp(0, (nh - 1) as i16),
        );
        self.dirty_rows = vec![true; usize::from(nh)];
    }

    /// Scrolls rows in `[top..=bottom]` up by `lines`, filling newly exposed rows at the bottom.
    /// When scrolling the full screen (`top == 0 && bottom == height - 1`), evicted top rows
    /// are pushed into the scrollback ring buffer.
    pub fn scroll_up(&mut self, lines: u16, top: u16, bottom: u16) {
        if lines == 0 || top > bottom || bottom >= self.height {
            return;
        }
        let region_height = bottom - top + 1;
        let shift = lines.min(region_height);
        let w = usize::from(self.width);
        let record_scrollback = top == 0 && bottom == self.height - 1 && self.max_scrollback > 0;

        if record_scrollback {
            for r in 0..shift {
                let start = usize::from(r) * w;
                let row_copy = self.cells[start..start + w].to_vec();
                if self.scrollback.len() == self.max_scrollback {
                    self.scrollback.pop_front();
                }
                self.scrollback.push_back(row_copy);
            }
        }

        for dst_y in top..=(bottom.saturating_sub(shift)) {
            let src_y = dst_y + shift;
            let dst_start = usize::from(dst_y) * w;
            let src_start = usize::from(src_y) * w;
            self.cells.copy_within(src_start..src_start + w, dst_start);
            self.mark_row_dirty(dst_y);
        }

        let blank = self.current_blank_cell();
        for clear_y in (bottom + 1 - shift)..=bottom {
            let start = usize::from(clear_y) * w;
            for cell in &mut self.cells[start..start + w] {
                *cell = blank;
            }
            self.mark_row_dirty(clear_y);
        }
    }

    /// Scrolls rows in `[top..=bottom]` down by `lines`, filling newly exposed rows at the top.
    pub fn scroll_down(&mut self, lines: u16, top: u16, bottom: u16) {
        if lines == 0 || top > bottom || bottom >= self.height {
            return;
        }
        let region_height = bottom - top + 1;
        let shift = lines.min(region_height);
        let w = usize::from(self.width);

        for dst_y in ((top + shift)..=bottom).rev() {
            let src_y = dst_y - shift;
            let dst_start = usize::from(dst_y) * w;
            let src_start = usize::from(src_y) * w;
            self.cells.copy_within(src_start..src_start + w, dst_start);
            self.mark_row_dirty(dst_y);
        }

        let blank = self.current_blank_cell();
        for clear_y in top..(top + shift) {
            let start = usize::from(clear_y) * w;
            for cell in &mut self.cells[start..start + w] {
                *cell = blank;
            }
            self.mark_row_dirty(clear_y);
        }
    }

    /// Implements Win32 `ScrollConsoleScreenBuffer`: copies `scroll_rect` to `dest`,
    /// clips writes to `clip_rect` (if provided), and fills uncovered source cells with `fill`.
    pub fn scroll_rect(
        &mut self,
        scroll_rect: SmallRect,
        clip_rect: Option<SmallRect>,
        dest: Coord,
        fill: ConsoleCell,
    ) {
        if scroll_rect.left > scroll_rect.right || scroll_rect.top > scroll_rect.bottom {
            return;
        }
        let w = self.width as i16;
        let h = self.height as i16;
        let clip = clip_rect.unwrap_or(SmallRect::new(0, 0, w - 1, h - 1));

        let in_clip = |x: i16, y: i16| -> bool {
            x >= 0
                && y >= 0
                && x < w
                && y < h
                && x >= clip.left
                && x <= clip.right
                && y >= clip.top
                && y <= clip.bottom
        };

        let src_w = (scroll_rect.right - scroll_rect.left + 1) as usize;
        let src_h = (scroll_rect.bottom - scroll_rect.top + 1) as usize;
        let mut snapshot = vec![fill; src_w * src_h];

        // Snapshot source cells.
        for dy in 0..src_h {
            for dx in 0..src_w {
                let sx = scroll_rect.left + dx as i16;
                let sy = scroll_rect.top + dy as i16;
                if sx >= 0 && sy >= 0 && sx < w && sy < h {
                    if let Some(c) = self.cell(sx as u16, sy as u16) {
                        snapshot[dy * src_w + dx] = *c;
                    }
                }
            }
        }

        // Fill source cells inside the clip rectangle.
        for dy in 0..src_h {
            for dx in 0..src_w {
                let sx = scroll_rect.left + dx as i16;
                let sy = scroll_rect.top + dy as i16;
                if in_clip(sx, sy) {
                    self.set_cell(sx as u16, sy as u16, fill);
                }
            }
        }

        // Blit snapshot to destination inside the clip rectangle.
        for dy in 0..src_h {
            for dx in 0..src_w {
                let tx = dest.x + dx as i16;
                let ty = dest.y + dy as i16;
                if in_clip(tx, ty) {
                    self.set_cell(tx as u16, ty as u16, snapshot[dy * src_w + dx]);
                }
            }
        }
    }

    /// Writes a single character at the cursor position, advancing the cursor and scrolling as needed.
    pub fn put_char(&mut self, ch: char, processed: bool, wrap_at_eol: bool) {
        if processed {
            match ch {
                '\r' => {
                    self.cursor.x = 0;
                    return;
                }
                '\n' => {
                    self.line_feed();
                    return;
                }
                '\x08' => {
                    if self.cursor.x > 0 {
                        self.cursor.x -= 1;
                    }
                    return;
                }
                '\t' => {
                    let next_tab = ((self.cursor.x / 8) + 1) * 8;
                    let spaces = (next_tab - self.cursor.x).max(1);
                    for _ in 0..spaces {
                        self.put_printable(' ', wrap_at_eol);
                        if self.cursor.x == 0 {
                            break;
                        }
                    }
                    return;
                }
                '\x07' => {
                    // BEL: no visible glyph.
                    return;
                }
                _ => {}
            }
        }
        self.put_printable(ch, wrap_at_eol);
    }

    /// Advances the cursor down one line, scrolling the active scroll region if at the bottom.
    pub fn line_feed(&mut self) {
        let y = self.cursor.y as u16;
        if y == self.scroll_bottom {
            self.scroll_up(1, self.scroll_top, self.scroll_bottom);
        } else if y + 1 < self.height {
            self.cursor.y += 1;
        }
    }

    /// Moves the cursor up one line, scrolling down if at the top of the scroll region.
    pub fn reverse_index(&mut self) {
        let y = self.cursor.y as u16;
        if y == self.scroll_top {
            self.scroll_down(1, self.scroll_top, self.scroll_bottom);
        } else if y > 0 {
            self.cursor.y -= 1;
        }
    }

    fn put_printable(&mut self, ch: char, wrap_at_eol: bool) {
        let x = self.cursor.x.clamp(0, (self.width - 1) as i16) as u16;
        let y = self.cursor.y.clamp(0, (self.height - 1) as i16) as u16;
        let cell = ConsoleCell {
            ch,
            attributes: self.current_attributes,
            fg_rgb: self.current_fg_rgb,
            bg_rgb: self.current_bg_rgb,
            bold: self.current_bold,
            underline: self.current_underline,
            reverse: self.current_reverse,
        };
        self.set_cell(x, y, cell);

        if x + 1 < self.width {
            self.cursor.x = (x + 1) as i16;
        } else if wrap_at_eol {
            self.cursor.x = 0;
            self.line_feed();
        }
    }

    /// Fills `length` consecutive cells starting at `start` with `ch`, keeping existing attributes.
    pub fn fill_character(&mut self, ch: char, length: u32, start: Coord) -> u32 {
        if start.x < 0 || start.y < 0 {
            return 0;
        }
        let sx = start.x as u16;
        let sy = start.y as u16;
        if sx >= self.width || sy >= self.height {
            return 0;
        }
        let start_idx = usize::from(sy) * usize::from(self.width) + usize::from(sx);
        let max_len = self.cells.len().saturating_sub(start_idx);
        let count = (length as usize).min(max_len);
        let w = usize::from(self.width);
        for offset in 0..count {
            let idx = start_idx + offset;
            if self.cells[idx].ch != ch {
                self.cells[idx].ch = ch;
                self.mark_row_dirty((idx / w) as u16);
            }
        }
        count as u32
    }

    /// Fills `length` consecutive cells starting at `start` with `attr`, keeping existing characters.
    pub fn fill_attribute(&mut self, attr: u16, length: u32, start: Coord) -> u32 {
        if start.x < 0 || start.y < 0 {
            return 0;
        }
        let sx = start.x as u16;
        let sy = start.y as u16;
        if sx >= self.width || sy >= self.height {
            return 0;
        }
        let start_idx = usize::from(sy) * usize::from(self.width) + usize::from(sx);
        let max_len = self.cells.len().saturating_sub(start_idx);
        let count = (length as usize).min(max_len);
        let w = usize::from(self.width);
        for offset in 0..count {
            let idx = start_idx + offset;
            let cell = &mut self.cells[idx];
            cell.attributes = attr;
            cell.fg_rgb = None;
            cell.bg_rgb = None;
            cell.underline = (attr & COMMON_LVB_UNDERSCORE) != 0;
            cell.reverse = (attr & COMMON_LVB_REVERSE_VIDEO) != 0;
            self.mark_row_dirty((idx / w) as u16);
        }
        count as u32
    }

    /// Clears cells in the linear range `[start_idx..end_idx)` with the current blank cell.
    pub fn clear_linear_range(&mut self, start_idx: usize, end_idx: usize) {
        let len = self.cells.len();
        let s = start_idx.min(len);
        let e = end_idx.min(len);
        if s >= e {
            return;
        }
        let blank = self.current_blank_cell();
        let w = usize::from(self.width);
        for idx in s..e {
            if self.cells[idx] != blank {
                self.cells[idx] = blank;
                self.mark_row_dirty((idx / w) as u16);
            }
        }
    }

    /// Clears part or all of the current row (`mode`: 0 = cursor to end, 1 = start to cursor, 2 = full row).
    pub fn erase_in_line(&mut self, mode: u16) {
        let y = self.cursor.y.clamp(0, (self.height - 1) as i16) as usize;
        let x = self.cursor.x.clamp(0, (self.width - 1) as i16) as usize;
        let w = usize::from(self.width);
        let row_start = y * w;
        let row_end = row_start + w;
        match mode {
            0 => self.clear_linear_range(row_start + x, row_end),
            1 => self.clear_linear_range(row_start, row_start + x + 1),
            2 => self.clear_linear_range(row_start, row_end),
            _ => {}
        }
    }

    /// Clears part or all of the screen (`mode`: 0 = cursor to end, 1 = start to cursor, 2 = full screen, 3 = full + scrollback).
    pub fn erase_in_display(&mut self, mode: u16) {
        let y = self.cursor.y.clamp(0, (self.height - 1) as i16) as usize;
        let x = self.cursor.x.clamp(0, (self.width - 1) as i16) as usize;
        let w = usize::from(self.width);
        let cursor_idx = y * w + x;
        let total = self.cells.len();
        match mode {
            0 => self.clear_linear_range(cursor_idx, total),
            1 => self.clear_linear_range(0, cursor_idx + 1),
            2 => self.clear_linear_range(0, total),
            3 => {
                self.clear_linear_range(0, total);
                self.clear_scrollback();
            }
            _ => {}
        }
    }
}

/// Win32 `KEY_EVENT_RECORD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyEventRecord {
    pub key_down: bool,
    pub repeat_count: u16,
    pub virtual_key_code: u16,
    pub virtual_scan_code: u16,
    pub unicode_char: char,
    pub control_key_state: u32,
}

/// Win32 `MOUSE_EVENT_RECORD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MouseEventRecord {
    pub mouse_position: Coord,
    pub button_state: u32,
    pub control_key_state: u32,
    pub event_flags: u32,
}

/// Win32 `WINDOW_BUFFER_SIZE_RECORD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowBufferSizeRecord {
    pub size: Coord,
}

/// Win32 `FOCUS_EVENT_RECORD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FocusEventRecord {
    pub set_focus: bool,
}

/// Win32 `MENU_EVENT_RECORD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuEventRecord {
    pub command_id: u32,
}

/// Win32 `INPUT_RECORD` union.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputRecord {
    Key(KeyEventRecord),
    Mouse(MouseEventRecord),
    WindowBufferSize(WindowBufferSizeRecord),
    Focus(FocusEventRecord),
    Menu(MenuEventRecord),
}

/// Full `conhost.exe` console host owning screen buffers, modes, title,
/// input event queue, and integrated VT100/ConPTY stream parser.
#[derive(Debug, Clone)]
pub struct ConsoleHost {
    allocated: bool,
    title: String,
    input_mode: u32,
    output_mode: u32,
    buffers: BTreeMap<u32, ConsoleScreenBuffer>,
    active_buffer_id: u32,
    next_buffer_id: u32,
    input_queue: VecDeque<InputRecord>,
    vt_parser: Vt100Parser,
    bell_count: u64,
}

impl Default for ConsoleHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ConsoleHost {
    /// Creates an unallocated console host. Call `alloc_console()` before use.
    pub fn new() -> Self {
        Self {
            allocated: false,
            title: String::new(),
            input_mode: ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT,
            output_mode: ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT,
            buffers: BTreeMap::new(),
            active_buffer_id: 1,
            next_buffer_id: 2,
            input_queue: VecDeque::new(),
            vt_parser: Vt100Parser::new(),
            bell_count: 0,
        }
    }

    /// Creates a pre-allocated console host with custom dimensions and scrollback.
    pub fn with_size(width: u16, height: u16, max_scrollback: usize) -> Self {
        let mut host = Self::new();
        host.allocated = true;
        host.title = "vibeOS Console".to_string();
        host.buffers
            .insert(1, ConsoleScreenBuffer::new(width, height, max_scrollback));
        host
    }

    /// Returns whether a console is currently allocated.
    pub fn is_allocated(&self) -> bool {
        self.allocated
    }

    /// Returns the number of BEL characters processed by the VT100 engine.
    pub fn bell_count(&self) -> u64 {
        self.bell_count
    }

    /// Allocates a new 80x25 console with 1000 lines of scrollback (`AllocConsole`).
    pub fn alloc_console(&mut self) -> Result<(), ConsoleError> {
        if self.allocated {
            return Err(ConsoleError::AlreadyAllocated);
        }
        self.allocated = true;
        self.title = "vibeOS Console".to_string();
        self.input_mode = ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT;
        self.output_mode = ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT;
        self.buffers.clear();
        self.buffers.insert(1, ConsoleScreenBuffer::new(80, 25, 1000));
        self.active_buffer_id = 1;
        self.next_buffer_id = 2;
        self.input_queue.clear();
        self.vt_parser.reset();
        Ok(())
    }

    /// Detaches and frees the console (`FreeConsole`).
    pub fn free_console(&mut self) -> Result<(), ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        self.allocated = false;
        self.buffers.clear();
        self.input_queue.clear();
        self.title.clear();
        self.vt_parser.reset();
        Ok(())
    }

    /// Creates an additional screen buffer and returns its handle id.
    pub fn create_screen_buffer(
        &mut self,
        width: u16,
        height: u16,
        max_scrollback: usize,
    ) -> Result<u32, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        let id = self.next_buffer_id;
        self.next_buffer_id += 1;
        self.buffers
            .insert(id, ConsoleScreenBuffer::new(width, height, max_scrollback));
        Ok(id)
    }

    /// Switches the active screen buffer (`SetConsoleActiveScreenBuffer`).
    pub fn set_active_screen_buffer(&mut self, id: u32) -> Result<(), ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        if !self.buffers.contains_key(&id) {
            return Err(ConsoleError::InvalidHandle);
        }
        self.active_buffer_id = id;
        if let Some(buf) = self.buffers.get_mut(&id) {
            buf.mark_all_dirty();
        }
        Ok(())
    }

    /// Returns a reference to the active screen buffer.
    pub fn active_buffer(&self) -> Result<&ConsoleScreenBuffer, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        self.buffers
            .get(&self.active_buffer_id)
            .ok_or(ConsoleError::InvalidHandle)
    }

    /// Returns a mutable reference to the active screen buffer.
    pub fn active_buffer_mut(&mut self) -> Result<&mut ConsoleScreenBuffer, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        self.buffers
            .get_mut(&self.active_buffer_id)
            .ok_or(ConsoleError::InvalidHandle)
    }

    /// Writes text to the active screen buffer (`WriteConsole`).
    ///
    /// When `ENABLE_VIRTUAL_TERMINAL_PROCESSING` is set on the output mode, ANSI/VT100
    /// sequences are parsed and applied directly, including OSC 0/2 window title updates.
    pub fn write_console(&mut self, text: &str) -> Result<usize, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        let output_mode = self.output_mode;
        let vt_enabled = (output_mode & ENABLE_VIRTUAL_TERMINAL_PROCESSING) != 0;
        let processed = (output_mode & ENABLE_PROCESSED_OUTPUT) != 0;
        let wrap = (output_mode & ENABLE_WRAP_AT_EOL_OUTPUT) != 0;

        let buf = self
            .buffers
            .get_mut(&self.active_buffer_id)
            .ok_or(ConsoleError::InvalidHandle)?;

        if vt_enabled {
            let res = self.vt_parser.feed_str(text, buf);
            if let Some(new_title) = res.title_updates.last() {
                self.title = new_title.clone();
            }
            self.bell_count += u64::from(res.bell_count);
        } else {
            for ch in text.chars() {
                buf.put_char(ch, processed, wrap);
            }
        }
        Ok(text.chars().count())
    }

    /// Reads characters from the console input queue (`ReadConsole`).
    ///
    /// In `ENABLE_LINE_INPUT` mode, reads up to the first `\r` or `\n` (inclusive),
    /// handling backspace editing and optional `ENABLE_ECHO_INPUT` echoing.
    pub fn read_console(&mut self, max_chars: usize) -> Result<String, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        let line_mode = (self.input_mode & ENABLE_LINE_INPUT) != 0;
        let echo = (self.input_mode & ENABLE_ECHO_INPUT) != 0;
        let mut out = String::new();

        while out.chars().count() < max_chars {
            let Some(record) = self.input_queue.pop_front() else {
                break;
            };
            let InputRecord::Key(key) = record else {
                continue;
            };
            if !key.key_down || key.unicode_char == '\0' {
                continue;
            }
            let repeat = key.repeat_count.max(1);
            for _ in 0..repeat {
                if out.chars().count() >= max_chars {
                    break;
                }
                let ch = key.unicode_char;
                if line_mode && ch == '\x08' {
                    if out.pop().is_some() && echo {
                        let _ = self.write_console("\x08 \x08");
                    }
                    continue;
                }
                if ch == '\r' && line_mode {
                    out.push('\r');
                    if out.chars().count() < max_chars {
                        out.push('\n');
                    }
                    if echo {
                        let _ = self.write_console("\r\n");
                    }
                    return Ok(out);
                }
                out.push(ch);
                if echo {
                    let mut tmp = [0u8; 4];
                    let _ = self.write_console(ch.encode_utf8(&mut tmp));
                }
                if line_mode && ch == '\n' {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }

    /// Moves the cursor in the active screen buffer (`SetConsoleCursorPosition`).
    pub fn set_console_cursor_position(&mut self, pos: Coord) -> Result<(), ConsoleError> {
        let buf = self.active_buffer_mut()?;
        if pos.x < 0 || pos.y < 0 || pos.x >= buf.width as i16 || pos.y >= buf.height as i16 {
            return Err(ConsoleError::InvalidParameter(format!(
                "cursor ({}, {}) out of bounds {}x{}",
                pos.x, pos.y, buf.width, buf.height
            )));
        }
        buf.set_cursor_position(pos);
        Ok(())
    }

    /// Sets the active foreground/background attributes (`SetConsoleTextAttribute`).
    pub fn set_console_text_attribute(&mut self, attr: u16) -> Result<(), ConsoleError> {
        let buf = self.active_buffer_mut()?;
        buf.current_attributes = attr;
        buf.current_fg_rgb = None;
        buf.current_bg_rgb = None;
        buf.current_underline = (attr & COMMON_LVB_UNDERSCORE) != 0;
        buf.current_reverse = (attr & COMMON_LVB_REVERSE_VIDEO) != 0;
        Ok(())
    }

    /// Fills `length` cells starting at `start` with `ch` (`FillConsoleOutputCharacter`).
    pub fn fill_console_output_character(
        &mut self,
        ch: char,
        length: u32,
        start: Coord,
    ) -> Result<u32, ConsoleError> {
        let buf = self.active_buffer_mut()?;
        Ok(buf.fill_character(ch, length, start))
    }

    /// Fills `length` cells starting at `start` with `attr` (`FillConsoleOutputAttribute`).
    pub fn fill_console_output_attribute(
        &mut self,
        attr: u16,
        length: u32,
        start: Coord,
    ) -> Result<u32, ConsoleError> {
        let buf = self.active_buffer_mut()?;
        Ok(buf.fill_attribute(attr, length, start))
    }

    /// Scrolls a rectangular block of cells (`ScrollConsoleScreenBuffer`).
    pub fn scroll_console_screen_buffer(
        &mut self,
        scroll_rect: SmallRect,
        clip_rect: Option<SmallRect>,
        dest: Coord,
        fill: ConsoleCell,
    ) -> Result<(), ConsoleError> {
        let buf = self.active_buffer_mut()?;
        buf.scroll_rect(scroll_rect, clip_rect, dest, fill);
        Ok(())
    }

    /// Pops up to `max_events` input records from the queue (`ReadConsoleInput`).
    pub fn read_console_input(&mut self, max_events: usize) -> Result<Vec<InputRecord>, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        let count = max_events.min(self.input_queue.len());
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            if let Some(ev) = self.input_queue.pop_front() {
                out.push(ev);
            }
        }
        Ok(out)
    }

    /// Copies up to `max_events` input records without removing them (`PeekConsoleInput`).
    pub fn peek_console_input(&self, max_events: usize) -> Result<Vec<InputRecord>, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        Ok(self.input_queue.iter().take(max_events).copied().collect())
    }

    /// Appends input records to the queue (`WriteConsoleInput`).
    pub fn write_console_input(&mut self, events: &[InputRecord]) -> Result<usize, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        for &ev in events {
            self.input_queue.push_back(ev);
        }
        Ok(events.len())
    }

    /// Sets the console window title (`SetConsoleTitle`).
    pub fn set_console_title(&mut self, title: &str) -> Result<(), ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        self.title = title.to_string();
        Ok(())
    }

    /// Returns the console window title (`GetConsoleTitle`).
    pub fn get_console_title(&self) -> Result<&str, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        Ok(&self.title)
    }

    /// Returns geometry, cursor, and attributes of the active buffer (`GetConsoleScreenBufferInfo`).
    pub fn get_console_screen_buffer_info(&self) -> Result<ConsoleScreenBufferInfo, ConsoleError> {
        Ok(self.active_buffer()?.info())
    }

    /// Sets input or output console mode flags (`SetConsoleMode`).
    pub fn set_console_mode(&mut self, std_handle: i32, mode: u32) -> Result<(), ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        match std_handle {
            STD_INPUT_HANDLE => {
                self.input_mode = mode;
                Ok(())
            }
            STD_OUTPUT_HANDLE | STD_ERROR_HANDLE => {
                self.output_mode = mode;
                Ok(())
            }
            _ => Err(ConsoleError::InvalidHandle),
        }
    }

    /// Gets input or output console mode flags (`GetConsoleMode`).
    pub fn get_console_mode(&self, std_handle: i32) -> Result<u32, ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        match std_handle {
            STD_INPUT_HANDLE => Ok(self.input_mode),
            STD_OUTPUT_HANDLE | STD_ERROR_HANDLE => Ok(self.output_mode),
            _ => Err(ConsoleError::InvalidHandle),
        }
    }

    /// Resizes the active screen buffer and enqueues a `WindowBufferSize` input record
    /// when `ENABLE_WINDOW_INPUT` is enabled.
    pub fn resize_console(&mut self, width: u16, height: u16) -> Result<(), ConsoleError> {
        if !self.allocated {
            return Err(ConsoleError::NotAllocated);
        }
        let buf = self.active_buffer_mut()?;
        buf.resize(width, height);
        let new_size = Coord::new(buf.width as i16, buf.height as i16);
        if (self.input_mode & ENABLE_WINDOW_INPUT) != 0 {
            self.input_queue
                .push_back(InputRecord::WindowBufferSize(WindowBufferSizeRecord {
                    size: new_size,
                }));
        }
        Ok(())
    }

    /// Returns dirty row indices on the active buffer and clears dirty flags for the next frame.
    pub fn take_dirty_rows(&mut self) -> Result<Vec<u16>, ConsoleError> {
        Ok(self.active_buffer_mut()?.take_dirty_rows())
    }

    // Win32 PascalCase aliases for direct HLE dispatch convenience.
    #[allow(non_snake_case)]
    pub fn AllocConsole(&mut self) -> Result<(), ConsoleError> {
        self.alloc_console()
    }

    #[allow(non_snake_case)]
    pub fn FreeConsole(&mut self) -> Result<(), ConsoleError> {
        self.free_console()
    }

    #[allow(non_snake_case)]
    pub fn WriteConsole(&mut self, text: &str) -> Result<usize, ConsoleError> {
        self.write_console(text)
    }

    #[allow(non_snake_case)]
    pub fn ReadConsole(&mut self, max_chars: usize) -> Result<String, ConsoleError> {
        self.read_console(max_chars)
    }

    #[allow(non_snake_case)]
    pub fn SetConsoleCursorPosition(&mut self, pos: Coord) -> Result<(), ConsoleError> {
        self.set_console_cursor_position(pos)
    }

    #[allow(non_snake_case)]
    pub fn SetConsoleTextAttribute(&mut self, attr: u16) -> Result<(), ConsoleError> {
        self.set_console_text_attribute(attr)
    }

    #[allow(non_snake_case)]
    pub fn FillConsoleOutputCharacter(
        &mut self,
        ch: char,
        length: u32,
        start: Coord,
    ) -> Result<u32, ConsoleError> {
        self.fill_console_output_character(ch, length, start)
    }

    #[allow(non_snake_case)]
    pub fn FillConsoleOutputAttribute(
        &mut self,
        attr: u16,
        length: u32,
        start: Coord,
    ) -> Result<u32, ConsoleError> {
        self.fill_console_output_attribute(attr, length, start)
    }

    #[allow(non_snake_case)]
    pub fn ScrollConsoleScreenBuffer(
        &mut self,
        scroll_rect: SmallRect,
        clip_rect: Option<SmallRect>,
        dest: Coord,
        fill: ConsoleCell,
    ) -> Result<(), ConsoleError> {
        self.scroll_console_screen_buffer(scroll_rect, clip_rect, dest, fill)
    }

    #[allow(non_snake_case)]
    pub fn ReadConsoleInput(&mut self, max_events: usize) -> Result<Vec<InputRecord>, ConsoleError> {
        self.read_console_input(max_events)
    }

    #[allow(non_snake_case)]
    pub fn WriteConsoleInput(&mut self, events: &[InputRecord]) -> Result<usize, ConsoleError> {
        self.write_console_input(events)
    }

    #[allow(non_snake_case)]
    pub fn SetConsoleTitle(&mut self, title: &str) -> Result<(), ConsoleError> {
        self.set_console_title(title)
    }

    #[allow(non_snake_case)]
    pub fn GetConsoleScreenBufferInfo(&self) -> Result<ConsoleScreenBufferInfo, ConsoleError> {
        self.get_console_screen_buffer_info()
    }

    #[allow(non_snake_case)]
    pub fn SetConsoleMode(&mut self, std_handle: i32, mode: u32) -> Result<(), ConsoleError> {
        self.set_console_mode(std_handle, mode)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alloc_free_and_title_lifecycle() {
        let mut host = ConsoleHost::new();
        assert!(!host.is_allocated());
        assert_eq!(host.write_console("hi"), Err(ConsoleError::NotAllocated));

        host.AllocConsole().unwrap();
        assert!(host.is_allocated());
        assert_eq!(host.AllocConsole(), Err(ConsoleError::AlreadyAllocated));

        host.SetConsoleTitle("Command Prompt").unwrap();
        assert_eq!(host.get_console_title().unwrap(), "Command Prompt");

        host.FreeConsole().unwrap();
        assert!(!host.is_allocated());
        assert_eq!(host.FreeConsole(), Err(ConsoleError::NotAllocated));
    }

    #[test]
    fn write_wrap_scrollback_and_dirty_rows() {
        let mut host = ConsoleHost::with_size(10, 3, 2);
        // Initial allocation marks all rows dirty.
        assert_eq!(host.take_dirty_rows().unwrap(), vec![0, 1, 2]);
        assert!(host.take_dirty_rows().unwrap().is_empty());

        host.WriteConsole("LINE0\r\nLINE1\r\nLINE2").unwrap();
        assert_eq!(host.take_dirty_rows().unwrap(), vec![0, 1, 2]);

        // Writing a newline at the bottom row pushes LINE0 into scrollback.
        host.WriteConsole("\r\nLINE3").unwrap();
        let buf = host.active_buffer().unwrap();
        assert_eq!(buf.row_text_trimmed(0), "LINE1");
        assert_eq!(buf.row_text_trimmed(1), "LINE2");
        assert_eq!(buf.row_text_trimmed(2), "LINE3");
        assert_eq!(buf.scrollback().len(), 1);
        let sb0: String = buf.scrollback()[0].iter().map(|c| c.ch).collect();
        assert_eq!(sb0.trim_end(), "LINE0");

        // Scroll twice more to test ring buffer eviction (max_scrollback = 2).
        host.WriteConsole("\r\nLINE4\r\nLINE5").unwrap();
        let buf = host.active_buffer().unwrap();
        assert_eq!(buf.scrollback().len(), 2);
        let sb_oldest: String = buf.scrollback()[0].iter().map(|c| c.ch).collect();
        let sb_newest: String = buf.scrollback()[1].iter().map(|c| c.ch).collect();
        assert_eq!(sb_oldest.trim_end(), "LINE1");
        assert_eq!(sb_newest.trim_end(), "LINE2");
    }

    #[test]
    fn dirty_rows_track_only_changed_lines() {
        let mut host = ConsoleHost::with_size(20, 5, 10);
        let _ = host.take_dirty_rows().unwrap();

        host.SetConsoleCursorPosition(Coord::new(2, 3)).unwrap();
        host.WriteConsole("abc").unwrap();
        assert_eq!(host.take_dirty_rows().unwrap(), vec![3]);
        assert!(host.take_dirty_rows().unwrap().is_empty());

        host.FillConsoleOutputCharacter('#', 4, Coord::new(0, 1))
            .unwrap();
        assert_eq!(host.take_dirty_rows().unwrap(), vec![1]);
    }

    #[test]
    fn fill_and_scroll_screen_buffer() {
        let mut host = ConsoleHost::with_size(10, 4, 10);
        let attr = FOREGROUND_GREEN | FOREGROUND_INTENSITY | BACKGROUND_BLUE;
        host.SetConsoleTextAttribute(attr).unwrap();
        host.WriteConsole("HELLO").unwrap();

        let filled_chars = host
            .FillConsoleOutputCharacter('-', 5, Coord::new(5, 0))
            .unwrap();
        assert_eq!(filled_chars, 5);
        assert_eq!(host.active_buffer().unwrap().row_text(0), "HELLO-----");

        let filled_attrs = host
            .FillConsoleOutputAttribute(FOREGROUND_RED, 5, Coord::new(0, 0))
            .unwrap();
        assert_eq!(filled_attrs, 5);
        assert_eq!(
            host.active_buffer().unwrap().cell(0, 0).unwrap().attributes,
            FOREGROUND_RED
        );

        // Scroll row 0 down to row 2.
        host.ScrollConsoleScreenBuffer(
            SmallRect::new(0, 0, 9, 0),
            None,
            Coord::new(0, 2),
            ConsoleCell::blank(DEFAULT_ATTRIBUTES),
        )
        .unwrap();
        assert_eq!(host.active_buffer().unwrap().row_text_trimmed(0), "");
        assert_eq!(host.active_buffer().unwrap().row_text(2), "HELLO-----");
    }

    #[test]
    fn input_queue_and_line_read_console() {
        let mut host = ConsoleHost::with_size(20, 5, 10);
        let make_key = |ch: char| {
            InputRecord::Key(KeyEventRecord {
                key_down: true,
                repeat_count: 1,
                virtual_key_code: ch as u16,
                virtual_scan_code: 0,
                unicode_char: ch,
                control_key_state: 0,
            })
        };

        let events = [
            make_key('d'),
            make_key('i'),
            make_key('x'),
            make_key('\x08'),
            make_key('r'),
            make_key('\r'),
        ];
        assert_eq!(host.WriteConsoleInput(&events).unwrap(), 6);
        assert_eq!(host.peek_console_input(2).unwrap().len(), 2);

        let line = host.ReadConsole(64).unwrap();
        assert_eq!(line, "dir\r\n");
        // Echoed to buffer row 0.
        assert_eq!(host.active_buffer().unwrap().row_text_trimmed(0), "dir");
    }

    #[test]
    fn resize_emits_window_input_event() {
        let mut host = ConsoleHost::with_size(80, 25, 100);
        host.SetConsoleMode(STD_INPUT_HANDLE, ENABLE_WINDOW_INPUT)
            .unwrap();
        host.resize_console(100, 30).unwrap();
        let info = host.GetConsoleScreenBufferInfo().unwrap();
        assert_eq!(info.size, Coord::new(100, 30));

        let events = host.ReadConsoleInput(4).unwrap();
        assert_eq!(
            events,
            vec![InputRecord::WindowBufferSize(WindowBufferSizeRecord {
                size: Coord::new(100, 30)
            })]
        );
    }
}
