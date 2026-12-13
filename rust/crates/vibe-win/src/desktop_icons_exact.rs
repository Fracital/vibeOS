#![forbid(unsafe_code)]

//! Wave 295: Exact 1:1 Windows Desktop Icon Manager (`SysListView32` /
//! `SHELLDLL_DefView`).
//!
//! Covers every Windows desktop era from Windows 95 through Windows 11:
//! 1. Desktop View, Sort, Arrangement & Alignment Modes (`DesktopIconSize`,
//!    `DesktopSortBy`, `auto_arrange`, `align_to_grid`, `show_desktop_icons`,
//!    `sort_icons`, `line_up_icons`, `set_icon_size`, `set_auto_arrange`,
//!    `set_align_to_grid`, `set_show_icons`).
//! 2. Full Drag-and-Drop with 4px drag threshold, live ghost preview offsets,
//!    auto-arrange insertion, align-to-grid nearest unoccupied cell snapping,
//!    free-drop work-area clamping, and rubber-band marquee multi-selection.
//! 3. Exact 1:1 per-Windows-version desktop background context menu
//!    (`desktop_context_menu_for_edition`) with authentic labels, checkmarks,
//!    radio bullets, disabled states, separators, and submenus.
//! 4. Exact per-Windows-version icon selection / focus / hover outline
//!    renderer (`render_desktop_icon_selection_rgba32`) and rubber-band
//!    marquee renderer (`render_marquee_selection_rgba32`) in `0xAARRGGBB`
//!    RGBA32 format.
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeSet;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;
use core::cmp::Ordering;

// ============================================================================
// Core Types & Enums
// ============================================================================

/// Windows editions supported by the desktop icon manager, context menus,
/// and RGBA32 selection/marquee renderers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win8,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered list of all supported desktop editions.
    pub const ALL: [WindowsEdition; 12] = [
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2k,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// True for Classic desktop editions (95/98/ME/NT 4.0/2000).
    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2k
        )
    }

    /// True for Vista and Windows 7 Aero Glass desktop editions.
    pub const fn is_aero(self) -> bool {
        matches!(self, WindowsEdition::WinVista | WindowsEdition::Win7)
    }

    /// True for Windows 8 / 8.1 / 10 flat Fluent desktop editions.
    pub const fn is_flat_fluent(self) -> bool {
        matches!(
            self,
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10
        )
    }
}

/// Desktop icon view sizes matching Windows Explorer `SysListView32` metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DesktopIconSize {
    /// 48x48 icon in a 96x96 grid cell.
    Large,
    /// 32x32 icon in a 76x86 grid cell.
    Medium,
    /// 16x16 icon in a 72x56 grid cell.
    Small,
}

impl DesktopIconSize {
    /// Icon glyph dimension in pixels (square).
    pub const fn icon_px(self) -> i32 {
        match self {
            DesktopIconSize::Large => 48,
            DesktopIconSize::Medium => 32,
            DesktopIconSize::Small => 16,
        }
    }

    /// Grid cell `(width, height)` in pixels.
    pub const fn cell_size(self) -> (i32, i32) {
        match self {
            DesktopIconSize::Large => (96, 96),
            DesktopIconSize::Medium => (76, 86),
            DesktopIconSize::Small => (72, 56),
        }
    }

    /// Grid cell width in pixels.
    pub const fn cell_width(self) -> i32 {
        self.cell_size().0
    }

    /// Grid cell height in pixels.
    pub const fn cell_height(self) -> i32 {
        self.cell_size().1
    }
}

/// Desktop icon sort key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DesktopSortBy {
    Name,
    Size,
    ItemType,
    DateModified,
}

/// Semantic kind of a desktop icon item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DesktopItemKind {
    SystemDocuments,
    SystemComputer,
    SystemNetwork,
    SystemRecycleBin,
    SystemBrowser,
    Folder,
    Shortcut,
    File,
}

/// Axis-aligned integer rectangle in desktop pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DesktopRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl DesktopRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    /// Constructs a normalized rectangle from two arbitrary corner points.
    pub const fn from_points(x0: i32, y0: i32, x1: i32, y1: i32) -> Self {
        let min_x = if x0 < x1 { x0 } else { x1 };
        let max_x = if x0 > x1 { x0 } else { x1 };
        let min_y = if y0 < y1 { y0 } else { y1 };
        let max_y = if y0 > y1 { y0 } else { y1 };
        Self {
            x: min_x,
            y: min_y,
            w: max_x - min_x,
            h: max_y - min_y,
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: DesktopRect) -> bool {
        if self.w <= 0 || self.h <= 0 || other.w <= 0 || other.h <= 0 {
            return false;
        }
        self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// A single icon entry managed by `DesktopIconManager`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopIconItem {
    pub id: u64,
    pub label: String,
    pub item_type: String,
    pub kind: DesktopItemKind,
    /// Optional authentic system icon rank (lower values appear first when
    /// sorting by Name or ItemType).
    pub system_rank: Option<u8>,
    pub size_bytes: u64,
    pub date_modified: u64,
    pub x: i32,
    pub y: i32,
    pub selected: bool,
}

impl DesktopIconItem {
    /// Creates a user file/folder/shortcut desktop icon.
    pub fn new(
        id: u64,
        label: &str,
        item_type: &str,
        kind: DesktopItemKind,
        size_bytes: u64,
        date_modified: u64,
    ) -> Self {
        Self {
            id,
            label: label.to_string(),
            item_type: item_type.to_string(),
            kind,
            system_rank: None,
            size_bytes,
            date_modified,
            x: 0,
            y: 0,
            selected: false,
        }
    }

    /// Creates a system desktop icon (Computer, Recycle Bin, Documents, etc.).
    pub fn system(
        id: u64,
        label: &str,
        kind: DesktopItemKind,
        system_rank: u8,
        date_modified: u64,
    ) -> Self {
        Self {
            id,
            label: label.to_string(),
            item_type: "System Folder".to_string(),
            kind,
            system_rank: Some(system_rank),
            size_bytes: 0,
            date_modified,
            x: 0,
            y: 0,
            selected: false,
        }
    }
}

/// Drag threshold in pixels before an icon drag or marquee activates,
/// matching Win32 `SM_CXDRAG` / `SM_CYDRAG` (4px).
pub const DRAG_THRESHOLD_PX: i32 = 4;

/// Active pointer drag operation on the desktop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DesktopDragState {
    /// Dragging one or more selected icons with a live ghost preview offset.
    IconDrag {
        start_x: i32,
        start_y: i32,
        current_x: i32,
        current_y: i32,
        active: bool,
        dragged_ids: Vec<u64>,
    },
    /// Rubber-band marquee lasso selection on empty desktop background.
    Marquee {
        start_x: i32,
        start_y: i32,
        current_x: i32,
        current_y: i32,
        active: bool,
    },
}

// ============================================================================
// Desktop Icon Manager (`SysListView32` / `SHELLDLL_DefView`)
// ============================================================================

/// Complete Windows desktop icon layout, sorting, drag-and-drop, and
/// rubber-band marquee controller.
#[derive(Debug, Clone)]
pub struct DesktopIconManager {
    pub edition: WindowsEdition,
    pub icon_size: DesktopIconSize,
    pub sort_by: DesktopSortBy,
    pub sort_ascending: bool,
    pub auto_arrange: bool,
    pub align_to_grid: bool,
    pub show_desktop_icons: bool,
    pub show_in_groups: bool,
    pub lock_web_items: bool,
    pub grid_origin_x: i32,
    pub grid_origin_y: i32,
    pub work_area_w: i32,
    pub work_area_h: i32,
    pub icons: Vec<DesktopIconItem>,
    pub focused_id: Option<u64>,
    pub hovered_id: Option<u64>,
    pub drag_state: Option<DesktopDragState>,
}

impl DesktopIconManager {
    /// Creates a new desktop icon manager for the given edition and work area.
    pub fn new(edition: WindowsEdition, work_area_w: i32, work_area_h: i32) -> Self {
        Self {
            edition,
            icon_size: DesktopIconSize::Medium,
            sort_by: DesktopSortBy::Name,
            sort_ascending: true,
            auto_arrange: false,
            align_to_grid: true,
            show_desktop_icons: true,
            show_in_groups: false,
            lock_web_items: false,
            grid_origin_x: 8,
            grid_origin_y: 8,
            work_area_w: work_area_w.max(128),
            work_area_h: work_area_h.max(128),
            icons: Vec::new(),
            focused_id: None,
            hovered_id: None,
            drag_state: None,
        }
    }

    /// Adds an icon and places it in the next available grid slot if
    /// `auto_arrange` or `align_to_grid` is active.
    pub fn add_icon(&mut self, mut item: DesktopIconItem) {
        if self.auto_arrange || self.align_to_grid {
            let occupied = self.occupied_grid_cells(&[]);
            let (cols, rows) = self.grid_dimensions(self.work_area_w, self.work_area_h);
            let slot = Self::first_free_column_major_cell(&occupied, cols, rows);
            let (px, py) = self.grid_to_pixel(slot.0, slot.1);
            item.x = px;
            item.y = py;
        }
        self.icons.push(item);
        if self.auto_arrange {
            self.repack_columns();
        }
    }

    /// Returns `(cols, rows)` that fit inside `(work_w, work_h)`.
    pub fn grid_dimensions(&self, work_w: i32, work_h: i32) -> (i32, i32) {
        let (cw, ch) = self.icon_size.cell_size();
        let avail_w = (work_w - self.grid_origin_x).max(cw);
        let avail_h = (work_h - self.grid_origin_y).max(ch);
        let cols = (avail_w / cw).max(1);
        let rows = (avail_h / ch).max(1);
        (cols, rows)
    }

    /// Converts a grid `(col, row)` coordinate to pixel `(x, y)`.
    pub fn grid_to_pixel(&self, col: i32, row: i32) -> (i32, i32) {
        let (cw, ch) = self.icon_size.cell_size();
        (self.grid_origin_x + col * cw, self.grid_origin_y + row * ch)
    }

