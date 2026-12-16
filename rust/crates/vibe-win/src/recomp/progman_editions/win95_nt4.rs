//! Windows 95 / NT 4.0 `PROGMAN.EXE` (Chicago / NT4 3D Beveled MDI Program Manager).
//!
//! Direct 1:1 Rust port of `c_ref/progman_win95_nt4.c`:
//! - Classic 3D beveled `#C0C0C0` MDI child frames (`4px` border) with `18px` solid
//!   `#000080` active caption bars (`#808080` inactive, zero Win2K gradient) and
//!   `16x14` `[_][O][X]` caption buttons.
//! - Multiple MDI child groups: `Main`, `Accessories`, `Administrative Tools (Common)`,
//!   `Games`, and `StartUp`.
//! - Full MDI child dragging, resizing, z-order focus, minimize-to-titlebar-bar,
//!   restore, maximize, `Window -> Cascade` / `Tile` / `Arrange Icons`, and item launch.

#![forbid(unsafe_code)]

pub const PROGMAN95_CAPTION_HEIGHT: i32 = 18;
pub const PROGMAN95_BORDER_WIDTH: i32 = 4;
pub const PROGMAN95_BTN_WIDTH: i32 = 16;
pub const PROGMAN95_BTN_HEIGHT: i32 = 14;
pub const PROGMAN95_BTN_GAP: i32 = 2;
pub const PROGMAN95_MENUBAR_HEIGHT: i32 = 19;
pub const PROGMAN95_MINIMIZED_BAR_W: i32 = 160;
pub const PROGMAN95_MINIMIZED_BAR_H: i32 = 24;
pub const PROGMAN95_MIN_ICON_SIZE: i32 = 32;
pub const PROGMAN95_MIN_ICON_SPACING_X: i32 = 75;
pub const PROGMAN95_MIN_ICON_ROW_H: i32 = 56;
pub const PROGMAN95_MIN_ICON_LABEL_H: i32 = 16;
pub const PROGMAN95_COMMON_BADGE_RGBA: [u8; 4] = [0x00, 0x80, 0x80, 0xFF];
pub const PROGMAN95_CASCADE_STEP: i32 = 22;
pub const PROGMAN95_MIN_GROUP_W: i32 = 160;
pub const PROGMAN95_MIN_GROUP_H: i32 = 100;

