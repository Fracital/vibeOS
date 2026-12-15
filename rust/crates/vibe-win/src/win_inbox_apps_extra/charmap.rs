//! `charmap.exe`: Windows Character Map.
//!
//! Provides Unicode BMP block browsing, font selection, zoomed character
//! preview, `U+XXXX` and `Alt+0NNN` Windows-1252 keystroke lookup, the
//! "Characters to copy" selection buffer, interactive mouse/keyboard input,
//! and RGBA32 rendering through `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Character Map.
pub const CHARMAP_OWNER_NAME: &str = "Darcy Reed";
pub const CHARMAP_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const CHARMAP_USER_PROFILE: &str = r"C:\Users\user";

const CHARMAP_GRID_COLS: usize = 16;
const CHARMAP_GRID_VISIBLE_ROWS: usize = 6;

/// A Unicode Basic Multilingual Plane (BMP) block descriptor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnicodeBlock {
    pub name: &'static str,
    pub start: u32,
    pub end: u32,
}

/// Standard BMP blocks displayed in Character Map's "Group by: Unicode Subrange".
pub const BMP_BLOCKS: &[UnicodeBlock] = &[
    UnicodeBlock {
        name: "Basic Latin",
        start: 0x0020,
        end: 0x007E,
    },
    UnicodeBlock {
        name: "Latin-1 Supplement",
        start: 0x00A0,
        end: 0x00FF,
    },
    UnicodeBlock {
        name: "Latin Extended-A",
        start: 0x0100,
        end: 0x017F,
    },
    UnicodeBlock {
        name: "Greek and Coptic",
        start: 0x0370,
        end: 0x03FF,
    },
    UnicodeBlock {
        name: "Cyrillic",
        start: 0x0400,
        end: 0x04FF,
    },
    UnicodeBlock {
        name: "General Punctuation",
        start: 0x2000,
        end: 0x206F,
    },
    UnicodeBlock {
        name: "Currency Symbols",
        start: 0x20A0,
        end: 0x20CF,
    },
    UnicodeBlock {
        name: "Arrows",
        start: 0x2190,
        end: 0x21FF,
    },
    UnicodeBlock {
        name: "Mathematical Operators",
        start: 0x2200,
        end: 0x22FF,
    },
    UnicodeBlock {
        name: "Box Drawing",
        start: 0x2500,
        end: 0x257F,
    },
    UnicodeBlock {
        name: "Geometric Shapes",
        start: 0x25A0,
        end: 0x25FF,
    },
    UnicodeBlock {
        name: "Miscellaneous Symbols",
        start: 0x2600,
        end: 0x26FF,
    },
];

/// Detailed preview when clicking or zooming a character cell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CharZoomPreview {
    pub ch: char,
    pub code_point: u32,
    pub unicode_notation: String,
    pub alt_keystroke: Option<String>,
    pub block_name: &'static str,
    pub font_name: String,
}

/// `charmap.exe` application state.
#[derive(Debug, Clone)]
pub struct CharMapApp {
    pub available_fonts: Vec<String>,
    pub selected_font: String,
    pub selected_block_index: usize,
    pub zoomed_char: Option<char>,
    pub copy_buffer: String,
    pub clipboard: String,
    pub advanced_view: bool,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub selected_cell_index: usize,
    pub status_message: String,
}

impl Default for CharMapApp {
    fn default() -> Self {
        Self::new()
    }
}

impl CharMapApp {
    pub fn new() -> Self {
        let available_fonts = vec![
            "Arial".to_string(),
            "Calibri".to_string(),
            "Consolas".to_string(),
            "Courier New".to_string(),
            "Segoe UI".to_string(),
            "Symbol".to_string(),
            "Tahoma".to_string(),
            "Times New Roman".to_string(),
            "Wingdings".to_string(),
        ];
        Self {
            selected_font: "Segoe UI".to_string(),
            available_fonts,
            selected_block_index: 0,
            zoomed_char: Some('A'),
            copy_buffer: String::new(),
            clipboard: String::new(),
            advanced_view: true,
            owner_name: CHARMAP_OWNER_NAME.to_string(),
            owner_email: CHARMAP_OWNER_EMAIL.to_string(),
            user_profile: CHARMAP_USER_PROFILE.to_string(),
            selected_cell_index: ('A' as u32 - BMP_BLOCKS[0].start) as usize,
            status_message: "U+0041: Basic Latin (Alt+0065)".to_string(),
        }
    }

