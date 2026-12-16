//! Exact 1:1 Rust port of `progman_win30.c` (Windows 3.0 `PROGMAN.EXE` MDI Program Manager).
//!
//! Models authentic Windows 3.0 `PROGMAN.EXE`:
//! - Menu bar: `File`, `Options`, `Window`, `Help`
//! - Multiple MDI child group windows: `Main`, `Accessories`, `Games`,
//!   `Windows Applications`, and `Non-Windows Applications`
//! - Authentic Win 3.0 `18px` caption interior (`19px` total), 3px border,
//!   flat 2D 32x32 icons, and classic `#000080` / `#FFFFFF` / `#C0C0C0` colors
//! - Full MDI interaction: dragging open group windows by their titlebar
//!   (clamped inside the MDI client), resizing, z-order focus raise,
//!   minimize-to-bottom-row group icons, double-click restore, maximize,
//!   `Window -> Cascade`, `Window -> Tile`, `Window -> Arrange Icons`,
//!   and `File -> New / Open / Move / Copy / Delete / Properties`.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// 1:1 constants from progman_win30.c
// ---------------------------------------------------------------------------

pub const PROGMAN_WIN30_EDITION_TAG: &str = "win30";
pub const PROGMAN_WIN30_APP_TITLE: &str = "Program Manager";
pub const PROGMAN_WIN30_MENU_ITEMS: [&str; 4] = ["File", "Options", "Window", "Help"];
pub const PROGMAN_WIN30_DEFAULT_GROUP_COUNT: usize = 5;
pub const PROGMAN_WIN30_CAPTION_INTERIOR_PX: i32 = 18;
pub const PROGMAN_WIN30_CAPTION_TOTAL_PX: i32 = 19;
pub const PROGMAN_WIN30_BORDER_WIDTH_PX: i32 = 3;
pub const PROGMAN_WIN30_CORNER_RADIUS_PX: i32 = 0;
pub const PROGMAN_WIN30_ICON_SIZE_PX: i32 = 32;
pub const PROGMAN_WIN30_ICON_CELL_W_PX: i32 = 75;
pub const PROGMAN_WIN30_ICON_CELL_H_PX: i32 = 64;
pub const PROGMAN_WIN30_ICON_LABEL_H_PX: i32 = 16;
pub const PROGMAN_WIN30_ICON_MINI_GRID_ROWS: i32 = 2;
pub const PROGMAN_WIN30_ICON_MINI_GRID_COLS: i32 = 3;
pub const PROGMAN_WIN30_MIN_GROUP_W_PX: i32 = 140;
pub const PROGMAN_WIN30_MIN_GROUP_H_PX: i32 = 96;
pub const PROGMAN_WIN30_CASCADE_STEP_X_PX: i32 = 22;
pub const PROGMAN_WIN30_CASCADE_STEP_Y_PX: i32 = 22;

/// Classic Windows 3.0 RGBA8 colors (`0xRRGGBBAA`).
pub const PROGMAN_WIN30_ACTIVE_TITLE_RGBA: u32 = 0x0000_80FF; // #000080 navy
pub const PROGMAN_WIN30_ACTIVE_TEXT_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF white
pub const PROGMAN_WIN30_INACTIVE_TITLE_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF white
pub const PROGMAN_WIN30_INACTIVE_TEXT_RGBA: u32 = 0x0000_00FF; // #000000 black
pub const PROGMAN_WIN30_MDI_CLIENT_BG_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF workspace
pub const PROGMAN_WIN30_BORDER_FILL_RGBA: u32 = 0xC0C0_C0FF; // #C0C0C0 silver
pub const PROGMAN_WIN30_OUTER_OUTLINE_RGBA: u32 = 0x0000_00FF; // #000000 black