pub const PROGMAN95_MENU_ITEMS: [&str; 4] = ["File", "Options", "Window", "Help"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Progman95GroupState {
    #[default]
    Normal,
    Minimized,
    Maximized,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Progman95Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Progman95Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

/// Authentic Windows 95 / NT 4.0 3D beveled MDI frame metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progman95FrameMetrics {
    pub caption_height: i32,
    pub border_width: i32,
    pub button_width: i32,
    pub button_height: i32,
    pub button_gap: i32,
    pub menubar_height: i32,
    pub frame_face_rgba: [u8; 4],
    pub active_caption_rgba: [u8; 4],
    pub inactive_caption_rgba: [u8; 4],
    pub active_caption_text_rgba: [u8; 4],
    pub inactive_caption_text_rgba: [u8; 4],
    pub highlight_3d_rgba: [u8; 4],
    pub shadow_3d_rgba: [u8; 4],
    pub dark_shadow_3d_rgba: [u8; 4],
    pub has_caption_gradient: bool,
    pub has_3d_bevel: bool,
}

impl Progman95FrameMetrics {
    pub const fn authentic() -> Self {
        Self {
            caption_height: PROGMAN95_CAPTION_HEIGHT,
            border_width: PROGMAN95_BORDER_WIDTH,
            button_width: PROGMAN95_BTN_WIDTH,
            button_height: PROGMAN95_BTN_HEIGHT,
            button_gap: PROGMAN95_BTN_GAP,
            menubar_height: PROGMAN95_MENUBAR_HEIGHT,
            frame_face_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            active_caption_rgba: [0x00, 0x00, 0x80, 0xFF],
            inactive_caption_rgba: [0x80, 0x80, 0x80, 0xFF],
            active_caption_text_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            inactive_caption_text_rgba: [0xC0, 0xC0, 0xC0, 0xFF],
            highlight_3d_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            shadow_3d_rgba: [0x80, 0x80, 0x80, 0xFF],
            dark_shadow_3d_rgba: [0x00, 0x00, 0x00, 0xFF],
            has_caption_gradient: false,
            has_3d_bevel: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progman95Item {
    pub id: u32,
    pub title: String,
    pub command: String,
    pub icon_x: i32,
    pub icon_y: i32,
}

impl Progman95Item {
    pub fn new(id: u32, title: &str, command: &str, icon_x: i32, icon_y: i32) -> Self {
        Self {
            id,
            title: title.to_string(),
            command: command.to_string(),
            icon_x,
            icon_y,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progman95Group {
    pub id: u32,
    pub title: String,
    pub is_common: bool,
    pub rect: Progman95Rect,
    pub restore_rect: Progman95Rect,
    pub state: Progman95GroupState,
    pub z_order: u32,
    pub selected_item_index: Option<usize>,
    pub items: Vec<Progman95Item>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progman95ActiveDrag {
    pub group_id: u32,
    pub start_cursor_x: i32,
    pub start_cursor_y: i32,
    pub orig_x: i32,
    pub orig_y: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progman95MinimizedIconTile {
    pub group_id: u32,
    pub label: String,
    pub is_common: bool,
    pub selected: bool,
    pub icon_rect: Progman95Rect,
    pub label_rect: Progman95Rect,
    pub common_badge_rgba: Option<[u8; 4]>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progman95LaunchEvent {
    pub group_id: u32,
    pub item_id: u32,
    pub title: String,
    pub command: String,
}

/// Complete Windows 95 / NT 4.0 `PROGMAN.EXE` MDI Program Manager state machine.
#[derive(Debug, Clone)]
pub struct Win95Nt4Progman {
    pub mdi_client: Progman95Rect,
    pub groups: Vec<Progman95Group>,
    pub active_group_id: Option<u32>,
    pub next_z_order: u32,
    pub active_drag: Option<Progman95ActiveDrag>,
    pub launched_events: Vec<Progman95LaunchEvent>,
}

impl Default for Win95Nt4Progman {
    fn default() -> Self {
        Self::new(Progman95Rect::new(0, PROGMAN95_MENUBAR_HEIGHT, 640, 440))
    }
}

impl Win95Nt4Progman {
    pub fn new(mdi_client: Progman95Rect) -> Self {
        let mut pm = Self {
            mdi_client,
            groups: Vec::new(),
            active_group_id: None,
            next_z_order: 0,
            active_drag: None,
            launched_events: Vec::new(),
        };
        pm.seed_default_groups();
        pm
    }

    pub const fn frame_metrics(&self) -> Progman95FrameMetrics {
        Progman95FrameMetrics::authentic()
    }

    pub const fn menu_items(&self) -> &'static [&'static str; 4] {
        &PROGMAN95_MENU_ITEMS
    }

    fn seed_default_groups(&mut self) {
        let specs: [(&str, bool, Progman95Rect, Vec<(&str, &str)>); 5] = [
            (
                "Main",
                false,
                Progman95Rect::new(12, 28, 340, 200),
                vec![
                    ("File Manager", "WINFILE.EXE"),
                    ("Control Panel", "CONTROL.EXE"),
                    ("Command Prompt", "CMD.EXE"),
                    ("Windows Explorer", "EXPLORER.EXE"),
                ],
            ),
            (
                "Accessories",
                false,
                Progman95Rect::new(42, 58, 340, 200),
                vec![
                    ("Notepad", "NOTEPAD.EXE"),
                    ("Calculator", "CALC.EXE"),
                    ("Paint", "MSPAINT.EXE"),
                    ("WordPad", "WORDPAD.EXE"),
                ],
            ),
            (
                "Administrative Tools (Common)",
                true,
                Progman95Rect::new(72, 88, 340, 190),
                vec![
                    ("Event Viewer", "EVENTVWR.EXE"),
                    ("User Manager", "USRMGR.EXE"),
                    ("Disk Administrator", "WINDISK.EXE"),
                ],
            ),
            (
                "Games",
                false,
                Progman95Rect::new(102, 118, 320, 180),
                vec![
                    ("Minesweeper", "WINMINE.EXE"),
                    ("Solitaire", "SOL.EXE"),
                    ("FreeCell", "FREECELL.EXE"),
                ],
            ),
            (
                "StartUp",
                false,
                Progman95Rect::new(132, 148, 280, 140),
                vec![("Task Manager", "TASKMGR.EXE")],
            ),
        ];

        for (gi, (title, is_common, rect, items_spec)) in specs.into_iter().enumerate() {
            let group_id = (gi as u32) + 1;
            self.next_z_order += 1;
            let items: Vec<Progman95Item> = items_spec
                .into_iter()
                .enumerate()
                .map(|(ii, (name, cmd))| {
                    let col = (ii % 4) as i32;
                    let row = (ii / 4) as i32;
                    Progman95Item::new(
                        group_id * 100 + (ii as u32) + 1,
                        name,
                        cmd,
                        16 + col * 76,
                        12 + row * 64,
                    )
                })
                .collect();
            self.groups.push(Progman95Group {
                id: group_id,
                title: title.to_string(),
                is_common,
                rect,
                restore_rect: rect,
                state: Progman95GroupState::Normal,
                z_order: self.next_z_order,
                selected_item_index: (!items.is_empty()).then_some(0),
                items,
            });
            self.active_group_id = Some(group_id);
        }
        // Focus "Main" initially.
        self.focus_group(1);
    }

    pub fn group(&self, group_id: u32) -> Option<&Progman95Group> {
        self.groups.iter().find(|g| g.id == group_id)
    }

    pub fn group_mut(&mut self, group_id: u32) -> Option<&mut Progman95Group> {
        self.groups.iter_mut().find(|g| g.id == group_id)
    }

    /// Raises `group_id` to the top of the MDI z-order and marks it active.
    pub fn focus_group(&mut self, group_id: u32) -> bool {
        if !self.groups.iter().any(|g| g.id == group_id) {
            return false;
        }
        self.next_z_order += 1;
        let next_z = self.next_z_order;
        if let Some(g) = self.group_mut(group_id) {
            g.z_order = next_z;
        }
        self.active_group_id = Some(group_id);
        true
    }

    /// Returns groups ordered back-to-front by `z_order`.
    pub fn groups_by_z_order(&self) -> Vec<&Progman95Group> {
        let mut refs: Vec<&Progman95Group> = self.groups.iter().collect();
        refs.sort_by_key(|g| g.z_order);
        refs
    }

    /// Begins dragging MDI child group `group_id` by its 18px titlebar.
    pub fn begin_group_drag(&mut self, group_id: u32, cursor_x: i32, cursor_y: i32) -> bool {
        let Some(g) = self.group(group_id) else {
            return false;
        };
        if g.state == Progman95GroupState::Maximized {
            return false;
        }
        let (orig_x, orig_y) = (g.rect.x, g.rect.y);
        self.focus_group(group_id);
        self.active_drag = Some(Progman95ActiveDrag {
            group_id,
            start_cursor_x: cursor_x,
            start_cursor_y: cursor_y,
            orig_x,
            orig_y,
        });
        true
    }

    /// Moves the currently dragged MDI child group cleanly inside `mdi_client`.
    pub fn update_group_drag(&mut self, cursor_x: i32, cursor_y: i32) -> Option<Progman95Rect> {
        let drag = self.active_drag?;
        let next_x = drag.orig_x + (cursor_x - drag.start_cursor_x);
        let next_y = drag.orig_y + (cursor_y - drag.start_cursor_y);
        if self.move_group(drag.group_id, next_x, next_y) {
            self.group(drag.group_id).map(|g| g.rect)
        } else {
            None
        }
    }

    pub fn end_group_drag(&mut self) -> bool {
        self.active_drag.take().is_some()
    }

    pub fn move_group(&mut self, group_id: u32, new_x: i32, new_y: i32) -> bool {
        let max_x = self.mdi_client.x.max(self.mdi_client.right() - 40);
        let max_y = self
            .mdi_client
            .y
            .max(self.mdi_client.bottom() - PROGMAN95_CAPTION_HEIGHT);
        let min_x = self.mdi_client.x;
        let min_y = self.mdi_client.y;
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        if g.state == Progman95GroupState::Maximized {
            return false;
        }
        g.rect.x = new_x.clamp(min_x, max_x);
        g.rect.y = new_y.clamp(min_y, max_y);
        if g.state == Progman95GroupState::Normal {
            g.restore_rect = g.rect;
        }
        true
    }

    pub fn resize_group(&mut self, group_id: u32, new_w: i32, new_h: i32) -> bool {
        let max_w = self.mdi_client.w.max(PROGMAN95_MIN_GROUP_W);
        let max_h = self.mdi_client.h.max(PROGMAN95_MIN_GROUP_H);
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        if g.state != Progman95GroupState::Normal {
            return false;
        }
        g.rect.w = new_w.clamp(PROGMAN95_MIN_GROUP_W, max_w);
        g.rect.h = new_h.clamp(PROGMAN95_MIN_GROUP_H, max_h);
        g.restore_rect = g.rect;
        true
    }

    /// Minimizes `group_id` and reflows all minimized/closed group icons into uniform
    /// bottom-aligned 32x32 tiles with 75px horizontal spacing (wrapping upward on narrow clients).
    pub fn minimize_group(&mut self, group_id: u32) -> bool {
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        if g.state == Progman95GroupState::Normal {
            g.restore_rect = g.rect;
        }
        g.state = Progman95GroupState::Minimized;
        self.arrange_minimized_icons();
        true
    }

    /// Computes uniform 32x32 minimized/closed group icon tiles along the bottom of
    /// `mdi_client` (75px horizontal spacing, wrapping cleanly upward on narrow clients)
    /// with centered label rects and NT4 common-group badge metadata.
    pub fn arrange_minimized_icons(&mut self) -> Vec<Progman95MinimizedIconTile> {
        let cols = ((self.mdi_client.w - 16) / PROGMAN95_MIN_ICON_SPACING_X).max(1) as usize;
        let active_id = self.active_group_id;
        let mut tiles = Vec::new();
        let mut slot = 0usize;
        for g in &mut self.groups {
            if g.state != Progman95GroupState::Minimized {
                continue;
            }
            let col = (slot % cols) as i32;
            let row = (slot / cols) as i32;
            let cell_x = self.mdi_client.x + 8 + col * PROGMAN95_MIN_ICON_SPACING_X;
            let cell_y = (self.mdi_client.bottom() - PROGMAN95_MIN_ICON_ROW_H - 4
                - row * PROGMAN95_MIN_ICON_ROW_H)
                .max(self.mdi_client.y);
            let icon_x = cell_x + (PROGMAN95_MIN_ICON_SPACING_X - PROGMAN95_MIN_ICON_SIZE) / 2;
            let icon_rect = Progman95Rect::new(
                icon_x,
                cell_y + 2,
                PROGMAN95_MIN_ICON_SIZE,
                PROGMAN95_MIN_ICON_SIZE,
            );
            let label_rect = Progman95Rect::new(
                cell_x + 2,
                icon_rect.bottom() + 2,
                PROGMAN95_MIN_ICON_SPACING_X - 4,
                PROGMAN95_MIN_ICON_LABEL_H,
            );
            g.rect = Progman95Rect::new(
                cell_x,
                cell_y,
                PROGMAN95_MIN_ICON_SPACING_X,
                PROGMAN95_MIN_ICON_ROW_H,
            );
            tiles.push(Progman95MinimizedIconTile {
                group_id: g.id,
                label: g.title.clone(),
                is_common: g.is_common,
                selected: active_id == Some(g.id),
                icon_rect,
                label_rect,
                common_badge_rgba: g.is_common.then_some(PROGMAN95_COMMON_BADGE_RGBA),
            });
            slot += 1;
        }
        tiles
    }

    pub fn restore_group(&mut self, group_id: u32) -> bool {
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        g.state = Progman95GroupState::Normal;
        g.rect = g.restore_rect;
        self.focus_group(group_id);
        true
    }

    pub fn maximize_group(&mut self, group_id: u32) -> bool {
        let client = self.mdi_client;
        let Some(g) = self.group_mut(group_id) else {
            return false;
        };
        if g.state == Progman95GroupState::Normal {
            g.restore_rect = g.rect;
        }
        g.state = Progman95GroupState::Maximized;
        g.rect = client;
        self.focus_group(group_id);
        true
    }

    /// `Window -> Cascade`: cascades all non-minimized MDI group windows by 22px.
    pub fn cascade_groups(&mut self) -> usize {
        let base_w = ((self.mdi_client.w * 2) / 3).max(PROGMAN95_MIN_GROUP_W);
        let base_h = ((self.mdi_client.h * 2) / 3).max(PROGMAN95_MIN_GROUP_H);
        let mut placed = 0usize;
        for g in &mut self.groups {
            if g.state == Progman95GroupState::Minimized {
                continue;
            }
            let off = (placed as i32) * PROGMAN95_CASCADE_STEP;
            g.state = Progman95GroupState::Normal;
            g.rect = Progman95Rect::new(
                self.mdi_client.x + off,
                self.mdi_client.y + off,
                base_w.min((self.mdi_client.w - off).max(PROGMAN95_MIN_GROUP_W)),
                base_h.min((self.mdi_client.h - off).max(PROGMAN95_MIN_GROUP_H)),
            );
            g.restore_rect = g.rect;
            self.next_z_order += 1;
            g.z_order = self.next_z_order;
            self.active_group_id = Some(g.id);
            placed += 1;
        }
        placed
    }

    /// `Window -> Tile` (`horizontal == true` for stacked rows, `false` for side-by-side columns).
    pub fn tile_groups(&mut self, horizontal: bool) -> usize {
        let open_indices: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| g.state != Progman95GroupState::Minimized)
            .map(|(i, _)| i)
            .collect();
        let n = open_indices.len();
        if n == 0 {
            return 0;
        }
        for (k, &idx) in open_indices.iter().enumerate() {
            let rect = if horizontal {
                let row_h = self.mdi_client.h / (n as i32);
                let y = self.mdi_client.y + (k as i32) * row_h;
                let h = if k + 1 == n {
                    self.mdi_client.bottom() - y
                } else {
                    row_h
                };
                Progman95Rect::new(
                    self.mdi_client.x,
                    y,
                    self.mdi_client.w,
                    h.max(PROGMAN95_MIN_GROUP_H),
                )
            } else {
                let col_w = self.mdi_client.w / (n as i32);
                let x = self.mdi_client.x + (k as i32) * col_w;
                let w = if k + 1 == n {
                    self.mdi_client.right() - x
                } else {
                    col_w
                };
                Progman95Rect::new(
                    x,
                    self.mdi_client.y,
                    w.max(PROGMAN95_MIN_GROUP_W),
                    self.mdi_client.h,
                )
            };
            let g = &mut self.groups[idx];
            g.state = Progman95GroupState::Normal;
            g.rect = rect;
            g.restore_rect = rect;
        }
        n
    }

    /// `Window -> Arrange Icons`: neatly reflows icons inside the active group window.
    pub fn arrange_icons(&mut self, group_id: u32) -> usize {
        let Some(g) = self.group_mut(group_id) else {
            return 0;
        };
        let cols = ((g.rect.w - 24) / 76).max(1) as usize;
        for (i, item) in g.items.iter_mut().enumerate() {
            let col = (i % cols) as i32;
            let row = (i / cols) as i32;
            item.icon_x = 16 + col * 76;
            item.icon_y = 12 + row * 64;
        }
        g.items.len()
    }

    /// Launches a program item inside `group_id` and records a `Progman95LaunchEvent`.
    pub fn launch_item(&mut self, group_id: u32, item_index: usize) -> Option<Progman95LaunchEvent> {
        let event = {
            let g = self.group(group_id)?;
            let item = g.items.get(item_index)?;
            Progman95LaunchEvent {
                group_id,
                item_id: item.id,
                title: item.title.clone(),
                command: item.command.clone(),
            }
        };
        self.focus_group(group_id);
        if let Some(g) = self.group_mut(group_id) {
            g.selected_item_index = Some(item_index);
        }
        self.launched_events.push(event.clone());
        Some(event)
    }

    pub fn launch_selected_item(&mut self) -> Option<Progman95LaunchEvent> {
        let gid = self.active_group_id?;
        let idx = self.group(gid)?.selected_item_index?;
        self.launch_item(gid, idx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win95_nt4_3d_beveled_mdi_frame_metrics_and_default_groups() {
        let pm = Win95Nt4Progman::default();
        let m = pm.frame_metrics();
        assert_eq!(m.caption_height, 18);
        assert_eq!(m.border_width, 4);
        assert_eq!((m.button_width, m.button_height), (16, 14));
        assert_eq!(m.frame_face_rgba, [0xC0, 0xC0, 0xC0, 0xFF]);
        assert_eq!(m.active_caption_rgba, [0x00, 0x00, 0x80, 0xFF]);
        assert!(!m.has_caption_gradient);
        assert!(m.has_3d_bevel);

        // Multiple authentic MDI groups (NOT single-group!)
        assert_eq!(pm.groups.len(), 5);
        let titles: Vec<&str> = pm.groups.iter().map(|g| g.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "Main",
                "Accessories",
                "Administrative Tools (Common)",
                "Games",
                "StartUp",
            ]
        );
        assert!(pm.group(3).unwrap().is_common);
    }

    #[test]
    fn multi_group_mdi_dragging_resizing_and_z_order_focus() {
        let mut pm = Win95Nt4Progman::default();
        assert_eq!(pm.active_group_id, Some(1));

        // Drag group 2 (Accessories) by titlebar -> brings group 2 to top z-order and moves it.
        let orig2 = pm.group(2).unwrap().rect;
        assert!(pm.begin_group_drag(2, orig2.x + 20, orig2.y + 8));
        assert_eq!(pm.active_group_id, Some(2));
        let moved = pm.update_group_drag(orig2.x + 120, orig2.y + 68).unwrap();
        assert_eq!(moved.x, orig2.x + 100);
        assert_eq!(moved.y, orig2.y + 60);
        assert!(pm.end_group_drag());

        // Drag group 4 (Games) independently -> group 4 becomes topmost above group 2.
        let orig4 = pm.group(4).unwrap().rect;
        assert!(pm.begin_group_drag(4, orig4.x + 10, orig4.y + 6));
        let _ = pm.update_group_drag(orig4.x + 60, orig4.y + 36).unwrap();
        assert!(pm.end_group_drag());
        assert_eq!(pm.groups_by_z_order().last().unwrap().id, 4);

        // Resize group 2 cleanly within min bounds.
        assert!(pm.resize_group(2, 420, 260));
        assert_eq!(pm.group(2).unwrap().rect.w, 420);
        assert_eq!(pm.group(2).unwrap().rect.h, 260);
        assert!(pm.resize_group(2, 50, 40));
        assert_eq!(pm.group(2).unwrap().rect.w, PROGMAN95_MIN_GROUP_W);
        assert_eq!(pm.group(2).unwrap().rect.h, PROGMAN95_MIN_GROUP_H);
    }

    #[test]
    fn minimize_to_titlebar_bar_restore_maximize_cascade_tile_and_launch() {
        let mut pm = Win95Nt4Progman::default();
        let orig1 = pm.group(1).unwrap().rect;

        // Minimize group 1 to uniform 32x32 bottom icon tile, then restore to exact orig rect.
        assert!(pm.minimize_group(1));
        assert_eq!(pm.group(1).unwrap().state, Progman95GroupState::Minimized);
        assert_eq!(pm.group(1).unwrap().rect.w, PROGMAN95_MIN_ICON_SPACING_X);
        assert_eq!(pm.group(1).unwrap().rect.h, PROGMAN95_MIN_ICON_ROW_H);
        assert!(pm.restore_group(1));
        assert_eq!(pm.group(1).unwrap().state, Progman95GroupState::Normal);
        assert_eq!(pm.group(1).unwrap().rect, orig1);

        // Uniform minimized group icons across multiple groups + upward wrap on narrow MDI client.
        pm.mdi_client = Progman95Rect::new(0, 19, 180, 300);
        for gid in [1, 2, 3] {
            assert!(pm.minimize_group(gid));
        }
        let tiles = pm.arrange_minimized_icons();
        assert_eq!(tiles.len(), 3);
        for t in &tiles {
            assert_eq!((t.icon_rect.w, t.icon_rect.h), (32, 32));
        }
        assert_eq!(tiles[1].icon_rect.x - tiles[0].icon_rect.x, 75);
        assert!(tiles[2].icon_rect.y < tiles[0].icon_rect.y, "3rd icon wraps upward cleanly");
        assert!(tiles[2].common_badge_rgba.is_some(), "NT4 Common group carries badge");
        for gid in [1, 2, 3] {
            assert!(pm.restore_group(gid));
        }
        pm.mdi_client = Progman95Rect::new(0, 19, 640, 440);

        // Maximize group 2 to fill MDI client, then restore.
        let orig2 = pm.group(2).unwrap().rect;
        assert!(pm.maximize_group(2));
        assert_eq!(pm.group(2).unwrap().state, Progman95GroupState::Maximized);
        assert_eq!(pm.group(2).unwrap().rect, pm.mdi_client);
        assert!(pm.restore_group(2));
        assert_eq!(pm.group(2).unwrap().rect, orig2);

        // Cascade and Tile all open groups.
        assert_eq!(pm.cascade_groups(), 5);
        assert_eq!(pm.group(2).unwrap().rect.x, pm.group(1).unwrap().rect.x + PROGMAN95_CASCADE_STEP);
        assert_eq!(pm.tile_groups(false), 5);
        assert_eq!(pm.tile_groups(true), 5);
        assert_eq!(pm.arrange_icons(2), 4);

        // Launch Notepad from Accessories (group 2, item 0).
        let ev = pm.launch_item(2, 0).expect("launch Notepad");
        assert_eq!(ev.command, "NOTEPAD.EXE");
        assert_eq!(pm.launched_events.len(), 1);
    }
}