    /// Converts a pixel `(x, y)` coordinate to the nearest clamped grid `(col, row)`.
    pub fn pixel_to_nearest_grid(&self, x: i32, y: i32, work_w: i32, work_h: i32) -> (i32, i32) {
        let (cw, ch) = self.icon_size.cell_size();
        let (cols, rows) = self.grid_dimensions(work_w, work_h);
        let rel_x = x - self.grid_origin_x;
        let rel_y = y - self.grid_origin_y;
        let col = div_round_nearest(rel_x, cw).clamp(0, cols - 1);
        let row = div_round_nearest(rel_y, ch).clamp(0, rows - 1);
        (col, row)
    }

    /// Returns the cell bounding rectangle for an icon at its stored position.
    pub fn icon_cell_rect(&self, icon: &DesktopIconItem) -> DesktopRect {
        let (cw, ch) = self.icon_size.cell_size();
        DesktopRect::new(icon.x, icon.y, cw, ch)
    }

    /// Returns the icon bitmap rectangle centered in the upper half of `cell`.
    pub fn icon_glyph_rect(&self, cell: DesktopRect) -> DesktopRect {
        let sz = self.icon_size.icon_px();
        let gx = cell.x + (cell.w - sz) / 2;
        let gy = cell.y + 4;
        DesktopRect::new(gx, gy, sz, sz)
    }

    /// Returns the label bounding rectangle below the icon glyph inside `cell`.
    pub fn icon_label_rect(&self, cell: DesktopRect) -> DesktopRect {
        let sz = self.icon_size.icon_px();
        let ly = cell.y + 4 + sz + 4;
        let lh = (cell.bottom() - ly - 2).max(14);
        DesktopRect::new(cell.x + 2, ly, (cell.w - 4).max(16), lh)
    }

    /// Sorts all desktop icons by `by` (respecting `sort_ascending` and
    /// preserving authentic system icon ordering on Name/ItemType sorts) and
    /// repacks them into grid columns top-to-bottom, left-to-right.
    pub fn sort_icons(&mut self, by: DesktopSortBy) {
        self.sort_by = by;
        let ascending = self.sort_ascending;
        self.icons.sort_by(|a, b| {
            let ord = match by {
                DesktopSortBy::Name => match (a.system_rank, b.system_rank) {
                    (Some(ra), Some(rb)) => ra.cmp(&rb),
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => cmp_ascii_case_insensitive(&a.label, &b.label),
                },
                DesktopSortBy::Size => a
                    .size_bytes
                    .cmp(&b.size_bytes)
                    .then_with(|| cmp_ascii_case_insensitive(&a.label, &b.label)),
                DesktopSortBy::ItemType => match (a.system_rank, b.system_rank) {
                    (Some(ra), Some(rb)) => ra.cmp(&rb),
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => cmp_ascii_case_insensitive(&a.item_type, &b.item_type)
                        .then_with(|| cmp_ascii_case_insensitive(&a.label, &b.label)),
                },
                DesktopSortBy::DateModified => a
                    .date_modified
                    .cmp(&b.date_modified)
                    .then_with(|| cmp_ascii_case_insensitive(&a.label, &b.label)),
            };
            let directed = if ascending { ord } else { ord.reverse() };
            directed.then_with(|| a.id.cmp(&b.id))
        });
        self.repack_columns();
    }

    /// Repacks all icons sequentially top-to-bottom, left-to-right in grid
    /// columns inside `(work_area_w, work_area_h)`.
    pub fn repack_columns(&mut self) {
        let (_cols, rows) = self.grid_dimensions(self.work_area_w, self.work_area_h);
        let (cw, ch) = self.icon_size.cell_size();
        let ox = self.grid_origin_x;
        let oy = self.grid_origin_y;
        for (idx, icon) in self.icons.iter_mut().enumerate() {
            let idx_i32 = idx as i32;
            let col = idx_i32 / rows;
            let row = idx_i32 % rows;
            icon.x = ox + col * cw;
            icon.y = oy + row * ch;
        }
    }

    /// Snaps all icons to their nearest unoccupied grid cell without
    /// reordering the `icons` list.
    pub fn line_up_icons(&mut self) {
        let (cols, rows) = self.grid_dimensions(self.work_area_w, self.work_area_h);
        let mut occupied: BTreeSet<(i32, i32)> = BTreeSet::new();
        for idx in 0..self.icons.len() {
            let (ix, iy) = (self.icons[idx].x, self.icons[idx].y);
            let target = self.pixel_to_nearest_grid(ix, iy, self.work_area_w, self.work_area_h);
            let cell = Self::find_nearest_unoccupied_cell(target, &occupied, cols, rows);
            occupied.insert(cell);
            let (px, py) = self.grid_to_pixel(cell.0, cell.1);
            self.icons[idx].x = px;
            self.icons[idx].y = py;
        }
    }

    /// Changes icon view size and reflows according to active arrangement mode.
    pub fn set_icon_size(&mut self, size: DesktopIconSize) {
        self.icon_size = size;
        if self.auto_arrange {
            self.repack_columns();
        } else if self.align_to_grid {
            self.line_up_icons();
        }
    }

    /// Enables or disables Auto Arrange. Turning it on immediately repacks
    /// icons top-to-bottom, left-to-right.
    pub fn set_auto_arrange(&mut self, on: bool) {
        self.auto_arrange = on;
        if on {
            self.repack_columns();
        }
    }

    /// Enables or disables Align Icons to Grid. Turning it on immediately
    /// snaps all icons to nearest unoccupied grid cells.
    pub fn set_align_to_grid(&mut self, on: bool) {
        self.align_to_grid = on;
        if on {
            self.line_up_icons();
        }
    }

    /// Shows or hides desktop icons.
    pub fn set_show_icons(&mut self, show: bool) {
        self.show_desktop_icons = show;
        if !show {
            self.hovered_id = None;
            self.drag_state = None;
        }
    }

    /// Executes a desktop context menu command against this manager's state.
    pub fn execute_menu_command(&mut self, cmd: DesktopMenuCommand) {
        match cmd {
            DesktopMenuCommand::ViewLargeIcons => self.set_icon_size(DesktopIconSize::Large),
            DesktopMenuCommand::ViewMediumIcons => self.set_icon_size(DesktopIconSize::Medium),
            DesktopMenuCommand::ViewSmallIcons => self.set_icon_size(DesktopIconSize::Small),
            DesktopMenuCommand::SortByName => self.sort_icons(DesktopSortBy::Name),
            DesktopMenuCommand::SortBySize => self.sort_icons(DesktopSortBy::Size),
            DesktopMenuCommand::SortByItemType => self.sort_icons(DesktopSortBy::ItemType),
            DesktopMenuCommand::SortByDateModified => self.sort_icons(DesktopSortBy::DateModified),
            DesktopMenuCommand::AutoArrange => self.set_auto_arrange(!self.auto_arrange),
            DesktopMenuCommand::AlignToGrid => self.set_align_to_grid(!self.align_to_grid),
            DesktopMenuCommand::ShowDesktopIcons => self.set_show_icons(!self.show_desktop_icons),
            DesktopMenuCommand::ShowInGroups => self.show_in_groups = !self.show_in_groups,
            DesktopMenuCommand::LockWebItemsOnDesktop => self.lock_web_items = !self.lock_web_items,
            DesktopMenuCommand::LineUpIcons => self.line_up_icons(),
            _ => {}
        }
    }