// ---------------------------------------------------------------------------
// Core types matching progman_win30.c
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProgmanWin30Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl ProgmanWin30Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgmanWin30GroupState {
    Normal = 0,
    Minimized = 1,
    Maximized = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgmanWin30FileOp {
    New = 0,
    Open = 1,
    Move = 2,
    Copy = 3,
    Delete = 4,
    Properties = 5,
    Run = 6,
    Exit = 7,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin30Metrics {
    pub caption_interior_height: i32,
    pub caption_total_height: i32,
    pub border_width: i32,
    pub corner_radius: i32,
    pub icon_size: i32,
    pub icon_cell_w: i32,
    pub icon_cell_h: i32,
    pub min_group_w: i32,
    pub min_group_h: i32,
    pub cascade_step_x: i32,
    pub cascade_step_y: i32,
    pub active_title_rgba: u32,
    pub inactive_title_rgba: u32,
    pub mdi_client_bg_rgba: u32,
    pub border_fill_rgba: u32,
    pub outer_outline_rgba: u32,
    pub flat_2d_icons: bool,
    pub has_common_groups: bool,
}

impl Default for ProgmanWin30Metrics {
    fn default() -> Self {
        Self::authentic()
    }
}

impl ProgmanWin30Metrics {
    pub const fn authentic() -> Self {
        Self {
            caption_interior_height: PROGMAN_WIN30_CAPTION_INTERIOR_PX,
            caption_total_height: PROGMAN_WIN30_CAPTION_TOTAL_PX,
            border_width: PROGMAN_WIN30_BORDER_WIDTH_PX,
            corner_radius: PROGMAN_WIN30_CORNER_RADIUS_PX,
            icon_size: PROGMAN_WIN30_ICON_SIZE_PX,
            icon_cell_w: PROGMAN_WIN30_ICON_CELL_W_PX,
            icon_cell_h: PROGMAN_WIN30_ICON_CELL_H_PX,
            min_group_w: PROGMAN_WIN30_MIN_GROUP_W_PX,
            min_group_h: PROGMAN_WIN30_MIN_GROUP_H_PX,
            cascade_step_x: PROGMAN_WIN30_CASCADE_STEP_X_PX,
            cascade_step_y: PROGMAN_WIN30_CASCADE_STEP_Y_PX,
            active_title_rgba: PROGMAN_WIN30_ACTIVE_TITLE_RGBA,
            inactive_title_rgba: PROGMAN_WIN30_INACTIVE_TITLE_RGBA,
            mdi_client_bg_rgba: PROGMAN_WIN30_MDI_CLIENT_BG_RGBA,
            border_fill_rgba: PROGMAN_WIN30_BORDER_FILL_RGBA,
            outer_outline_rgba: PROGMAN_WIN30_OUTER_OUTLINE_RGBA,
            flat_2d_icons: true,
            has_common_groups: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin30Item {
    pub item_id: u32,
    pub title: String,
    pub command_line: String,
    pub working_dir: String,
    pub icon_index: i32,
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin30Group {
    pub group_id: u32,
    pub title: String,
    pub rect: ProgmanWin30Rect,
    pub restore_rect: ProgmanWin30Rect,
    pub state: ProgmanWin30GroupState,
    pub z_order: i32,
    pub active: bool,
    pub icon_slot: Option<usize>,
    pub icon_pos: Option<(i32, i32)>,
    pub items: Vec<ProgmanWin30Item>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin30GroupDrag {
    pub group_id: u32,
    pub anchor_x: i32,
    pub anchor_y: i32,
    pub origin_rect: ProgmanWin30Rect,
    pub active: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin30MinimizedIconLayout {
    pub group_id: u32,
    pub title: String,
    pub slot_index: usize,
    /// Uniform 32x32 classic mini-window group icon tile.
    pub icon_rect: ProgmanWin30Rect,
    /// Centered 75x16 label box directly underneath `icon_rect`.
    pub label_rect: ProgmanWin30Rect,
    /// Classic `#000080` blue mini-titlebar inside the 32x32 group icon.
    pub mini_titlebar_rgba: u32,
    /// Authentic 2x3 grid of tiny item squares inside the 32x32 group icon.
    pub mini_grid_rows: i32,
    pub mini_grid_cols: i32,
    pub selected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin30LaunchEvent {
    pub group_id: u32,
    pub item_id: u32,
    pub title: String,
    pub command_line: String,
    pub working_dir: String,
}

// ---------------------------------------------------------------------------
// ProgmanWin30 (Windows 3.0 PROGMAN.EXE MDI Program Manager)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ProgmanWin30 {
    mdi_client: ProgmanWin30Rect,
    metrics: ProgmanWin30Metrics,
    groups: BTreeMap<u32, ProgmanWin30Group>,
    next_group_id: u32,
    next_item_id: u32,
    next_z_order: i32,
    active_drag: Option<ProgmanWin30GroupDrag>,
    auto_arrange: bool,
    minimize_on_use: bool,
    selected_minimized_group: Option<u32>,
    launched_log: Vec<ProgmanWin30LaunchEvent>,
}

impl ProgmanWin30 {
    /// Creates an authentic Windows 3.0 Program Manager with all 5 default
    /// MDI child groups: `Main`, `Accessories`, `Games`, `Windows Applications`,
    /// and `Non-Windows Applications`.
    pub fn new(mdi_client: ProgmanWin30Rect) -> Self {
        let mut pm = Self {
            mdi_client,
            metrics: ProgmanWin30Metrics::authentic(),
            groups: BTreeMap::new(),
            next_group_id: 1,
            next_item_id: 1,
            next_z_order: 1,
            active_drag: None,
            auto_arrange: true,
            minimize_on_use: false,
            selected_minimized_group: None,
            launched_log: Vec::new(),
        };

        // 1. Main (open by default)
        let main_id = pm.create_group_internal(
            "Main",
            ProgmanWin30Rect::new(8, 8, 380, 190),
            ProgmanWin30GroupState::Normal,
            &[
                ("File Manager", "WINFILE.EXE", "C:\\WINDOWS", 0),
                ("Control Panel", "CONTROL.EXE", "C:\\WINDOWS", 1),
                ("Print Manager", "PRINTMAN.EXE", "C:\\WINDOWS", 2),
                ("Clipboard", "CLIPBRD.EXE", "C:\\WINDOWS", 3),
                ("DOS Prompt", "COMMAND.COM", "C:\\", 4),
                ("Windows Setup", "SETUP.EXE", "C:\\WINDOWS", 5),
            ],
        );

        // 2. Accessories (open by default, cascaded slightly so multi-group MDI is visible)
        let acc_id = pm.create_group_internal(
            "Accessories",
            ProgmanWin30Rect::new(30, 30, 380, 190),
            ProgmanWin30GroupState::Normal,
            &[
                ("Write", "WRITE.EXE", "C:\\WINDOWS", 10),
                ("Paintbrush", "PBRUSH.EXE", "C:\\WINDOWS", 11),
                ("Terminal", "TERMINAL.EXE", "C:\\WINDOWS", 12),
                ("Notepad", "NOTEPAD.EXE", "C:\\WINDOWS", 13),
                ("Recorder", "RECORDER.EXE", "C:\\WINDOWS", 14),
                ("Cardfile", "CARDFILE.EXE", "C:\\WINDOWS", 15),
                ("Calendar", "CALENDAR.EXE", "C:\\WINDOWS", 16),
                ("Calculator", "CALC.EXE", "C:\\WINDOWS", 17),
                ("Clock", "CLOCK.EXE", "C:\\WINDOWS", 18),
                ("PIF Editor", "PIFEDIT.EXE", "C:\\WINDOWS", 19),
            ],
        );

        // 3. Games (minimized to bottom-row icon by default; authentic Win 3.0 Reversi + Solitaire)
        pm.create_group_internal(
            "Games",
            ProgmanWin30Rect::new(52, 52, 260, 150),
            ProgmanWin30GroupState::Minimized,
            &[
                ("Solitaire", "SOL.EXE", "C:\\WINDOWS", 20),
                ("Reversi", "REVERSI.EXE", "C:\\WINDOWS", 21),
            ],
        );

        // 4. Windows Applications (minimized to bottom-row icon)
        pm.create_group_internal(
            "Windows Applications",
            ProgmanWin30Rect::new(74, 74, 280, 150),
            ProgmanWin30GroupState::Minimized,
            &[
                ("Read Me", "NOTEPAD.EXE README.TXT", "C:\\WINDOWS", 30),
                ("SysEdit", "SYSEDIT.EXE", "C:\\WINDOWS\\SYSTEM", 31),
            ],
        );

        // 5. Non-Windows Applications (minimized to bottom-row icon)
        pm.create_group_internal(
            "Non-Windows Applications",
            ProgmanWin30Rect::new(96, 96, 280, 150),
            ProgmanWin30GroupState::Minimized,
            &[
                ("MS-DOS Editor", "EDIT.COM", "C:\\DOS", 40),
                ("QBasic", "QBASIC.EXE", "C:\\DOS", 41),
            ],
        );

        let _ = acc_id;
        pm.focus_group(main_id);
        pm.arrange_minimized_group_icons();
        pm
    }

    fn create_group_internal(
        &mut self,
        title: &str,
        rect: ProgmanWin30Rect,
        state: ProgmanWin30GroupState,
        seed_items: &[(&str, &str, &str, i32)],
    ) -> u32 {
        let group_id = self.next_group_id;
        self.next_group_id += 1;
        let clamped = clamp_to_mdi_client(rect, self.mdi_client);
        let z = self.next_z_order;
        self.next_z_order += 1;

        let mut items = Vec::with_capacity(seed_items.len());
        for &(item_title, cmd, wd, icon_idx) in seed_items {
            let item_id = self.next_item_id;
            self.next_item_id += 1;
            items.push(ProgmanWin30Item {
                item_id,
                title: item_title.to_string(),
                command_line: cmd.to_string(),
                working_dir: wd.to_string(),
                icon_index: icon_idx,
                x: 0,
                y: 0,
            });
        }

        let mut group = ProgmanWin30Group {
            group_id,
            title: title.to_string(),
            rect: clamped,
            restore_rect: clamped,
            state,
            z_order: z,
            active: false,
            icon_slot: None,
            icon_pos: None,
            items,
        };
        arrange_items_in_group(&mut group);
        self.groups.insert(group_id, group);
        group_id
    }

    pub const fn metrics(&self) -> ProgmanWin30Metrics {
        self.metrics
    }

    pub const fn menu_bar_items(&self) -> &'static [&'static str; 4] {
        &PROGMAN_WIN30_MENU_ITEMS
    }

    pub const fn mdi_client(&self) -> ProgmanWin30Rect {
        self.mdi_client
    }

    pub fn set_mdi_client(&mut self, mdi_client: ProgmanWin30Rect) {
        self.mdi_client = mdi_client;
        for g in self.groups.values_mut() {
            if g.state == ProgmanWin30GroupState::Maximized {
                g.rect = mdi_client;
            } else {
                g.rect = clamp_to_mdi_client(g.rect, mdi_client);
                g.restore_rect = clamp_to_mdi_client(g.restore_rect, mdi_client);
            }
        }
        self.arrange_minimized_group_icons();
    }

    pub fn groups(&self) -> impl Iterator<Item = &ProgmanWin30Group> {
        self.groups.values()
    }

    pub fn group(&self, group_id: u32) -> Option<&ProgmanWin30Group> {
        self.groups.get(&group_id)
    }

    pub fn group_by_title(&self, title: &str) -> Option<&ProgmanWin30Group> {
        self.groups
            .values()
            .find(|g| g.title.eq_ignore_ascii_case(title))
    }

    pub fn active_group_id(&self) -> Option<u32> {
        self.groups.values().find(|g| g.active).map(|g| g.group_id)
    }

    pub fn open_group_count(&self) -> usize {
        self.groups
            .values()
            .filter(|g| g.state != ProgmanWin30GroupState::Minimized)
            .count()
    }

    pub fn launched_log(&self) -> &[ProgmanWin30LaunchEvent] {
        &self.launched_log
    }

    // -----------------------------------------------------------------------
    // MDI Child Focus, Dragging, Resizing, Minimize, Restore, Maximize
    // -----------------------------------------------------------------------

    /// Focuses an MDI child group window, raising its z-order to the top.
    pub fn focus_group(&mut self, group_id: u32) -> bool {
        if !self.groups.contains_key(&group_id) {
            return false;
        }
        for g in self.groups.values_mut() {
            g.active = g.group_id == group_id;
        }
        if let Some(g) = self.groups.get_mut(&group_id) {
            g.z_order = self.next_z_order;
            self.next_z_order += 1;
        }
        true
    }

    /// Begins dragging an open MDI child group window by its titlebar.
    pub fn begin_group_drag(
        &mut self,
        group_id: u32,
        cursor_x: i32,
        cursor_y: i32,
    ) -> Option<ProgmanWin30GroupDrag> {
        let g = self.groups.get(&group_id)?;
        if g.state != ProgmanWin30GroupState::Normal {
            return None;
        }
        let origin_rect = g.rect;
        self.focus_group(group_id);
        let drag = ProgmanWin30GroupDrag {
            group_id,
            anchor_x: cursor_x,
            anchor_y: cursor_y,
            origin_rect,
            active: true,
        };
        self.active_drag = Some(drag);
        Some(drag)
    }

    /// Updates the position of the currently dragged group window, clamped
    /// inside the MDI client area.
    pub fn update_group_drag(&mut self, cursor_x: i32, cursor_y: i32) -> Option<ProgmanWin30Rect> {
        let drag = self.active_drag?;
        if !drag.active {
            return None;
        }
        let dx = cursor_x - drag.anchor_x;
        let dy = cursor_y - drag.anchor_y;
        let candidate = ProgmanWin30Rect::new(
            drag.origin_rect.x + dx,
            drag.origin_rect.y + dy,
            drag.origin_rect.width,
            drag.origin_rect.height,
        );
        let clamped = clamp_to_mdi_client(candidate, self.mdi_client);
        if let Some(g) = self.groups.get_mut(&drag.group_id) {
            g.rect = clamped;
            g.restore_rect = clamped;
        }
        Some(clamped)
    }

    pub fn end_group_drag(&mut self) -> Option<ProgmanWin30Rect> {
        let drag = self.active_drag.take()?;
        self.groups.get(&drag.group_id).map(|g| g.rect)
    }

    /// Convenience one-shot titlebar drag by `(dx, dy)` clamped inside the MDI client.
    pub fn drag_group_titlebar(&mut self, group_id: u32, dx: i32, dy: i32) -> Option<ProgmanWin30Rect> {
        let g = self.groups.get(&group_id)?;
        if g.state != ProgmanWin30GroupState::Normal {
            return None;
        }
        let candidate = ProgmanWin30Rect::new(g.rect.x + dx, g.rect.y + dy, g.rect.width, g.rect.height);
        let clamped = clamp_to_mdi_client(candidate, self.mdi_client);
        self.focus_group(group_id);
        if let Some(group) = self.groups.get_mut(&group_id) {
            group.rect = clamped;
            group.restore_rect = clamped;
        }
        Some(clamped)
    }

    /// Resizes a normal MDI child group window, enforcing minimum dimensions
    /// and clamping inside the MDI client.
    pub fn resize_group(
        &mut self,
        group_id: u32,
        new_width: i32,
        new_height: i32,
    ) -> Option<ProgmanWin30Rect> {
        let g = self.groups.get(&group_id)?;
        if g.state != ProgmanWin30GroupState::Normal {
            return None;
        }
        let candidate = ProgmanWin30Rect::new(g.rect.x, g.rect.y, new_width, new_height);
        let clamped = clamp_to_mdi_client(candidate, self.mdi_client);
        self.focus_group(group_id);
        let auto = self.auto_arrange;
        if let Some(group) = self.groups.get_mut(&group_id) {
            group.rect = clamped;
            group.restore_rect = clamped;
            if auto {
                arrange_items_in_group(group);
            }
        }
        Some(clamped)
    }

    /// Minimizes a group window to a bottom-row group icon inside the MDI client.
    pub fn minimize_group(&mut self, group_id: u32) -> Option<(usize, (i32, i32))> {
        let g = self.groups.get_mut(&group_id)?;
        if g.state == ProgmanWin30GroupState::Normal {
            g.restore_rect = g.rect;
        }
        g.state = ProgmanWin30GroupState::Minimized;
        g.active = false;
        self.arrange_minimized_group_icons();
        let updated = self.groups.get(&group_id)?;
        Some((updated.icon_slot?, updated.icon_pos?))
    }

    /// Double-clicking a minimized group icon restores its MDI child window
    /// and brings it to front focus.
    pub fn double_click_group_icon(&mut self, group_id: u32) -> Option<ProgmanWin30Rect> {
        self.restore_group(group_id)
    }

    /// Restores a minimized or maximized group window to its `restore_rect`.
    pub fn restore_group(&mut self, group_id: u32) -> Option<ProgmanWin30Rect> {
        let rect = {
            let g = self.groups.get_mut(&group_id)?;
            g.state = ProgmanWin30GroupState::Normal;
            g.rect = clamp_to_mdi_client(g.restore_rect, self.mdi_client);
            g.icon_slot = None;
            g.icon_pos = None;
            g.rect
        };
        self.focus_group(group_id);
        self.arrange_minimized_group_icons();
        Some(rect)
    }

    /// Maximizes an MDI child group window to fill the MDI client area.
    pub fn maximize_group(&mut self, group_id: u32) -> Option<ProgmanWin30Rect> {
        let client = self.mdi_client;
        {
            let g = self.groups.get_mut(&group_id)?;
            if g.state == ProgmanWin30GroupState::Normal {
                g.restore_rect = g.rect;
            }
            g.state = ProgmanWin30GroupState::Maximized;
            g.rect = client;
            g.icon_slot = None;
            g.icon_pos = None;
        }
        self.focus_group(group_id);
        self.arrange_minimized_group_icons();
        Some(client)
    }

    // -----------------------------------------------------------------------
    // Window Menu: Cascade, Tile, Arrange Icons
    // -----------------------------------------------------------------------

    fn effective_mdi_layout_area(&self) -> ProgmanWin30Rect {
        let min_count = self
            .groups
            .values()
            .filter(|g| g.state == ProgmanWin30GroupState::Minimized)
            .count();
        if min_count == 0 {
            return self.mdi_client;
        }
        let cols = (self.mdi_client.width / self.metrics.icon_cell_w).max(1) as usize;
        let rows = (min_count + cols - 1) / cols;
        let reserved = (rows as i32) * self.metrics.icon_cell_h;
        let avail_h = (self.mdi_client.height - reserved).max(self.metrics.min_group_h);
        ProgmanWin30Rect::new(
            self.mdi_client.x,
            self.mdi_client.y,
            self.mdi_client.width,
            avail_h,
        )
    }

    fn open_group_ids_by_z(&self) -> Vec<u32> {
        let mut pairs: Vec<(i32, u32)> = self
            .groups
            .values()
            .filter(|g| g.state != ProgmanWin30GroupState::Minimized)
            .map(|g| (g.z_order, g.group_id))
            .collect();
        pairs.sort_by_key(|&(z, id)| (z, id));
        pairs.into_iter().map(|(_, id)| id).collect()
    }

    /// `Window -> Cascade`: cascades all open MDI child group windows.
    pub fn window_cascade(&mut self) -> Vec<(u32, ProgmanWin30Rect)> {
        let ids = self.open_group_ids_by_z();
        let area = self.effective_mdi_layout_area();
        let mut out = Vec::with_capacity(ids.len());
        for (idx, gid) in ids.into_iter().enumerate() {
            let rect = compute_cascade_rect(area, idx as i32);
            if let Some(g) = self.groups.get_mut(&gid) {
                g.state = ProgmanWin30GroupState::Normal;
                g.rect = rect;
                g.restore_rect = rect;
                g.z_order = self.next_z_order;
                self.next_z_order += 1;
            }
            out.push((gid, rect));
        }
        if let Some(&(top_id, _)) = out.last() {
            for g in self.groups.values_mut() {
                g.active = g.group_id == top_id;
            }
        }
        out
    }

    /// `Window -> Tile`: tiles all open MDI child group windows in a grid.
    pub fn window_tile(&mut self) -> Vec<(u32, ProgmanWin30Rect)> {
        let ids = self.open_group_ids_by_z();
        let count = ids.len() as i32;
        let area = self.effective_mdi_layout_area();
        let mut out = Vec::with_capacity(ids.len());
        for (idx, gid) in ids.into_iter().enumerate() {
            let rect = compute_tile_rect(area, idx as i32, count);
            if let Some(g) = self.groups.get_mut(&gid) {
                g.state = ProgmanWin30GroupState::Normal;
                g.rect = rect;
                g.restore_rect = rect;
                g.z_order = self.next_z_order;
                self.next_z_order += 1;
            }
            out.push((gid, rect));
        }
        if let Some(&(top_id, _)) = out.last() {
            for g in self.groups.values_mut() {
                g.active = g.group_id == top_id;
            }
        }
        out
    }

    /// `Window -> Arrange Icons`: rearranges icons in the active group and
    /// compacts minimized group icons along the bottom row.
    pub fn window_arrange_icons(&mut self) {
        if let Some(active_id) = self.active_group_id() {
            if let Some(g) = self.groups.get_mut(&active_id) {
                arrange_items_in_group(g);
            }
        }
        self.arrange_minimized_group_icons();
    }

    pub fn arrange_minimized_group_icons(&mut self) {
        let mut min_ids: Vec<u32> = self
            .groups
            .values()
            .filter(|g| g.state == ProgmanWin30GroupState::Minimized)
            .map(|g| g.group_id)
            .collect();
        min_ids.sort_unstable();
        for (slot, gid) in min_ids.into_iter().enumerate() {
            let pos = compute_group_icon_pos(self.mdi_client, slot as i32);
            if let Some(g) = self.groups.get_mut(&gid) {
                g.icon_slot = Some(slot);
                g.icon_pos = Some(pos);
            }
        }
        if let Some(sel) = self.selected_minimized_group {
            let still_min = self
                .groups
                .get(&sel)
                .is_some_and(|g| g.state == ProgmanWin30GroupState::Minimized);
            if !still_min {
                self.selected_minimized_group = None;
            }
        }
    }

    /// Selects a minimized group icon for uniform selection highlight.
    pub fn select_minimized_group_icon(&mut self, group_id: u32) -> bool {
        let is_min = self
            .groups
            .get(&group_id)
            .is_some_and(|g| g.state == ProgmanWin30GroupState::Minimized);
        if is_min {
            self.selected_minimized_group = Some(group_id);
            true
        } else {
            false
        }
    }

    /// Returns 100% uniform bottom-row minimized group icon layouts:
    /// 32x32 mini-window icon (blue `#000080` titlebar + 2x3 item squares),
    /// 75px horizontal pitch, clean upward row wrapping on narrow MDI clients,
    /// and centered 75x16 label underneath.
    pub fn minimized_group_icons(&self) -> Vec<ProgmanWin30MinimizedIconLayout> {
        let mut icons: Vec<ProgmanWin30MinimizedIconLayout> = self
            .groups
            .values()
            .filter(|g| g.state == ProgmanWin30GroupState::Minimized)
            .filter_map(|g| {
                let slot_index = g.icon_slot?;
                let selected = self.selected_minimized_group == Some(g.group_id);
                Some(compute_minimized_icon_layout(
                    self.mdi_client,
                    g.group_id,
                    &g.title,
                    slot_index,
                    selected,
                ))
            })
            .collect();
        icons.sort_by_key(|i| i.slot_index);
        icons
    }

    // -----------------------------------------------------------------------
    // File Menu: New, Open (Launch), Move, Copy, Delete, Properties
    // -----------------------------------------------------------------------

    /// `File -> New -> Program Group`.
    pub fn file_new_group(&mut self, title: impl Into<String>) -> u32 {
        let offset = (self.groups.len() as i32 % 5) * PROGMAN_WIN30_CASCADE_STEP_X_PX;
        let rect = ProgmanWin30Rect::new(
            self.mdi_client.x + 12 + offset,
            self.mdi_client.y + 12 + offset,
            300,
            160,
        );
        let title_str = title.into();
        let gid = self.create_group_internal(&title_str, rect, ProgmanWin30GroupState::Normal, &[]);
        self.focus_group(gid);
        gid
    }

    /// `File -> New -> Program Item`.
    pub fn file_new_item(
        &mut self,
        group_id: u32,
        title: impl Into<String>,
        command_line: impl Into<String>,
        working_dir: impl Into<String>,
        icon_index: i32,
    ) -> Option<u32> {
        let item_id = self.next_item_id;
        self.next_item_id += 1;
        let g = self.groups.get_mut(&group_id)?;
        g.items.push(ProgmanWin30Item {
            item_id,
            title: title.into(),
            command_line: command_line.into(),
            working_dir: working_dir.into(),
            icon_index,
            x: 0,
            y: 0,
        });
        arrange_items_in_group(g);
        Some(item_id)
    }

    /// `File -> Open` / double-clicking an icon launches the program item.
    pub fn file_open_item(&mut self, group_id: u32, item_id: u32) -> Option<ProgmanWin30LaunchEvent> {
        let event = {
            let g = self.groups.get(&group_id)?;
            let item = g.items.iter().find(|i| i.item_id == item_id)?;
            ProgmanWin30LaunchEvent {
                group_id,
                item_id,
                title: item.title.clone(),
                command_line: item.command_line.clone(),
                working_dir: item.working_dir.clone(),
            }
        };
        self.launched_log.push(event.clone());
        Some(event)
    }

    /// `File -> Move`: moves a program item from `src_group_id` to `dst_group_id`.
    pub fn file_move_item(&mut self, src_group_id: u32, item_id: u32, dst_group_id: u32) -> bool {
        if src_group_id == dst_group_id || !self.groups.contains_key(&dst_group_id) {
            return false;
        }
        let item = {
            let Some(src) = self.groups.get_mut(&src_group_id) else {
                return false;
            };
            let Some(pos) = src.items.iter().position(|i| i.item_id == item_id) else {
                return false;
            };
            let removed = src.items.remove(pos);
            arrange_items_in_group(src);
            removed
        };
        if let Some(dst) = self.groups.get_mut(&dst_group_id) {
            dst.items.push(item);
            arrange_items_in_group(dst);
            true
        } else {
            false
        }
    }

    /// `File -> Copy`: copies a program item into `dst_group_id` with a fresh item ID.
    pub fn file_copy_item(&mut self, src_group_id: u32, item_id: u32, dst_group_id: u32) -> Option<u32> {
        if !self.groups.contains_key(&dst_group_id) {
            return None;
        }
        let mut cloned = self
            .groups
            .get(&src_group_id)?
            .items
            .iter()
            .find(|i| i.item_id == item_id)?
            .clone();
        let new_id = self.next_item_id;
        self.next_item_id += 1;
        cloned.item_id = new_id;
        let dst = self.groups.get_mut(&dst_group_id)?;
        dst.items.push(cloned);
        arrange_items_in_group(dst);
        Some(new_id)
    }

    /// `File -> Delete` (program item).
    pub fn file_delete_item(&mut self, group_id: u32, item_id: u32) -> bool {
        let Some(g) = self.groups.get_mut(&group_id) else {
            return false;
        };
        let Some(pos) = g.items.iter().position(|i| i.item_id == item_id) else {
            return false;
        };
        g.items.remove(pos);
        arrange_items_in_group(g);
        true
    }

    /// `File -> Delete` (program group).
    pub fn file_delete_group(&mut self, group_id: u32) -> bool {
        let removed = self.groups.remove(&group_id).is_some();
        if removed {
            self.arrange_minimized_group_icons();
        }
        removed
    }

    /// `File -> Properties` (group title).
    pub fn file_edit_group_properties(&mut self, group_id: u32, new_title: impl Into<String>) -> bool {
        let Some(g) = self.groups.get_mut(&group_id) else {
            return false;
        };
        g.title = new_title.into();
        true
    }

    /// `File -> Properties` (item description, command line, working directory).
    pub fn file_edit_item_properties(
        &mut self,
        group_id: u32,
        item_id: u32,
        new_title: impl Into<String>,
        new_command_line: impl Into<String>,
        new_working_dir: impl Into<String>,
    ) -> bool {
        let Some(g) = self.groups.get_mut(&group_id) else {
            return false;
        };
        let Some(item) = g.items.iter_mut().find(|i| i.item_id == item_id) else {
            return false;
        };
        item.title = new_title.into();
        item.command_line = new_command_line.into();
        item.working_dir = new_working_dir.into();
        true
    }

    pub fn set_options(&mut self, auto_arrange: bool, minimize_on_use: bool) {
        self.auto_arrange = auto_arrange;
        self.minimize_on_use = minimize_on_use;
    }

    pub const fn auto_arrange(&self) -> bool {
        self.auto_arrange
    }

    pub const fn minimize_on_use(&self) -> bool {
        self.minimize_on_use
    }
}

// ---------------------------------------------------------------------------
// 1:1 pure helper functions matching progman_win30.c
// ---------------------------------------------------------------------------

pub fn clamp_to_mdi_client(
    r: ProgmanWin30Rect,
    client: ProgmanWin30Rect,
) -> ProgmanWin30Rect {
    let w = r.width.max(PROGMAN_WIN30_MIN_GROUP_W_PX).min(client.width);
    let h = r.height.max(PROGMAN_WIN30_MIN_GROUP_H_PX).min(client.height);
    let max_x = client.x + client.width - w;
    let max_y = client.y + client.height - h;
    ProgmanWin30Rect {
        x: clamp_i32(r.x, client.x, max_x),
        y: clamp_i32(r.y, client.y, max_y),
        width: w,
        height: h,
    }
}

pub fn compute_group_icon_pos(client: ProgmanWin30Rect, slot_index: i32) -> (i32, i32) {
    let cols = (client.width / PROGMAN_WIN30_ICON_CELL_W_PX).max(1);
    let col = slot_index % cols;
    let row = slot_index / cols;
    let cell_x = client.x + col * PROGMAN_WIN30_ICON_CELL_W_PX;
    let cell_y = ((client.y + client.height) - (row + 1) * PROGMAN_WIN30_ICON_CELL_H_PX)
        .max(client.y);
    let ix = cell_x + (PROGMAN_WIN30_ICON_CELL_W_PX - PROGMAN_WIN30_ICON_SIZE_PX) / 2;
    let iy = cell_y + 6;
    (ix, iy)
}

pub fn compute_minimized_icon_layout(
    client: ProgmanWin30Rect,
    group_id: u32,
    title: &str,
    slot_index: usize,
    selected: bool,
) -> ProgmanWin30MinimizedIconLayout {
    let (ix, iy) = compute_group_icon_pos(client, slot_index as i32);
    let cell_x = ix - (PROGMAN_WIN30_ICON_CELL_W_PX - PROGMAN_WIN30_ICON_SIZE_PX) / 2;
    ProgmanWin30MinimizedIconLayout {
        group_id,
        title: title.to_string(),
        slot_index,
        icon_rect: ProgmanWin30Rect::new(ix, iy, PROGMAN_WIN30_ICON_SIZE_PX, PROGMAN_WIN30_ICON_SIZE_PX),
        label_rect: ProgmanWin30Rect::new(
            cell_x,
            iy + PROGMAN_WIN30_ICON_SIZE_PX + 4,
            PROGMAN_WIN30_ICON_CELL_W_PX,
            PROGMAN_WIN30_ICON_LABEL_H_PX,
        ),
        mini_titlebar_rgba: PROGMAN_WIN30_ACTIVE_TITLE_RGBA,
        mini_grid_rows: PROGMAN_WIN30_ICON_MINI_GRID_ROWS,
        mini_grid_cols: PROGMAN_WIN30_ICON_MINI_GRID_COLS,
        selected,
    }
}

pub fn compute_cascade_rect(area: ProgmanWin30Rect, index: i32) -> ProgmanWin30Rect {
    let win_w = ((area.width * 3) / 4).max(area.width.min(PROGMAN_WIN30_MIN_GROUP_W_PX));
    let win_h = ((area.height * 3) / 4).max(area.height.min(PROGMAN_WIN30_MIN_GROUP_H_PX));
    let max_sx = (area.width - win_w) / PROGMAN_WIN30_CASCADE_STEP_X_PX;
    let max_sy = (area.height - win_h) / PROGMAN_WIN30_CASCADE_STEP_Y_PX;
    let max_steps = max_sx.min(max_sy);
    let cycle = if max_steps >= 1 { max_steps + 1 } else { 1 };
    let step = index % cycle;
    ProgmanWin30Rect::new(
        area.x + step * PROGMAN_WIN30_CASCADE_STEP_X_PX,
        area.y + step * PROGMAN_WIN30_CASCADE_STEP_Y_PX,
        win_w,
        win_h,
    )
}

pub fn compute_tile_rect(area: ProgmanWin30Rect, index: i32, count: i32) -> ProgmanWin30Rect {
    if count <= 1 {
        return area;
    }
    let mut cols = 1;
    while cols * cols < count {
        cols += 1;
    }
    let rows = (count + cols - 1) / cols;
    let col = index % cols;
    let row = index / cols;
    let cell_w = area.width / cols;
    let cell_h = area.height / rows;
    let x0 = area.x + col * cell_w;
    let y0 = area.y + row * cell_h;
    let x1 = if col == cols - 1 {
        area.x + area.width
    } else {
        x0 + cell_w
    };
    let y1 = if row == rows - 1 {
        area.y + area.height
    } else {
        y0 + cell_h
    };
    ProgmanWin30Rect::new(x0, y0, x1 - x0, y1 - y0)
}

fn arrange_items_in_group(group: &mut ProgmanWin30Group) {
    let inner_w = (group.rect.width - PROGMAN_WIN30_BORDER_WIDTH_PX * 2).max(PROGMAN_WIN30_ICON_CELL_W_PX);
    let cols = (inner_w / PROGMAN_WIN30_ICON_CELL_W_PX).max(1) as usize;
    for (idx, item) in group.items.iter_mut().enumerate() {
        let col = (idx % cols) as i32;
        let row = (idx / cols) as i32;
        item.x = col * PROGMAN_WIN30_ICON_CELL_W_PX + 12;
        item.y = row * PROGMAN_WIN30_ICON_CELL_H_PX + 8;
    }
}

fn clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if lo > hi {
        lo
    } else if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn client_620x420() -> ProgmanWin30Rect {
        ProgmanWin30Rect::new(0, 0, 620, 420)
    }

    #[test]
    fn authentic_win30_multi_groups_and_18px_flat_2d_metrics() {
        let pm = ProgmanWin30::new(client_620x420());
        let m = pm.metrics();
        assert_eq!(m.caption_interior_height, 18);
        assert_eq!(m.caption_total_height, 19);
        assert_eq!(m.border_width, 3);
        assert_eq!(m.corner_radius, 0);
        assert_eq!(m.active_title_rgba, 0x0000_80FF);
        assert!(m.flat_2d_icons);
        assert!(!m.has_common_groups);

        // Must have all 5 authentic Windows 3.0 groups (NOT a single group!)
        assert_eq!(pm.groups().count(), 5);
        for title in [
            "Main",
            "Accessories",
            "Games",
            "Windows Applications",
            "Non-Windows Applications",
        ] {
            assert!(
                pm.group_by_title(title).is_some(),
                "missing Win 3.0 group: {title}"
            );
        }
        assert!(pm.open_group_count() >= 2);
        // Authentic Win 3.0 Games group includes Reversi and Solitaire
        let games = pm.group_by_title("Games").unwrap();
        assert!(games.items.iter().any(|i| i.title == "Reversi"));
        assert!(games.items.iter().any(|i| i.title == "Solitaire"));
    }

    #[test]
    fn drag_group_titlebar_clamped_to_mdi_client_and_z_order_focus() {
        let mut pm = ProgmanWin30::new(client_620x420());
        let main_id = pm.group_by_title("Main").unwrap().group_id;
        let acc_id = pm.group_by_title("Accessories").unwrap().group_id;

        // Drag Accessories by titlebar to new (x, y) coordinates
        pm.begin_group_drag(acc_id, 50, 40).expect("begin drag");
        let moved = pm.update_group_drag(170, 130).expect("update drag");
        assert_eq!(moved.x, 150);
        assert_eq!(moved.y, 120);
        pm.end_group_drag();

        // Focusing Accessories raised its z-order above Main
        assert_eq!(pm.active_group_id(), Some(acc_id));
        assert!(pm.group(acc_id).unwrap().z_order > pm.group(main_id).unwrap().z_order);

        // Dragging past MDI client edges clamps cleanly inside client
        let clamped = pm
            .drag_group_titlebar(acc_id, 2000, 2000)
            .expect("clamped drag");
        assert_eq!(clamped.right(), 620);
        assert_eq!(clamped.bottom(), 420);

        // Resizing enforces min size and keeps inside MDI client
        let resized = pm.resize_group(main_id, 50, 40).expect("resize");
        assert_eq!(resized.width, PROGMAN_WIN30_MIN_GROUP_W_PX);
        assert_eq!(resized.height, PROGMAN_WIN30_MIN_GROUP_H_PX);
    }

    #[test]
    fn minimize_to_bottom_icon_double_click_restore_and_maximize() {
        let mut pm = ProgmanWin30::new(client_620x420());
        let main_id = pm.group_by_title("Main").unwrap().group_id;
        let games_id = pm.group_by_title("Games").unwrap().group_id;
        let orig_main = pm.group(main_id).unwrap().rect;

        // Minimize Main to bottom-row group icon
        let (slot, (_ix, iy)) = pm.minimize_group(main_id).expect("minimize main");
        assert_eq!(slot, 0);
        assert!(iy >= 420 - PROGMAN_WIN30_ICON_CELL_H_PX);
        assert_eq!(pm.group(main_id).unwrap().state, ProgmanWin30GroupState::Minimized);

        // Double-clicking Games icon restores it as an open draggable MDI window
        let games_rect = pm.double_click_group_icon(games_id).expect("restore games");
        assert_eq!(pm.group(games_id).unwrap().state, ProgmanWin30GroupState::Normal);
        assert_eq!(pm.active_group_id(), Some(games_id));
        assert!(games_rect.width >= PROGMAN_WIN30_MIN_GROUP_W_PX);

        // Restore Main back to its saved rect
        let restored = pm.double_click_group_icon(main_id).expect("restore main");
        assert_eq!(restored, orig_main);

        // Maximize Main fills the entire MDI client
        let max_rect = pm.maximize_group(main_id).expect("maximize main");
        assert_eq!(max_rect, client_620x420());
        assert_eq!(pm.group(main_id).unwrap().state, ProgmanWin30GroupState::Maximized);
    }

    #[test]
    fn window_cascade_tile_and_arrange_icons() {
        let mut pm = ProgmanWin30::new(client_620x420());
        let games_id = pm.group_by_title("Games").unwrap().group_id;
        pm.double_click_group_icon(games_id);

        // Cascade arranges all 3 open groups diagonally by (22px, 22px)
        let cascaded = pm.window_cascade();
        assert_eq!(cascaded.len(), 3);
        assert_eq!(cascaded[0].1.x, 0);
        assert_eq!(cascaded[1].1.x, 22);
        assert_eq!(cascaded[2].1.x, 44);
        assert_eq!(cascaded[2].1.y, 44);

        // Tile places all 3 open groups without overlapping
        let tiled = pm.window_tile();
        assert_eq!(tiled.len(), 3);
        for i in 0..tiled.len() {
            for j in (i + 1)..tiled.len() {
                let a = tiled[i].1;
                let b = tiled[j].1;
                let overlap_x = a.x < b.right() && a.right() > b.x;
                let overlap_y = a.y < b.bottom() && a.bottom() > b.y;
                assert!(!(overlap_x && overlap_y), "tiled groups overlapped: {a:?} vs {b:?}");
            }
        }

        pm.window_arrange_icons();
    }

    #[test]
    fn file_menu_new_open_move_copy_delete_properties_and_launch() {
        let mut pm = ProgmanWin30::new(client_620x420());
        let main_id = pm.group_by_title("Main").unwrap().group_id;
        let acc_id = pm.group_by_title("Accessories").unwrap().group_id;

        // File -> New Group + New Item
        let custom_gid = pm.file_new_group("Development");
        let item_id = pm
            .file_new_item(custom_gid, "SDK Help", "WINHELP.EXE SDK.HLP", "C:\\WINSDK", 7)
            .expect("new item");

        // File -> Open (icon launch)
        let launched = pm.file_open_item(custom_gid, item_id).expect("launch item");
        assert_eq!(launched.command_line, "WINHELP.EXE SDK.HLP");
        assert_eq!(pm.launched_log().len(), 1);

        // File -> Properties
        assert!(pm.file_edit_group_properties(custom_gid, "Win 3.0 SDK"));
        assert_eq!(pm.group(custom_gid).unwrap().title, "Win 3.0 SDK");
        assert!(pm.file_edit_item_properties(
            custom_gid,
            item_id,
            "SDK Reference",
            "WINHELP.EXE WINSDK.HLP",
            "C:\\WINSDK"
        ));

        // File -> Copy & Move between groups
        let copied_id = pm
            .file_copy_item(custom_gid, item_id, acc_id)
            .expect("copy item");
        assert!(pm
            .group(acc_id)
            .unwrap()
            .items
            .iter()
            .any(|i| i.item_id == copied_id));
        assert!(pm.file_move_item(custom_gid, item_id, main_id));
        assert!(pm
            .group(main_id)
            .unwrap()
            .items
            .iter()
            .any(|i| i.item_id == item_id));
        assert!(pm.group(custom_gid).unwrap().items.is_empty());

        // File -> Delete item & group
        assert!(pm.file_delete_item(main_id, item_id));
        assert!(pm.file_delete_group(custom_gid));
        assert!(pm.group(custom_gid).is_none());
    }

    #[test]
    fn uniform_minimized_group_icons_wrapping_and_arrange_icons() {
        let mut pm = ProgmanWin30::new(client_620x420());
        // 3 groups are minimized by default (Games, Windows Applications, Non-Windows Applications)
        let icons = pm.minimized_group_icons();
        assert_eq!(icons.len(), 3);
        for (idx, icon) in icons.iter().enumerate() {
            assert_eq!(icon.slot_index, idx);
            assert_eq!(icon.icon_rect.width, 32);
            assert_eq!(icon.icon_rect.height, 32);
            assert_eq!(icon.label_rect.width, 75);
            assert_eq!(icon.label_rect.height, 16);
            assert_eq!(icon.mini_titlebar_rgba, PROGMAN_WIN30_ACTIVE_TITLE_RGBA);
            assert_eq!(icon.mini_grid_rows, 2);
            assert_eq!(icon.mini_grid_cols, 3);
            // Label is centered directly under the 32x32 icon
            let icon_cx = icon.icon_rect.x + icon.icon_rect.width / 2;
            let label_cx = icon.label_rect.x + icon.label_rect.width / 2;
            assert!((icon_cx - label_cx).abs() <= 1);
            assert_eq!(icon.label_rect.y, icon.icon_rect.bottom() + 4);
        }
        // Uniform 75px horizontal pitch and identical bottom-row Y
        assert_eq!(icons[1].icon_rect.x - icons[0].icon_rect.x, 75);
        assert_eq!(icons[2].icon_rect.x - icons[1].icon_rect.x, 75);
        assert_eq!(icons[0].icon_rect.y, icons[1].icon_rect.y);
        assert_eq!(icons[1].icon_rect.y, icons[2].icon_rect.y);

        // Selection highlight works uniformly
        assert!(pm.select_minimized_group_icon(icons[1].group_id));
        let sel_icons = pm.minimized_group_icons();
        assert!(!sel_icons[0].selected && sel_icons[1].selected && !sel_icons[2].selected);

        // Narrow MDI client (180px -> 2 columns per row) wraps 3rd icon cleanly upward
        pm.set_mdi_client(ProgmanWin30Rect::new(0, 0, 180, 300));
        let wrapped = pm.minimized_group_icons();
        assert_eq!(wrapped[0].icon_rect.y, wrapped[1].icon_rect.y);
        assert_eq!(
            wrapped[0].icon_rect.y - wrapped[2].icon_rect.y,
            PROGMAN_WIN30_ICON_CELL_H_PX
        );
        assert_eq!(wrapped[2].icon_rect.x, wrapped[0].icon_rect.x);

        // Resizing back wider and calling Arrange Icons reflows cleanly to a single row
        pm.set_mdi_client(client_620x420());
        pm.window_arrange_icons();
        let reflowed = pm.minimized_group_icons();
        assert_eq!(reflowed[0].icon_rect.y, reflowed[2].icon_rect.y);
        assert_eq!(reflowed[2].icon_rect.x - reflowed[1].icon_rect.x, 75);
    }
}
