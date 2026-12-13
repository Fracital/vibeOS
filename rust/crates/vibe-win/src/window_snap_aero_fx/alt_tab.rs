//! Alt+Tab task switcher across Windows 95 through Windows 11.
//! Maintains MRU z-order, supports forward (`Alt+Tab`) and reverse (`Alt+Shift+Tab`)
//! cycling, edition-accurate presentation models, and Win10/11 per-card Close X.

use super::types::{AltTabStyle, ManagedWindow, WinEdition, WindowId};

/// Single entry inside the Alt+Tab switcher UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AltTabCard {
    pub window_id: WindowId,
    pub title: String,
    pub icon_id: u32,
    pub selected: bool,
    /// True on AeroGlass7 and AcrylicMica10_11; false on Classic95Xp icon grid.
    pub shows_live_thumbnail: bool,
    /// True on AcrylicMica10_11 (and hoverable close button).
    pub shows_close_button: bool,
}

/// Complete render snapshot for the Alt+Tab overlay.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AltTabRenderModel {
    pub style: AltTabStyle,
    pub selected_index: usize,
    /// Focused window title shown in the classic Win95/XP bottom label or card header.
    pub active_title: String,
    pub cards: Vec<AltTabCard>,
}

/// Manages MRU z-order and Alt+Tab cycling state.
#[derive(Debug, Clone)]
pub struct AltTabSwitcher {
    pub edition: WinEdition,
    mru: Vec<WindowId>,
    active: bool,
    entries: Vec<WindowId>,
    selected_index: usize,
}

impl AltTabSwitcher {
    pub fn new(edition: WinEdition) -> Self {
        Self {
            edition,
            mru: Vec::new(),
            active: false,
            entries: Vec::new(),
            selected_index: 0,
        }
    }

    pub fn style(&self) -> AltTabStyle {
        self.edition.default_alt_tab_style()
    }

    pub fn is_open(&self) -> bool {
        self.active
    }

    pub fn mru_order(&self) -> &[WindowId] {
        &self.mru
    }

    pub fn selected_window(&self) -> Option<WindowId> {
        if !self.active {
            return None;
        }
        self.entries.get(self.selected_index).copied()
    }

    /// Record that `id` was focused, moving it to the front of the MRU list.
    pub fn record_focus(&mut self, id: WindowId) {
        self.mru.retain(|&w| w != id);
        self.mru.insert(0, id);
    }

    /// Remove a closed window from both MRU history and any open switcher list.
    pub fn remove_window(&mut self, id: WindowId) {
        self.mru.retain(|&w| w != id);
        if let Some(pos) = self.entries.iter().position(|&w| w == id) {
            self.entries.remove(pos);
            if self.entries.is_empty() {
                self.active = false;
                self.selected_index = 0;
            } else if self.selected_index >= self.entries.len() {
                self.selected_index = self.entries.len() - 1;
            }
        }
    }

    /// Open the Alt+Tab overlay and perform the initial step (forward or reverse).
    /// Returns false if there are no visible windows to switch between.
    pub fn open(&mut self, windows: &[ManagedWindow], reverse: bool) -> bool {
        let mut ordered: Vec<WindowId> = Vec::new();
        for &id in &self.mru {
            if windows.iter().any(|w| w.id == id && w.visible) {
                ordered.push(id);
            }
        }
        for w in windows {
            if w.visible && !ordered.contains(&w.id) {
                ordered.push(w.id);
            }
        }

        if ordered.is_empty() {
            self.active = false;
            self.entries.clear();
            self.selected_index = 0;
            return false;
        }

        self.entries = ordered;
        self.active = true;
        if self.entries.len() == 1 {
            self.selected_index = 0;
        } else if reverse {
            self.selected_index = self.entries.len() - 1;
        } else {
            self.selected_index = 1;
        }
        true
    }

    /// Advance selection while Alt is held (`Alt+Tab` or `Alt+Shift+Tab`).
    pub fn step(&mut self, reverse: bool) -> Option<WindowId> {
        if !self.active || self.entries.is_empty() {
            return None;
        }
        let len = self.entries.len();
        if reverse {
            self.selected_index = (self.selected_index + len - 1) % len;
        } else {
            self.selected_index = (self.selected_index + 1) % len;
        }
        self.selected_window()
    }

    /// Click the Close `X` button on a thumbnail card (supported on AcrylicMica10_11).
    /// Returns the closed `WindowId` so the caller can close the window.
    pub fn close_card(&mut self, index: usize) -> Option<WindowId> {
        if !self.active || self.style() != AltTabStyle::AcrylicMica10_11 {
            return None;
        }
        if index >= self.entries.len() {
            return None;
        }
        let removed = self.entries.remove(index);
        self.mru.retain(|&w| w != removed);
        if self.entries.is_empty() {
            self.active = false;
            self.selected_index = 0;
        } else if self.selected_index >= self.entries.len() {
            self.selected_index = self.entries.len() - 1;
        }
        Some(removed)
    }

    /// Release Alt: commit the selected window, promote it to MRU front, and close.
    pub fn commit(&mut self) -> Option<WindowId> {
        if !self.active {
            return None;
        }
        let chosen = self.entries.get(self.selected_index).copied();
        self.active = false;
        self.entries.clear();
        self.selected_index = 0;
        if let Some(id) = chosen {
            self.record_focus(id);
        }
        chosen
    }

    /// Cancel Alt+Tab (e.g., pressing Escape) without modifying MRU order.
    pub fn cancel(&mut self) {
        self.active = false;
        self.entries.clear();
        self.selected_index = 0;
    }

    /// Build the edition-appropriate render model for the open switcher.
    pub fn render_model(&self, windows: &[ManagedWindow]) -> Option<AltTabRenderModel> {
        if !self.active || self.entries.is_empty() {
            return None;
        }
        let style = self.style();
        let shows_live_thumbnail = !matches!(style, AltTabStyle::Classic95Xp);
        let shows_close_button = matches!(style, AltTabStyle::AcrylicMica10_11);

        let mut cards = Vec::with_capacity(self.entries.len());
        let mut active_title = String::new();

        for (idx, &wid) in self.entries.iter().enumerate() {
            let (title, icon_id) = windows
                .iter()
                .find(|w| w.id == wid)
                .map(|w| (w.title.clone(), w.icon_id))
                .unwrap_or_else(|| (String::new(), 0));

            let selected = idx == self.selected_index;
            if selected {
                active_title = title.clone();
            }
            cards.push(AltTabCard {
                window_id: wid,
                title,
                icon_id,
                selected,
                shows_live_thumbnail,
                shows_close_button,
            });
        }

        Some(AltTabRenderModel {
            style,
            selected_index: self.selected_index,
            active_title,
            cards,
        })
    }
}