    /// Hit-tests `(x, y)` against visible desktop icons, returning the topmost
    /// matching icon ID.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<u64> {
        if !self.show_desktop_icons {
            return None;
        }
        for icon in self.icons.iter().rev() {
            if self.icon_cell_rect(icon).contains(x, y) {
                return Some(icon.id);
            }
        }
        None
    }

    /// Updates hover state for pointer movement when not actively dragging.
    pub fn update_hover(&mut self, x: i32, y: i32) {
        if !self.show_desktop_icons {
            self.hovered_id = None;
            return;
        }
        self.hovered_id = self.hit_test(x, y);
    }

    /// Returns IDs of all currently selected icons.
    pub fn selected_ids(&self) -> Vec<u64> {
        self.icons
            .iter()
            .filter(|i| i.selected)
            .map(|i| i.id)
            .collect()
    }

    /// Clears all icon selections.
    pub fn clear_selection(&mut self) {
        for icon in &mut self.icons {
            icon.selected = false;
        }
    }

    /// Starts either an icon drag (when clicking an icon) or a rubber-band
    /// marquee selection (when clicking empty desktop background).
    pub fn begin_drag(&mut self, x: i32, y: i32) {
        self.begin_drag_with_ctrl(x, y, false);
    }

    /// Variant of `begin_drag` that supports Ctrl-click multi-selection.
    pub fn begin_drag_with_ctrl(&mut self, x: i32, y: i32, ctrl: bool) {
        if !self.show_desktop_icons {
            self.drag_state = None;
            return;
        }

        if let Some(hit_id) = self.hit_test(x, y) {
            let already_selected = self
                .icons
                .iter()
                .find(|i| i.id == hit_id)
                .map(|i| i.selected)
                .unwrap_or(false);

            if ctrl {
                if let Some(icon) = self.icons.iter_mut().find(|i| i.id == hit_id) {
                    icon.selected = !icon.selected;
                }
            } else if !already_selected {
                self.clear_selection();
                if let Some(icon) = self.icons.iter_mut().find(|i| i.id == hit_id) {
                    icon.selected = true;
                }
            }

            self.focused_id = Some(hit_id);
            let dragged_ids = self.selected_ids();
            if !dragged_ids.is_empty() {
                self.drag_state = Some(DesktopDragState::IconDrag {
                    start_x: x,
                    start_y: y,
                    current_x: x,
                    current_y: y,
                    active: false,
                    dragged_ids,
                });
            }
        } else {
            if !ctrl {
                self.clear_selection();
            }
            self.drag_state = Some(DesktopDragState::Marquee {
                start_x: x,
                start_y: y,
                current_x: x,
                current_y: y,
                active: false,
            });
        }
    }

    /// Updates an active icon drag or rubber-band marquee selection.
    pub fn update_drag(&mut self, x: i32, y: i32) {
        let mut marquee_rect: Option<DesktopRect> = None;

        if let Some(state) = &mut self.drag_state {
            match state {
                DesktopDragState::IconDrag {
                    start_x,
                    start_y,
                    current_x,
                    current_y,
                    active,
                    ..
                } => {
                    *current_x = x;
                    *current_y = y;
                    if !*active && exceeds_drag_threshold(*start_x, *start_y, x, y) {
                        *active = true;
                    }
                }
                DesktopDragState::Marquee {
                    start_x,
                    start_y,
                    current_x,
                    current_y,
                    active,
                } => {
                    *current_x = x;
                    *current_y = y;
                    if !*active && exceeds_drag_threshold(*start_x, *start_y, x, y) {
                        *active = true;
                    }
                    if *active {
                        marquee_rect = Some(DesktopRect::from_points(*start_x, *start_y, x, y));
                    }
                }
            }
        }

        if let Some(rect) = marquee_rect {
            self.apply_marquee_selection(rect);
        }
    }

    /// Returns the live translucent ghost preview offset `(dx, dy)` while an
    /// icon drag has passed the 4px threshold.
    pub fn drag_ghost_offset(&self) -> Option<(i32, i32)> {
        match &self.drag_state {
            Some(DesktopDragState::IconDrag {
                start_x,
                start_y,
                current_x,
                current_y,
                active: true,
                ..
            }) => Some((*current_x - *start_x, *current_y - *start_y)),
            _ => None,
        }
    }

    /// Returns the live ghost rectangles `(icon_id, ghost_cell_rect)` for all
    /// dragged icons while an icon drag is active.
    pub fn drag_ghost_rects(&self) -> Vec<(u64, DesktopRect)> {
        let Some(DesktopDragState::IconDrag {
            start_x,
            start_y,
            current_x,
            current_y,
            active: true,
            dragged_ids,
        }) = &self.drag_state
        else {
            return Vec::new();
        };
        let dx = *current_x - *start_x;
        let dy = *current_y - *start_y;
        let (cw, ch) = self.icon_size.cell_size();
        let mut out = Vec::with_capacity(dragged_ids.len());
        for &id in dragged_ids {
            if let Some(icon) = self.icons.iter().find(|i| i.id == id) {
                out.push((id, DesktopRect::new(icon.x + dx, icon.y + dy, cw, ch)));
            }
        }
        out
    }

    /// Returns the active rubber-band marquee rectangle, if a marquee drag has
    /// passed the 4px threshold.
    pub fn active_marquee_rect(&self) -> Option<DesktopRect> {
        match &self.drag_state {
            Some(DesktopDragState::Marquee {
                start_x,
                start_y,
                current_x,
                current_y,
                active: true,
            }) => Some(DesktopRect::from_points(
                *start_x, *start_y, *current_x, *current_y,
            )),
            _ => None,
        }
    }

    /// Completes an icon drag or marquee selection within `(work_w, work_h)`.
    pub fn end_drag(&mut self, x: i32, y: i32, work_w: i32, work_h: i32) {
        if work_w > 0 {
            self.work_area_w = work_w;
        }
        if work_h > 0 {
            self.work_area_h = work_h;
        }

        let Some(state) = self.drag_state.take() else {
            return;
        };

        match state {
            DesktopDragState::IconDrag {
                start_x,
                start_y,
                active,
                dragged_ids,
                ..
            } => {
                let moved_past_threshold = active || exceeds_drag_threshold(start_x, start_y, x, y);
                if !moved_past_threshold || dragged_ids.is_empty() {
                    return;
                }

                let dx = x - start_x;
                let dy = y - start_y;

                if self.auto_arrange {
                    let (_cols, rows) = self.grid_dimensions(self.work_area_w, self.work_area_h);
                    let (tcol, trow) =
                        self.pixel_to_nearest_grid(x, y, self.work_area_w, self.work_area_h);
                    let target_slot = ((tcol * rows + trow).max(0)) as usize;

                    let mut dragged_items = Vec::with_capacity(dragged_ids.len());
                    let mut remaining = Vec::with_capacity(self.icons.len());
                    for item in self.icons.drain(..) {
                        if dragged_ids.contains(&item.id) {
                            dragged_items.push(item);
                        } else {
                            remaining.push(item);
                        }
                    }

                    let insert_at = target_slot.min(remaining.len());
                    let mut rebuilt = Vec::with_capacity(remaining.len() + dragged_items.len());
                    rebuilt.extend_from_slice(&remaining[..insert_at]);
                    rebuilt.extend(dragged_items);
                    rebuilt.extend_from_slice(&remaining[insert_at..]);
                    self.icons = rebuilt;
                    self.repack_columns();
                } else if self.align_to_grid {
                    let (cols, rows) = self.grid_dimensions(self.work_area_w, self.work_area_h);
                    let mut occupied = self.occupied_grid_cells(&dragged_ids);
                    for &id in &dragged_ids {
                        if let Some(pos) = self.icons.iter().position(|i| i.id == id) {
                            let proposed_x = self.icons[pos].x + dx;
                            let proposed_y = self.icons[pos].y + dy;
                            let nearest = self.pixel_to_nearest_grid(
                                proposed_x,
                                proposed_y,
                                self.work_area_w,
                                self.work_area_h,
                            );
                            let slot =
                                Self::find_nearest_unoccupied_cell(nearest, &occupied, cols, rows);
                            occupied.insert(slot);
                            let (px, py) = self.grid_to_pixel(slot.0, slot.1);
                            self.icons[pos].x = px;
                            self.icons[pos].y = py;
                        }
                    }
                } else {
                    let (cw, ch) = self.icon_size.cell_size();
                    let max_x = (self.work_area_w - cw).max(0);
                    let max_y = (self.work_area_h - ch).max(0);
                    for &id in &dragged_ids {
                        if let Some(icon) = self.icons.iter_mut().find(|i| i.id == id) {
                            icon.x = (icon.x + dx).clamp(0, max_x);
                            icon.y = (icon.y + dy).clamp(0, max_y);
                        }
                    }
                }
            }
            DesktopDragState::Marquee {
                start_x,
                start_y,
                active,
                ..
            } => {
                if active || exceeds_drag_threshold(start_x, start_y, x, y) {
                    let rect = DesktopRect::from_points(start_x, start_y, x, y);
                    self.apply_marquee_selection(rect);
                }
            }
        }
    }

    fn apply_marquee_selection(&mut self, rect: DesktopRect) {
        if !self.show_desktop_icons {
            return;
        }
        let (cw, ch) = self.icon_size.cell_size();
        for icon in &mut self.icons {
            let cell = DesktopRect::new(icon.x, icon.y, cw, ch);
            icon.selected = cell.intersects(rect);
        }
    }

    fn occupied_grid_cells(&self, exclude_ids: &[u64]) -> BTreeSet<(i32, i32)> {
        let mut occupied = BTreeSet::new();
        for icon in &self.icons {
            if exclude_ids.contains(&icon.id) {
                continue;
            }
            let cell = self.pixel_to_nearest_grid(
                icon.x,
                icon.y,
                self.work_area_w,
                self.work_area_h,
            );
            occupied.insert(cell);
        }
        occupied
    }

    fn first_free_column_major_cell(
        occupied: &BTreeSet<(i32, i32)>,
        cols: i32,
        rows: i32,
    ) -> (i32, i32) {
        for c in 0..cols {
            for r in 0..rows {
                if !occupied.contains(&(c, r)) {
                    return (c, r);
                }
            }
        }
        // Overflow into an extra column if the visible grid is completely full.
        let mut c = cols;
        loop {
            for r in 0..rows {
                if !occupied.contains(&(c, r)) {
                    return (c, r);
                }
            }
            c += 1;
        }
    }

    fn find_nearest_unoccupied_cell(
        target: (i32, i32),
        occupied: &BTreeSet<(i32, i32)>,
        cols: i32,
        rows: i32,
    ) -> (i32, i32) {
        if !occupied.contains(&target) {
            return target;
        }
        let mut best: Option<((i32, i32), i32)> = None;
        for c in 0..cols {
            for r in 0..rows {
                if occupied.contains(&(c, r)) {
                    continue;
                }
                let dc = c - target.0;
                let dr = r - target.1;
                let dist_sq = dc * dc + dr * dr;
                match best {
                    None => best = Some(((c, r), dist_sq)),
                    Some((best_cell, best_d)) => {
                        if dist_sq < best_d
                            || (dist_sq == best_d
                                && (c < best_cell.0 || (c == best_cell.0 && r < best_cell.1)))
                        {
                            best = Some(((c, r), dist_sq));
                        }
                    }
                }
            }
        }
        match best {
            Some((cell, _)) => cell,
            None => Self::first_free_column_major_cell(occupied, cols, rows),
        }
    }
}

fn exceeds_drag_threshold(x0: i32, y0: i32, x1: i32, y1: i32) -> bool {
    (x1 - x0).abs() >= DRAG_THRESHOLD_PX || (y1 - y0).abs() >= DRAG_THRESHOLD_PX
}

fn div_round_nearest(num: i32, den: i32) -> i32 {
    if den <= 0 {
        return 0;
    }
    if num >= 0 {
        (num + den / 2) / den
    } else {
        (num - den / 2) / den
    }
}

fn cmp_ascii_case_insensitive(a: &str, b: &str) -> Ordering {
    let mut ia = a.bytes();
    let mut ib = b.bytes();
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) => {
                let ord = ca.to_ascii_lowercase().cmp(&cb.to_ascii_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return Ordering::Equal,
        }
    }
}

// ============================================================================
// Exact 1:1 Per-Windows-Version Desktop Context Menu
// ============================================================================

/// Semantic command identifiers for desktop background context menu items.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DesktopMenuCommand {
    ViewLargeIcons,
    ViewMediumIcons,
    ViewSmallIcons,
    SortByName,
    SortBySize,
    SortByItemType,
    SortByDateModified,
    ShowInGroups,
    AutoArrange,
    AlignToGrid,
    ShowDesktopIcons,
    LockWebItemsOnDesktop,
    RunDesktopCleanupWizard,
    LineUpIcons,
    Refresh,
    Paste,
    PasteShortcut,
    NewFolder,
    NewShortcut,
    NewBitmapImage,
    NewTextDocument,
    NewWordPadDocument,
    Properties,
    ScreenResolution,
    DisplaySettings,
    Gadgets,
    Personalize,
    OpenInTerminal,
    ShowMoreOptions,
    Submenu,
    Separator,
}