    /// Switches the active font if present in `available_fonts`.
    pub fn select_font(&mut self, font_name: &str) -> bool {
        if let Some(found) = self
            .available_fonts
            .iter()
            .find(|f| f.eq_ignore_ascii_case(font_name))
            .cloned()
        {
            self.selected_font = found;
            true
        } else {
            false
        }
    }

    /// Selects a BMP block by name (case-insensitive).
    pub fn select_block_by_name(&mut self, block_name: &str) -> bool {
        if let Some(idx) = BMP_BLOCKS
            .iter()
            .position(|b| b.name.eq_ignore_ascii_case(block_name))
        {
            self.selected_block_index = idx;
            true
        } else {
            false
        }
    }

    /// Returns all valid Unicode scalar values in the currently selected BMP block.
    pub fn current_block_chars(&self) -> Vec<char> {
        let block = BMP_BLOCKS
            .get(self.selected_block_index)
            .unwrap_or(&BMP_BLOCKS[0]);
        (block.start..=block.end).filter_map(char::from_u32).collect()
    }

    /// Sets the zoomed character and returns its detailed preview.
    pub fn zoom_char(&mut self, ch: char) -> CharZoomPreview {
        self.zoomed_char = Some(ch);
        self.inspect_char(ch)
    }

    /// Builds a `CharZoomPreview` with `U+XXXX` and Windows-1252 `Alt+0NNN` keystroke.
    pub fn inspect_char(&self, ch: char) -> CharZoomPreview {
        let cp = ch as u32;
        CharZoomPreview {
            ch,
            code_point: cp,
            unicode_notation: format!("U+{:04X}", cp),
            alt_keystroke: windows1252_alt_keystroke(ch),
            block_name: block_name_for_codepoint(cp),
            font_name: self.selected_font.clone(),
        }
    }

    /// Appends a character (or the currently zoomed character) to the "Characters to copy" box.
    pub fn select_char(&mut self, ch: char) {
        self.zoomed_char = Some(ch);
        self.copy_buffer.push(ch);
    }

    /// Copies `copy_buffer` into the simulated clipboard and returns the copied string.
    pub fn copy_to_clipboard(&mut self) -> String {
        self.clipboard = self.copy_buffer.clone();
        self.clipboard.clone()
    }

    /// Clears the "Characters to copy" box.
    pub fn clear_selection(&mut self) {
        self.copy_buffer.clear();
        self.status_message = "Cleared selection buffer.".to_string();
    }

    /// Cycles to the next available font.
    pub fn cycle_font(&mut self) {
        if self.available_fonts.is_empty() {
            return;
        }
        let idx = self
            .available_fonts
            .iter()
            .position(|f| f == &self.selected_font)
            .unwrap_or(0);
        let next = (idx + 1) % self.available_fonts.len();
        self.selected_font = self.available_fonts[next].clone();
        self.status_message = format!("Font: {}", self.selected_font);
    }

    /// Selects a BMP block by index and updates the zoomed character to the first cell.
    pub fn select_block_index(&mut self, idx: usize) {
        if BMP_BLOCKS.is_empty() {
            return;
        }
        self.selected_block_index = idx % BMP_BLOCKS.len();
        self.selected_cell_index = 0;
        let chars = self.current_block_chars();
        if let Some(&ch) = chars.first() {
            let preview = self.zoom_char(ch);
            self.update_status_from_preview(&preview);
        }
    }

    fn update_status_from_preview(&mut self, preview: &CharZoomPreview) {
        if let Some(ref ks) = preview.alt_keystroke {
            self.status_message = format!(
                "{}: {} ({})",
                preview.unicode_notation, preview.block_name, ks
            );
        } else {
            self.status_message = format!("{}: {}", preview.unicode_notation, preview.block_name);
        }
    }

