//! Windows NT 3.1 `PROGMAN.EXE` (Build 528) 32-bit MDI Program Manager port.
//!
//! Direct 1:1 Rust port of `c_ref/progman_nt31.c` modeling:
//! - Authentic NT 3.1 `18px` caption bar, `3px` resizable MDI child borders,
//!   `19px` menu bar (`File`, `Options`, `Window`, `Help`), and classic
//!   `#000080` active caption / `#C0C0C0` MDI workspace palette.
//! - Windows NT 3.1 Common vs Personal program groups (`Main`, `Accessories`,
//!   `Administrative Tools`, `Games`, `StartUp`) with distinct Common-group
//!   icon badges.
//! - Multi-group MDI dragging, resizing, z-order focus, minimize-to-icon
//!   parking along the bottom of the MDI client area, restore, and maximize.
//! - `Window -> Cascade`, `Window -> Tile`, `Window -> Arrange Icons`,
//!   `File -> Logoff` / `File -> Shutdown`, and program item launching.

#![forbid(unsafe_code)]

pub const PROGMAN_NT31_CAPTION_HEIGHT_PX: i32 = 18;
pub const PROGMAN_NT31_BORDER_WIDTH_PX: i32 = 3;
pub const PROGMAN_NT31_MENUBAR_HEIGHT_PX: i32 = 19;
pub const PROGMAN_NT31_CASCADE_STEP_PX: i32 = 21;
pub const PROGMAN_NT31_MIN_GROUP_WIDTH_PX: i32 = 120;
pub const PROGMAN_NT31_MIN_GROUP_HEIGHT_PX: i32 = 80;
pub const PROGMAN_NT31_ICON_CELL_WIDTH_PX: i32 = 75;
pub const PROGMAN_NT31_ICON_CELL_HEIGHT_PX: i32 = 64;
pub const PROGMAN_NT31_MINIMIZED_ICON_TILE_PX: i32 = 32;
pub const PROGMAN_NT31_MINIMIZED_ICON_W_PX: i32 = 75;
pub const PROGMAN_NT31_MINIMIZED_ICON_H_PX: i32 = 64;
pub const PROGMAN_NT31_MINIMIZED_LABEL_H_PX: i32 = 18;
pub const PROGMAN_NT31_MINI_GRID_ROWS: u8 = 2;
pub const PROGMAN_NT31_MINI_GRID_COLS: u8 = 3;

/// Classic Windows NT 3.1 palette in `0xAABBGGRR` format.
pub const PROGMAN_NT31_ACTIVE_CAPTION_BGRA: u32 = 0xFF80_0000; // #000080
pub const PROGMAN_NT31_INACTIVE_CAPTION_BGRA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const PROGMAN_NT31_MDI_WORKSPACE_BGRA: u32 = 0xFFC0_C0C0; // #C0C0C0
pub const PROGMAN_NT31_GROUP_BG_BGRA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const PROGMAN_NT31_COMMON_BADGE_BGRA: u32 = 0xFF80_8000; // #008080
pub const PROGMAN_NT31_PERSONAL_BADGE_BGRA: u32 = 0xFF80_0000; // #000080