/// A single item (action, submenu, or separator) in the desktop context menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopContextMenuItem {
    pub label: String,
    pub command: DesktopMenuCommand,
    pub is_separator: bool,
    pub enabled: bool,
    pub checked: bool,
    pub radio: bool,
    pub submenu: Vec<DesktopContextMenuItem>,
}

impl DesktopContextMenuItem {
    fn action(label: &str, command: DesktopMenuCommand) -> Self {
        Self {
            label: label.to_string(),
            command,
            is_separator: false,
            enabled: true,
            checked: false,
            radio: false,
            submenu: Vec::new(),
        }
    }

    fn action_enabled(label: &str, command: DesktopMenuCommand, enabled: bool) -> Self {
        Self {
            label: label.to_string(),
            command,
            is_separator: false,
            enabled,
            checked: false,
            radio: false,
            submenu: Vec::new(),
        }
    }

    fn check(label: &str, command: DesktopMenuCommand, checked: bool) -> Self {
        Self {
            label: label.to_string(),
            command,
            is_separator: false,
            enabled: true,
            checked,
            radio: false,
            submenu: Vec::new(),
        }
    }

    fn radio(label: &str, command: DesktopMenuCommand, selected: bool) -> Self {
        Self {
            label: label.to_string(),
            command,
            is_separator: false,
            enabled: true,
            checked: selected,
            radio: true,
            submenu: Vec::new(),
        }
    }

    fn submenu(label: &str, items: Vec<DesktopContextMenuItem>) -> Self {
        Self {
            label: label.to_string(),
            command: DesktopMenuCommand::Submenu,
            is_separator: false,
            enabled: true,
            checked: false,
            radio: false,
            submenu: items,
        }
    }

    fn separator() -> Self {
        Self {
            label: String::new(),
            command: DesktopMenuCommand::Separator,
            is_separator: true,
            enabled: false,
            checked: false,
            radio: false,
            submenu: Vec::new(),
        }
    }
}