    fn select_cell_index(&mut self, idx: usize) -> bool {
        let chars = self.current_block_chars();
        if chars.is_empty() {
            return false;
        }
        let clamped = idx.min(chars.len() - 1);
        self.selected_cell_index = clamped;
        let preview = self.zoom_char(chars[clamped]);
        self.update_status_from_preview(&preview);
        true
    }

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(520) as i32;
        let h = height.max(380) as i32;

        // Font selector bar at y = 44..68
        if (44..68).contains(&y) && (64..w - 16).contains(&x) {
            self.cycle_font();
            return true;
        }

        // Character grid: 16 cols x 6 rows at x = 16, y = 78, cell = 24x24
        let grid_x = 16;
        let grid_y = 78;
        let cell_w = 24;
        let cell_h = 24;
        let grid_w = (CHARMAP_GRID_COLS as i32) * cell_w;
        let grid_h = (CHARMAP_GRID_VISIBLE_ROWS as i32) * cell_h;
        if (grid_x..grid_x + grid_w).contains(&x) && (grid_y..grid_y + grid_h).contains(&y) {
            let col = ((x - grid_x) / cell_w) as usize;
            let row = ((y - grid_y) / cell_h) as usize;
            let idx = row * CHARMAP_GRID_COLS + col;
            let chars = self.current_block_chars();
            if idx < chars.len() {
                return self.select_cell_index(idx);
            }
            return false;
        }

        // Action row ("Characters to copy" + Select / Copy / Clear) at y = 234..260
        let copy_y = 234;
        if (copy_y..copy_y + 26).contains(&y) {
            let clear_x = w - 76;
            let copy_x = clear_x - 68;
            let select_x = copy_x - 68;
            if (select_x..select_x + 62).contains(&x) {
                if let Some(ch) = self.zoomed_char {
                    self.select_char(ch);
                    self.status_message = format!("Added U+{:04X} to copy buffer.", ch as u32);
                    return true;
                }
            }
            if (copy_x..copy_x + 62).contains(&x) {
                let copied = self.copy_to_clipboard();
                self.status_message = format!("Copied {} char(s) to clipboard.", copied.chars().count());
                return true;
            }
            if (clear_x..clear_x + 62).contains(&x) {
                self.clear_selection();
                return true;
            }
        }

        // Advanced view checkbox at y = 272..292
        let adv_y = 272;
        if (adv_y..adv_y + 20).contains(&y) && (16..180).contains(&x) {
            self.advanced_view = !self.advanced_view;
            self.status_message = if self.advanced_view {
                "Advanced view enabled.".to_string()
            } else {
                "Advanced view hidden.".to_string()
            };
            return true;
        }

