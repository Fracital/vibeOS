//! Notification Area Overflow Chevron (`TrayOverflowPopup`) and
//! Taskbar Auto-Hide / 4-Edge Docking (`TaskbarDockController`).

use super::{Point, Rect, WindowsEdition};

/// Width/height of the 2px screen-edge auto-hide trigger strip.
pub const AUTO_HIDE_TRIGGER_PX: i32 = 2;

/// Duration (ms) for the taskbar slide-in / slide-out animation.
pub const AUTO_HIDE_ANIM_MS: u32 = 180;

/// Grace period (ms) after the pointer leaves before auto-hide begins hiding.
pub const AUTO_HIDE_LEAVE_DELAY_MS: u32 = 400;

/// Placement of a notification area (system tray) icon.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayIconPlacement {
    /// Pinned directly on the taskbar notification area.
    AlwaysShow,
    /// Hidden inside the `^` overflow popup grid.
    Overflow,
}

/// Single notification area icon entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayIconEntry {
    pub id: String,
    pub tooltip: String,
    pub icon_id: u32,
    pub placement: TrayIconPlacement,
    pub badge_text: Option<String>,
    pub visible: bool,
}

impl TrayIconEntry {
    pub fn new(
        id: impl Into<String>,
        tooltip: impl Into<String>,
        icon_id: u32,
        placement: TrayIconPlacement,
    ) -> Self {
        Self {
            id: id.into(),
            tooltip: tooltip.into(),
            icon_id,
            placement,
            badge_text: None,
            visible: true,
        }
    }
}

/// Computed cell inside the tray overflow popup grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayOverflowCell {
    pub id: String,
    pub row: usize,
    pub col: usize,
    pub rect: Rect,
}

/// Computed layout for the overflow chevron `^` popup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayOverflowLayout {
    pub popup_rect: Rect,
    pub columns: usize,
    pub rows: usize,
    pub cells: Vec<TrayOverflowCell>,
}

/// Notification area overflow chevron `^` popup controller.
#[derive(Debug, Clone)]
pub struct TrayOverflowPopup {
    pub edition: WindowsEdition,
    pub is_open: bool,
    pub max_columns: usize,
    pub cell_size: i32,
    pub icons: Vec<TrayIconEntry>,
}