fn modern_view_submenu(state: &DesktopIconManager) -> DesktopContextMenuItem {
    DesktopContextMenuItem::submenu(
        "View",
        vec![
            DesktopContextMenuItem::radio(
                "Large icons",
                DesktopMenuCommand::ViewLargeIcons,
                state.icon_size == DesktopIconSize::Large,
            ),
            DesktopContextMenuItem::radio(
                "Medium icons",
                DesktopMenuCommand::ViewMediumIcons,
                state.icon_size == DesktopIconSize::Medium,
            ),
            DesktopContextMenuItem::radio(
                "Small icons",
                DesktopMenuCommand::ViewSmallIcons,
                state.icon_size == DesktopIconSize::Small,
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::check(
                "Auto arrange icons",
                DesktopMenuCommand::AutoArrange,
                state.auto_arrange,
            ),
            DesktopContextMenuItem::check(
                "Align icons to grid",
                DesktopMenuCommand::AlignToGrid,
                state.align_to_grid,
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::check(
                "Show desktop icons",
                DesktopMenuCommand::ShowDesktopIcons,
                state.show_desktop_icons,
            ),
        ],
    )
}

fn modern_sort_by_submenu(state: &DesktopIconManager) -> DesktopContextMenuItem {
    DesktopContextMenuItem::submenu(
        "Sort by",
        vec![
            DesktopContextMenuItem::radio(
                "Name",
                DesktopMenuCommand::SortByName,
                state.sort_by == DesktopSortBy::Name,
            ),
            DesktopContextMenuItem::radio(
                "Size",
                DesktopMenuCommand::SortBySize,
                state.sort_by == DesktopSortBy::Size,
            ),
            DesktopContextMenuItem::radio(
                "Item type",
                DesktopMenuCommand::SortByItemType,
                state.sort_by == DesktopSortBy::ItemType,
            ),
            DesktopContextMenuItem::radio(
                "Date modified",
                DesktopMenuCommand::SortByDateModified,
                state.sort_by == DesktopSortBy::DateModified,
            ),
        ],
    )
}

fn modern_new_submenu() -> DesktopContextMenuItem {
    DesktopContextMenuItem::submenu(
        "New",
        vec![
            DesktopContextMenuItem::action("Folder", DesktopMenuCommand::NewFolder),
            DesktopContextMenuItem::action("Shortcut", DesktopMenuCommand::NewShortcut),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action("Bitmap image", DesktopMenuCommand::NewBitmapImage),
            DesktopContextMenuItem::action("Text Document", DesktopMenuCommand::NewTextDocument),
        ],
    )
}

/// Builds the exact 1:1 desktop background context menu for `edition`,
/// reflecting current view/sort/arrangement state and clipboard paste status.
pub fn desktop_context_menu_for_edition(
    edition: WindowsEdition,
    state: &DesktopIconManager,
    can_paste: bool,
) -> Vec<DesktopContextMenuItem> {
    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2k => vec![
            DesktopContextMenuItem::submenu(
                "Arrange Icons",
                vec![
                    DesktopContextMenuItem::radio(
                        "by Name",
                        DesktopMenuCommand::SortByName,
                        state.sort_by == DesktopSortBy::Name,
                    ),
                    DesktopContextMenuItem::radio(
                        "by Type",
                        DesktopMenuCommand::SortByItemType,
                        state.sort_by == DesktopSortBy::ItemType,
                    ),
                    DesktopContextMenuItem::radio(
                        "by Size",
                        DesktopMenuCommand::SortBySize,
                        state.sort_by == DesktopSortBy::Size,
                    ),
                    DesktopContextMenuItem::radio(
                        "by Date",
                        DesktopMenuCommand::SortByDateModified,
                        state.sort_by == DesktopSortBy::DateModified,
                    ),
                    DesktopContextMenuItem::separator(),
                    DesktopContextMenuItem::check(
                        "Auto Arrange",
                        DesktopMenuCommand::AutoArrange,
                        state.auto_arrange,
                    ),
                ],
            ),
            DesktopContextMenuItem::action_enabled(
                "Line up Icons",
                DesktopMenuCommand::LineUpIcons,
                !state.auto_arrange,
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action("Refresh", DesktopMenuCommand::Refresh),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action_enabled("Paste", DesktopMenuCommand::Paste, can_paste),
            DesktopContextMenuItem::action_enabled(
                "Paste Shortcut",
                DesktopMenuCommand::PasteShortcut,
                can_paste,
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::submenu(
                "New",
                vec![
                    DesktopContextMenuItem::action("Folder", DesktopMenuCommand::NewFolder),
                    DesktopContextMenuItem::action("Shortcut", DesktopMenuCommand::NewShortcut),
                    DesktopContextMenuItem::separator(),
                    DesktopContextMenuItem::action(
                        "Text Document",
                        DesktopMenuCommand::NewTextDocument,
                    ),
                    DesktopContextMenuItem::action(
                        "Bitmap Image",
                        DesktopMenuCommand::NewBitmapImage,
                    ),
                ],
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action("Properties", DesktopMenuCommand::Properties),
        ],

        WindowsEdition::WinXp => vec![
            DesktopContextMenuItem::submenu(
                "Arrange Icons By",
                vec![
                    DesktopContextMenuItem::radio(
                        "Name",
                        DesktopMenuCommand::SortByName,
                        state.sort_by == DesktopSortBy::Name,
                    ),
                    DesktopContextMenuItem::radio(
                        "Size",
                        DesktopMenuCommand::SortBySize,
                        state.sort_by == DesktopSortBy::Size,
                    ),
                    DesktopContextMenuItem::radio(
                        "Type",
                        DesktopMenuCommand::SortByItemType,
                        state.sort_by == DesktopSortBy::ItemType,
                    ),
                    DesktopContextMenuItem::radio(
                        "Modified",
                        DesktopMenuCommand::SortByDateModified,
                        state.sort_by == DesktopSortBy::DateModified,
                    ),
                    DesktopContextMenuItem::separator(),
                    DesktopContextMenuItem::check(
                        "Show in Groups",
                        DesktopMenuCommand::ShowInGroups,
                        state.show_in_groups,
                    ),
                    DesktopContextMenuItem::check(
                        "Auto Arrange",
                        DesktopMenuCommand::AutoArrange,
                        state.auto_arrange,
                    ),
                    DesktopContextMenuItem::check(
                        "Align to Grid",
                        DesktopMenuCommand::AlignToGrid,
                        state.align_to_grid,
                    ),
                    DesktopContextMenuItem::separator(),
                    DesktopContextMenuItem::check(
                        "Show Desktop Icons",
                        DesktopMenuCommand::ShowDesktopIcons,
                        state.show_desktop_icons,
                    ),
                    DesktopContextMenuItem::check(
                        "Lock Web Items on Desktop",
                        DesktopMenuCommand::LockWebItemsOnDesktop,
                        state.lock_web_items,
                    ),
                    DesktopContextMenuItem::action(
                        "Run Desktop Cleanup Wizard",
                        DesktopMenuCommand::RunDesktopCleanupWizard,
                    ),
                ],
            ),
            DesktopContextMenuItem::action("Refresh", DesktopMenuCommand::Refresh),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action_enabled("Paste", DesktopMenuCommand::Paste, can_paste),
            DesktopContextMenuItem::action_enabled(
                "Paste Shortcut",
                DesktopMenuCommand::PasteShortcut,
                can_paste,
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::submenu(
                "New",
                vec![
                    DesktopContextMenuItem::action("Folder", DesktopMenuCommand::NewFolder),
                    DesktopContextMenuItem::action("Shortcut", DesktopMenuCommand::NewShortcut),
                    DesktopContextMenuItem::separator(),
                    DesktopContextMenuItem::action(
                        "Bitmap Image",
                        DesktopMenuCommand::NewBitmapImage,
                    ),
                    DesktopContextMenuItem::action(
                        "Text Document",
                        DesktopMenuCommand::NewTextDocument,
                    ),
                    DesktopContextMenuItem::action(
                        "WordPad Document",
                        DesktopMenuCommand::NewWordPadDocument,
                    ),
                ],
            ),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action("Properties", DesktopMenuCommand::Properties),
        ],

        WindowsEdition::WinVista | WindowsEdition::Win7 => vec![
            modern_view_submenu(state),
            modern_sort_by_submenu(state),
            DesktopContextMenuItem::action("Refresh", DesktopMenuCommand::Refresh),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action_enabled("Paste", DesktopMenuCommand::Paste, can_paste),
            DesktopContextMenuItem::action_enabled(
                "Paste Shortcut",
                DesktopMenuCommand::PasteShortcut,
                can_paste,
            ),
            DesktopContextMenuItem::separator(),
            modern_new_submenu(),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action(
                "Screen resolution",
                DesktopMenuCommand::ScreenResolution,
            ),
            DesktopContextMenuItem::action("Gadgets", DesktopMenuCommand::Gadgets),
            DesktopContextMenuItem::action("Personalize", DesktopMenuCommand::Personalize),
        ],

        WindowsEdition::Win8 | WindowsEdition::Win81 => vec![
            modern_view_submenu(state),
            modern_sort_by_submenu(state),
            DesktopContextMenuItem::action("Refresh", DesktopMenuCommand::Refresh),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action_enabled("Paste", DesktopMenuCommand::Paste, can_paste),
            DesktopContextMenuItem::action_enabled(
                "Paste Shortcut",
                DesktopMenuCommand::PasteShortcut,
                can_paste,
            ),
            DesktopContextMenuItem::separator(),
            modern_new_submenu(),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action(
                "Screen resolution",
                DesktopMenuCommand::ScreenResolution,
            ),
            DesktopContextMenuItem::action("Personalize", DesktopMenuCommand::Personalize),
        ],

        WindowsEdition::Win10 => vec![
            modern_view_submenu(state),
            modern_sort_by_submenu(state),
            DesktopContextMenuItem::action("Refresh", DesktopMenuCommand::Refresh),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action_enabled("Paste", DesktopMenuCommand::Paste, can_paste),
            DesktopContextMenuItem::action_enabled(
                "Paste Shortcut",
                DesktopMenuCommand::PasteShortcut,
                can_paste,
            ),
            DesktopContextMenuItem::separator(),
            modern_new_submenu(),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action(
                "Display settings",
                DesktopMenuCommand::DisplaySettings,
            ),
            DesktopContextMenuItem::action("Personalize", DesktopMenuCommand::Personalize),
        ],

        WindowsEdition::Win11 => vec![
            modern_view_submenu(state),
            modern_sort_by_submenu(state),
            DesktopContextMenuItem::action("Refresh", DesktopMenuCommand::Refresh),
            DesktopContextMenuItem::separator(),
            modern_new_submenu(),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action(
                "Display settings",
                DesktopMenuCommand::DisplaySettings,
            ),
            DesktopContextMenuItem::action("Personalize", DesktopMenuCommand::Personalize),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action("Open in Terminal", DesktopMenuCommand::OpenInTerminal),
            DesktopContextMenuItem::separator(),
            DesktopContextMenuItem::action(
                "Show more options",
                DesktopMenuCommand::ShowMoreOptions,
            ),
        ],
    }
}

// ============================================================================
// Exact Per-Edition Icon Selection / Focus / Hover & Marquee RGBA32 Renderers
// ============================================================================

/// Visual interaction state for a desktop icon tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DesktopIconVisualState {
    pub hovered: bool,
    pub selected: bool,
    pub focused: bool,
}

impl DesktopIconVisualState {
    pub const fn new(hovered: bool, selected: bool, focused: bool) -> Self {
        Self {
            hovered,
            selected,
            focused,
        }
    }
}

/// Renders the exact per-Windows-version desktop icon selection, hover, and
/// focus visuals into an `0xAARRGGBB` RGBA32 pixel buffer.
///
/// - `Win95 | Win98 | WinMe | WinNt4 | Win2k`: zero hover box; when selected,
///   draws opaque `#000080` (`#0A246A` on Win2k) label box, 50% blue
///   checkerboard tint over `icon_rect`, and 1px alternating-pixel dotted
///   focus outline around `label_rect` when focused.
/// - `WinXp`: zero hover box; when selected, draws opaque `#316AC5` Luna
///   highlight behind `label_rect`, subtle `#316AC5` tint on `icon_rect`, and
///   1px dotted focus rect when focused.
/// - `WinVista | Win7`: translucent Aero glass pill (`#EBF5FF` to `#CEE4FE`
///   with 1px `#7DA2CE` outer + `#F4F9FF` inner highlight on hover;
///   `#DCEBFC` to `#C1DCFC` on selected; `#D8E9FC` to `#B4D4FA` on
///   selected+hover).
/// - `Win8 | Win81 | Win10`: flat Fluent hover (`rgba(255,255,255,0.16)`,
///   1px `rgba(255,255,255,0.35)`) and selected (`rgba(0,120,215,0.32)`,
///   1px `rgba(0,120,215,0.78)`).
/// - `Win11`: 4px-rounded translucent hover (`rgba(255,255,255,0.16)`) and
///   selected (`rgba(255,255,255,0.28)` + 1px `rgba(255,255,255,0.45)`).
#[allow(clippy::too_many_arguments)]
pub fn render_desktop_icon_selection_rgba32(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    edition: WindowsEdition,
    cell_rect: DesktopRect,
    icon_rect: DesktopRect,
    label_rect: DesktopRect,
    state: DesktopIconVisualState,
) {
    if buf_w <= 0 || buf_h <= 0 || stride == 0 {
        return;
    }

    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2k => {
            // Classic Windows never renders a hover box on desktop icons.
            if !state.selected && !state.focused {
                return;
            }
            let highlight_rgb = if edition == WindowsEdition::Win2k {
                0x000A_246A
            } else {
                0x0000_0080
            };
            if state.selected {
                // Opaque classic selection box behind label.
                fill_rect_opaque(buf, stride, buf_w, buf_h, label_rect, 0xFF00_0000 | highlight_rgb);
                // 50% blue checkerboard tint over icon pixels.
                tint_checkerboard_rect(buf, stride, buf_w, buf_h, icon_rect, highlight_rgb, 128);
            }
            if state.focused {
                draw_dotted_xor_rect(buf, stride, buf_w, buf_h, label_rect);
            }
        }

        WindowsEdition::WinXp => {
            // Windows XP Luna never renders a hover box on desktop icons.
            if !state.selected && !state.focused {
                return;
            }
            const LUNA_BLUE: u32 = 0x0031_6AC5;
            if state.selected {
                fill_rect_opaque(buf, stride, buf_w, buf_h, label_rect, 0xFF00_0000 | LUNA_BLUE);
                fill_rect_alpha(buf, stride, buf_w, buf_h, icon_rect, (72 << 24) | LUNA_BLUE);
            }
            if state.focused {
                draw_dotted_xor_rect(buf, stride, buf_w, buf_h, label_rect);
            }
        }

        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            if !state.hovered && !state.selected && !state.focused {
                return;
            }
            const OUTER_BORDER: u32 = 0xD87D_A2CE;
            const INNER_HIGHLIGHT: u32 = 0xC0F4_F9FF;

            if !state.hovered && !state.selected && state.focused {
                draw_rounded_border(buf, stride, buf_w, buf_h, cell_rect, 2, OUTER_BORDER);
                return;
            }

            let (top_rgb, bot_rgb, fill_alpha) = match (state.selected, state.hovered) {
                (false, true) => (0x00EB_F5FF_u32, 0x00CE_E4FE_u32, 152_u8),
                (true, false) => (0x00DC_EBFC_u32, 0x00C1_DCFC_u32, 188_u8),
                (true, true) => (0x00D8_E9FC_u32, 0x00B4_D4FA_u32, 208_u8),
                (false, false) => return,
            };

            fill_rounded_vgradient(
                buf,
                stride,
                buf_w,
                buf_h,
                cell_rect,
                2,
                top_rgb,
                bot_rgb,
                fill_alpha,
            );
            draw_rounded_border(buf, stride, buf_w, buf_h, cell_rect, 2, OUTER_BORDER);
            if cell_rect.w > 4 && cell_rect.h > 4 {
                let inner = DesktopRect::new(
                    cell_rect.x + 1,
                    cell_rect.y + 1,
                    cell_rect.w - 2,
                    cell_rect.h - 2,
                );
                draw_rounded_border(buf, stride, buf_w, buf_h, inner, 1, INNER_HIGHLIGHT);
            }
        }

        WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
            if !state.hovered && !state.selected && !state.focused {
                return;
            }
            let (fill_argb, border_argb) = match (state.selected, state.hovered) {
                (false, true) => (rgba(255, 255, 255, 41), rgba(255, 255, 255, 89)),
                (true, false) => (rgba(0, 120, 215, 82), rgba(0, 120, 215, 199)),
                (true, true) => (rgba(0, 120, 215, 107), rgba(0, 120, 215, 230)),
                (false, false) => (0, rgba(255, 255, 255, 140)),
            };
            if (fill_argb >> 24) > 0 {
                fill_rect_alpha(buf, stride, buf_w, buf_h, cell_rect, fill_argb);
            }
            draw_rect_border_alpha(buf, stride, buf_w, buf_h, cell_rect, border_argb);
        }

        WindowsEdition::Win11 => {
            if !state.hovered && !state.selected && !state.focused {
                return;
            }
            let (fill_argb, border_argb) = match (state.selected, state.hovered) {
                (false, true) => (rgba(255, 255, 255, 41), rgba(255, 255, 255, 56)),
                (true, false) => (rgba(255, 255, 255, 71), rgba(255, 255, 255, 115)),
                (true, true) => (rgba(255, 255, 255, 87), rgba(255, 255, 255, 140)),
                (false, false) => (0, rgba(255, 255, 255, 140)),
            };
            if (fill_argb >> 24) > 0 {
                fill_rounded_rect_alpha(buf, stride, buf_w, buf_h, cell_rect, 4, fill_argb);
            }
            draw_rounded_border(buf, stride, buf_w, buf_h, cell_rect, 4, border_argb);
        }
    }
}

/// Renders the desktop rubber-band marquee selection rectangle into an
/// `0xAARRGGBB` RGBA32 pixel buffer.
///
/// - Classic (`Win95 | Win98 | WinMe | WinNt4 | Win2k`): 1px dotted XOR
///   border with an untouched interior.
/// - Modern (`WinXp` through `Win11`): translucent `#3399FF` fill plus a
///   solid 1px `#0078D7` border.
pub fn render_marquee_selection_rgba32(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    edition: WindowsEdition,
    rect: DesktopRect,
) {
    if buf_w <= 0 || buf_h <= 0 || stride == 0 || rect.w <= 0 || rect.h <= 0 {
        return;
    }

    if edition.is_classic() {
        draw_dotted_xor_rect(buf, stride, buf_w, buf_h, rect);
    } else {
        if rect.w > 2 && rect.h > 2 {
            let interior = DesktopRect::new(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
            fill_rect_alpha(buf, stride, buf_w, buf_h, interior, rgba(0x33, 0x99, 0xFF, 72));
        }
        draw_rect_border_opaque(buf, stride, buf_w, buf_h, rect, 0xFF00_78D7);
    }
}

// ============================================================================
// Low-Level RGBA32 Pixel Helpers (Zero Unsafe)
// ============================================================================

#[inline]
const fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[inline]
fn blend_over(dst: u32, src: u32) -> u32 {
    let sa = (src >> 24) & 0xFF;
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return src;
    }
    let inv = 255 - sa;
    let sr = (src >> 16) & 0xFF;
    let sg = (src >> 8) & 0xFF;
    let sb = src & 0xFF;

    let dr = (dst >> 16) & 0xFF;
    let dg = (dst >> 8) & 0xFF;
    let db = dst & 0xFF;

    let or = (sr * sa + dr * inv + 127) / 255;
    let og = (sg * sa + dg * inv + 127) / 255;
    let ob = (sb * sa + db * inv + 127) / 255;
    0xFF00_0000 | (or << 16) | (og << 8) | ob
}

#[inline]
fn put_pixel_blend(buf: &mut [u32], stride: usize, buf_w: i32, buf_h: i32, x: i32, y: i32, argb: u32) {
    if x < 0 || y < 0 || x >= buf_w || y >= buf_h {
        return;
    }
    let idx = (y as usize) * stride + (x as usize);
    if idx < buf.len() {
        buf[idx] = blend_over(buf[idx], argb);
    }
}

#[inline]
fn put_pixel_opaque(buf: &mut [u32], stride: usize, buf_w: i32, buf_h: i32, x: i32, y: i32, argb: u32) {
    if x < 0 || y < 0 || x >= buf_w || y >= buf_h {
        return;
    }
    let idx = (y as usize) * stride + (x as usize);
    if idx < buf.len() {
        buf[idx] = argb;
    }
}

#[inline]
fn xor_pixel_rgb(buf: &mut [u32], stride: usize, buf_w: i32, buf_h: i32, x: i32, y: i32) {
    if x < 0 || y < 0 || x >= buf_w || y >= buf_h {
        return;
    }
    let idx = (y as usize) * stride + (x as usize);
    if idx < buf.len() {
        buf[idx] = 0xFF00_0000 | ((buf[idx] ^ 0x00FF_FFFF) & 0x00FF_FFFF);
    }
}

fn fill_rect_opaque(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    argb: u32,
) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(buf_w);
    let y1 = rect.bottom().min(buf_h);
    for y in y0..y1 {
        for x in x0..x1 {
            put_pixel_opaque(buf, stride, buf_w, buf_h, x, y, argb);
        }
    }
}

