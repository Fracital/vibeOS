//! Reassembled Windows NT 3.51 `progman.exe` (3.51.1057) 32-bit MDI Program
//! Manager port.
//!
//! Direct 1:1 Rust port of `c_ref/progman_nt351.c` modeling authentic Windows
//! NT 3.51 Program Manager:
//! - Six default MDI groups: `Main`, `Accessories`, `Administrative Tools`,
//!   `Games`, `StartUp`, and `Network Administration`.
//! - Common vs Personal group separation with distinct Common group icon badge.
//! - NT 3.51 `18px` caption bar and NewShell-ready 3D beveled MDI chrome.
//! - Full multi-group MDI dragging, resizing, z-order focus, minimize-to-icon
//!   parking, restore, maximize, `Window -> Cascade` / `Tile` / `Arrange Icons`,
//!   `File -> Logoff` / `Shutdown`, and program item launch.

#![forbid(unsafe_code)]

// ---------------------------------------------------------------------------
// Authentic Windows NT 3.51 PROGMAN.EXE constants (1:1 with progman_nt351.c)
// ---------------------------------------------------------------------------

pub const PROGMAN_NT351_CAPTION_HEIGHT_PX: i32 = 18;
pub const PROGMAN_NT351_MENU_BAR_HEIGHT_PX: i32 = 19;
pub const PROGMAN_NT351_MDI_BORDER_PX: i32 = 3;
pub const PROGMAN_NT351_CAPTION_BTN_SIZE_PX: i32 = 18;
pub const PROGMAN_NT351_MIN_GROUP_WIDTH_PX: i32 = 140;
pub const PROGMAN_NT351_MIN_GROUP_HEIGHT_PX: i32 = 100;
pub const PROGMAN_NT351_ICON_CELL_WIDTH_PX: i32 = 75;
pub const PROGMAN_NT351_ICON_CELL_HEIGHT_PX: i32 = 64;
pub const PROGMAN_NT351_MINIMIZED_ICON_TILE_PX: i32 = 32;
pub const PROGMAN_NT351_MINIMIZED_ICON_W_PX: i32 = 75;
pub const PROGMAN_NT351_MINIMIZED_ICON_H_PX: i32 = 56;
pub const PROGMAN_NT351_MINIMIZED_LABEL_H_PX: i32 = 16;
pub const PROGMAN_NT351_MINIMIZED_LABEL_GAP_PX: i32 = 4;
pub const PROGMAN_NT351_CASCADE_STEP_X_PX: i32 = 22;
pub const PROGMAN_NT351_CASCADE_STEP_Y_PX: i32 = 22;

pub const PROGMAN_NT351_ACTIVE_CAPTION_BGRA: u32 = 0xFF80_0000;
pub const PROGMAN_NT351_INACTIVE_CAPTION_BGRA: u32 = 0xFF80_8080;
pub const PROGMAN_NT351_MDI_WORKSPACE_BGRA: u32 = 0xFFC0_C0C0;
pub const PROGMAN_NT351_GROUP_CLIENT_BGRA: u32 = 0xFFFF_FFFF;
pub const PROGMAN_NT351_COMMON_BADGE_BGRA: u32 = 0xFF80_8000;

pub const IDM_NEW: u16 = 101;
pub const IDM_OPEN: u16 = 102;
pub const IDM_MOVE: u16 = 103;
pub const IDM_COPY: u16 = 104;
pub const IDM_DELETE: u16 = 105;
pub const IDM_PROPS: u16 = 106;
pub const IDM_RUN: u16 = 107;
pub const IDM_EXIT: u16 = 108;
pub const IDM_SHUTDOWN: u16 = 111;
pub const IDM_LOGOFF: u16 = 112;
pub const IDM_CASCADE: u16 = 401;
pub const IDM_TILE: u16 = 402;
pub const IDM_ARRANGEICONS: u16 = 403;