impl TrayOverflowPopup {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            is_open: false,
            max_columns: 4,
            cell_size: 40,
            icons: vec![
                TrayIconEntry::new("defender", "Windows Security", 301, TrayIconPlacement::Overflow),
                TrayIconEntry::new("usb_eject", "Safely Remove Hardware", 302, TrayIconPlacement::Overflow),
                TrayIconEntry::new("onedrive", "OneDrive", 303, TrayIconPlacement::Overflow),
                TrayIconEntry::new("bluetooth", "Bluetooth Devices", 304, TrayIconPlacement::Overflow),
                TrayIconEntry::new("network", "Network", 305, TrayIconPlacement::AlwaysShow),
                TrayIconEntry::new("volume", "Speakers", 306, TrayIconPlacement::AlwaysShow),
            ],
        }
    }

    pub fn open(&mut self) {
        if !self.overflow_icons().is_empty() {
            self.is_open = true;
        }
    }

    pub fn close(&mut self) {
        self.is_open = false;
    }

    pub fn toggle(&mut self) {
        if self.is_open {
            self.close();
        } else {
            self.open();
        }
    }

    pub fn add_icon(&mut self, entry: TrayIconEntry) {
        if let Some(existing) = self.icons.iter_mut().find(|i| i.id == entry.id) {
            *existing = entry;
        } else {
            self.icons.push(entry);
        }
    }

    /// Icons pinned directly on the taskbar (`AlwaysShow`).
    pub fn taskbar_icons(&self) -> Vec<&TrayIconEntry> {
        self.icons
            .iter()
            .filter(|i| i.visible && i.placement == TrayIconPlacement::AlwaysShow)
            .collect()
    }

    /// Icons placed inside the `^` overflow popup (`Overflow`).
    pub fn overflow_icons(&self) -> Vec<&TrayIconEntry> {
        self.icons
            .iter()
            .filter(|i| i.visible && i.placement == TrayIconPlacement::Overflow)
            .collect()
    }

    /// Returns `true` if the `^` overflow chevron button should be rendered on the taskbar.
    pub fn show_chevron(&self) -> bool {
        !self.overflow_icons().is_empty()
    }

    /// Promotes an icon from the overflow popup directly onto the taskbar (`AlwaysShow`).
    pub fn promote_to_taskbar(&mut self, icon_id: &str) -> bool {
        if let Some(icon) = self.icons.iter_mut().find(|i| i.id == icon_id) {
            icon.placement = TrayIconPlacement::AlwaysShow;
            if self.overflow_icons().is_empty() {
                self.is_open = false;
            }
            true
        } else {
            false
        }
    }

    /// Demotes a taskbar tray icon into the `^` overflow popup (`Overflow`).
    pub fn demote_to_overflow(&mut self, icon_id: &str) -> bool {
        if let Some(icon) = self.icons.iter_mut().find(|i| i.id == icon_id) {
            icon.placement = TrayIconPlacement::Overflow;
            true
        } else {
            false
        }
    }

    /// Computes the overflow grid popup layout anchored to the chevron button rect.
    pub fn compute_layout(&self, chevron_rect: Rect, monitor: Rect, taskbar_rect: Rect) -> Option<TrayOverflowLayout> {
        let items = self.overflow_icons();
        if items.is_empty() {
            return None;
        }
        let padding = 8;
        let cols = items.len().min(self.max_columns.max(1));
        let rows = items.len().div_ceil(cols);
        let popup_w = padding * 2 + (cols as i32) * self.cell_size;
        let popup_h = padding * 2 + (rows as i32) * self.cell_size;

        let cx = chevron_rect.x + chevron_rect.width / 2;
        let popup_x = (cx - popup_w / 2).clamp(monitor.x + 4, (monitor.right() - popup_w - 4).max(monitor.x + 4));
        let popup_y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
            (taskbar_rect.y - popup_h - 8).max(monitor.y + 4)
        } else {
            (taskbar_rect.bottom() + 8).min(monitor.bottom() - popup_h - 4)
        };

        let popup_rect = Rect::new(popup_x, popup_y, popup_w, popup_h);
        let mut cells = Vec::with_capacity(items.len());
        for (idx, item) in items.iter().enumerate() {
            let row = idx / cols;
            let col = idx % cols;
            let rx = popup_rect.x + padding + (col as i32) * self.cell_size;
            let ry = popup_rect.y + padding + (row as i32) * self.cell_size;
            cells.push(TrayOverflowCell {
                id: item.id.clone(),
                row,
                col,
                rect: Rect::new(rx, ry, self.cell_size, self.cell_size),
            });
        }

        Some(TrayOverflowLayout {
            popup_rect,
            columns: cols,
            rows,
            cells,
        })
    }
}

/// Screen edge where the taskbar is docked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TaskbarEdge {
    #[default]
    Bottom,
    Top,
    Left,
    Right,
}

impl TaskbarEdge {
    pub const fn is_horizontal(self) -> bool {
        matches!(self, Self::Bottom | Self::Top)
    }
}

/// Auto-hide state machine for the Windows taskbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AutoHideState {
    Hidden,
    Revealing,
    #[default]
    Visible,
    Hiding,
}

/// Controller for taskbar 4-edge docking, auto-hide state machine, and `SPI_GETWORKAREA`.
#[derive(Debug, Clone)]
pub struct TaskbarDockController {
    pub edition: WindowsEdition,
    pub edge: TaskbarEdge,
    pub auto_hide: bool,
    pub locked: bool,
    pub state: AutoHideState,
    /// Slide visibility progress `0.0` (hidden 2px edge) to `1.0` (fully visible).
    pub reveal_progress: f32,
    pub horizontal_thickness: i32,
    pub vertical_thickness: i32,
    pointer_inside_taskbar: bool,
    leave_elapsed_ms: u32,
}