fn fill_rect_alpha(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    argb: u32,
) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(buf_w);
    let y1 = rect.bottom().min(buf_h);
    for y in y0..y1 {
        for x in x0..x1 {
            put_pixel_blend(buf, stride, buf_w, buf_h, x, y, argb);
        }
    }
}

fn tint_checkerboard_rect(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    rgb: u32,
    alpha: u8,
) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(buf_w);
    let y1 = rect.bottom().min(buf_h);
    let argb = ((alpha as u32) << 24) | (rgb & 0x00FF_FFFF);
    for y in y0..y1 {
        for x in x0..x1 {
            if ((x + y) & 1) == 0 {
                put_pixel_blend(buf, stride, buf_w, buf_h, x, y, argb);
            }
        }
    }
}

fn draw_dotted_xor_rect(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let left = rect.x;
    let right = rect.right() - 1;
    let top = rect.y;
    let bottom = rect.bottom() - 1;

    for x in left..=right {
        if ((x + top) & 1) == 0 {
            xor_pixel_rgb(buf, stride, buf_w, buf_h, x, top);
        }
        if bottom > top && ((x + bottom) & 1) == 0 {
            xor_pixel_rgb(buf, stride, buf_w, buf_h, x, bottom);
        }
    }
    for y in (top + 1)..bottom {
        if ((left + y) & 1) == 0 {
            xor_pixel_rgb(buf, stride, buf_w, buf_h, left, y);
        }
        if right > left && ((right + y) & 1) == 0 {
            xor_pixel_rgb(buf, stride, buf_w, buf_h, right, y);
        }
    }
}

fn draw_rect_border_opaque(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    argb: u32,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let left = rect.x;
    let right = rect.right() - 1;
    let top = rect.y;
    let bottom = rect.bottom() - 1;
    for x in left..=right {
        put_pixel_opaque(buf, stride, buf_w, buf_h, x, top, argb);
        if bottom > top {
            put_pixel_opaque(buf, stride, buf_w, buf_h, x, bottom, argb);
        }
    }
    for y in (top + 1)..bottom {
        put_pixel_opaque(buf, stride, buf_w, buf_h, left, y, argb);
        if right > left {
            put_pixel_opaque(buf, stride, buf_w, buf_h, right, y, argb);
        }
    }
}

fn draw_rect_border_alpha(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    argb: u32,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let left = rect.x;
    let right = rect.right() - 1;
    let top = rect.y;
    let bottom = rect.bottom() - 1;
    for x in left..=right {
        put_pixel_blend(buf, stride, buf_w, buf_h, x, top, argb);
        if bottom > top {
            put_pixel_blend(buf, stride, buf_w, buf_h, x, bottom, argb);
        }
    }
    for y in (top + 1)..bottom {
        put_pixel_blend(buf, stride, buf_w, buf_h, left, y, argb);
        if right > left {
            put_pixel_blend(buf, stride, buf_w, buf_h, right, y, argb);
        }
    }
}

/// Returns true if `(x, y)` lies inside a rectangle with integer corner radius `r`.
#[inline]
fn inside_rounded_rect(rect: DesktopRect, r: i32, x: i32, y: i32) -> bool {
    if x < rect.x || x >= rect.right() || y < rect.y || y >= rect.bottom() {
        return false;
    }
    let rad = r.min(rect.w / 2).min(rect.h / 2).max(0);
    if rad == 0 {
        return true;
    }
    let left_in = rect.x + rad;
    let right_in = rect.right() - 1 - rad;
    let top_in = rect.y + rad;
    let bot_in = rect.bottom() - 1 - rad;

    let dx = if x < left_in {
        left_in - x
    } else if x > right_in {
        x - right_in
    } else {
        0
    };
    let dy = if y < top_in {
        top_in - y
    } else if y > bot_in {
        y - bot_in
    } else {
        0
    };
    if dx == 0 || dy == 0 {
        return true;
    }
    // Use radius-squared check for clean pixel-exact rounded corners.
    dx * dx + dy * dy <= rad * rad
}