        // Unicode subrange selector buttons when advanced_view is enabled (y = 300..326)
        if self.advanced_view {
            let block_y = (h - 76).max(300);
            if (block_y..block_y + 26).contains(&y) {
                let next_x = w - 82;
                let prev_x = next_x - 74;
                if (prev_x..prev_x + 68).contains(&x) {
                    let prev_idx = (self.selected_block_index + BMP_BLOCKS.len() - 1) % BMP_BLOCKS.len();
                    self.select_block_index(prev_idx);
                    return true;
                }
                if (next_x..next_x + 68).contains(&x) {
                    let next_idx = (self.selected_block_index + 1) % BMP_BLOCKS.len();
                    self.select_block_index(next_idx);
                    return true;
                }
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        let chars = self.current_block_chars();
        if chars.is_empty() {
            return false;
        }
        match vk {
            // VK_LEFT
            0x25 => {
                if self.selected_cell_index > 0 {
                    self.select_cell_index(self.selected_cell_index - 1)
                } else {
                    false
                }
            }
            // VK_UP
            0x26 => {
                if self.selected_cell_index >= CHARMAP_GRID_COLS {
                    self.select_cell_index(self.selected_cell_index - CHARMAP_GRID_COLS)
                } else {
                    false
                }
            }
            // VK_RIGHT
            0x27 => {
                if self.selected_cell_index + 1 < chars.len() {
                    self.select_cell_index(self.selected_cell_index + 1)
                } else {
                    false
                }
            }
            // VK_DOWN
            0x28 => {
                if self.selected_cell_index + CHARMAP_GRID_COLS < chars.len() {
                    self.select_cell_index(self.selected_cell_index + CHARMAP_GRID_COLS)
                } else {
                    false
                }
            }
            // VK_RETURN: select zoomed char into copy buffer
            0x0D => {
                if let Some(ch) = self.zoomed_char {
                    self.select_char(ch);
                    self.status_message = format!("Added U+{:04X} to copy buffer.", ch as u32);
                    true
                } else {
                    false
                }
            }
            // VK_BACK: delete last char from copy buffer
            0x08 => {
                if self.copy_buffer.pop().is_some() {
                    self.status_message = "Removed last character from copy buffer.".to_string();
                    true
                } else {
                    false
                }
            }
            // VK_TAB: cycle BMP block
            0x09 => {
                let next_idx = (self.selected_block_index + 1) % BMP_BLOCKS.len();
                self.select_block_index(next_idx);
                true
            }
            // VK_SPACE: toggle advanced view
            0x20 => {
                self.advanced_view = !self.advanced_view;
                self.status_message = if self.advanced_view {
                    "Advanced view enabled.".to_string()
                } else {
                    "Advanced view hidden.".to_string()
                };
                true
            }
            // VK_F2: cycle font
            0x71 => {
                self.cycle_font();
                true
            }
            // VK_F3: copy selection to clipboard
            0x72 => {
                let copied = self.copy_to_clipboard();
                self.status_message = format!("Copied {} char(s) to clipboard.", copied.chars().count());
                true
            }
            _ => false,
        }
    }

    /// Handles a printable Unicode character input (`WM_CHAR`).
    pub fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        let chars = self.current_block_chars();
        if let Some(pos) = chars.iter().position(|&c| c == ch) {
            self.selected_cell_index = pos;
        }
        self.select_char(ch);
        let preview = self.inspect_char(ch);
        self.update_status_from_preview(&preview);
        true
    }

