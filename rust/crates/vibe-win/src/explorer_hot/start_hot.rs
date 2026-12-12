//! Fast-path Start button / Start launcher (`Start`, `DV2ControlHost`, `ImmersiveLauncher`,
//! `StartMenuExperienceHost`) and desktop icon host (`Progman`, `WorkerW`, `SHELLDLL_DefView`)
//! state machines with instant dirty-rect invalidation and zero software animation loops.

use std::collections::HashMap;

use super::tray_wnd::Rect;
use super::ExplorerEdition;

// Virtual key constants for Start toggle.
pub const VK_LWIN: u32 = 0x5B;
pub const VK_RWIN: u32 = 0x5C;
pub const VK_ESCAPE: u32 = 0x1B;

/// Edition-specific Start menu / launcher host window class.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartLauncherKind {
    /// Windows 7 classic Start menu host (`DV2ControlHost`).
    Dv2ControlHost,
    /// Windows 8.1 and Windows 10 immersive launcher (`ImmersiveLauncher`).
    ImmersiveLauncher,
    /// Windows 11 centered XAML Start menu host (`StartMenuExperienceHost`).
    StartMenuExperienceHost,
}

impl StartLauncherKind {
    pub const fn for_edition(edition: ExplorerEdition) -> Self {
        match edition {
            ExplorerEdition::Win7 => Self::Dv2ControlHost,
            ExplorerEdition::Win81 | ExplorerEdition::Win10 => Self::ImmersiveLauncher,
            ExplorerEdition::Win11 => Self::StartMenuExperienceHost,
        }
    }

    pub const fn window_class(self) -> &'static str {
        match self {
            Self::Dv2ControlHost => "DV2ControlHost",
            Self::ImmersiveLauncher => "ImmersiveLauncher",
            Self::StartMenuExperienceHost => "StartMenuExperienceHost",
        }
    }
}

/// Visual state of the Start button / Start Orb (`Start` window class).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartButtonState {
    Normal,
    Hover,
    Pressed,
    Open,
}

/// Visibility state of the Start menu / launcher surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartVisibility {
    Closed,
    Open,
    SearchFocused,
}

/// Pinned tile or list item inside the Start menu for fast O(1) slot hit-testing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartPinnedItem {
    pub id: u32,
    pub label: String,
    pub command: String,
    pub rect: Rect,
}

/// Performance counters for Start hot-path transitions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StartMetrics {
    pub toggles: u64,
    pub animation_frames_elided: u64,
    pub skipped_redundant_redraws: u64,
    pub dirty_rects_emitted: u64,
}

/// Instant-toggle Start button and launcher host controller (zero software animation loops).
#[derive(Debug, Clone)]
pub struct StartHotController {
    pub edition: ExplorerEdition,
    pub launcher_kind: StartLauncherKind,
    pub start_button_hwnd: u64,
    pub launcher_hwnd: u64,
    pub button_state: StartButtonState,
    pub visibility: StartVisibility,
    pub dpi: u32,
    pub screen_width: i32,
    pub screen_height: i32,
    pub taskbar_height: i32,
    pub start_button_rect: Rect,
    pub popup_rect: Rect,
    pub pinned_items: Vec<StartPinnedItem>,
    dirty_rects: Vec<Rect>,
    pub metrics: StartMetrics,
}

impl StartHotController {
    pub fn new(
        edition: ExplorerEdition,
        screen_width: i32,
        screen_height: i32,
        taskbar_height: i32,
        start_button_rect: Rect,
        dpi: u32,
    ) -> Self {
        let mut ctrl = Self {
            edition,
            launcher_kind: StartLauncherKind::for_edition(edition),
            start_button_hwnd: 0x0001_0011,
            launcher_hwnd: 0x0002_0001,
            button_state: StartButtonState::Normal,
            visibility: StartVisibility::Closed,
            dpi: dpi.max(96),
            screen_width: screen_width.max(320),
            screen_height: screen_height.max(240),
            taskbar_height,
            start_button_rect,
            popup_rect: Rect::default(),
            pinned_items: Vec::new(),
            dirty_rects: Vec::new(),
            metrics: StartMetrics::default(),
        };
        ctrl.recompute_popup_rect();
        ctrl
    }