pub const PROGMAN_NT31_MENU_BAR: &[&str] = &["File", "Options", "Window", "Help"];
pub const PROGMAN_NT31_FILE_MENU: &[&str] = &[
    "New...",
    "Open",
    "Move...",
    "Copy...",
    "Delete",
    "Properties...",
    "Run...",
    "Logoff...",
    "Shutdown...",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt31GroupScope {
    Personal,
    Common,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt31GroupState {
    Normal,
    Minimized,
    Maximized,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt31SessionAction {
    None,
    Logoff,
    Shutdown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct ProgmanNt31Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl ProgmanNt31Rect {
    #[inline]
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[inline]
    pub const fn right(self) -> i32 {
        self.x + self.width
    }

    #[inline]
    pub const fn bottom(self) -> i32 {
        self.y + self.height
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanNt31Metrics {
    pub caption_height: i32,
    pub border_width: i32,
    pub menubar_height: i32,
    pub cascade_step: i32,
    pub min_group_width: i32,
    pub min_group_height: i32,
    pub icon_cell_width: i32,
    pub icon_cell_height: i32,
    pub active_caption_bgra: u32,
    pub inactive_caption_bgra: u32,
    pub mdi_workspace_bgra: u32,
    pub common_badge_bgra: u32,
    pub personal_badge_bgra: u32,
}

impl Default for ProgmanNt31Metrics {
    fn default() -> Self {
        progman_nt31_default_metrics()
    }
}

pub const fn progman_nt31_default_metrics() -> ProgmanNt31Metrics {
    ProgmanNt31Metrics {
        caption_height: PROGMAN_NT31_CAPTION_HEIGHT_PX,
        border_width: PROGMAN_NT31_BORDER_WIDTH_PX,
        menubar_height: PROGMAN_NT31_MENUBAR_HEIGHT_PX,
        cascade_step: PROGMAN_NT31_CASCADE_STEP_PX,
        min_group_width: PROGMAN_NT31_MIN_GROUP_WIDTH_PX,
        min_group_height: PROGMAN_NT31_MIN_GROUP_HEIGHT_PX,
        icon_cell_width: PROGMAN_NT31_ICON_CELL_WIDTH_PX,
        icon_cell_height: PROGMAN_NT31_ICON_CELL_HEIGHT_PX,
        active_caption_bgra: PROGMAN_NT31_ACTIVE_CAPTION_BGRA,
        inactive_caption_bgra: PROGMAN_NT31_INACTIVE_CAPTION_BGRA,
        mdi_workspace_bgra: PROGMAN_NT31_MDI_WORKSPACE_BGRA,
        common_badge_bgra: PROGMAN_NT31_COMMON_BADGE_BGRA,
        personal_badge_bgra: PROGMAN_NT31_PERSONAL_BADGE_BGRA,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt31Item {
    pub item_id: u32,
    pub title: String,
    pub command: String,
    pub working_dir: String,
    pub x: i32,
    pub y: i32,
}

impl ProgmanNt31Item {
    pub fn new(item_id: u32, title: &str, command: &str, working_dir: &str) -> Self {
        Self {
            item_id,
            title: title.to_string(),
            command: command.to_string(),
            working_dir: working_dir.to_string(),
            x: 0,
            y: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt31Group {
    pub group_id: u32,
    pub title: String,
    pub scope: ProgmanNt31GroupScope,
    pub state: ProgmanNt31GroupState,
    pub rect: ProgmanNt31Rect,
    pub restore_rect: ProgmanNt31Rect,
    pub icon_x: i32,
    pub icon_y: i32,
    pub z_order: i32,
    pub active: bool,
    pub items: Vec<ProgmanNt31Item>,
}

impl ProgmanNt31Group {
    pub fn new(
        group_id: u32,
        title: &str,
        scope: ProgmanNt31GroupScope,
        rect: ProgmanNt31Rect,
    ) -> Self {
        Self {
            group_id,
            title: title.to_string(),
            scope,
            state: ProgmanNt31GroupState::Normal,
            rect,
            restore_rect: rect,
            icon_x: 0,
            icon_y: 0,
            z_order: 0,
            active: false,
            items: Vec::new(),
        }
    }

    #[inline]
    pub const fn has_common_badge(&self) -> bool {
        matches!(self.scope, ProgmanNt31GroupScope::Common)
    }

    #[inline]
    pub const fn badge_color_bgra(&self) -> u32 {
        match self.scope {
            ProgmanNt31GroupScope::Common => PROGMAN_NT31_COMMON_BADGE_BGRA,
            ProgmanNt31GroupScope::Personal => PROGMAN_NT31_PERSONAL_BADGE_BGRA,
        }
    }

    pub fn display_title(&self) -> String {
        match self.scope {
            ProgmanNt31GroupScope::Common => format!("{} (Common)", self.title),
            ProgmanNt31GroupScope::Personal => self.title.clone(),
        }
    }
}

/// Uniform geometry for a minimized/closed Program Manager group icon along the
/// bottom of the MDI client area (32x32 mini-window tile with blue titlebar +
/// 2x3 item squares, 75px horizontal spacing, centered label underneath).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt31MinimizedIconLayout {
    pub group_id: u32,
    pub label: String,
    pub cell_rect: ProgmanNt31Rect,
    pub icon_tile_rect: ProgmanNt31Rect,
    pub label_rect: ProgmanNt31Rect,
    pub mini_titlebar_bgra: u32,
    pub mini_grid_rows: u8,
    pub mini_grid_cols: u8,
    pub has_common_badge: bool,
    pub badge_color_bgra: u32,
    pub selected: bool,
    pub selection_highlight_bgra: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanNt31DragSession {
    pub group_id: u32,
    pub origin_rect: ProgmanNt31Rect,
    pub pointer_offset_x: i32,
    pub pointer_offset_y: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt31LaunchResult {
    pub group_id: u32,
    pub item_id: u32,
    pub title: String,
    pub command: String,
    pub working_dir: String,
    pub progman_minimized_on_use: bool,
}

#[inline]
fn isqrt_i32(n: i32) -> i32 {
    if n <= 0 {
        return 0;
    }
    let mut r = 1;
    while (r + 1) * (r + 1) <= n {
        r += 1;
    }
    r
}

pub fn progman_nt31_clamp_drag_rect(
    proposed: ProgmanNt31Rect,
    client_area: ProgmanNt31Rect,
) -> ProgmanNt31Rect {
    let min_x = client_area.x;
    let min_y = client_area.y;
    let max_x = (client_area.right() - PROGMAN_NT31_MIN_GROUP_WIDTH_PX / 2).max(min_x);
    let max_y = (client_area.bottom() - PROGMAN_NT31_CAPTION_HEIGHT_PX).max(min_y);
    ProgmanNt31Rect::new(
        proposed.x.clamp(min_x, max_x),
        proposed.y.clamp(min_y, max_y),
        proposed.width,
        proposed.height,
    )
}

/// Windows NT 3.1 `PROGMAN.EXE` 32-bit MDI Program Manager state machine.
#[derive(Clone, Debug)]
pub struct ProgmanNt31Shell {
    client_area: ProgmanNt31Rect,
    metrics: ProgmanNt31Metrics,
    groups: Vec<ProgmanNt31Group>,
    active_drag: Option<ProgmanNt31DragSession>,
    auto_arrange: bool,
    minimize_on_use: bool,
    save_settings_on_exit: bool,
    shell_minimized: bool,
    pending_session_action: ProgmanNt31SessionAction,
    next_z_order: i32,
}

impl ProgmanNt31Shell {
    pub fn new(client_area: ProgmanNt31Rect) -> Self {
        let mut shell = Self {
            client_area,
            metrics: progman_nt31_default_metrics(),
            groups: Vec::new(),
            active_drag: None,
            auto_arrange: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
            shell_minimized: false,
            pending_session_action: ProgmanNt31SessionAction::None,
            next_z_order: 1,
        };
        shell.populate_default_nt31_groups();
        shell
    }

    fn populate_default_nt31_groups(&mut self) {
        let mut main_grp = ProgmanNt31Group::new(
            1,
            "Main",
            ProgmanNt31GroupScope::Personal,
            ProgmanNt31Rect::new(8, 8, 340, 200),
        );
        main_grp.items = vec![
            ProgmanNt31Item::new(101, "File Manager", "WINFILE.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(102, "Control Panel", "CONTROL.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(103, "Print Manager", "PRINTMAN.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(104, "Command Prompt", "CMD.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(105, "Windows NT Setup", "SETUP.EXE", "C:\\WINNT"),
        ];

        let mut acc_grp = ProgmanNt31Group::new(
            2,
            "Accessories",
            ProgmanNt31GroupScope::Personal,
            ProgmanNt31Rect::new(36, 36, 320, 190),
        );
        acc_grp.items = vec![
            ProgmanNt31Item::new(201, "Write", "WRITE.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(202, "Paintbrush", "PBRUSH.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(203, "Notepad", "NOTEPAD.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(204, "Calculator", "CALC.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(205, "Clock", "CLOCK.EXE", "C:\\WINNT"),
        ];

        let mut admin_grp = ProgmanNt31Group::new(
            3,
            "Administrative Tools",
            ProgmanNt31GroupScope::Common,
            ProgmanNt31Rect::new(64, 64, 340, 190),
        );
        admin_grp.items = vec![
            ProgmanNt31Item::new(301, "User Manager", "MUSRMGR.EXE", "C:\\WINNT\\SYSTEM32"),
            ProgmanNt31Item::new(302, "Disk Administrator", "WINDISK.EXE", "C:\\WINNT\\SYSTEM32"),
            ProgmanNt31Item::new(303, "Event Viewer", "EVENTVWR.EXE", "C:\\WINNT\\SYSTEM32"),
            ProgmanNt31Item::new(304, "Performance Monitor", "PERFMON.EXE", "C:\\WINNT\\SYSTEM32"),
        ];

        let mut games_grp = ProgmanNt31Group::new(
            4,
            "Games",
            ProgmanNt31GroupScope::Common,
            ProgmanNt31Rect::new(92, 92, 260, 160),
        );
        games_grp.items = vec![
            ProgmanNt31Item::new(401, "Solitaire", "SOL.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(402, "Minesweeper", "WINMINE.EXE", "C:\\WINNT"),
            ProgmanNt31Item::new(403, "FreeCell", "FREECELL.EXE", "C:\\WINNT"),
        ];

        let startup_grp = ProgmanNt31Group::new(
            5,
            "StartUp",
            ProgmanNt31GroupScope::Personal,
            ProgmanNt31Rect::new(120, 120, 240, 140),
        );

        for g in [main_grp, acc_grp, admin_grp, games_grp, startup_grp] {
            self.add_group(g);
        }
        self.focus_group(1);
        self.arrange_all_group_items();
    }

    #[inline]
    pub const fn metrics(&self) -> &ProgmanNt31Metrics {
        &self.metrics
    }

    #[inline]
    pub const fn client_area(&self) -> ProgmanNt31Rect {
        self.client_area
    }

    pub fn menu_bar_items(&self) -> &'static [&'static str] {
        PROGMAN_NT31_MENU_BAR
    }

    pub fn file_menu_items(&self) -> &'static [&'static str] {
        PROGMAN_NT31_FILE_MENU
    }

    pub fn groups(&self) -> &[ProgmanNt31Group] {
        &self.groups
    }

    pub fn group(&self, group_id: u32) -> Option<&ProgmanNt31Group> {
        self.groups.iter().find(|g| g.group_id == group_id)
    }

    pub fn group_mut(&mut self, group_id: u32) -> Option<&mut ProgmanNt31Group> {
        self.groups.iter_mut().find(|g| g.group_id == group_id)
    }

    pub fn common_groups(&self) -> Vec<&ProgmanNt31Group> {
        self.groups
            .iter()
            .filter(|g| g.scope == ProgmanNt31GroupScope::Common)
            .collect()
    }

    pub fn personal_groups(&self) -> Vec<&ProgmanNt31Group> {
        self.groups
            .iter()
            .filter(|g| g.scope == ProgmanNt31GroupScope::Personal)
            .collect()
    }

    pub fn add_group(&mut self, mut group: ProgmanNt31Group) {
        group.z_order = self.next_z_order;
        self.next_z_order += 1;
        self.groups.push(group);
    }

    pub fn focus_group(&mut self, group_id: u32) -> bool {
        let mut found = false;
        let z = self.next_z_order;
        for g in &mut self.groups {
            if g.group_id == group_id {
                g.active = true;
                g.z_order = z;
                found = true;
            } else {
                g.active = false;
            }
        }
        if found {
            self.next_z_order += 1;
        }
        found
    }

    pub fn active_group(&self) -> Option<&ProgmanNt31Group> {
        self.groups.iter().find(|g| g.active)
    }

    pub fn begin_group_drag(&mut self, group_id: u32, pointer_x: i32, pointer_y: i32) -> bool {
        self.focus_group(group_id);
        let Some(g) = self.group(group_id).cloned() else {
            return false;
        };
        if g.state != ProgmanNt31GroupState::Normal {
            return false;
        }
        self.active_drag = Some(ProgmanNt31DragSession {
            group_id,
            origin_rect: g.rect,
            pointer_offset_x: pointer_x - g.rect.x,
            pointer_offset_y: pointer_y - g.rect.y,
        });
        true
    }

    pub fn update_group_drag(&mut self, pointer_x: i32, pointer_y: i32) -> Option<ProgmanNt31Rect> {
        let drag = self.active_drag?;
        let proposed = ProgmanNt31Rect::new(
            pointer_x - drag.pointer_offset_x,
            pointer_y - drag.pointer_offset_y,
            drag.origin_rect.width,
            drag.origin_rect.height,
        );
        let clamped = progman_nt31_clamp_drag_rect(proposed, self.client_area);
        if let Some(g) = self.group_mut(drag.group_id) {
            g.rect = clamped;
            g.restore_rect = clamped;
        }
        Some(clamped)
    }

    pub fn end_group_drag(&mut self, commit: bool) -> Option<ProgmanNt31Rect> {
        let drag = self.active_drag.take()?;
        let g = self.group_mut(drag.group_id)?;
        if !commit {
            g.rect = drag.origin_rect;
            g.restore_rect = drag.origin_rect;
        }
        Some(g.rect)
    }

    pub fn resize_group(&mut self, group_id: u32, new_width: i32, new_height: i32) -> Option<ProgmanNt31Rect> {
        let min_w = self.metrics.min_group_width;
        let min_h = self.metrics.min_group_height;
        let max_w = self.client_area.width.max(min_w);
        let max_h = self.client_area.height.max(min_h);
        let auto = self.auto_arrange;
        let g = self.group_mut(group_id)?;
        if g.state != ProgmanNt31GroupState::Normal {
            return None;
        }
        g.rect.width = new_width.clamp(min_w, max_w);
        g.rect.height = new_height.clamp(min_h, max_h);
        g.restore_rect = g.rect;
        let out = g.rect;
        if auto {
            self.arrange_group_items(group_id);
        }
        Some(out)
    }

    pub fn minimize_group(&mut self, group_id: u32) -> bool {
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        if g.state == ProgmanNt31GroupState::Normal {
            g.restore_rect = g.rect;
        }
        g.state = ProgmanNt31GroupState::Minimized;
        g.active = false;
        self.arrange_minimized_icons();
        true
    }

    pub fn maximize_group(&mut self, group_id: u32) -> bool {
        let area = self.client_area;
        self.focus_group(group_id);
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        if g.state == ProgmanNt31GroupState::Normal {
            g.restore_rect = g.rect;
        }
        g.state = ProgmanNt31GroupState::Maximized;
        g.rect = area;
        true
    }

    pub fn restore_group(&mut self, group_id: u32) -> bool {
        self.focus_group(group_id);
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        g.state = ProgmanNt31GroupState::Normal;
        g.rect = g.restore_rect;
        self.arrange_minimized_icons();
        true
    }

    /// `Window -> Cascade`: cascades all non-minimized MDI groups by 21px.
    pub fn cascade_groups(&mut self) -> usize {
        let step = self.metrics.cascade_step;
        let area = self.client_area;
        let base_w = ((area.width * 3) / 4).max(self.metrics.min_group_width).min(area.width);
        let base_h = ((area.height * 3) / 4).max(self.metrics.min_group_height).min(area.height);
        let max_slots = ((area.width - base_w) / step)
            .min((area.height - base_h) / step)
            .max(1);

        let mut placed = 0usize;
        let mut slot = 0i32;
        for g in &mut self.groups {
            if g.state == ProgmanNt31GroupState::Minimized {
                continue;
            }
            let off = (slot % (max_slots + 1)) * step;
            g.state = ProgmanNt31GroupState::Normal;
            g.rect = ProgmanNt31Rect::new(area.x + off, area.y + off, base_w, base_h);
            g.restore_rect = g.rect;
            g.z_order = (placed as i32) + 1;
            slot += 1;
            placed += 1;
        }
        if placed > 0 {
            self.next_z_order = (placed as i32) + 1;
        }
        placed
    }

    /// `Window -> Tile`: tiles all non-minimized MDI groups across the workspace.
    pub fn tile_groups(&mut self) -> usize {
        let eligible: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.state != ProgmanNt31GroupState::Minimized)
            .map(|(i, _)| i)
            .collect();
        if eligible.is_empty() {
            return 0;
        }
        let n = eligible.len() as i32;
        let rows = isqrt_i32(n).max(1);
        let base_cols = n / rows;
        let extra = n % rows;
        let area = self.client_area;

        let mut cursor = 0usize;
        let mut cur_y = area.y;
        for r in 0..rows {
            let row_h = if r == rows - 1 {
                area.bottom() - cur_y
            } else {
                area.height / rows
            };
            let cols = base_cols + if r >= rows - extra { 1 } else { 0 };
            let mut cur_x = area.x;
            for c in 0..cols {
                let col_w = if c == cols - 1 {
                    area.right() - cur_x
                } else {
                    area.width / cols
                };
                let idx = eligible[cursor];
                let g = &mut self.groups[idx];
                g.state = ProgmanNt31GroupState::Normal;
                g.rect = ProgmanNt31Rect::new(cur_x, cur_y, col_w, row_h);
                g.restore_rect = g.rect;
                cur_x += col_w;
                cursor += 1;
            }
            cur_y += row_h;
        }
        cursor
    }

    /// `Window -> Arrange Icons`: arranges items in the active group and parks
    /// minimized group icons along the bottom of the MDI workspace.
    pub fn arrange_icons(&mut self) -> usize {
        if let Some(active_id) = self.active_group().map(|g| g.group_id) {
            self.arrange_group_items(active_id);
        }
        self.arrange_minimized_icons()
    }

    pub fn arrange_minimized_icons(&mut self) -> usize {
        let per_row = (self.client_area.width / PROGMAN_NT31_MINIMIZED_ICON_W_PX).max(1);
        let mut parked = 0usize;
        for g in &mut self.groups {
            if g.state != ProgmanNt31GroupState::Minimized {
                continue;
            }
            let col = (parked as i32) % per_row;
            let row = (parked as i32) / per_row;
            g.icon_x = self.client_area.x + col * PROGMAN_NT31_MINIMIZED_ICON_W_PX;
            g.icon_y = self.client_area.bottom() - (row + 1) * PROGMAN_NT31_MINIMIZED_ICON_H_PX;
            parked += 1;
        }
        parked
    }

    /// Returns the uniform 32x32 icon tile, 75px cell, centered label, and
    /// Common/Personal badge layout for every minimized/closed MDI group icon.
    pub fn minimized_icon_layouts(&self) -> Vec<ProgmanNt31MinimizedIconLayout> {
        let tile_off_x = (PROGMAN_NT31_MINIMIZED_ICON_W_PX - PROGMAN_NT31_MINIMIZED_ICON_TILE_PX) / 2;
        self.groups
            .iter()
            .filter(|g| g.state == ProgmanNt31GroupState::Minimized)
            .map(|g| {
                let cell_rect = ProgmanNt31Rect::new(
                    g.icon_x,
                    g.icon_y,
                    PROGMAN_NT31_MINIMIZED_ICON_W_PX,
                    PROGMAN_NT31_MINIMIZED_ICON_H_PX,
                );
                let icon_tile_rect = ProgmanNt31Rect::new(
                    g.icon_x + tile_off_x,
                    g.icon_y + 4,
                    PROGMAN_NT31_MINIMIZED_ICON_TILE_PX,
                    PROGMAN_NT31_MINIMIZED_ICON_TILE_PX,
                );
                let label_rect = ProgmanNt31Rect::new(
                    g.icon_x + 2,
                    icon_tile_rect.bottom() + 4,
                    PROGMAN_NT31_MINIMIZED_ICON_W_PX - 4,
                    PROGMAN_NT31_MINIMIZED_LABEL_H_PX,
                );
                ProgmanNt31MinimizedIconLayout {
                    group_id: g.group_id,
                    label: g.display_title(),
                    cell_rect,
                    icon_tile_rect,
                    label_rect,
                    mini_titlebar_bgra: self.metrics.active_caption_bgra,
                    mini_grid_rows: PROGMAN_NT31_MINI_GRID_ROWS,
                    mini_grid_cols: PROGMAN_NT31_MINI_GRID_COLS,
                    has_common_badge: g.has_common_badge(),
                    badge_color_bgra: g.badge_color_bgra(),
                    selected: g.active,
                    selection_highlight_bgra: self.metrics.active_caption_bgra,
                }
            })
            .collect()
    }

    fn arrange_all_group_items(&mut self) {
        let ids: Vec<u32> = self.groups.iter().map(|g| g.group_id).collect();
        for id in ids {
            self.arrange_group_items(id);
        }
    }

    pub fn arrange_group_items(&mut self, group_id: u32) -> usize {
        let cell_w = self.metrics.icon_cell_width;
        let cell_h = self.metrics.icon_cell_height;
        let Some(g) = self.group_mut(group_id) else {
            return 0;
        };
        let usable_w = (g.rect.width - 2 * PROGMAN_NT31_BORDER_WIDTH_PX).max(cell_w);
        let cols = (usable_w / cell_w).max(1);
        for (i, item) in g.items.iter_mut().enumerate() {
            let col = (i as i32) % cols;
            let row = (i as i32) / cols;
            item.x = col * cell_w + 8;
            item.y = row * cell_h + 8;
        }
        g.items.len()
    }

    pub fn set_minimize_on_use(&mut self, enabled: bool) {
        self.minimize_on_use = enabled;
    }

    pub fn set_auto_arrange(&mut self, enabled: bool) {
        self.auto_arrange = enabled;
    }

    pub fn set_save_settings_on_exit(&mut self, enabled: bool) {
        self.save_settings_on_exit = enabled;
    }

    #[inline]
    pub const fn is_shell_minimized(&self) -> bool {
        self.shell_minimized
    }

    #[inline]
    pub const fn save_settings_on_exit(&self) -> bool {
        self.save_settings_on_exit
    }

    pub fn launch_item(&mut self, group_id: u32, item_id: u32) -> Option<ProgmanNt31LaunchResult> {
        let item = self
            .group(group_id)?
            .items
            .iter()
            .find(|it| it.item_id == item_id)?
            .clone();
        if self.minimize_on_use {
            self.shell_minimized = true;
        }
        Some(ProgmanNt31LaunchResult {
            group_id,
            item_id: item.item_id,
            title: item.title,
            command: item.command,
            working_dir: item.working_dir,
            progman_minimized_on_use: self.minimize_on_use,
        })
    }

    /// `File -> Logoff...` (Windows NT 3.1 multi-user session logoff).
    pub fn file_logoff(&mut self) -> ProgmanNt31SessionAction {
        self.pending_session_action = ProgmanNt31SessionAction::Logoff;
        self.pending_session_action
    }

    /// `File -> Shutdown...` (Windows NT 3.1 clean system shutdown).
    pub fn file_shutdown(&mut self) -> ProgmanNt31SessionAction {
        self.pending_session_action = ProgmanNt31SessionAction::Shutdown;
        self.pending_session_action
    }

    #[inline]
    pub const fn pending_session_action(&self) -> ProgmanNt31SessionAction {
        self.pending_session_action
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace_640x440() -> ProgmanNt31Rect {
        ProgmanNt31Rect::new(0, 0, 640, 440)
    }

    #[test]
    fn nt31_metrics_and_common_vs_personal_groups_with_distinct_badge() {
        let shell = ProgmanNt31Shell::new(workspace_640x440());
        assert_eq!(shell.metrics().caption_height, 18);
        assert_eq!(shell.metrics().border_width, 3);
        assert_eq!(shell.metrics().menubar_height, 19);
        assert_eq!(shell.menu_bar_items(), PROGMAN_NT31_MENU_BAR);
        assert!(shell.file_menu_items().contains(&"Logoff..."));
        assert!(shell.file_menu_items().contains(&"Shutdown..."));

        let common = shell.common_groups();
        let personal = shell.personal_groups();
        assert_eq!(common.len(), 2); // Administrative Tools, Games
        assert_eq!(personal.len(), 3); // Main, Accessories, StartUp

        let admin = shell.group(3).unwrap();
        let main = shell.group(1).unwrap();
        assert!(admin.has_common_badge());
        assert!(!main.has_common_badge());
        assert_ne!(admin.badge_color_bgra(), main.badge_color_bgra());
        assert_eq!(admin.display_title(), "Administrative Tools (Common)");
        assert_eq!(main.display_title(), "Main");
    }

    #[test]
    fn multi_group_mdi_dragging_resizing_and_z_order_focus() {
        let mut shell = ProgmanNt31Shell::new(workspace_640x440());

        // Drag Main (group 1) to (120, 40).
        assert!(shell.begin_group_drag(1, 20, 16));
        let r1 = shell.update_group_drag(132, 48).unwrap();
        assert_eq!(r1.x, 120);
        assert_eq!(r1.y, 40);
        assert_eq!(shell.end_group_drag(true), Some(r1));

        // Drag Administrative Tools (group 3) independently to (200, 90) and verify z-order.
        let z_before = shell.group(1).unwrap().z_order;
        assert!(shell.begin_group_drag(3, 74, 74));
        let r3 = shell.update_group_drag(210, 100).unwrap();
        assert_eq!(r3.x, 200);
        assert_eq!(r3.y, 90);
        shell.end_group_drag(true);
        assert!(shell.group(3).unwrap().active);
        assert!(!shell.group(1).unwrap().active);
        assert!(shell.group(3).unwrap().z_order > z_before);

        // Resize Accessories (group 2) clamps against min dimensions (120x80).
        let resized = shell.resize_group(2, 50, 30).unwrap();
        assert_eq!(resized.width, PROGMAN_NT31_MIN_GROUP_WIDTH_PX);
        assert_eq!(resized.height, PROGMAN_NT31_MIN_GROUP_HEIGHT_PX);
    }

    #[test]
    fn window_cascade_tile_and_arrange_icons() {
        let mut shell = ProgmanNt31Shell::new(workspace_640x440());
        assert_eq!(shell.cascade_groups(), 5);
        assert_eq!(shell.group(1).unwrap().rect.x, 0);
        assert_eq!(shell.group(2).unwrap().rect.x, 21);
        assert_eq!(shell.group(3).unwrap().rect.x, 42);

        // Minimize StartUp (5) so 4 open groups tile into an exact 2x2 grid.
        assert!(shell.minimize_group(5));
        assert_eq!(shell.tile_groups(), 4);
        assert_eq!(shell.group(1).unwrap().rect, ProgmanNt31Rect::new(0, 0, 320, 220));
        assert_eq!(shell.group(2).unwrap().rect, ProgmanNt31Rect::new(320, 0, 320, 220));
        assert_eq!(shell.group(3).unwrap().rect, ProgmanNt31Rect::new(0, 220, 320, 220));
        assert_eq!(shell.group(4).unwrap().rect, ProgmanNt31Rect::new(320, 220, 320, 220));
    }

    #[test]
    fn minimize_to_icon_restore_maximize_and_session_actions() {
        let mut shell = ProgmanNt31Shell::new(workspace_640x440());
        let orig_admin = shell.group(3).unwrap().rect;

        // Minimize both Main (personal) and Administrative Tools (common) to bottom icons.
        assert!(shell.minimize_group(1));
        assert!(shell.minimize_group(3));
        assert_eq!(shell.arrange_icons(), 2);

        let min_main = shell.group(1).unwrap();
        let min_admin = shell.group(3).unwrap();
        assert_eq!(min_main.state, ProgmanNt31GroupState::Minimized);
        assert_eq!(min_main.icon_x, 0);
        assert_eq!(min_main.icon_y, 440 - PROGMAN_NT31_MINIMIZED_ICON_H_PX);
        assert_eq!(min_admin.icon_x, PROGMAN_NT31_MINIMIZED_ICON_W_PX);
        assert!(min_admin.has_common_badge());

        // Restore Administrative Tools recovers its original rect, then Maximize fills workspace.
        assert!(shell.restore_group(3));
        assert_eq!(shell.group(3).unwrap().state, ProgmanNt31GroupState::Normal);
        assert_eq!(shell.group(3).unwrap().rect, orig_admin);

        assert!(shell.maximize_group(3));
        assert_eq!(shell.group(3).unwrap().state, ProgmanNt31GroupState::Maximized);
        assert_eq!(shell.group(3).unwrap().rect, workspace_640x440());

        // Launch item with minimize_on_use enabled, plus File -> Logoff / Shutdown.
        shell.set_minimize_on_use(true);
        let launched = shell.launch_item(3, 301).unwrap();
        assert_eq!(launched.command, "MUSRMGR.EXE");
        assert!(launched.progman_minimized_on_use);
        assert!(shell.is_shell_minimized());

        assert_eq!(shell.file_logoff(), ProgmanNt31SessionAction::Logoff);
        assert_eq!(shell.file_shutdown(), ProgmanNt31SessionAction::Shutdown);
        assert_eq!(shell.pending_session_action(), ProgmanNt31SessionAction::Shutdown);
    }

    #[test]
    fn uniform_minimized_group_icons_32x32_75px_spacing_and_upward_wrap() {
        // Narrow 180px MDI client fits 2 icons per row (2 * 75 = 150 <= 180), wrapping row 2 upward.
        let mut shell = ProgmanNt31Shell::new(ProgmanNt31Rect::new(0, 0, 180, 300));
        assert!(shell.minimize_group(1));
        assert!(shell.minimize_group(2));
        assert!(shell.minimize_group(3));
        assert_eq!(shell.arrange_icons(), 3);

        let layouts = shell.minimized_icon_layouts();
        assert_eq!(layouts.len(), 3);
        for l in &layouts {
            assert_eq!(l.icon_tile_rect.width, 32);
            assert_eq!(l.icon_tile_rect.height, 32);
            assert_eq!(l.cell_rect.width, 75);
            assert_eq!(l.cell_rect.height, 64);
            assert_eq!(l.mini_grid_rows, 2);
            assert_eq!(l.mini_grid_cols, 3);
            assert_eq!(l.mini_titlebar_bgra, PROGMAN_NT31_ACTIVE_CAPTION_BGRA);
        }
        // Row 0 bottom-aligned: x = 0, x = 75, y = 300 - 64 = 236.
        assert_eq!(layouts[0].cell_rect.x, 0);
        assert_eq!(layouts[0].cell_rect.y, 236);
        assert_eq!(layouts[1].cell_rect.x, 75);
        assert_eq!(layouts[1].cell_rect.y, 236);
        // Row 1 wraps cleanly upward: x = 0, y = 300 - 128 = 172 (zero overlap).
        assert_eq!(layouts[2].cell_rect.x, 0);
        assert_eq!(layouts[2].cell_rect.y, 172);
        assert!(layouts[2].has_common_badge);
    }
}