    /// Renders Character Map (`charmap.exe`) to RGBA32 using host TrueType text rendering.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(520) as usize;
        let h = height.max(380) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB4, 0xB4, 0xB4, 0xFF];
        let accent = [0x00, 0x67, 0xC0, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header banner
        fill_rect(&mut buf, w, 0, 0, wi, 36, surface);
        fill_rect(&mut buf, w, 0, 35, wi, 1, border);
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            9,
            "Character Map",
            fg,
            TextStyle::bold(13.0),
            200,
        );
        let identity = format!(
            "{} | {} | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            170,
            11,
            &identity,
            muted,
            TextStyle::regular(10.0),
            wi - 12,
        );

        // Font selector bar
        draw_text_rgba32(&mut buf, w, 16, 50, "Font:", fg, TextStyle::bold(11.0), 60);
        fill_rect(&mut buf, w, 64, 44, wi - 160, 24, surface);
        stroke_rect(&mut buf, w, 64, 44, wi - 160, 24, border);
        draw_text_rgba32(
            &mut buf,
            w,
            72,
            50,
            &self.selected_font,
            fg,
            TextStyle::regular(11.0),
            wi - 104,
        );
        draw_button(&mut buf, w, wi - 90, 44, 74, 24, "Next Font", fg);

        // Character grid (16x6)
        let grid_x = 16;
        let grid_y = 78;
        let cell_w = 24;
        let cell_h = 24;
        let grid_w = (CHARMAP_GRID_COLS as i32) * cell_w;
        let grid_h = (CHARMAP_GRID_VISIBLE_ROWS as i32) * cell_h;
        fill_rect(&mut buf, w, grid_x, grid_y, grid_w, grid_h, surface);
        stroke_rect(&mut buf, w, grid_x, grid_y, grid_w, grid_h, border);

        let chars = self.current_block_chars();
        let max_cells = CHARMAP_GRID_COLS * CHARMAP_GRID_VISIBLE_ROWS;
        for (idx, &ch) in chars.iter().take(max_cells).enumerate() {
            let col = (idx % CHARMAP_GRID_COLS) as i32;
            let row = (idx / CHARMAP_GRID_COLS) as i32;
            let cx = grid_x + col * cell_w;
            let cy = grid_y + row * cell_h;
            let is_selected = idx == self.selected_cell_index;
            if is_selected {
                fill_rect(&mut buf, w, cx + 1, cy + 1, cell_w - 2, cell_h - 2, accent);
            } else {
                stroke_rect(&mut buf, w, cx, cy, cell_w, cell_h, [0xE4, 0xE4, 0xE4, 0xFF]);
            }
            let glyph_str = ch.to_string();
            let text_fg = if is_selected { surface } else { fg };
            draw_text_rgba32(
                &mut buf,
                w,
                cx + 7,
                cy + 5,
                &glyph_str,
                text_fg,
                TextStyle::regular(11.0),
                cx + cell_w - 2,
            );
        }

        // Zoomed preview box on right
        let prev_x = grid_x + grid_w + 12;
        let prev_w = (wi - prev_x - 16).max(96);
        fill_rect(&mut buf, w, prev_x, grid_y, prev_w, grid_h, surface);
        stroke_rect(&mut buf, w, prev_x, grid_y, prev_w, grid_h, border);
        if let Some(ch) = self.zoomed_char {
            let preview = self.inspect_char(ch);
            let big = ch.to_string();
            draw_text_rgba32(
                &mut buf,
                w,
                prev_x + (prev_w / 2) - 10,
                grid_y + 18,
                &big,
                accent,
                TextStyle::bold(26.0),
                prev_x + prev_w - 6,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                prev_x + 8,
                grid_y + 68,
                &preview.unicode_notation,
                fg,
                TextStyle::bold(11.0),
                prev_x + prev_w - 6,
            );
            let ks_label = preview
                .alt_keystroke
                .as_deref()
                .unwrap_or("No Alt keystroke");
            draw_text_rgba32(
                &mut buf,
                w,
                prev_x + 8,
                grid_y + 88,
                ks_label,
                muted,
                TextStyle::regular(10.0),
                prev_x + prev_w - 6,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                prev_x + 8,
                grid_y + 108,
                preview.block_name,
                muted,
                TextStyle::regular(9.5),
                prev_x + prev_w - 6,
            );
        }

        // Characters to copy bar
        let copy_y = 234;
        draw_text_rgba32(
            &mut buf,
            w,
            16,
            copy_y + 6,
            "Characters to copy:",
            fg,
            TextStyle::regular(10.5),
            136,
        );
        let clear_x = wi - 76;
        let copy_x = clear_x - 68;
        let select_x = copy_x - 68;
        let box_x = 138;
        let box_w = (select_x - box_x - 8).max(80);
        fill_rect(&mut buf, w, box_x, copy_y, box_w, 26, surface);
        stroke_rect(&mut buf, w, box_x, copy_y, box_w, 26, border);
        draw_text_rgba32(
            &mut buf,
            w,
            box_x + 6,
            copy_y + 6,
            &self.copy_buffer,
            fg,
            TextStyle::regular(11.0),
            box_x + box_w - 4,
        );
        draw_button(&mut buf, w, select_x, copy_y, 62, 26, "Select", fg);
        draw_button(&mut buf, w, copy_x, copy_y, 62, 26, "Copy", fg);
        draw_button(&mut buf, w, clear_x, copy_y, 62, 26, "Clear", fg);

        // Advanced view checkbox
        let adv_y = 272;
        fill_rect(&mut buf, w, 16, adv_y + 3, 13, 13, surface);
        stroke_rect(&mut buf, w, 16, adv_y + 3, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
        if self.advanced_view {
            fill_rect(&mut buf, w, 19, adv_y + 6, 7, 7, accent);
        }
        draw_text_rgba32(
            &mut buf,
            w,
            36,
            adv_y + 3,
            "Advanced view",
            fg,
            TextStyle::regular(11.0),
            180,
        );

        // Advanced view BMP block selector
        if self.advanced_view {
            let block_y = (hi - 76).max(300);
            let block = BMP_BLOCKS
                .get(self.selected_block_index)
                .unwrap_or(&BMP_BLOCKS[0]);
            let block_label = format!(
                "Group by: {} (U+{:04X}-U+{:04X})",
                block.name, block.start, block.end
            );
            fill_rect(&mut buf, w, 16, block_y, wi - 180, 26, surface);
            stroke_rect(&mut buf, w, 16, block_y, wi - 180, 26, border);
            draw_text_rgba32(
                &mut buf,
                w,
                24,
                block_y + 6,
                &block_label,
                fg,
                TextStyle::regular(10.5),
                wi - 168,
            );
            let next_x = wi - 82;
            let prev_x = next_x - 74;
            draw_button(&mut buf, w, prev_x, block_y, 68, 26, "< Block", fg);
            draw_button(&mut buf, w, next_x, block_y, 68, 26, "Block >", fg);
        }

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
            &self.status_message,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.5));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        y + 6,
        label,
        fg,
        TextStyle::regular(10.5),
        x + w - 4,
    );
}