    /// Recomputes the launcher popup bounds for the active edition and DPI.
    pub fn recompute_popup_rect(&mut self) {
        let scale = |px: i32| (px * self.dpi as i32) / 96;
        let work_h = (self.screen_height - self.taskbar_height).max(160);
        self.popup_rect = match self.edition {
            ExplorerEdition::Win7 => {
                let w = scale(405).min(self.screen_width);
                let h = scale(520).min(work_h);
                Rect::from_xywh(0, work_h - h, w, h)
            }
            ExplorerEdition::Win81 => {
                // Full-screen Start screen (ImmersiveLauncher) above taskbar.
                Rect::new(0, 0, self.screen_width, self.screen_height)
            }
            ExplorerEdition::Win10 => {
                let w = scale(640).min(self.screen_width);
                let h = scale(600).min(work_h);
                Rect::from_xywh(0, work_h - h, w, h)
            }
            ExplorerEdition::Win11 => {
                let w = scale(640).min(self.screen_width);
                let h = scale(680).min(work_h - scale(12)).max(160);
                let left = ((self.screen_width - w) / 2).max(0);
                let top = (work_h - h - scale(12)).max(0);
                Rect::from_xywh(left, top, w, h)
            }
        };
        self.layout_pinned_items();
    }

    pub fn update_geometry(
        &mut self,
        screen_width: i32,
        screen_height: i32,
        taskbar_height: i32,
        start_button_rect: Rect,
        dpi: u32,
    ) {
        self.screen_width = screen_width.max(320);
        self.screen_height = screen_height.max(240);
        self.taskbar_height = taskbar_height;
        self.start_button_rect = start_button_rect;
        self.dpi = dpi.max(96);
        self.recompute_popup_rect();
    }

    pub fn add_pinned_item(&mut self, id: u32, label: &str, command: &str) {
        self.pinned_items.push(StartPinnedItem {
            id,
            label: label.to_string(),
            command: command.to_string(),
            rect: Rect::default(),
        });
        self.layout_pinned_items();
    }

    fn layout_pinned_items(&mut self) {
        let scale = |px: i32| (px * self.dpi as i32) / 96;
        let pad = scale(16);
        let cell_w = scale(96);
        let cell_h = scale(72);
        let cols = ((self.popup_rect.width() - pad * 2) / cell_w).max(1);
        for (i, item) in self.pinned_items.iter_mut().enumerate() {
            let col = (i as i32) % cols;
            let row = (i as i32) / cols;
            item.rect = Rect::from_xywh(
                self.popup_rect.left + pad + col * cell_w,
                self.popup_rect.top + pad + row * cell_h,
                cell_w - scale(4),
                cell_h - scale(4),
            );
        }
    }

    fn emit_dirty(&mut self, rect: Rect) {
        if !rect.is_empty() {
            self.dirty_rects.push(rect);
            self.metrics.dirty_rects_emitted += 1;
        }
    }

