//! Win+Tab Task View and Virtual Desktops manager (Windows 10 and 11).
//! Supports creating, renaming, reordering, and closing desktops
//! (`Ctrl+Win+D`, `Ctrl+Win+F4`, `Ctrl+Win+Left/Right`), per-desktop window
//! assignment, "Show on all desktops" pinning, and the Task View overview grid.

use super::types::{ManagedWindow, Rect, WinEdition, WindowId};

/// A single virtual desktop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualDesktop {
    pub id: u64,
    pub name: String,
}

/// Positioned window thumbnail card inside the Win+Tab Task View overview grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskViewCard {
    pub window_id: WindowId,
    pub title: String,
    pub bounds: Rect,
    pub pinned_all_desktops: bool,
}

/// Virtual desktop keyboard shortcuts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VirtualDesktopShortcut {
    /// `Win+Tab` toggle Task View overview.
    WinTab,
    /// `Ctrl+Win+D` create a new virtual desktop and switch to it.
    CtrlWinD,
    /// `Ctrl+Win+F4` close the active virtual desktop and migrate its windows.
    CtrlWinF4,
    /// `Ctrl+Win+Left` switch to the previous virtual desktop.
    CtrlWinLeft,
    /// `Ctrl+Win+Right` switch to the next virtual desktop.
    CtrlWinRight,
}

/// Manages virtual desktops and Task View overview state.
#[derive(Debug, Clone)]
pub struct VirtualDesktopManager {
    pub edition: WinEdition,
    desktops: Vec<VirtualDesktop>,
    active_desktop_id: u64,
    next_id: u64,
    task_view_open: bool,
}

impl VirtualDesktopManager {
    pub fn new(edition: WinEdition) -> Self {
        Self {
            edition,
            desktops: vec![VirtualDesktop {
                id: 1,
                name: "Desktop 1".to_string(),
            }],
            active_desktop_id: 1,
            next_id: 2,
            task_view_open: false,
        }
    }

    pub fn desktops(&self) -> &[VirtualDesktop] {
        &self.desktops
    }

    pub fn active_desktop_id(&self) -> u64 {
        self.active_desktop_id
    }

    pub fn is_task_view_open(&self) -> bool {
        self.task_view_open
    }

    /// Toggle `Win+Tab` Task View overview.
    pub fn toggle_task_view(&mut self) -> bool {
        if !self.edition.supports_virtual_desktops() {
            self.task_view_open = false;
            return false;
        }
        self.task_view_open = !self.task_view_open;
        self.task_view_open
    }

    /// Create a new virtual desktop and switch to it (`Ctrl+Win+D`).
    pub fn create_desktop(&mut self, name: Option<String>) -> Option<u64> {
        if !self.edition.supports_virtual_desktops() {
            return None;
        }
        let id = self.next_id;
        self.next_id += 1;
        let label = name.unwrap_or_else(|| format!("Desktop {}", self.desktops.len() + 1));
        self.desktops.push(VirtualDesktop { id, name: label });
        self.active_desktop_id = id;
        Some(id)
    }

    /// Rename an existing virtual desktop.
    pub fn rename_desktop(&mut self, id: u64, new_name: impl Into<String>) -> bool {
        if let Some(d) = self.desktops.iter_mut().find(|d| d.id == id) {
            d.name = new_name.into();
            true
        } else {
            false
        }
    }

    /// Reorder a virtual desktop to `new_index` (clamped to valid range).
    pub fn reorder_desktop(&mut self, id: u64, new_index: usize) -> bool {
        let Some(old_index) = self.desktops.iter().position(|d| d.id == id) else {
            return false;
        };
        let target = new_index.min(self.desktops.len().saturating_sub(1));
        if old_index == target {
            return true;
        }
        let desktop = self.desktops.remove(old_index);
        self.desktops.insert(target, desktop);
        true
    }

    /// Close a virtual desktop (`Ctrl+Win+F4`). Refuses to close the last remaining
    /// desktop. Migrates any windows on the closed desktop to the nearest neighbor.
    pub fn close_desktop(&mut self, id: u64, windows: &mut [ManagedWindow]) -> bool {
        if self.desktops.len() <= 1 {
            return false;
        }
        let Some(pos) = self.desktops.iter().position(|d| d.id == id) else {
            return false;
        };
        self.desktops.remove(pos);

        let fallback_idx = if pos > 0 { pos - 1 } else { 0 };
        let fallback_id = self.desktops[fallback_idx].id;

        for w in windows.iter_mut() {
            if w.desktop_id == id {
                w.desktop_id = fallback_id;
            }
        }
        if self.active_desktop_id == id {
            self.active_desktop_id = fallback_id;
        }
        true
    }

