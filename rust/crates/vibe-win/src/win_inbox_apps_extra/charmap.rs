//! `charmap.exe`: Windows Character Map.
//!
//! Provides Unicode BMP block browsing, font selection, zoomed character
//! preview, `U+XXXX` and `Alt+0NNN` Windows-1252 keystroke lookup, and the
//! "Characters to copy" selection buffer.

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
    }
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