    pub fn take_dirty_rects(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.dirty_rects)
    }

    /// Updates Start button hover/press state with zero-redraw gating.
    pub fn set_button_state(&mut self, next: StartButtonState) -> bool {
        if self.button_state == next {
            self.metrics.skipped_redundant_redraws += 1;
            return false;
        }
        self.button_state = next;
        self.emit_dirty(self.start_button_rect);
        true
    }

    /// Toggles Start menu visibility in 0ms (no slide/fade animation timer loop).
    pub fn toggle(&mut self) -> StartVisibility {
        let next = match self.visibility {
            StartVisibility::Closed => StartVisibility::Open,
            StartVisibility::Open | StartVisibility::SearchFocused => StartVisibility::Closed,
        };
        self.set_visibility(next)
    }

    /// Opens or closes the Start launcher directly without software animation steps.
    pub fn set_visibility(&mut self, next: StartVisibility) -> StartVisibility {
        if self.visibility == next {
            self.metrics.skipped_redundant_redraws += 1;
            return self.visibility;
        }
        self.visibility = next;
        self.metrics.toggles += 1;
        // Native Explorer runs 8-15 slide/fade timer ticks on open/close; we elide them completely.
        self.metrics.animation_frames_elided += 12;
        self.button_state = match next {
            StartVisibility::Closed => StartButtonState::Normal,
            StartVisibility::Open | StartVisibility::SearchFocused => StartButtonState::Open,
        };
        self.emit_dirty(self.start_button_rect);
        self.emit_dirty(self.popup_rect);
        self.visibility
    }

    /// Handles keyboard shortcuts (`VK_LWIN`, `VK_RWIN`, `VK_ESCAPE`).
    pub fn handle_key(&mut self, vk: u32) -> bool {
        match vk {
            VK_LWIN | VK_RWIN => {
                self.toggle();
                true
            }
            VK_ESCAPE if self.visibility != StartVisibility::Closed => {
                self.set_visibility(StartVisibility::Closed);
                true
            }
            _ => false,
        }
    }

    /// Dismisses Start when the user clicks outside both the popup and Start button.
    pub fn handle_outside_click(&mut self, x: i32, y: i32) -> bool {
        if self.visibility == StartVisibility::Closed {
            return false;
        }
        if self.popup_rect.contains(x, y) || self.start_button_rect.contains(x, y) {
            return false;
        }
        self.set_visibility(StartVisibility::Closed);
        true
    }

    /// Hit-tests pinned items inside the open Start menu.
    pub fn hit_test_pinned(&self, x: i32, y: i32) -> Option<u32> {
        if self.visibility == StartVisibility::Closed || !self.popup_rect.contains(x, y) {
            return None;
        }
        for item in &self.pinned_items {
            if item.rect.contains(x, y) {
                return Some(item.id);
            }
        }
        None
    }
}

/// Desktop icon entry inside `SHELLDLL_DefView` / `SysListView32`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopIcon {
    pub id: u32,
    pub label: String,
    pub grid_col: u32,
    pub grid_row: u32,
    pub rect: Rect,
    pub selected: bool,
    pub focused: bool,
    pub icon_id: u64,
}

/// Performance counters for the desktop icon host.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DesktopMetrics {
    pub o1_grid_hit_tests: u64,
    pub dirty_rects_emitted: u64,
    pub full_repaints_avoided: u64,
    pub show_desktop_toggles: u64,
}

/// Desktop host state machine modeling `Progman` -> `WorkerW` -> `SHELLDLL_DefView` -> `SysListView32`.
#[derive(Debug, Clone)]
pub struct DesktopHostState {
    pub edition: ExplorerEdition,
    pub progman_hwnd: u64,
    pub worker_w_hwnd: Option<u64>,
    pub def_view_hwnd: u64,
    pub list_view_hwnd: u64,
    pub work_area: Rect,
    pub dpi: u32,
    pub cell_width: i32,
    pub cell_height: i32,
    pub grid_origin_x: i32,
    pub grid_origin_y: i32,
    pub show_desktop_active: bool,
    pub icons: Vec<DesktopIcon>,
    icon_by_id: HashMap<u32, usize>,
    grid_occupancy: HashMap<(u32, u32), u32>,
    dirty_rects: Vec<Rect>,
    pub metrics: DesktopMetrics,
}

impl DesktopHostState {
    pub fn new(edition: ExplorerEdition, screen_width: i32, screen_height: i32, taskbar_height: i32, dpi: u32) -> Self {
        let dpi = dpi.max(96);
        let scale = |px: i32| (px * dpi as i32) / 96;
        let uses_worker_w = matches!(edition, ExplorerEdition::Win10 | ExplorerEdition::Win11);
        Self {
            edition,
            progman_hwnd: 0x0001_0001,
            worker_w_hwnd: if uses_worker_w { Some(0x0001_0002) } else { None },
            def_view_hwnd: 0x0001_0003,
            list_view_hwnd: 0x0001_0004,
            work_area: Rect::new(0, 0, screen_width.max(320), (screen_height - taskbar_height).max(160)),
            dpi,
            cell_width: scale(76).max(48),
            cell_height: scale(88).max(48),
            grid_origin_x: scale(12),
            grid_origin_y: scale(12),
            show_desktop_active: false,
            icons: Vec::new(),
            icon_by_id: HashMap::new(),
            grid_occupancy: HashMap::new(),
            dirty_rects: Vec::new(),
            metrics: DesktopMetrics::default(),
        }
    }