/// Maps a codepoint to its BMP block name.
pub fn block_name_for_codepoint(cp: u32) -> &'static str {
    for block in BMP_BLOCKS {
        if cp >= block.start && cp <= block.end {
            return block.name;
        }
    }
    "Other BMP"
}

/// Returns the classic Windows `Alt+0NNN` keystroke for characters present in CP1252.
pub fn windows1252_alt_keystroke(ch: char) -> Option<String> {
    let cp = ch as u32;
    let byte = match cp {
        0x20..=0x7E => cp as u8,
        0xA0..=0xFF => cp as u8,
        0x20AC => 0x80, // Euro sign
        0x201A => 0x82,
        0x0192 => 0x83,
        0x201E => 0x84,
        0x2026 => 0x85,
        0x2020 => 0x86,
        0x2021 => 0x87,
        0x02C6 => 0x88,
        0x2030 => 0x89,
        0x0160 => 0x8A,
        0x2039 => 0x8B,
        0x0152 => 0x8C,
        0x017D => 0x8E,
        0x2018 => 0x91,
        0x2019 => 0x92,
        0x201C => 0x93,
        0x201D => 0x94,
        0x2022 => 0x95, // Bullet
        0x2013 => 0x96,
        0x2014 => 0x97,
        0x02DC => 0x98,
        0x2122 => 0x99, // Trademark
        0x0161 => 0x9A,
        0x203A => 0x9B,
        0x0153 => 0x9C,
        0x017E => 0x9E,
        0x0178 => 0x9F,
        _ => return None,
    };
    Some(format!("Alt+0{:03}", byte))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn charmap_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = CharMapApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 560u32;
        let h = 400u32;
        let fb_initial = app.render_rgba32(w, h);

        // Click a grid cell (col 2, row 2 -> index 34 -> 'B')
        assert!(app.handle_mouse_click(16 + 2 * 24 + 8, 78 + 2 * 24 + 8, w, h));
        assert_eq!(app.zoomed_char, Some('B'));
        let fb_cell = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_cell);

        // Click Select button to append 'B' to copy_buffer, then Copy
        let clear_x = (w as i32) - 76;
        let copy_x = clear_x - 68;
        let select_x = copy_x - 68;
        assert!(app.handle_mouse_click(select_x + 12, 244, w, h));
        assert_eq!(app.copy_buffer, "B");
        assert!(app.handle_mouse_click(copy_x + 12, 244, w, h));
        assert_eq!(app.clipboard, "B");
        let fb_copied = app.render_rgba32(w, h);
        assert_ne!(fb_cell, fb_copied);

        // Toggle Advanced view checkbox off
        assert!(app.advanced_view);
        assert!(app.handle_mouse_click(24, 280, w, h));
        assert!(!app.advanced_view);
        let fb_adv_off = app.render_rgba32(w, h);
        assert_ne!(fb_copied, fb_adv_off);

        // Keyboard: Space re-enables Advanced view, Tab switches BMP block, char appends
        assert!(app.handle_keydown(0x20));
        assert!(app.advanced_view);
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.selected_block_index, 1);
        assert!(app.handle_char('Z'));
        assert!(app.copy_buffer.ends_with('Z'));
        let fb_kbd = app.render_rgba32(w, h);
        assert_ne!(fb_adv_off, fb_kbd);

        // Verify host TrueType text renderer callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
