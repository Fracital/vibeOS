//! Authentic Windows Clipboard History (`Win+V`) and Emoji / Kaomoji / Symbol
//! Picker (`Win+.`) overlay.
//!
//! Includes:
//! - Bounded Clipboard History ring (default 25 items, text and RGBA image
//!   entries), pin/unpin preserving pinned entries on `Clear all`, item delete,
//!   and paste-and-close.
//! - Emoji, Kaomoji, Symbols, and Clipboard tabs with case-insensitive keyword
//!   search and recently-used (MRU) tracking.

use super::types::{Rect, RgbaSurface, WindowsEdition};

/// Default Windows 10/11 Clipboard History ring capacity.
pub const DEFAULT_CLIPBOARD_CAPACITY: usize = 25;

/// Active tab in the combined Clipboard & Emoji overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickerTab {
    Emoji,
    Kaomoji,
    Symbols,
    Clipboard,
}

/// Content stored in a Clipboard History entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardContent {
    Text(String),
    Image {
        label: String,
        surface: RgbaSurface,
    },
}

/// Single entry in the Clipboard History ring.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipboardEntry {
    pub id: u64,
    pub content: ClipboardContent,
    pub pinned: bool,
    pub timestamp_ms: u64,
}

/// Catalog entry for Emoji, Kaomoji, or Symbols tabs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PickerGlyph {
    pub glyph: String,
    pub name: String,
    pub keywords: Vec<String>,
    pub tab: PickerTab,
}

impl PickerGlyph {
    fn new(tab: PickerTab, glyph: &str, name: &str, keywords: &[&str]) -> Self {
        Self {
            glyph: glyph.to_string(),
            name: name.to_string(),
            keywords: keywords.iter().map(|k| (*k).to_string()).collect(),
            tab,
        }
    }

    fn matches_query(&self, query_lower: &str) -> bool {
        if query_lower.is_empty() {
            return true;
        }
        if self.name.to_ascii_lowercase().contains(query_lower) {
            return true;
        }
        if self.glyph.to_ascii_lowercase().contains(query_lower) {
            return true;
        }
        self.keywords
            .iter()
            .any(|k| k.to_ascii_lowercase().contains(query_lower))
    }
}

/// Unified Windows Clipboard History (`Win+V`) and Emoji/Kaomoji/Symbols (`Win+.`) overlay.
#[derive(Debug, Clone)]
pub struct ClipboardEmojiOverlay {
    pub edition: WindowsEdition,
    pub open: bool,
    pub active_tab: PickerTab,
    pub search_query: String,
    pub max_clipboard_entries: usize,
    pub clipboard_entries: Vec<ClipboardEntry>,
    pub catalog: Vec<PickerGlyph>,
    pub recently_used: Vec<String>,
    pub max_recently_used: usize,
    next_entry_id: u64,
}