impl TaskbarDockController {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            edge: TaskbarEdge::Bottom,
            auto_hide: false,
            locked: true,
            state: AutoHideState::Visible,
            reveal_progress: 1.0,
            horizontal_thickness: edition.default_taskbar_height(),
            vertical_thickness: 62,
            pointer_inside_taskbar: false,
            leave_elapsed_ms: 0,
        }
    }

    pub fn thickness(&self) -> i32 {
        if self.edge.is_horizontal() {
            self.horizontal_thickness
        } else {
            self.vertical_thickness
        }
    }

    /// Docks the taskbar to one of the 4 monitor edges (`Bottom`, `Top`, `Left`, `Right`).
    pub fn set_edge(&mut self, edge: TaskbarEdge) {
        self.edge = edge;
    }

    /// Enables or disables taskbar auto-hide.
    pub fn set_auto_hide(&mut self, enabled: bool) {
        self.auto_hide = enabled;
        self.leave_elapsed_ms = 0;
        if enabled {
            self.state = AutoHideState::Hidden;
            self.reveal_progress = 0.0;
        } else {
            self.state = AutoHideState::Visible;
            self.reveal_progress = 1.0;
        }
    }

    /// Computes the 2px screen-edge trigger strip along the docked edge.
    pub fn trigger_strip_rect(&self, monitor: Rect) -> Rect {
        match self.edge {
            TaskbarEdge::Bottom => Rect::new(
                monitor.x,
                monitor.bottom() - AUTO_HIDE_TRIGGER_PX,
                monitor.width,
                AUTO_HIDE_TRIGGER_PX,
            ),
            TaskbarEdge::Top => Rect::new(monitor.x, monitor.y, monitor.width, AUTO_HIDE_TRIGGER_PX),
            TaskbarEdge::Left => Rect::new(monitor.x, monitor.y, AUTO_HIDE_TRIGGER_PX, monitor.height),
            TaskbarEdge::Right => Rect::new(
                monitor.right() - AUTO_HIDE_TRIGGER_PX,
                monitor.y,
                AUTO_HIDE_TRIGGER_PX,
                monitor.height,
            ),
        }
    }

    /// Computes the fully visible docked taskbar rectangle for `monitor`.
    pub fn full_taskbar_rect(&self, monitor: Rect) -> Rect {
        let t = self.thickness();
        match self.edge {
            TaskbarEdge::Bottom => Rect::new(monitor.x, monitor.bottom() - t, monitor.width, t),
            TaskbarEdge::Top => Rect::new(monitor.x, monitor.y, monitor.width, t),
            TaskbarEdge::Left => Rect::new(monitor.x, monitor.y, t, monitor.height),
            TaskbarEdge::Right => Rect::new(monitor.right() - t, monitor.y, t, monitor.height),
        }
    }

    /// Computes the current taskbar rectangle, accounting for auto-hide slide progress.
    pub fn current_taskbar_rect(&self, monitor: Rect) -> Rect {
        let full = self.full_taskbar_rect(monitor);
        if !self.auto_hide {
            return full;
        }
        let t = self.thickness();
        let hidden_offset = ((t - AUTO_HIDE_TRIGGER_PX) as f32 * (1.0 - self.reveal_progress)) as i32;
        match self.edge {
            TaskbarEdge::Bottom => Rect::new(full.x, full.y + hidden_offset, full.width, full.height),
            TaskbarEdge::Top => Rect::new(full.x, full.y - hidden_offset, full.width, full.height),
            TaskbarEdge::Left => Rect::new(full.x - hidden_offset, full.y, full.width, full.height),
            TaskbarEdge::Right => Rect::new(full.x + hidden_offset, full.y, full.width, full.height),
        }
    }

    /// Computes exact `SPI_GETWORKAREA` rectangle for the given monitor.
    ///
    /// When auto-hide is disabled, subtracts the taskbar thickness from the docked edge.
    /// When auto-hide is enabled, returns the full monitor rectangle (matching Windows `SystemParametersInfoW(SPI_GETWORKAREA)`).
    pub fn spi_get_work_area(&self, monitor: Rect) -> Rect {
        if self.auto_hide {
            return monitor;
        }
        let t = self.thickness().min(if self.edge.is_horizontal() {
            monitor.height
        } else {
            monitor.width
        });
        match self.edge {
            TaskbarEdge::Bottom => Rect::new(monitor.x, monitor.y, monitor.width, monitor.height - t),
            TaskbarEdge::Top => Rect::new(monitor.x, monitor.y + t, monitor.width, monitor.height - t),
            TaskbarEdge::Left => Rect::new(monitor.x + t, monitor.y, monitor.width - t, monitor.height),
            TaskbarEdge::Right => Rect::new(monitor.x, monitor.y, monitor.width - t, monitor.height),
        }
    }

    /// Updates auto-hide state machine from pointer position and whether any flyout or Start menu is open.
    pub fn on_pointer_move(&mut self, point: Point, monitor: Rect, has_open_flyout_or_start: bool) {
        if !self.auto_hide {
            self.state = AutoHideState::Visible;
            self.reveal_progress = 1.0;
            return;
        }

        let in_trigger = self.trigger_strip_rect(monitor).contains(point);
        let in_taskbar = self.full_taskbar_rect(monitor).contains(point);

        match self.state {
            AutoHideState::Hidden => {
                self.pointer_inside_taskbar = in_trigger;
                if in_trigger || has_open_flyout_or_start {
                    self.state = AutoHideState::Revealing;
                    self.leave_elapsed_ms = 0;
                }
            }
            AutoHideState::Revealing | AutoHideState::Visible => {
                self.pointer_inside_taskbar = in_taskbar || in_trigger;
                if self.pointer_inside_taskbar || has_open_flyout_or_start {
                    self.leave_elapsed_ms = 0;
                }
            }
            AutoHideState::Hiding => {
                self.pointer_inside_taskbar = in_taskbar || in_trigger;
                if self.pointer_inside_taskbar || has_open_flyout_or_start {
                    self.state = AutoHideState::Revealing;
                    self.leave_elapsed_ms = 0;
                }
            }
        }
    }

    /// Advances the auto-hide timers and slide animation by `dt_ms`.
    pub fn tick(&mut self, dt_ms: u32, has_open_flyout_or_start: bool) {
        if !self.auto_hide {
            self.state = AutoHideState::Visible;
            self.reveal_progress = 1.0;
            return;
        }

        let step = (dt_ms as f32) / (AUTO_HIDE_ANIM_MS as f32);

        if has_open_flyout_or_start {
            self.leave_elapsed_ms = 0;
            if matches!(self.state, AutoHideState::Hidden | AutoHideState::Hiding) {
                self.state = AutoHideState::Revealing;
            }
        }

        match self.state {
            AutoHideState::Hidden => {
                self.reveal_progress = 0.0;
            }
            AutoHideState::Revealing => {
                self.reveal_progress = (self.reveal_progress + step).min(1.0);
                if self.reveal_progress >= 1.0 {
                    self.state = AutoHideState::Visible;
                }
            }
            AutoHideState::Visible => {
                self.reveal_progress = 1.0;
                if self.pointer_inside_taskbar || has_open_flyout_or_start {
                    self.leave_elapsed_ms = 0;
                } else {
                    self.leave_elapsed_ms = self.leave_elapsed_ms.saturating_add(dt_ms);
                    if self.leave_elapsed_ms >= AUTO_HIDE_LEAVE_DELAY_MS {
                        self.state = AutoHideState::Hiding;
                    }
                }
            }
            AutoHideState::Hiding => {
                self.reveal_progress = (self.reveal_progress - step).max(0.0);
                if self.reveal_progress <= 0.0 {
                    self.state = AutoHideState::Hidden;
                }
            }
        }
    }
}