    /// Switch directly to a desktop by id.
    pub fn switch_to(&mut self, id: u64) -> bool {
        if self.desktops.iter().any(|d| d.id == id) {
            self.active_desktop_id = id;
            true
        } else {
            false
        }
    }

    /// Switch to the adjacent desktop (`delta = -1` for Left, `+1` for Right).
    pub fn switch_adjacent(&mut self, delta: i32) -> Option<u64> {
        let pos = self
            .desktops
            .iter()
            .position(|d| d.id == self.active_desktop_id)?;
        let next = pos as isize + delta as isize;
        if next < 0 || next >= self.desktops.len() as isize {
            return None;
        }
        let id = self.desktops[next as usize].id;
        self.active_desktop_id = id;
        Some(id)
    }

    /// Assign a window to a specific virtual desktop.
    pub fn move_window_to_desktop(&self, win: &mut ManagedWindow, desktop_id: u64) -> bool {
        if self.desktops.iter().any(|d| d.id == desktop_id) {
            win.desktop_id = desktop_id;
            true
        } else {
            false
        }
    }

    /// Toggle "Show this window on all desktops".
    pub fn set_pin_all_desktops(&self, win: &mut ManagedWindow, pinned: bool) {
        win.pinned_all_desktops = pinned;
    }

    /// Filter windows visible on the currently active desktop (including pinned windows).
    pub fn windows_on_active_desktop<'a>(
        &self,
        windows: &'a [ManagedWindow],
    ) -> Vec<&'a ManagedWindow> {
        windows
            .iter()
            .filter(|w| w.visible && (w.pinned_all_desktops || w.desktop_id == self.active_desktop_id))
            .collect()
    }

    /// Handle a standard Windows virtual desktop keyboard shortcut.
    pub fn handle_shortcut(
        &mut self,
        shortcut: VirtualDesktopShortcut,
        windows: &mut [ManagedWindow],
    ) -> bool {
        if !self.edition.supports_virtual_desktops() {
            return false;
        }
        match shortcut {
            VirtualDesktopShortcut::WinTab => {
                self.toggle_task_view();
                true
            }
            VirtualDesktopShortcut::CtrlWinD => self.create_desktop(None).is_some(),
            VirtualDesktopShortcut::CtrlWinF4 => {
                let active = self.active_desktop_id;
                self.close_desktop(active, windows)
            }
            VirtualDesktopShortcut::CtrlWinLeft => self.switch_adjacent(-1).is_some(),
            VirtualDesktopShortcut::CtrlWinRight => self.switch_adjacent(1).is_some(),
        }
    }

    /// Compute the Task View overview grid layout for windows on the active desktop.
    pub fn task_view_layout(
        &self,
        work_area: Rect,
        windows: &[ManagedWindow],
    ) -> Vec<TaskViewCard> {
        let active_wins = self.windows_on_active_desktop(windows);
        let count = active_wins.len();
        if count == 0 {
            return Vec::new();
        }

        // Reserve bottom strip for the virtual desktop switcher bar.
        let strip_h = (work_area.height / 6).clamp(80, 140);
        let grid_area = Rect::new(
            work_area.x + 24,
            work_area.y + 24,
            (work_area.width - 48).max(100),
            (work_area.height - strip_h - 48).max(100),
        );

        let cols = (count as f32).sqrt().ceil() as i32;
        let cols = cols.max(1);
        let rows = ((count as i32) + cols - 1) / cols;
        let gap = 16;

        let cell_w = ((grid_area.width - gap * (cols - 1)) / cols).max(60);
        let cell_h = ((grid_area.height - gap * (rows - 1)) / rows).max(60);

        active_wins
            .into_iter()
            .enumerate()
            .map(|(idx, win)| {
                let col = (idx as i32) % cols;
                let row = (idx as i32) / cols;
                let cx = grid_area.x + col * (cell_w + gap);
                let cy = grid_area.y + row * (cell_h + gap);
                TaskViewCard {
                    window_id: win.id,
                    title: win.title.clone(),
                    bounds: Rect::new(cx, cy, cell_w, cell_h),
                    pinned_all_desktops: win.pinned_all_desktops,
                }
            })
            .collect()
    }
}