// ---------------------------------------------------------------------------
// Core geometry and domain structures
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct ProgmanNt351Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl ProgmanNt351Rect {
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt351GroupScope {
    Personal = 0,
    Common = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt351WindowState {
    Normal = 0,
    Minimized = 1,
    Maximized = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt351SessionAction {
    Active = 0,
    LogoffRequested = 1,
    ShutdownRequested = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt351FileCommand {
    New,
    Open,
    Move,
    Copy,
    Delete,
    Properties,
    Run,
    Logoff,
    Shutdown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgmanNt351WindowCommand {
    Cascade,
    Tile,
    ArrangeIcons,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanNt351Metrics {
    pub caption_height: i32,
    pub menu_bar_height: i32,
    pub mdi_border_width: i32,
    pub caption_btn_size: i32,
    pub min_group_width: i32,
    pub min_group_height: i32,
    pub icon_cell_width: i32,
    pub icon_cell_height: i32,
    pub cascade_step_x: i32,
    pub cascade_step_y: i32,
    pub active_caption_bgra: u32,
    pub inactive_caption_bgra: u32,
    pub workspace_bgra: u32,
    pub common_badge_bgra: u32,
    pub newshell_3d_bevels: bool,
}

impl Default for ProgmanNt351Metrics {
    fn default() -> Self {
        progman_nt351_default_metrics()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt351Item {
    pub id: u32,
    pub title: String,
    pub command_line: String,
    pub working_dir: String,
    pub icon_index: u16,
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt351Group {
    pub id: u32,
    pub title: String,
    pub scope: ProgmanNt351GroupScope,
    pub state: ProgmanNt351WindowState,
    pub rect: ProgmanNt351Rect,
    pub restore_rect: ProgmanNt351Rect,
    pub icon_x: i32,
    pub icon_y: i32,
    pub z_order: i32,
    pub active: bool,
    pub items: Vec<ProgmanNt351Item>,
}

impl ProgmanNt351Group {
    pub const fn is_common(&self) -> bool {
        matches!(self.scope, ProgmanNt351GroupScope::Common)
    }

    pub const fn has_common_badge(&self) -> bool {
        self.is_common()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanNt351DragSession {
    pub group_id: u32,
    pub anchor_x: i32,
    pub anchor_y: i32,
    pub origin_x: i32,
    pub origin_y: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanNt351MinimizedIconLayout {
    pub group_id: u32,
    /// Uniform 75px-wide cell parked bottom-aligned inside the MDI client.
    pub cell_rect: ProgmanNt351Rect,
    /// Uniform 32x32 classic mini-window icon tile (blue titlebar + 2x3 item squares).
    pub tile_rect: ProgmanNt351Rect,
    /// Centered label strip underneath the 32x32 tile.
    pub label_rect: ProgmanNt351Rect,
    /// Distinct NT Common group badge indicator.
    pub has_common_badge: bool,
    /// Uniform selection highlight state.
    pub selected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanNt351LaunchRecord {
    pub group_id: u32,
    pub group_title: String,
    pub scope: ProgmanNt351GroupScope,
    pub item_id: u32,
    pub item_title: String,
    pub command_line: String,
    pub working_dir: String,
}

// ---------------------------------------------------------------------------
// Direct 1:1 C reference port functions
// ---------------------------------------------------------------------------

pub const fn progman_nt351_default_metrics() -> ProgmanNt351Metrics {
    ProgmanNt351Metrics {
        caption_height: PROGMAN_NT351_CAPTION_HEIGHT_PX,
        menu_bar_height: PROGMAN_NT351_MENU_BAR_HEIGHT_PX,
        mdi_border_width: PROGMAN_NT351_MDI_BORDER_PX,
        caption_btn_size: PROGMAN_NT351_CAPTION_BTN_SIZE_PX,
        min_group_width: PROGMAN_NT351_MIN_GROUP_WIDTH_PX,
        min_group_height: PROGMAN_NT351_MIN_GROUP_HEIGHT_PX,
        icon_cell_width: PROGMAN_NT351_ICON_CELL_WIDTH_PX,
        icon_cell_height: PROGMAN_NT351_ICON_CELL_HEIGHT_PX,
        cascade_step_x: PROGMAN_NT351_CASCADE_STEP_X_PX,
        cascade_step_y: PROGMAN_NT351_CASCADE_STEP_Y_PX,
        active_caption_bgra: PROGMAN_NT351_ACTIVE_CAPTION_BGRA,
        inactive_caption_bgra: PROGMAN_NT351_INACTIVE_CAPTION_BGRA,
        workspace_bgra: PROGMAN_NT351_MDI_WORKSPACE_BGRA,
        common_badge_bgra: PROGMAN_NT351_COMMON_BADGE_BGRA,
        newshell_3d_bevels: true,
    }
}

pub const fn progman_nt351_clamp_drag_rect(
    candidate: ProgmanNt351Rect,
    client: ProgmanNt351Rect,
) -> ProgmanNt351Rect {
    let width = if candidate.width < PROGMAN_NT351_MIN_GROUP_WIDTH_PX {
        PROGMAN_NT351_MIN_GROUP_WIDTH_PX
    } else {
        candidate.width
    };
    let height = if candidate.height < PROGMAN_NT351_MIN_GROUP_HEIGHT_PX {
        PROGMAN_NT351_MIN_GROUP_HEIGHT_PX
    } else {
        candidate.height
    };

    let min_x = client.x - width + 48;
    let max_x = client.x + client.width - 48;
    let min_y = client.y;
    let raw_max_y = client.y + client.height - PROGMAN_NT351_CAPTION_HEIGHT_PX;
    let max_y = if raw_max_y < min_y { min_y } else { raw_max_y };

    let x = if candidate.x < min_x {
        min_x
    } else if candidate.x > max_x {
        max_x
    } else {
        candidate.x
    };
    let y = if candidate.y < min_y {
        min_y
    } else if candidate.y > max_y {
        max_y
    } else {
        candidate.y
    };

    ProgmanNt351Rect::new(x, y, width, height)
}

pub const fn progman_nt351_cascade_rect(client: ProgmanNt351Rect, idx: u32) -> ProgmanNt351Rect {
    let raw_w = (client.width * 3) / 5;
    let raw_h = (client.height * 3) / 5;
    let w = if raw_w < PROGMAN_NT351_MIN_GROUP_WIDTH_PX {
        PROGMAN_NT351_MIN_GROUP_WIDTH_PX
    } else {
        raw_w
    };
    let h = if raw_h < PROGMAN_NT351_MIN_GROUP_HEIGHT_PX {
        PROGMAN_NT351_MIN_GROUP_HEIGHT_PX
    } else {
        raw_h
    };

    let candidate = ProgmanNt351Rect::new(
        client.x + (idx as i32) * PROGMAN_NT351_CASCADE_STEP_X_PX,
        client.y + (idx as i32) * PROGMAN_NT351_CASCADE_STEP_Y_PX,
        w,
        h,
    );
    progman_nt351_clamp_drag_rect(candidate, client)
}

pub const fn progman_nt351_tile_rect(
    client: ProgmanNt351Rect,
    idx: u32,
    total: u32,
) -> ProgmanNt351Rect {
    if total == 0 {
        return client;
    }
    let mut cols: u32 = 1;
    while cols * cols < total {
        cols += 1;
    }
    let rows = (total + cols - 1) / cols;
    let col = idx % cols;
    let row = idx / cols;

    let cell_w = client.width / (cols as i32);
    let cell_h = client.height / (rows as i32);
    let x = client.x + (col as i32) * cell_w;
    let y = client.y + (row as i32) * cell_h;
    let w = if col + 1 == cols {
        client.x + client.width - x
    } else {
        cell_w
    };
    let h = if row + 1 == rows {
        client.y + client.height - y
    } else {
        cell_h
    };
    ProgmanNt351Rect::new(x, y, w, h)
}

pub const fn progman_nt351_minimized_icon_layout(
    client: ProgmanNt351Rect,
    group_id: u32,
    slot_index: u32,
    has_common_badge: bool,
    selected: bool,
) -> ProgmanNt351MinimizedIconLayout {
    let raw_per_row = client.width / PROGMAN_NT351_MINIMIZED_ICON_W_PX;
    let per_row = if raw_per_row < 1 { 1 } else { raw_per_row };
    let col = (slot_index as i32) % per_row;
    let row = (slot_index as i32) / per_row;
    let cell_x = client.x + col * PROGMAN_NT351_MINIMIZED_ICON_W_PX;
    let cell_y = client.y + client.height - (row + 1) * PROGMAN_NT351_MINIMIZED_ICON_H_PX;

    let tile_x =
        cell_x + (PROGMAN_NT351_MINIMIZED_ICON_W_PX - PROGMAN_NT351_MINIMIZED_ICON_TILE_PX) / 2;
    let tile_y = cell_y + 2;

    ProgmanNt351MinimizedIconLayout {
        group_id,
        cell_rect: ProgmanNt351Rect::new(
            cell_x,
            cell_y,
            PROGMAN_NT351_MINIMIZED_ICON_W_PX,
            PROGMAN_NT351_MINIMIZED_ICON_H_PX,
        ),
        tile_rect: ProgmanNt351Rect::new(
            tile_x,
            tile_y,
            PROGMAN_NT351_MINIMIZED_ICON_TILE_PX,
            PROGMAN_NT351_MINIMIZED_ICON_TILE_PX,
        ),
        label_rect: ProgmanNt351Rect::new(
            cell_x + 2,
            tile_y + PROGMAN_NT351_MINIMIZED_ICON_TILE_PX + PROGMAN_NT351_MINIMIZED_LABEL_GAP_PX,
            PROGMAN_NT351_MINIMIZED_ICON_W_PX - 4,
            PROGMAN_NT351_MINIMIZED_LABEL_H_PX,
        ),
        has_common_badge,
        selected,
    }
}

pub const fn progman_nt351_minimized_icon_pos(
    client: ProgmanNt351Rect,
    slot_index: u32,
) -> (i32, i32) {
    let layout = progman_nt351_minimized_icon_layout(client, 0, slot_index, false, false);
    (layout.cell_rect.x, layout.cell_rect.y)
}

// ---------------------------------------------------------------------------
// Stateful Windows NT 3.51 Program Manager (PROGMAN.EXE)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ProgmanNt351State {
    client_rect: ProgmanNt351Rect,
    metrics: ProgmanNt351Metrics,
    groups: Vec<ProgmanNt351Group>,
    next_group_id: u32,
    next_item_id: u32,
    next_z_order: i32,
    active_drag: Option<ProgmanNt351DragSession>,
    session_action: ProgmanNt351SessionAction,
    launch_log: Vec<ProgmanNt351LaunchRecord>,
}

impl ProgmanNt351State {
    pub fn new(client_rect: ProgmanNt351Rect) -> Self {
        let mut pm = Self {
            client_rect,
            metrics: progman_nt351_default_metrics(),
            groups: Vec::new(),
            next_group_id: 1,
            next_item_id: 1,
            next_z_order: 1,
            active_drag: None,
            session_action: ProgmanNt351SessionAction::Active,
            launch_log: Vec::new(),
        };
        pm.populate_default_nt351_groups();
        pm
    }

    pub const fn client_rect(&self) -> ProgmanNt351Rect {
        self.client_rect
    }

    pub const fn metrics(&self) -> ProgmanNt351Metrics {
        self.metrics
    }

    pub const fn session_action(&self) -> ProgmanNt351SessionAction {
        self.session_action
    }

    pub fn groups(&self) -> &[ProgmanNt351Group] {
        &self.groups
    }

    pub fn group(&self, group_id: u32) -> Option<&ProgmanNt351Group> {
        self.groups.iter().find(|g| g.id == group_id)
    }

    pub fn group_by_title(&self, title: &str) -> Option<&ProgmanNt351Group> {
        self.groups.iter().find(|g| g.title == title)
    }

    pub fn common_groups(&self) -> Vec<&ProgmanNt351Group> {
        self.groups.iter().filter(|g| g.is_common()).collect()
    }

    pub fn personal_groups(&self) -> Vec<&ProgmanNt351Group> {
        self.groups.iter().filter(|g| !g.is_common()).collect()
    }

    pub fn active_group(&self) -> Option<&ProgmanNt351Group> {
        self.groups.iter().find(|g| g.active)
    }

    /// Returns groups sorted from back-most to front-most by `z_order`.
    pub fn z_ordered_groups(&self) -> Vec<&ProgmanNt351Group> {
        let mut refs: Vec<&ProgmanNt351Group> = self.groups.iter().collect();
        refs.sort_by_key(|g| g.z_order);
        refs
    }

    pub fn add_group(
        &mut self,
        title: impl Into<String>,
        scope: ProgmanNt351GroupScope,
        rect: ProgmanNt351Rect,
    ) -> u32 {
        let id = self.next_group_id;
        self.next_group_id += 1;
        let clamped = progman_nt351_clamp_drag_rect(rect, self.client_rect);
        let z = self.next_z_order;
        self.next_z_order += 1;

        for g in &mut self.groups {
            g.active = false;
        }
        self.groups.push(ProgmanNt351Group {
            id,
            title: title.into(),
            scope,
            state: ProgmanNt351WindowState::Normal,
            rect: clamped,
            restore_rect: clamped,
            icon_x: 0,
            icon_y: 0,
            z_order: z,
            active: true,
            items: Vec::new(),
        });
        id
    }

    pub fn add_item(
        &mut self,
        group_id: u32,
        title: impl Into<String>,
        command_line: impl Into<String>,
        working_dir: impl Into<String>,
        icon_index: u16,
    ) -> Option<u32> {
        let item_id = self.next_item_id;
        self.next_item_id += 1;
        let group = self.groups.iter_mut().find(|g| g.id == group_id)?;
        let idx = group.items.len() as i32;
        let cols = (group.rect.width / PROGMAN_NT351_ICON_CELL_WIDTH_PX).max(1);
        let x = (idx % cols) * PROGMAN_NT351_ICON_CELL_WIDTH_PX + 8;
        let y = (idx / cols) * PROGMAN_NT351_ICON_CELL_HEIGHT_PX + 8;
        group.items.push(ProgmanNt351Item {
            id: item_id,
            title: title.into(),
            command_line: command_line.into(),
            working_dir: working_dir.into(),
            icon_index,
            x,
            y,
        });
        Some(item_id)
    }

    // -----------------------------------------------------------------------
    // MDI focus, dragging, resizing, minimize/restore/maximize
    // -----------------------------------------------------------------------

    pub fn focus_group(&mut self, group_id: u32) -> bool {
        if !self.groups.iter().any(|g| g.id == group_id) {
            return false;
        }
        let z = self.next_z_order;
        self.next_z_order += 1;
        for g in &mut self.groups {
            if g.id == group_id {
                g.active = true;
                g.z_order = z;
            } else {
                g.active = false;
            }
        }
        true
    }

    pub fn begin_group_drag(
        &mut self,
        group_id: u32,
        pointer_x: i32,
        pointer_y: i32,
    ) -> Option<ProgmanNt351DragSession> {
        let g = self.groups.iter().find(|g| g.id == group_id)?;
        if g.state != ProgmanNt351WindowState::Normal {
            return None;
        }
        let session = ProgmanNt351DragSession {
            group_id,
            anchor_x: pointer_x,
            anchor_y: pointer_y,
            origin_x: g.rect.x,
            origin_y: g.rect.y,
        };
        self.focus_group(group_id);
        self.active_drag = Some(session);
        Some(session)
    }

    pub fn update_group_drag(
        &mut self,
        pointer_x: i32,
        pointer_y: i32,
    ) -> Option<ProgmanNt351Rect> {
        let session = self.active_drag?;
        let dx = pointer_x - session.anchor_x;
        let dy = pointer_y - session.anchor_y;
        self.drag_group_to(session.group_id, session.origin_x + dx, session.origin_y + dy)
    }

    pub fn end_group_drag(&mut self) -> Option<ProgmanNt351DragSession> {
        self.active_drag.take()
    }

    pub fn drag_group_to(
        &mut self,
        group_id: u32,
        new_x: i32,
        new_y: i32,
    ) -> Option<ProgmanNt351Rect> {
        self.focus_group(group_id);
        let client = self.client_rect;
        let group = self.groups.iter_mut().find(|g| g.id == group_id)?;
        if group.state != ProgmanNt351WindowState::Normal {
            return None;
        }
        let candidate = ProgmanNt351Rect::new(new_x, new_y, group.rect.width, group.rect.height);
        let clamped = progman_nt351_clamp_drag_rect(candidate, client);
        group.rect = clamped;
        group.restore_rect = clamped;
        Some(clamped)
    }

    pub fn resize_group(
        &mut self,
        group_id: u32,
        new_width: i32,
        new_height: i32,
    ) -> Option<ProgmanNt351Rect> {
        self.focus_group(group_id);
        let client = self.client_rect;
        let group = self.groups.iter_mut().find(|g| g.id == group_id)?;
        if group.state != ProgmanNt351WindowState::Normal {
            return None;
        }
        let candidate = ProgmanNt351Rect::new(group.rect.x, group.rect.y, new_width, new_height);
        let clamped = progman_nt351_clamp_drag_rect(candidate, client);
        group.rect = clamped;
        group.restore_rect = clamped;
        Some(clamped)
    }

    pub fn minimize_group(&mut self, group_id: u32) -> bool {
        let slot = self
            .groups
            .iter()
            .filter(|g| g.state == ProgmanNt351WindowState::Minimized && g.id != group_id)
            .count() as u32;
        let (ix, iy) = progman_nt351_minimized_icon_pos(self.client_rect, slot);
        let Some(group) = self.groups.iter_mut().find(|g| g.id == group_id) else {
            return false;
        };
        if group.state == ProgmanNt351WindowState::Normal {
            group.restore_rect = group.rect;
        }
        group.state = ProgmanNt351WindowState::Minimized;
        group.icon_x = ix;
        group.icon_y = iy;
        group.active = false;
        true
    }

    pub fn maximize_group(&mut self, group_id: u32) -> bool {
        let client = self.client_rect;
        let Some(group) = self.groups.iter_mut().find(|g| g.id == group_id) else {
            return false;
        };
        if group.state == ProgmanNt351WindowState::Normal {
            group.restore_rect = group.rect;
        }
        group.state = ProgmanNt351WindowState::Maximized;
        group.rect = client;
        self.focus_group(group_id);
        true
    }

    pub fn restore_group(&mut self, group_id: u32) -> bool {
        let Some(group) = self.groups.iter_mut().find(|g| g.id == group_id) else {
            return false;
        };
        if group.state != ProgmanNt351WindowState::Normal {
            group.rect = group.restore_rect;
            group.state = ProgmanNt351WindowState::Normal;
        }
        self.focus_group(group_id);
        true
    }

    // -----------------------------------------------------------------------
    // Window -> Cascade / Tile / Arrange Icons & File -> Logoff / Shutdown
    // -----------------------------------------------------------------------

    pub fn cascade_groups(&mut self) {
        let client = self.client_rect;
        let mut idx = 0u32;
        for g in &mut self.groups {
            if g.state == ProgmanNt351WindowState::Minimized {
                continue;
            }
            let r = progman_nt351_cascade_rect(client, idx);
            g.state = ProgmanNt351WindowState::Normal;
            g.rect = r;
            g.restore_rect = r;
            g.z_order = self.next_z_order;
            self.next_z_order += 1;
            idx += 1;
        }
        if let Some(last_id) = self
            .groups
            .iter()
            .rev()
            .find(|g| g.state != ProgmanNt351WindowState::Minimized)
            .map(|g| g.id)
        {
            self.focus_group(last_id);
        }
    }

    pub fn tile_groups(&mut self) {
        let client = self.client_rect;
        let total = self
            .groups
            .iter()
            .filter(|g| g.state != ProgmanNt351WindowState::Minimized)
            .count() as u32;
        if total == 0 {
            return;
        }
        let mut idx = 0u32;
        for g in &mut self.groups {
            if g.state == ProgmanNt351WindowState::Minimized {
                continue;
            }
            let r = progman_nt351_tile_rect(client, idx, total);
            g.state = ProgmanNt351WindowState::Normal;
            g.rect = r;
            g.restore_rect = r;
            idx += 1;
        }
    }

    /// Returns uniform 32x32 minimized group icon layouts parked bottom-aligned
    /// along the MDI workspace with 75px horizontal spacing.
    pub fn minimized_icon_layouts(&self) -> Vec<ProgmanNt351MinimizedIconLayout> {
        let mut out = Vec::new();
        let mut slot = 0u32;
        for g in &self.groups {
            if g.state == ProgmanNt351WindowState::Minimized {
                out.push(progman_nt351_minimized_icon_layout(
                    self.client_rect,
                    g.id,
                    slot,
                    g.has_common_badge(),
                    g.active,
                ));
                slot += 1;
            }
        }
        out
    }

    pub fn arrange_icons(&mut self) {
        let client = self.client_rect;
        let mut min_slot = 0u32;
        for g in &mut self.groups {
            if g.state == ProgmanNt351WindowState::Minimized {
                let (ix, iy) = progman_nt351_minimized_icon_pos(client, min_slot);
                g.icon_x = ix;
                g.icon_y = iy;
                min_slot += 1;
            } else {
                let cols = (g.rect.width / PROGMAN_NT351_ICON_CELL_WIDTH_PX).max(1);
                for (i, item) in g.items.iter_mut().enumerate() {
                    let idx = i as i32;
                    item.x = (idx % cols) * PROGMAN_NT351_ICON_CELL_WIDTH_PX + 8;
                    item.y = (idx / cols) * PROGMAN_NT351_ICON_CELL_HEIGHT_PX + 8;
                }
            }
        }
    }

    pub fn invoke_window_command(&mut self, cmd: ProgmanNt351WindowCommand) {
        match cmd {
            ProgmanNt351WindowCommand::Cascade => self.cascade_groups(),
            ProgmanNt351WindowCommand::Tile => self.tile_groups(),
            ProgmanNt351WindowCommand::ArrangeIcons => self.arrange_icons(),
        }
    }

    pub fn invoke_file_command(&mut self, cmd: ProgmanNt351FileCommand) -> ProgmanNt351SessionAction {
        match cmd {
            ProgmanNt351FileCommand::Logoff => {
                self.session_action = ProgmanNt351SessionAction::LogoffRequested;
            }
            ProgmanNt351FileCommand::Shutdown => {
                self.session_action = ProgmanNt351SessionAction::ShutdownRequested;
            }
            _ => {}
        }
        self.session_action
    }

    // -----------------------------------------------------------------------
    // Program Item Launch
    // -----------------------------------------------------------------------

    pub fn launch_item(&mut self, group_id: u32, item_id: u32) -> Option<ProgmanNt351LaunchRecord> {
        let group = self.groups.iter().find(|g| g.id == group_id)?;
        let item = group.items.iter().find(|i| i.id == item_id)?;
        let rec = ProgmanNt351LaunchRecord {
            group_id: group.id,
            group_title: group.title.clone(),
            scope: group.scope,
            item_id: item.id,
            item_title: item.title.clone(),
            command_line: item.command_line.clone(),
            working_dir: item.working_dir.clone(),
        };
        self.launch_log.push(rec.clone());
        Some(rec)
    }

    pub fn launch_log(&self) -> &[ProgmanNt351LaunchRecord] {
        &self.launch_log
    }

    fn populate_default_nt351_groups(&mut self) {
        let main_id = self.add_group(
            "Main",
            ProgmanNt351GroupScope::Personal,
            ProgmanNt351Rect::new(8, 8, 360, 220),
        );
        self.add_item(main_id, "File Manager", "WINFILE.EXE", "C:\\WINNT35", 0);
        self.add_item(main_id, "Control Panel", "CONTROL.EXE", "C:\\WINNT35", 1);
        self.add_item(main_id, "Print Manager", "PRINTMAN.EXE", "C:\\WINNT35", 2);
        self.add_item(main_id, "Command Prompt", "CMD.EXE", "C:\\", 3);

        let acc_id = self.add_group(
            "Accessories",
            ProgmanNt351GroupScope::Personal,
            ProgmanNt351Rect::new(32, 32, 340, 200),
        );
        self.add_item(acc_id, "Write", "WRITE.EXE", "C:\\WINNT35", 4);
        self.add_item(acc_id, "Paintbrush", "PBRUSH.EXE", "C:\\WINNT35", 5);
        self.add_item(acc_id, "Notepad", "NOTEPAD.EXE", "C:\\WINNT35", 6);
        self.add_item(acc_id, "Calculator", "CALC.EXE", "C:\\WINNT35", 7);

        let admin_id = self.add_group(
            "Administrative Tools",
            ProgmanNt351GroupScope::Common,
            ProgmanNt351Rect::new(56, 56, 360, 200),
        );
        self.add_item(admin_id, "User Manager", "MUSRMGR.EXE", "C:\\WINNT35\\SYSTEM32", 8);
        self.add_item(admin_id, "Disk Administrator", "WINDISK.EXE", "C:\\WINNT35\\SYSTEM32", 9);
        self.add_item(admin_id, "Performance Monitor", "PERFMON.EXE", "C:\\WINNT35\\SYSTEM32", 10);
        self.add_item(admin_id, "Event Viewer", "EVENTVWR.EXE", "C:\\WINNT35\\SYSTEM32", 11);

        let games_id = self.add_group(
            "Games",
            ProgmanNt351GroupScope::Personal,
            ProgmanNt351Rect::new(80, 80, 280, 160),
        );
        self.add_item(games_id, "Solitaire", "SOL.EXE", "C:\\WINNT35", 12);
        self.add_item(games_id, "Minesweeper", "WINMINE.EXE", "C:\\WINNT35", 13);
        self.add_item(games_id, "FreeCell", "FREECELL.EXE", "C:\\WINNT35", 14);

        let _startup_id = self.add_group(
            "StartUp",
            ProgmanNt351GroupScope::Personal,
            ProgmanNt351Rect::new(104, 104, 240, 140),
        );

        let net_id = self.add_group(
            "Network Administration",
            ProgmanNt351GroupScope::Common,
            ProgmanNt351Rect::new(128, 128, 360, 180),
        );
        self.add_item(net_id, "Server Manager", "SRVMGR.EXE", "C:\\WINNT35\\SYSTEM32", 15);
        self.add_item(net_id, "User Manager for Domains", "USRMGR.EXE", "C:\\WINNT35\\SYSTEM32", 16);
        self.add_item(net_id, "DHCP Manager", "DHCPADMN.EXE", "C:\\WINNT35\\SYSTEM32", 17);

        // Keep Main focused by default at startup.
        self.focus_group(main_id);
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn test_client() -> ProgmanNt351Rect {
        ProgmanNt351Rect::new(0, 0, 800, 540)
    }

    #[test]
    fn nt351_metrics_and_six_groups_with_common_vs_personal_separation() {
        let pm = ProgmanNt351State::new(test_client());
        let m = pm.metrics();
        assert_eq!(m.caption_height, 18);
        assert_eq!(m.mdi_border_width, 3);
        assert_eq!(m.active_caption_bgra, PROGMAN_NT351_ACTIVE_CAPTION_BGRA);
        assert!(m.newshell_3d_bevels);

        assert_eq!(pm.groups().len(), 6);
        let titles: Vec<&str> = pm.groups().iter().map(|g| g.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "Main",
                "Accessories",
                "Administrative Tools",
                "Games",
                "StartUp",
                "Network Administration"
            ]
        );

        let common: Vec<&str> = pm.common_groups().iter().map(|g| g.title.as_str()).collect();
        assert_eq!(common, vec!["Administrative Tools", "Network Administration"]);
        assert!(pm.group_by_title("Administrative Tools").unwrap().has_common_badge());
        assert!(!pm.group_by_title("Main").unwrap().has_common_badge());
        assert_eq!(pm.personal_groups().len(), 4);
    }

    #[test]
    fn multi_group_mdi_dragging_resizing_and_z_order_focus() {
        let mut pm = ProgmanNt351State::new(test_client());
        let main_id = pm.group_by_title("Main").unwrap().id;
        let acc_id = pm.group_by_title("Accessories").unwrap().id;
        let net_id = pm.group_by_title("Network Administration").unwrap().id;

        // Drag Main via interactive drag session.
        assert!(pm.begin_group_drag(main_id, 50, 14).is_some());
        let moved_main = pm.update_group_drag(250, 114).expect("moved main");
        assert_eq!(moved_main.x, 208);
        assert_eq!(moved_main.y, 108);
        assert!(pm.end_group_drag().is_some());

        // Independently drag Accessories and Network Administration.
        let moved_acc = pm.drag_group_to(acc_id, 420, 40).expect("moved acc");
        assert_eq!(moved_acc.x, 420);
        assert_eq!(moved_acc.y, 40);

        let moved_net = pm.drag_group_to(net_id, 100, 260).expect("moved net");
        assert_eq!(moved_net.x, 100);
        assert_eq!(moved_net.y, 260);

        // Main retained its moved coordinates while Net took top Z-order.
        assert_eq!(pm.group(main_id).unwrap().rect.x, 208);
        assert_eq!(pm.active_group().unwrap().id, net_id);
        let z_top = pm.z_ordered_groups().last().unwrap().id;
        assert_eq!(z_top, net_id);

        // Resizing clamps below minimum group dimensions.
        let resized = pm.resize_group(acc_id, 80, 50).expect("resized");
        assert_eq!(resized.width, PROGMAN_NT351_MIN_GROUP_WIDTH_PX);
        assert_eq!(resized.height, PROGMAN_NT351_MIN_GROUP_HEIGHT_PX);
    }

    #[test]
    fn minimize_to_icon_maximize_restore_and_cascade_tile() {
        let mut pm = ProgmanNt351State::new(test_client());
        let main_id = pm.group_by_title("Main").unwrap().id;
        let games_id = pm.group_by_title("Games").unwrap().id;
        let orig_games = pm.group(games_id).unwrap().rect;

        // Minimize Games -> parked at bottom of MDI client.
        assert!(pm.minimize_group(games_id));
        let g_min = pm.group(games_id).unwrap();
        assert_eq!(g_min.state, ProgmanNt351WindowState::Minimized);
        assert_eq!(g_min.icon_x, 0);
        assert_eq!(g_min.icon_y, 540 - PROGMAN_NT351_MINIMIZED_ICON_H_PX);

        // Maximize Main -> fills MDI client workspace.
        assert!(pm.maximize_group(main_id));
        assert_eq!(pm.group(main_id).unwrap().rect, test_client());

        // Window -> Cascade cascades all 5 non-minimized groups, leaving Games minimized.
        pm.invoke_window_command(ProgmanNt351WindowCommand::Cascade);
        assert_eq!(pm.group(games_id).unwrap().state, ProgmanNt351WindowState::Minimized);
        assert_eq!(pm.group(main_id).unwrap().rect.x, 0);
        assert_eq!(pm.group(main_id).unwrap().rect.y, 0);
        let acc = pm.group_by_title("Accessories").unwrap();
        assert_eq!(acc.rect.x, PROGMAN_NT351_CASCADE_STEP_X_PX);
        assert_eq!(acc.rect.y, PROGMAN_NT351_CASCADE_STEP_Y_PX);

        // Restore Games returns it to original rect.
        assert!(pm.restore_group(games_id));
        assert_eq!(pm.group(games_id).unwrap().state, ProgmanNt351WindowState::Normal);
        assert_eq!(pm.group(games_id).unwrap().rect, orig_games);

        // Window -> Tile tiles all 6 groups across the 800x540 MDI workspace (3x2 grid).
        pm.invoke_window_command(ProgmanNt351WindowCommand::Tile);
        let mut total_area: i64 = 0;
        for g in pm.groups() {
            assert_eq!(g.state, ProgmanNt351WindowState::Normal);
            total_area += i64::from(g.rect.width) * i64::from(g.rect.height);
        }
        assert_eq!(total_area, 800 * 540);
    }

    #[test]
    fn file_logoff_shutdown_and_item_launch() {
        let mut pm = ProgmanNt351State::new(test_client());
        let admin = pm.group_by_title("Administrative Tools").unwrap();
        let admin_id = admin.id;
        let perfmon_id = admin
            .items
            .iter()
            .find(|i| i.title == "Performance Monitor")
            .unwrap()
            .id;

        let launched = pm.launch_item(admin_id, perfmon_id).expect("launched");
        assert_eq!(launched.command_line, "PERFMON.EXE");
        assert_eq!(launched.scope, ProgmanNt351GroupScope::Common);
        assert_eq!(pm.launch_log().len(), 1);

        assert_eq!(pm.session_action(), ProgmanNt351SessionAction::Active);
        assert_eq!(
            pm.invoke_file_command(ProgmanNt351FileCommand::Logoff),
            ProgmanNt351SessionAction::LogoffRequested
        );
        assert_eq!(
            pm.invoke_file_command(ProgmanNt351FileCommand::Shutdown),
            ProgmanNt351SessionAction::ShutdownRequested
        );
    }

    #[test]
    fn uniform_minimized_group_icons_wrapping_and_arrange_icons() {
        // Narrow 200px-wide MDI client fits 2 icons per row (2 * 75 = 150 <= 200),
        // so the 3rd minimized group wraps cleanly upward to the next row.
        let mut pm = ProgmanNt351State::new(ProgmanNt351Rect::new(0, 0, 200, 300));
        let main_id = pm.group_by_title("Main").unwrap().id;
        let admin_id = pm.group_by_title("Administrative Tools").unwrap().id;
        let net_id = pm.group_by_title("Network Administration").unwrap().id;

        assert!(pm.minimize_group(main_id));
        assert!(pm.minimize_group(admin_id));
        assert!(pm.minimize_group(net_id));

        let layouts = pm.minimized_icon_layouts();
        assert_eq!(layouts.len(), 3);

        // Every minimized group icon has uniform 32x32 tile and 75px cell width.
        for l in &layouts {
            assert_eq!(l.tile_rect.width, 32);
            assert_eq!(l.tile_rect.height, 32);
            assert_eq!(l.cell_rect.width, 75);
            assert_eq!(l.cell_rect.height, PROGMAN_NT351_MINIMIZED_ICON_H_PX);
        }

        // Row 0 (bottom-aligned): slots 0 and 1 spaced 75px apart.
        assert_eq!(layouts[0].cell_rect.x, 0);
        assert_eq!(layouts[1].cell_rect.x, 75);
        assert_eq!(layouts[0].cell_rect.y, 300 - PROGMAN_NT351_MINIMIZED_ICON_H_PX);
        assert_eq!(layouts[1].cell_rect.y, layouts[0].cell_rect.y);

        // Row 1 (wrapped cleanly upward): slot 2 at x=0, one row higher.
        assert_eq!(layouts[2].cell_rect.x, 0);
        assert_eq!(
            layouts[2].cell_rect.y,
            300 - 2 * PROGMAN_NT351_MINIMIZED_ICON_H_PX
        );

        // NT Common group badge is set on Administrative Tools and Network Administration,
        // and false on Personal group Main.
        assert!(!layouts[0].has_common_badge);
        assert!(layouts[1].has_common_badge);
        assert!(layouts[2].has_common_badge);

        // Restoring Administrative Tools and calling Arrange Icons cleanly reflows
        // the remaining 2 minimized icons into slots 0 and 1 with zero gaps.
        assert!(pm.restore_group(admin_id));
        pm.invoke_window_command(ProgmanNt351WindowCommand::ArrangeIcons);
        let reflowed = pm.minimized_icon_layouts();
        assert_eq!(reflowed.len(), 2);
        assert_eq!(reflowed[0].cell_rect.x, 0);
        assert_eq!(reflowed[1].cell_rect.x, 75);
        assert_eq!(pm.group(net_id).unwrap().icon_x, 75);
    }
}