    pub fn update_work_area(&mut self, screen_width: i32, screen_height: i32, taskbar_height: i32, dpi: u32) {
        self.dpi = dpi.max(96);
        let scale = |px: i32| (px * self.dpi as i32) / 96;
        self.work_area = Rect::new(
            0,
            0,
            screen_width.max(320),
            (screen_height - taskbar_height).max(160),
        );
        self.cell_width = scale(76).max(48);
        self.cell_height = scale(88).max(48);
        self.grid_origin_x = scale(12);
        self.grid_origin_y = scale(12);
        for icon in &mut self.icons {
            icon.rect = Self::cell_rect(
                self.grid_origin_x,
                self.grid_origin_y,
                self.cell_width,
                self.cell_height,
                icon.grid_col,
                icon.grid_row,
            );
        }
        self.emit_dirty(self.work_area);
    }

    const fn cell_rect(
        origin_x: i32,
        origin_y: i32,
        cell_w: i32,
        cell_h: i32,
        col: u32,
        row: u32,
    ) -> Rect {
        Rect::from_xywh(
            origin_x + (col as i32) * cell_w,
            origin_y + (row as i32) * cell_h,
            cell_w,
            cell_h,
        )
    }

    fn emit_dirty(&mut self, rect: Rect) {
        if !rect.is_empty() {
            self.dirty_rects.push(rect);
            self.metrics.dirty_rects_emitted += 1;
        }
    }

    pub fn take_dirty_rects(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.dirty_rects)
    }

    /// Places a desktop icon at `(grid_col, grid_row)` and invalidates only its cell rect.
    pub fn add_icon(&mut self, id: u32, label: &str, grid_col: u32, grid_row: u32, icon_id: u64) -> bool {
        if self.icon_by_id.contains_key(&id) || self.grid_occupancy.contains_key(&(grid_col, grid_row)) {
            return false;
        }
        let rect = Self::cell_rect(
            self.grid_origin_x,
            self.grid_origin_y,
            self.cell_width,
            self.cell_height,
            grid_col,
            grid_row,
        );
        let idx = self.icons.len();
        self.icons.push(DesktopIcon {
            id,
            label: label.to_string(),
            grid_col,
            grid_row,
            rect,
            selected: false,
            focused: false,
            icon_id,
        });
        self.icon_by_id.insert(id, idx);
        self.grid_occupancy.insert((grid_col, grid_row), id);
        self.emit_dirty(rect);
        true
    }

    /// O(1) arithmetic grid hit-test inside `SHELLDLL_DefView` / `SysListView32`.
    pub fn hit_test_icon(&mut self, x: i32, y: i32) -> Option<u32> {
        self.metrics.o1_grid_hit_tests += 1;
        if !self.work_area.contains(x, y) {
            return None;
        }
        let rel_x = x - self.grid_origin_x;
        let rel_y = y - self.grid_origin_y;
        if rel_x < 0 || rel_y < 0 || self.cell_width <= 0 || self.cell_height <= 0 {
            return None;
        }
        let col = (rel_x / self.cell_width) as u32;
        let row = (rel_y / self.cell_height) as u32;
        self.grid_occupancy.get(&(col, row)).copied()
    }

    /// Selects a single icon (or clears selection when `None`), emitting only changed icon rects.
    pub fn select_single(&mut self, target_id: Option<u32>) -> usize {
        let mut changed_rects = Vec::new();
        for icon in &mut self.icons {
            let want_selected = target_id == Some(icon.id);
            if icon.selected != want_selected || icon.focused != want_selected {
                icon.selected = want_selected;
                icon.focused = want_selected;
                changed_rects.push(icon.rect);
            }
        }
        let count = changed_rects.len();
        if count > 0 {
            self.metrics.full_repaints_avoided += 1;
            for r in changed_rects {
                self.emit_dirty(r);
            }
        }
        count
    }

    /// Toggles Show Desktop (`Win+D` or `TrayShowDesktopButtonWClass`), instantly invalidating work area.
    pub fn toggle_show_desktop(&mut self) -> bool {
        self.show_desktop_active = !self.show_desktop_active;
        self.metrics.show_desktop_toggles += 1;
        self.emit_dirty(self.work_area);
        self.show_desktop_active
    }
}