fn fill_rounded_rect_alpha(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    radius: i32,
    argb: u32,
) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(buf_w);
    let y1 = rect.bottom().min(buf_h);
    for y in y0..y1 {
        for x in x0..x1 {
            if inside_rounded_rect(rect, radius, x, y) {
                put_pixel_blend(buf, stride, buf_w, buf_h, x, y, argb);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn fill_rounded_vgradient(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    radius: i32,
    top_rgb: u32,
    bot_rgb: u32,
    alpha: u8,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let tr = ((top_rgb >> 16) & 0xFF) as i32;
    let tg = ((top_rgb >> 8) & 0xFF) as i32;
    let tb = (top_rgb & 0xFF) as i32;
    let br = ((bot_rgb >> 16) & 0xFF) as i32;
    let bg = ((bot_rgb >> 8) & 0xFF) as i32;
    let bb = (bot_rgb & 0xFF) as i32;

    let denom = (rect.h - 1).max(1);
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(buf_w);
    let y1 = rect.bottom().min(buf_h);

    for y in y0..y1 {
        let t = (y - rect.y).clamp(0, denom);
        let r = (tr + (br - tr) * t / denom) as u8;
        let g = (tg + (bg - tg) * t / denom) as u8;
        let b = (tb + (bb - tb) * t / denom) as u8;
        let argb = rgba(r, g, b, alpha);
        for x in x0..x1 {
            if inside_rounded_rect(rect, radius, x, y) {
                put_pixel_blend(buf, stride, buf_w, buf_h, x, y, argb);
            }
        }
    }
}

fn draw_rounded_border(
    buf: &mut [u32],
    stride: usize,
    buf_w: i32,
    buf_h: i32,
    rect: DesktopRect,
    radius: i32,
    argb: u32,
) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(buf_w);
    let y1 = rect.bottom().min(buf_h);
    for y in y0..y1 {
        for x in x0..x1 {
            if !inside_rounded_rect(rect, radius, x, y) {
                continue;
            }
            let on_edge = !inside_rounded_rect(rect, radius, x - 1, y)
                || !inside_rounded_rect(rect, radius, x + 1, y)
                || !inside_rounded_rect(rect, radius, x, y - 1)
                || !inside_rounded_rect(rect, radius, x, y + 1);
            if on_edge {
                put_pixel_blend(buf, stride, buf_w, buf_h, x, y, argb);
            }
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manager(edition: WindowsEdition) -> DesktopIconManager {
        let mut mgr = DesktopIconManager::new(edition, 1024, 728);
        mgr.add_icon(DesktopIconItem::system(
            1,
            "Computer",
            DesktopItemKind::SystemComputer,
            0,
            100,
        ));
        mgr.add_icon(DesktopIconItem::system(
            2,
            "Recycle Bin",
            DesktopItemKind::SystemRecycleBin,
            1,
            200,
        ));
        mgr.add_icon(DesktopIconItem::new(
            3,
            "notes.txt",
            "Text Document",
            DesktopItemKind::File,
            4096,
            500,
        ));
        mgr.add_icon(DesktopIconItem::new(
            4,
            "Alpha",
            "File folder",
            DesktopItemKind::Folder,
            0,
            300,
        ));
        mgr.add_icon(DesktopIconItem::new(
            5,
            "image.bmp",
            "Bitmap Image",
            DesktopItemKind::File,
            65536,
            400,
        ));
        mgr
    }

    #[test]
    fn icon_sizes_and_reflow() {
        assert_eq!(DesktopIconSize::Large.icon_px(), 48);
        assert_eq!(DesktopIconSize::Large.cell_size(), (96, 96));
        assert_eq!(DesktopIconSize::Medium.icon_px(), 32);
        assert_eq!(DesktopIconSize::Medium.cell_size(), (76, 86));
        assert_eq!(DesktopIconSize::Small.icon_px(), 16);
        assert_eq!(DesktopIconSize::Small.cell_size(), (72, 56));

        let mut mgr = sample_manager(WindowsEdition::Win7);
        mgr.set_auto_arrange(true);
        mgr.set_icon_size(DesktopIconSize::Large);
        assert_eq!(mgr.icons[0].x, mgr.grid_origin_x);
        assert_eq!(mgr.icons[0].y, mgr.grid_origin_y);
        assert_eq!(mgr.icons[1].y, mgr.grid_origin_y + 96);

        mgr.set_icon_size(DesktopIconSize::Small);
        assert_eq!(mgr.icons[1].y, mgr.grid_origin_y + 56);
    }

    #[test]
    fn drag_align_to_grid_snaps_to_nearest_unoccupied_cell() {
        let mut mgr = sample_manager(WindowsEdition::Win7);
        mgr.set_auto_arrange(false);
        mgr.set_align_to_grid(true);

        let start_x = mgr.icons[0].x + 10;
        let start_y = mgr.icons[0].y + 10;
        mgr.begin_drag(start_x, start_y);

        // Below 4px threshold: no ghost offset yet.
        mgr.update_drag(start_x + 2, start_y + 1);
        assert_eq!(mgr.drag_ghost_offset(), None);

        // Drag into column 2, row 1 (offset slightly off-grid).
        let target_px = mgr.grid_origin_x + 2 * 76 + 15;
        let target_py = mgr.grid_origin_y + 1 * 86 + 12;
        mgr.update_drag(target_px, target_py);
        assert!(mgr.drag_ghost_offset().is_some());
        assert_eq!(mgr.drag_ghost_rects().len(), 1);

        mgr.end_drag(target_px, target_py, 1024, 728);
        assert_eq!(mgr.drag_ghost_offset(), None);
        assert_eq!(mgr.icons[0].x, mgr.grid_origin_x + 2 * 76);
        assert_eq!(mgr.icons[0].y, mgr.grid_origin_y + 1 * 86);

        // Now drag icon 1 onto the exact cell occupied by icon 0: it must
        // snap to an adjacent unoccupied cell instead of overlapping.
        let i1_x = mgr.icons[1].x + 10;
        let i1_y = mgr.icons[1].y + 10;
        mgr.begin_drag(i1_x, i1_y);
        let drop_x = mgr.icons[0].x + 10;
        let drop_y = mgr.icons[0].y + 10;
        mgr.update_drag(drop_x, drop_y);
        mgr.end_drag(drop_x, drop_y, 1024, 728);
        assert_ne!(
            (mgr.icons[1].x, mgr.icons[1].y),
            (mgr.icons[0].x, mgr.icons[0].y)
        );
    }

    #[test]
    fn drag_free_drop_without_grid_or_auto_arrange() {
        let mut mgr = sample_manager(WindowsEdition::WinXp);
        mgr.set_auto_arrange(false);
        mgr.set_align_to_grid(false);

        let orig_x = mgr.icons[0].x;
        let orig_y = mgr.icons[0].y;
        mgr.begin_drag(orig_x + 5, orig_y + 5);
        mgr.update_drag(orig_x + 137, orig_y + 219);
        mgr.end_drag(orig_x + 137, orig_y + 219, 800, 600);

        // Exact free pixel coordinates preserved.
        assert_eq!(mgr.icons[0].x, orig_x + 132);
        assert_eq!(mgr.icons[0].y, orig_y + 214);

        // Clamped inside work area when dragged past right/bottom edge.
        let cur_x = mgr.icons[0].x;
        let cur_y = mgr.icons[0].y;
        mgr.begin_drag(cur_x + 5, cur_y + 5);
        mgr.update_drag(cur_x + 2000, cur_y + 2000);
        mgr.end_drag(cur_x + 2000, cur_y + 2000, 800, 600);
        assert_eq!(mgr.icons[0].x, 800 - 76);
        assert_eq!(mgr.icons[0].y, 600 - 86);
    }

    #[test]
    fn drag_click_below_threshold_never_moves_icon() {
        let mut mgr = sample_manager(WindowsEdition::Win10);
        mgr.set_align_to_grid(false);
        let orig = (mgr.icons[0].x, mgr.icons[0].y);
        mgr.begin_drag(orig.0 + 10, orig.1 + 10);
        mgr.update_drag(orig.0 + 13, orig.1 + 12);
        mgr.end_drag(orig.0 + 13, orig.1 + 12, 1024, 728);
        assert_eq!((mgr.icons[0].x, mgr.icons[0].y), orig);
    }

    #[test]
    fn auto_arrange_repacks_on_drop() {
        let mut mgr = sample_manager(WindowsEdition::Win7);
        mgr.set_auto_arrange(true);

        // Drag first icon (id 1) to slot 3.
        let i0_x = mgr.icons[0].x + 10;
        let i0_y = mgr.icons[0].y + 10;
        let slot3_x = mgr.grid_origin_x + 10;
        let slot3_y = mgr.grid_origin_y + 3 * 86 + 10;
        mgr.begin_drag(i0_x, i0_y);
        mgr.update_drag(slot3_x, slot3_y);
        mgr.end_drag(slot3_x, slot3_y, 1024, 728);

        assert_eq!(mgr.icons[3].id, 1);
        // Columns remain tightly packed top-to-bottom from row 0.
        for (row, icon) in mgr.icons.iter().enumerate() {
            assert_eq!(icon.x, mgr.grid_origin_x);
            assert_eq!(icon.y, mgr.grid_origin_y + (row as i32) * 86);
        }
    }

    #[test]
    fn sort_icons_all_modes() {
        let mut mgr = sample_manager(WindowsEdition::Win7);

        // Name: system icons first (Computer, Recycle Bin), then Alpha, image.bmp, notes.txt.
        mgr.sort_icons(DesktopSortBy::Name);
        let name_ids: Vec<u64> = mgr.icons.iter().map(|i| i.id).collect();
        assert_eq!(name_ids, vec![1, 2, 4, 5, 3]);

        // Size: 0-byte items (Alpha, Computer, Recycle Bin), then 4096 (notes.txt), then 65536 (image.bmp).
        mgr.sort_icons(DesktopSortBy::Size);
        let size_ids: Vec<u64> = mgr.icons.iter().map(|i| i.id).collect();
        assert_eq!(size_ids, vec![4, 1, 2, 3, 5]);

        // ItemType: system icons first (1, 2), then Bitmap Image (5), File folder (4), Text Document (3).
        mgr.sort_icons(DesktopSortBy::ItemType);
        let type_ids: Vec<u64> = mgr.icons.iter().map(|i| i.id).collect();
        assert_eq!(type_ids, vec![1, 2, 5, 4, 3]);

        // DateModified: 100, 200, 300, 400, 500 -> 1, 2, 4, 5, 3.
        mgr.sort_icons(DesktopSortBy::DateModified);
        let date_ids: Vec<u64> = mgr.icons.iter().map(|i| i.id).collect();
        assert_eq!(date_ids, vec![1, 2, 4, 5, 3]);
    }

    #[test]
    fn show_desktop_icons_false_hides_and_blocks_hit_test() {
        let mut mgr = sample_manager(WindowsEdition::Win10);
        let ix = mgr.icons[0].x + 10;
        let iy = mgr.icons[0].y + 10;
        assert_eq!(mgr.hit_test(ix, iy), Some(1));

        mgr.set_show_icons(false);
        assert!(!mgr.show_desktop_icons);
        assert_eq!(mgr.hit_test(ix, iy), None);
        mgr.begin_drag(ix, iy);
        assert!(mgr.drag_state.is_none());
    }

    #[test]
    fn rubber_band_marquee_multi_selects_intersecting_icons() {
        let mut mgr = sample_manager(WindowsEdition::Win7);
        // Start on empty background to the right of column 0, drag left/up across rows 0..=2.
        let start_x = 260;
        let start_y = 220;
        mgr.begin_drag(start_x, start_y);
        mgr.update_drag(20, 20);

        let rect = mgr.active_marquee_rect().expect("marquee should be active");
        assert_eq!(rect, DesktopRect::new(20, 20, 240, 200));
        // Icons 1 (row 0: y=8..94), 2 (row 1: y=94..180), 3 (row 2: y=180..266) intersect.
        assert_eq!(mgr.selected_ids(), vec![1, 2, 3]);

        mgr.end_drag(20, 20, 1024, 728);
        assert!(mgr.active_marquee_rect().is_none());
        assert_eq!(mgr.selected_ids(), vec![1, 2, 3]);
    }

    #[test]
    fn exact_context_menus_per_edition() {
        let mgr = sample_manager(WindowsEdition::Win7);

        // Classic (Win95..Win2k)
        for ed in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2k,
        ] {
            let menu = desktop_context_menu_for_edition(ed, &mgr, false);
            let labels: Vec<&str> = menu
                .iter()
                .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
                .collect();
            assert_eq!(
                labels,
                vec![
                    "Arrange Icons",
                    "Line up Icons",
                    "-",
                    "Refresh",
                    "-",
                    "Paste",
                    "Paste Shortcut",
                    "-",
                    "New",
                    "-",
                    "Properties",
                ]
            );
            // Paste disabled when can_paste == false.
            assert!(!menu[5].enabled);
            assert!(!menu[6].enabled);
            let arrange: Vec<&str> = menu[0]
                .submenu
                .iter()
                .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
                .collect();
            assert_eq!(
                arrange,
                vec!["by Name", "by Type", "by Size", "by Date", "-", "Auto Arrange"]
            );
            assert!(menu[0].submenu[0].radio && menu[0].submenu[0].checked);
        }

        // Windows XP
        let xp = desktop_context_menu_for_edition(WindowsEdition::WinXp, &mgr, true);
        let xp_labels: Vec<&str> = xp
            .iter()
            .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
            .collect();
        assert_eq!(
            xp_labels,
            vec![
                "Arrange Icons By",
                "Refresh",
                "-",
                "Paste",
                "Paste Shortcut",
                "-",
                "New",
                "-",
                "Properties",
            ]
        );
        assert!(xp[3].enabled && xp[4].enabled);
        let xp_arrange: Vec<&str> = xp[0]
            .submenu
            .iter()
            .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
            .collect();
        assert_eq!(
            xp_arrange,
            vec![
                "Name",
                "Size",
                "Type",
                "Modified",
                "-",
                "Show in Groups",
                "Auto Arrange",
                "Align to Grid",
                "-",
                "Show Desktop Icons",
                "Lock Web Items on Desktop",
                "Run Desktop Cleanup Wizard",
            ]
        );
        let xp_new: Vec<&str> = xp[6]
            .submenu
            .iter()
            .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
            .collect();
        assert_eq!(
            xp_new,
            vec![
                "Folder",
                "Shortcut",
                "-",
                "Bitmap Image",
                "Text Document",
                "WordPad Document",
            ]
        );

        // Windows Vista / 7
        for ed in [WindowsEdition::WinVista, WindowsEdition::Win7] {
            let menu = desktop_context_menu_for_edition(ed, &mgr, false);
            let labels: Vec<&str> = menu
                .iter()
                .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
                .collect();
            assert_eq!(
                labels,
                vec![
                    "View",
                    "Sort by",
                    "Refresh",
                    "-",
                    "Paste",
                    "Paste Shortcut",
                    "-",
                    "New",
                    "-",
                    "Screen resolution",
                    "Gadgets",
                    "Personalize",
                ]
            );
            let view_labels: Vec<&str> = menu[0]
                .submenu
                .iter()
                .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
                .collect();
            assert_eq!(
                view_labels,
                vec![
                    "Large icons",
                    "Medium icons",
                    "Small icons",
                    "-",
                    "Auto arrange icons",
                    "Align icons to grid",
                    "-",
                    "Show desktop icons",
                ]
            );
            assert!(menu[0].submenu[1].radio && menu[0].submenu[1].checked);
        }

        // Windows 8.1 vs Windows 10
        let w81 = desktop_context_menu_for_edition(WindowsEdition::Win81, &mgr, false);
        assert_eq!(w81[9].label, "Screen resolution");
        assert_eq!(w81[10].label, "Personalize");

        let w10 = desktop_context_menu_for_edition(WindowsEdition::Win10, &mgr, false);
        assert_eq!(w10[9].label, "Display settings");
        assert_eq!(w10[10].label, "Personalize");

        // Windows 11
        let w11 = desktop_context_menu_for_edition(WindowsEdition::Win11, &mgr, false);
        let w11_labels: Vec<&str> = w11
            .iter()
            .map(|m| if m.is_separator { "-" } else { m.label.as_str() })
            .collect();
        assert_eq!(
            w11_labels,
            vec![
                "View",
                "Sort by",
                "Refresh",
                "-",
                "New",
                "-",
                "Display settings",
                "Personalize",
                "-",
                "Open in Terminal",
                "-",
                "Show more options",
            ]
        );
    }

    #[test]
    fn classic_and_xp_render_no_hover_box_but_render_selection() {
        let cell = DesktopRect::new(8, 8, 76, 86);
        let icon = DesktopRect::new(30, 12, 32, 32);
        let label = DesktopRect::new(10, 48, 72, 24);
        let bg = 0xFF00_8080_u32;

        // Classic & XP: hover alone must not alter a single pixel.
        for ed in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::Win2k,
            WindowsEdition::WinXp,
        ] {
            let mut buf = vec![bg; 100 * 100];
            render_desktop_icon_selection_rgba32(
                &mut buf,
                100,
                100,
                100,
                ed,
                cell,
                icon,
                label,
                DesktopIconVisualState::new(true, false, false),
            );
            assert!(
                buf.iter().all(|&p| p == bg),
                "{ed:?} must not draw a hover box"
            );
        }

        // Classic Win98 selected + focused: opaque #000080 label, checkerboard icon tint, dotted focus border.
        let mut buf98 = vec![bg; 100 * 100];
        render_desktop_icon_selection_rgba32(
            &mut buf98,
            100,
            100,
            100,
            WindowsEdition::Win98,
            cell,
            icon,
            label,
            DesktopIconVisualState::new(false, true, true),
        );
        // Interior of label is opaque #000080.
        assert_eq!(buf98[55 * 100 + 20], 0xFF00_0080);
        // Icon checkerboard: even (x+y) tinted, odd (x+y) untouched.
        assert_ne!(buf98[12 * 100 + 30], bg);
        assert_eq!(buf98[12 * 100 + 31], bg);
        // Dotted focus rect on label top edge: even pixel XORed, odd pixel remains #000080.
        assert_eq!(buf98[48 * 100 + 10], 0xFFFF_FF7F);
        assert_eq!(buf98[48 * 100 + 11], 0xFF00_0080);

        // Win2k uses #0A246A label highlight.
        let mut buf2k = vec![bg; 100 * 100];
        render_desktop_icon_selection_rgba32(
            &mut buf2k,
            100,
            100,
            100,
            WindowsEdition::Win2k,
            cell,
            icon,
            label,
            DesktopIconVisualState::new(false, true, false),
        );
        assert_eq!(buf2k[55 * 100 + 20], 0xFF0A_246A);

        // WinXP uses #316AC5 Luna label highlight.
        let mut bufxp = vec![bg; 100 * 100];
        render_desktop_icon_selection_rgba32(
            &mut bufxp,
            100,
            100,
            100,
            WindowsEdition::WinXp,
            cell,
            icon,
            label,
            DesktopIconVisualState::new(false, true, true),
        );
        assert_eq!(bufxp[55 * 100 + 20], 0xFF31_6AC5);
        assert_ne!(bufxp[12 * 100 + 30], bg);
    }

    #[test]
    fn win7_aero_and_win10_win11_selection_and_marquee_rendering() {
        let cell = DesktopRect::new(8, 8, 76, 86);
        let icon = DesktopRect::new(30, 12, 32, 32);
        let label = DesktopRect::new(10, 48, 72, 24);
        let bg = 0xFF10_2030_u32;

        // Win7 hover renders Aero glass pill (corner pixel skipped, center tinted lighter blue).
        let mut buf7 = vec![bg; 100 * 100];
        render_desktop_icon_selection_rgba32(
            &mut buf7,
            100,
            100,
            100,
            WindowsEdition::Win7,
            cell,
            icon,
            label,
            DesktopIconVisualState::new(true, false, false),
        );
        assert_eq!(buf7[8 * 100 + 8], bg);
        assert_ne!(buf7[40 * 100 + 40], bg);

        // Win10 flat Fluent: sharp corner pixel is drawn, selected is blue-tinted.
        let mut buf10 = vec![bg; 100 * 100];
        render_desktop_icon_selection_rgba32(
            &mut buf10,
            100,
            100,
            100,
            WindowsEdition::Win10,
            cell,
            icon,
            label,
            DesktopIconVisualState::new(false, true, false),
        );
        assert_ne!(buf10[8 * 100 + 8], bg);
        let px10 = buf10[40 * 100 + 40];
        assert!((px10 & 0xFF) > ((px10 >> 16) & 0xFF));

        // Win11 4px rounded corners: outer corner pixel (8, 8) untouched, center lightened.
        let mut buf11 = vec![bg; 100 * 100];
        render_desktop_icon_selection_rgba32(
            &mut buf11,
            100,
            100,
            100,
            WindowsEdition::Win11,
            cell,
            icon,
            label,
            DesktopIconVisualState::new(false, true, false),
        );
        assert_eq!(buf11[8 * 100 + 8], bg);
        assert_ne!(buf11[40 * 100 + 40], bg);

        // Classic marquee: dotted XOR border, interior untouched.
        let marquee = DesktopRect::new(10, 10, 40, 30);
        let mut mbuf_classic = vec![bg; 100 * 100];
        render_marquee_selection_rgba32(
            &mut mbuf_classic,
            100,
            100,
            100,
            WindowsEdition::Win98,
            marquee,
        );
        assert_eq!(mbuf_classic[10 * 100 + 10], 0xFFEF_DFCF);
        assert_eq!(mbuf_classic[10 * 100 + 11], bg);
        assert_eq!(mbuf_classic[20 * 100 + 20], bg);

        // Modern marquee: solid #0078D7 border + translucent #3399FF interior fill.
        let mut mbuf_modern = vec![bg; 100 * 100];
        render_marquee_selection_rgba32(
            &mut mbuf_modern,
            100,
            100,
            100,
            WindowsEdition::Win10,
            marquee,
        );
        assert_eq!(mbuf_modern[10 * 100 + 10], 0xFF00_78D7);
        assert_ne!(mbuf_modern[20 * 100 + 20], bg);
    }
}