impl ClipboardEmojiOverlay {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            open: false,
            active_tab: PickerTab::Clipboard,
            search_query: String::new(),
            max_clipboard_entries: DEFAULT_CLIPBOARD_CAPACITY,
            clipboard_entries: Vec::new(),
            catalog: default_picker_catalog(),
            recently_used: Vec::new(),
            max_recently_used: 24,
            next_entry_id: 1,
        }
    }

    /// Opens the overlay directly to Clipboard History (`Win+V`).
    pub fn open_clipboard(&mut self) {
        self.open = true;
        self.active_tab = PickerTab::Clipboard;
        self.search_query.clear();
    }

    /// Opens the overlay directly to the Emoji Picker (`Win+.`).
    pub fn open_emoji(&mut self) {
        self.open = true;
        self.active_tab = PickerTab::Emoji;
        self.search_query.clear();
    }

    /// Closes the overlay.
    pub fn close(&mut self) {
        self.open = false;
    }

    /// Switches tabs within the overlay.
    pub fn set_tab(&mut self, tab: PickerTab) {
        self.active_tab = tab;
    }

    /// Updates the keyword search query.
    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
    }

    /// Pushes a text item to the front of Clipboard History, evicting the oldest unpinned item if full.
    pub fn push_text(&mut self, text: impl Into<String>, timestamp_ms: u64) -> u64 {
        let text = text.into();
        if let Some(first) = self.clipboard_entries.first() {
            if let ClipboardContent::Text(existing) = &first.content {
                if existing == &text {
                    return first.id;
                }
            }
        }
        self.push_content(ClipboardContent::Text(text), timestamp_ms)
    }

    /// Pushes an RGBA image capture to the front of Clipboard History.
    pub fn push_image(
        &mut self,
        label: impl Into<String>,
        surface: RgbaSurface,
        timestamp_ms: u64,
    ) -> u64 {
        self.push_content(
            ClipboardContent::Image {
                label: label.into(),
                surface,
            },
            timestamp_ms,
        )
    }

    fn push_content(&mut self, content: ClipboardContent, timestamp_ms: u64) -> u64 {
        let id = self.next_entry_id;
        self.next_entry_id = self.next_entry_id.saturating_add(1);

        self.clipboard_entries.insert(
            0,
            ClipboardEntry {
                id,
                content,
                pinned: false,
                timestamp_ms,
            },
        );

        while self.clipboard_entries.len() > self.max_clipboard_entries {
            if let Some(evict_idx) = self.clipboard_entries.iter().rposition(|e| !e.pinned) {
                self.clipboard_entries.remove(evict_idx);
            } else {
                break;
            }
        }
        id
    }

    /// Toggles pin state for a clipboard entry. Returns the new pin state if found.
    pub fn toggle_pin(&mut self, entry_id: u64) -> Option<bool> {
        let entry = self.clipboard_entries.iter_mut().find(|e| e.id == entry_id)?;
        entry.pinned = !entry.pinned;
        Some(entry.pinned)
    }

    /// Deletes a single clipboard entry by ID (even if pinned).
    pub fn delete_entry(&mut self, entry_id: u64) -> bool {
        if let Some(idx) = self.clipboard_entries.iter().position(|e| e.id == entry_id) {
            self.clipboard_entries.remove(idx);
            return true;
        }
        false
    }

    /// Implements Windows Clipboard History `Clear all`: removes all unpinned entries, keeping pinned ones.
    pub fn clear_all(&mut self) {
        self.clipboard_entries.retain(|e| e.pinned);
    }

    /// Pastes a clipboard entry by ID and closes the overlay (standard Win+V behavior).
    pub fn paste_entry(&mut self, entry_id: u64) -> Option<ClipboardContent> {
        let content = self
            .clipboard_entries
            .iter()
            .find(|e| e.id == entry_id)
            .map(|e| e.content.clone())?;
        self.open = false;
        Some(content)
    }

    /// Returns filtered glyphs for the active non-clipboard tab using `search_query`.
    pub fn filtered_glyphs(&self) -> Vec<&PickerGlyph> {
        let query_lower = self.search_query.trim().to_ascii_lowercase();
        self.catalog
            .iter()
            .filter(|g| g.tab == self.active_tab && g.matches_query(&query_lower))
            .collect()
    }

    /// Selects a glyph (Emoji / Kaomoji / Symbol), updating MRU `recently_used`, and returns its string.
    pub fn select_glyph(&mut self, glyph: &str) -> Option<String> {
        let found = self
            .catalog
            .iter()
            .find(|g| g.glyph == glyph)
            .map(|g| g.glyph.clone())?;
        self.recently_used.retain(|g| g != &found);
        self.recently_used.insert(0, found.clone());
        if self.recently_used.len() > self.max_recently_used {
            self.recently_used.truncate(self.max_recently_used);
        }
        Some(found)
    }

    /// Computes the floating panel rectangle anchored near `(caret_x, caret_y)` within `viewport`.
    pub fn panel_rect(&self, caret_x: i32, caret_y: i32, viewport: Rect) -> Rect {
        let panel_w = 360;
        let panel_h = 432;
        let max_x = (viewport.right() - panel_w - 8).max(viewport.x);
        let max_y =
            (viewport.bottom() - self.edition.taskbar_height() - panel_h - 8).max(viewport.y);
        let x = caret_x.clamp(viewport.x + 8, max_x);
        let y = caret_y.clamp(viewport.y + 8, max_y);
        Rect::new(x, y, panel_w, panel_h)
    }
}

fn default_picker_catalog() -> Vec<PickerGlyph> {
    vec![
        // Emoji
        PickerGlyph::new(PickerTab::Emoji, "\u{1F600}", "Grinning Face", &["smile", "happy", "grin"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{1F602}", "Face with Tears of Joy", &["laugh", "lol", "cry"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{2764}\u{FE0F}", "Red Heart", &["love", "heart"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{1F44D}", "Thumbs Up", &["ok", "yes", "approve", "like"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{1F525}", "Fire", &["hot", "lit", "flame"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{1F680}", "Rocket", &["launch", "ship", "space"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{1F389}", "Party Popper", &["celebrate", "party", "tada"]),
        PickerGlyph::new(PickerTab::Emoji, "\u{2705}", "Check Mark Button", &["check", "done", "ok"]),
        // Kaomoji
        PickerGlyph::new(PickerTab::Kaomoji, "¯\\_(ツ)_/¯", "Shrug", &["shrug", "dunno", "meh"]),
        PickerGlyph::new(PickerTab::Kaomoji, "(╯°□°）╯︵ ┻━┻", "Table Flip", &["flip", "angry", "table"]),
        PickerGlyph::new(PickerTab::Kaomoji, "(^_^)", "Happy Smile", &["happy", "smile", "cute"]),
        PickerGlyph::new(PickerTab::Kaomoji, "(T_T)", "Crying", &["sad", "cry", "tears"]),
        PickerGlyph::new(PickerTab::Kaomoji, "(*^▽^*)", "Sparkle Joy", &["joy", "sparkle", "happy"]),
        // Symbols
        PickerGlyph::new(PickerTab::Symbols, "©", "Copyright Sign", &["copyright", "legal"]),
        PickerGlyph::new(PickerTab::Symbols, "™", "Trade Mark Sign", &["trademark", "tm"]),
        PickerGlyph::new(PickerTab::Symbols, "°", "Degree Sign", &["degree", "temperature"]),
        PickerGlyph::new(PickerTab::Symbols, "±", "Plus-Minus Sign", &["plus", "minus", "math"]),
        PickerGlyph::new(PickerTab::Symbols, "→", "Rightwards Arrow", &["arrow", "right"]),
        PickerGlyph::new(PickerTab::Symbols, "∞", "Infinity", &["infinity", "math"]),
        PickerGlyph::new(PickerTab::Symbols, "€", "Euro Sign", &["euro", "currency"]),
    ]
}
