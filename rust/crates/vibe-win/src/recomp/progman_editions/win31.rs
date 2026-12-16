//! 1:1 Rust port of Windows 3.1 / 3.11 `PROGMAN.EXE`
//! (`c_ref/progman_win31.c`).
//!
//! Authentic Windows 3.1 / 3.11 MDI Program Manager:
//! - Menu bar: `File`, `Options`, `Window`, `Help`
//! - Multiple MDI child group windows: `Main` open by default + minimized group
//!   icons (`Accessories`, `Games`, `StartUp`, `Applications`) parked along the
//!   bottom of the MDI client; double-clicking any opens its draggable MDI child
//! - Exact 18px blue interior (19px total) MDI titlebars with 3px sizing borders
//!   and pixel-exact corner notches, 18x18 `[-]` system menu box, and down/up
//!   triangle minimize/maximize buttons
//! - Multi-group titlebar dragging, resizing, Z-order focus, minimize-to-icon /
//!   restore / maximize, `Window -> Cascade` / `Tile` / `Arrange Icons`
//! - `Options -> Auto Arrange`, `Minimize on Use`, `Save Settings on Exit`
//! - Inter-group program item drag-and-drop and double-click item launch

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Authentic Windows 3.1 / 3.11 PROGMAN.EXE metrics & palette constants
// ---------------------------------------------------------------------------

pub const PROGMAN_WIN31_MENUBAR_HEIGHT_PX: i32 = 19;
pub const PROGMAN_WIN31_CAPTION_INTERIOR_PX: i32 = 18;
pub const PROGMAN_WIN31_CAPTION_TOTAL_PX: i32 = 19;
pub const PROGMAN_WIN31_BORDER_WIDTH_PX: i32 = 3;
pub const PROGMAN_WIN31_CORNER_NOTCH_OFFSET_PX: i32 = 18;
pub const PROGMAN_WIN31_TITLE_BTN_SIZE_PX: i32 = 18;
pub const PROGMAN_WIN31_GROUP_MIN_WIDTH_PX: i32 = 140;
pub const PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX: i32 = 96;
pub const PROGMAN_WIN31_ICON_CELL_W_PX: i32 = 75;
pub const PROGMAN_WIN31_ICON_CELL_H_PX: i32 = 60;
pub const PROGMAN_WIN31_MIN_ICON_TILE_PX: i32 = 32;
pub const PROGMAN_WIN31_MIN_ICON_SPACING_X_PX: i32 = 75;
pub const PROGMAN_WIN31_MIN_ICON_W_PX: i32 = 75;
pub const PROGMAN_WIN31_MIN_ICON_H_PX: i32 = 56;
pub const PROGMAN_WIN31_MIN_ICON_LABEL_H_PX: i32 = 16;
pub const PROGMAN_WIN31_MIN_ICON_MINI_ROWS: u8 = 2;
pub const PROGMAN_WIN31_MIN_ICON_MINI_COLS: u8 = 3;
pub const PROGMAN_WIN31_CASCADE_STEP_PX: i32 = 22;

pub const PROGMAN_WIN31_COLOR_ACTIVECAPTION: u32 = 0xFF00_0080;
pub const PROGMAN_WIN31_COLOR_INACTIVECAPTION: u32 = 0xFFFF_FFFF;
pub const PROGMAN_WIN31_COLOR_CAPTIONTEXT: u32 = 0xFFFF_FFFF;
pub const PROGMAN_WIN31_COLOR_INACTIVECAPTIONTEXT: u32 = 0xFF00_0000;
pub const PROGMAN_WIN31_COLOR_ACTIVEBORDER: u32 = 0xFFC0_C0C0;
pub const PROGMAN_WIN31_COLOR_WINDOWFRAME: u32 = 0xFF00_0000;
pub const PROGMAN_WIN31_COLOR_APPWORKSPACE: u32 = 0xFFFF_FFFF;
pub const PROGMAN_WIN31_COLOR_WINDOW: u32 = 0xFFFF_FFFF;
pub const PROGMAN_WIN31_COLOR_BTNFACE: u32 = 0xFFC0_C0C0;

pub const PROGMAN_WIN31_MENUS: [&str; 4] = ["File", "Options", "Window", "Help"];

pub type ProgmanGroupId = u32;
pub type ProgmanItemId = u32;

// ---------------------------------------------------------------------------
// Geometry, metrics, corner notches, and options
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct ProgmanWin31Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl ProgmanWin31Rect {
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

    #[inline]
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgmanWin31MenuId {
    File,
    Options,
    Window,
    Help,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgmanWin31GroupState {
    Normal,
    Minimized,
    Maximized,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin31Metrics {
    pub menubar_height: i32,
    pub caption_interior_height: i32,
    pub caption_total_height: i32,
    pub border_width: i32,
    pub corner_notch_offset: i32,
    pub title_btn_size: i32,
    pub active_caption_color: u32,
    pub inactive_caption_color: u32,
    pub active_caption_text_color: u32,
    pub inactive_caption_text_color: u32,
    pub border_color: u32,
    pub frame_outline_color: u32,
    pub mdi_client_bg_color: u32,
}

impl Default for ProgmanWin31Metrics {
    fn default() -> Self {
        Self {
            menubar_height: PROGMAN_WIN31_MENUBAR_HEIGHT_PX,
            caption_interior_height: PROGMAN_WIN31_CAPTION_INTERIOR_PX,
            caption_total_height: PROGMAN_WIN31_CAPTION_TOTAL_PX,
            border_width: PROGMAN_WIN31_BORDER_WIDTH_PX,
            corner_notch_offset: PROGMAN_WIN31_CORNER_NOTCH_OFFSET_PX,
            title_btn_size: PROGMAN_WIN31_TITLE_BTN_SIZE_PX,
            active_caption_color: PROGMAN_WIN31_COLOR_ACTIVECAPTION,
            inactive_caption_color: PROGMAN_WIN31_COLOR_INACTIVECAPTION,
            active_caption_text_color: PROGMAN_WIN31_COLOR_CAPTIONTEXT,
            inactive_caption_text_color: PROGMAN_WIN31_COLOR_INACTIVECAPTIONTEXT,
            border_color: PROGMAN_WIN31_COLOR_ACTIVEBORDER,
            frame_outline_color: PROGMAN_WIN31_COLOR_WINDOWFRAME,
            mdi_client_bg_color: PROGMAN_WIN31_COLOR_APPWORKSPACE,
        }
    }
}

/// Pixel-exact corner notch tick coordinates on the 3px Win 3.1 sizing border.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin31CornerNotches {
    pub top_left_x: i32,
    pub top_right_x: i32,
    pub bottom_left_x: i32,
    pub bottom_right_x: i32,
    pub left_top_y: i32,
    pub left_bottom_y: i32,
    pub right_top_y: i32,
    pub right_bottom_y: i32,
}

/// Computed Win 3.1 MDI child titlebar and button geometry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin31CaptionLayout {
    pub titlebar_interior: ProgmanWin31Rect,
    pub titlebar_total: ProgmanWin31Rect,
    pub system_menu_btn: ProgmanWin31Rect,
    pub minimize_btn: ProgmanWin31Rect,
    pub maximize_btn: ProgmanWin31Rect,
    pub drag_strip: ProgmanWin31Rect,
    pub client_rect: ProgmanWin31Rect,
    pub corner_notches: ProgmanWin31CornerNotches,
}

impl ProgmanWin31Metrics {
    /// Computes the exact 18px blue interior (19px total) MDI child titlebar,
    /// 18x18 `[-]` system menu / minimize / maximize buttons, client area, and
    /// pixel-exact corner notches for a group window rectangle.
    pub fn compute_group_caption_layout(&self, rect: ProgmanWin31Rect) -> ProgmanWin31CaptionLayout {
        let b = self.border_width;
        let inner_x = rect.x + b;
        let inner_y = rect.y + b;
        let inner_w = (rect.width - 2 * b).max(0);
        let btn = self.title_btn_size;

        let titlebar_interior =
            ProgmanWin31Rect::new(inner_x, inner_y, inner_w, self.caption_interior_height);
        let titlebar_total =
            ProgmanWin31Rect::new(inner_x, inner_y, inner_w, self.caption_total_height);

        let system_menu_btn = ProgmanWin31Rect::new(inner_x, inner_y, btn, self.caption_interior_height);
        let maximize_btn = ProgmanWin31Rect::new(
            (titlebar_interior.right() - btn).max(inner_x),
            inner_y,
            btn,
            self.caption_interior_height,
        );
        let minimize_btn = ProgmanWin31Rect::new(
            (maximize_btn.x - btn).max(inner_x),
            inner_y,
            btn,
            self.caption_interior_height,
        );

        let drag_x = system_menu_btn.right();
        let drag_w = (minimize_btn.x - drag_x).max(0);
        let drag_strip = ProgmanWin31Rect::new(drag_x, inner_y, drag_w, self.caption_interior_height);

        let client_y = inner_y + self.caption_total_height;
        let client_h = (rect.bottom() - b - client_y).max(0);
        let client_rect = ProgmanWin31Rect::new(inner_x, client_y, inner_w, client_h);

        let n = self.corner_notch_offset;
        let corner_notches = ProgmanWin31CornerNotches {
            top_left_x: rect.x + n,
            top_right_x: rect.right() - n,
            bottom_left_x: rect.x + n,
            bottom_right_x: rect.right() - n,
            left_top_y: rect.y + n,
            left_bottom_y: rect.bottom() - n,
            right_top_y: rect.y + n,
            right_bottom_y: rect.bottom() - n,
        };

        ProgmanWin31CaptionLayout {
            titlebar_interior,
            titlebar_total,
            system_menu_btn,
            minimize_btn,
            maximize_btn,
            drag_strip,
            client_rect,
            corner_notches,
        }
    }
}

/// `Options` menu toggles in Windows 3.1 `PROGMAN.EXE`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin31Options {
    pub auto_arrange: bool,
    pub minimize_on_use: bool,
    pub save_settings_on_exit: bool,
}

impl Default for ProgmanWin31Options {
    fn default() -> Self {
        Self {
            auto_arrange: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
        }
    }
}

/// A program item icon inside a Program Manager group (`.GRP`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin31Item {
    pub id: ProgmanItemId,
    pub title: String,
    pub command_line: String,
    pub working_dir: String,
    pub icon_x: i32,
    pub icon_y: i32,
}

/// Uniform minimized/closed Program Manager group icon layout along the bottom
/// of the MDI client (exact 32x32 mini-window tile with blue titlebar + 2x3
/// tiny item squares, 75px horizontal spacing, centered label underneath).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin31MinimizedIconLayout {
    pub group_id: ProgmanGroupId,
    pub label: String,
    pub cell_rect: ProgmanWin31Rect,
    pub icon_tile_rect: ProgmanWin31Rect,
    pub label_rect: ProgmanWin31Rect,
    pub has_blue_titlebar: bool,
    pub mini_item_rows: u8,
    pub mini_item_cols: u8,
    pub selected: bool,
    pub selection_bg_color: u32,
}

/// An MDI child Program Group window (`.GRP`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin31Group {
    pub id: ProgmanGroupId,
    pub title: String,
    pub rect: ProgmanWin31Rect,
    pub restore_rect: ProgmanWin31Rect,
    pub minimized_icon_rect: ProgmanWin31Rect,
    pub state: ProgmanWin31GroupState,
    pub z_order: i32,
    pub active: bool,
    pub items: Vec<ProgmanWin31Item>,
}

/// Active titlebar drag state for an open MDI child group window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin31GroupDrag {
    pub group_id: ProgmanGroupId,
    pub grab_offset_x: i32,
    pub grab_offset_y: i32,
}

/// Active inter-group program item drag state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProgmanWin31ItemDrag {
    pub source_group_id: ProgmanGroupId,
    pub item_id: ProgmanItemId,
}

/// Launch request produced when double-clicking a program item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgmanWin31LaunchRequest {
    pub group_id: ProgmanGroupId,
    pub item_id: ProgmanItemId,
    pub title: String,
    pub command_line: String,
    pub working_dir: String,
    pub minimized_progman: bool,
}

#[inline]
fn clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if lo > hi {
        lo
    } else {
        v.clamp(lo, hi)
    }
}

// ---------------------------------------------------------------------------
// ProgmanWin31State
// ---------------------------------------------------------------------------

/// Authentic Windows 3.1 / 3.11 `PROGMAN.EXE` MDI shell state machine.
#[derive(Clone, Debug)]
pub struct ProgmanWin31State {
    pub mdi_client: ProgmanWin31Rect,
    pub metrics: ProgmanWin31Metrics,
    pub options: ProgmanWin31Options,
    pub progman_minimized: bool,
    groups: BTreeMap<ProgmanGroupId, ProgmanWin31Group>,
    next_z_order: i32,
    active_group_drag: Option<ProgmanWin31GroupDrag>,
    active_item_drag: Option<ProgmanWin31ItemDrag>,
}

impl ProgmanWin31State {
    /// Creates a classic Windows 3.1 / 3.11 Program Manager with `Main` open by
    /// default and `Accessories`, `Games`, `StartUp`, and `Applications` parked
    /// as minimized group icons along the bottom of the MDI client.
    pub fn new(mdi_client: ProgmanWin31Rect) -> Self {
        let mut state = Self {
            mdi_client,
            metrics: ProgmanWin31Metrics::default(),
            options: ProgmanWin31Options::default(),
            progman_minimized: false,
            groups: BTreeMap::new(),
            next_z_order: 1,
            active_group_drag: None,
            active_item_drag: None,
        };

        let main_rect = ProgmanWin31Rect::new(
            mdi_client.x + 8,
            mdi_client.y + 8,
            (mdi_client.width - 32).clamp(PROGMAN_WIN31_GROUP_MIN_WIDTH_PX, 440),
            (mdi_client.height - 80).clamp(PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX, 260),
        );

        state.insert_default_group(
            1,
            "Main",
            main_rect,
            ProgmanWin31GroupState::Normal,
            vec![
                (101, "File Manager", "WINFILE.EXE", "C:\\WINDOWS"),
                (102, "Control Panel", "CONTROL.EXE", "C:\\WINDOWS"),
                (103, "Print Manager", "PRINTMAN.EXE", "C:\\WINDOWS"),
                (104, "Clipboard Viewer", "CLIPBRD.EXE", "C:\\WINDOWS"),
                (105, "MS-DOS Prompt", "DOSPRMPT.PIF", "C:\\"),
                (106, "Windows Setup", "SETUP.EXE", "C:\\WINDOWS"),
                (107, "PIF Editor", "PIFEDIT.EXE", "C:\\WINDOWS"),
                (108, "Read Me", "WRITE.EXE README.WRI", "C:\\WINDOWS"),
            ],
        );

        state.insert_default_group(
            2,
            "Accessories",
            ProgmanWin31Rect::new(mdi_client.x + 30, mdi_client.y + 30, 420, 240),
            ProgmanWin31GroupState::Minimized,
            vec![
                (201, "Write", "WRITE.EXE", "C:\\WINDOWS"),
                (202, "Paintbrush", "PBRUSH.EXE", "C:\\WINDOWS"),
                (203, "Terminal", "TERMINAL.EXE", "C:\\WINDOWS"),
                (204, "Notepad", "NOTEPAD.EXE", "C:\\WINDOWS"),
                (205, "Calculator", "CALC.EXE", "C:\\WINDOWS"),
                (206, "Clock", "CLOCK.EXE", "C:\\WINDOWS"),
            ],
        );

        state.insert_default_group(
            3,
            "Games",
            ProgmanWin31Rect::new(mdi_client.x + 52, mdi_client.y + 52, 320, 180),
            ProgmanWin31GroupState::Minimized,
            vec![
                (301, "Solitaire", "SOL.EXE", "C:\\WINDOWS"),
                (302, "Minesweeper", "WINMINE.EXE", "C:\\WINDOWS"),
            ],
        );

        state.insert_default_group(
            4,
            "StartUp",
            ProgmanWin31Rect::new(mdi_client.x + 74, mdi_client.y + 74, 300, 160),
            ProgmanWin31GroupState::Minimized,
            vec![],
        );

        state.insert_default_group(
            5,
            "Applications",
            ProgmanWin31Rect::new(mdi_client.x + 96, mdi_client.y + 96, 320, 180),
            ProgmanWin31GroupState::Minimized,
            vec![(501, "MS-DOS Editor", "EDIT.COM", "C:\\DOS")],
        );

        state.arrange_minimized_group_icons();
        state.focus_group(1);
        state
    }

    fn insert_default_group(
        &mut self,
        id: ProgmanGroupId,
        title: &str,
        rect: ProgmanWin31Rect,
        group_state: ProgmanWin31GroupState,
        raw_items: Vec<(ProgmanItemId, &str, &str, &str)>,
    ) {
        let items = raw_items
            .into_iter()
            .map(|(item_id, name, cmd, dir)| ProgmanWin31Item {
                id: item_id,
                title: name.to_string(),
                command_line: cmd.to_string(),
                working_dir: dir.to_string(),
                icon_x: 0,
                icon_y: 0,
            })
            .collect();
        let z = self.next_z_order;
        self.next_z_order += 1;
        let mut group = ProgmanWin31Group {
            id,
            title: title.to_string(),
            rect,
            restore_rect: rect,
            minimized_icon_rect: ProgmanWin31Rect::default(),
            state: group_state,
            z_order: z,
            active: false,
            items,
        };
        layout_group_icons(&mut group, &self.metrics);
        self.groups.insert(id, group);
    }

    pub fn menu_bar_labels(&self) -> &'static [&'static str] {
        &PROGMAN_WIN31_MENUS
    }

    pub fn group(&self, id: ProgmanGroupId) -> Option<&ProgmanWin31Group> {
        self.groups.get(&id)
    }

    pub fn group_by_title(&self, title: &str) -> Option<&ProgmanWin31Group> {
        self.groups
            .values()
            .find(|g| g.title.eq_ignore_ascii_case(title))
    }

    pub fn groups(&self) -> impl Iterator<Item = &ProgmanWin31Group> {
        self.groups.values()
    }

    pub fn active_group(&self) -> Option<&ProgmanWin31Group> {
        self.groups.values().find(|g| g.active)
    }

    /// Returns open (non-minimized) MDI child groups sorted bottom-to-top by Z-order.
    pub fn open_groups_by_z_order(&self) -> Vec<&ProgmanWin31Group> {
        let mut open: Vec<&ProgmanWin31Group> = self
            .groups
            .values()
            .filter(|g| g.state != ProgmanWin31GroupState::Minimized)
            .collect();
        open.sort_by_key(|g| (g.z_order, g.id));
        open
    }

    pub fn group_caption_layout(&self, id: ProgmanGroupId) -> Option<ProgmanWin31CaptionLayout> {
        let g = self.groups.get(&id)?;
        Some(self.metrics.compute_group_caption_layout(g.rect))
    }

    /// Brings an MDI child group to the top of the Z-order and marks it active.
    pub fn focus_group(&mut self, id: ProgmanGroupId) -> bool {
        if !self.groups.contains_key(&id) {
            return false;
        }
        for g in self.groups.values_mut() {
            g.active = g.id == id;
        }
        if let Some(g) = self.groups.get_mut(&id) {
            g.z_order = self.next_z_order;
            self.next_z_order += 1;
        }
        true
    }

    // -----------------------------------------------------------------------
    // Minimize / Restore / Maximize & double-click minimized group icon
    // -----------------------------------------------------------------------

    /// Minimizes an open MDI child group to an icon parked along the bottom of
    /// the MDI client.
    pub fn minimize_group(&mut self, id: ProgmanGroupId) -> bool {
        let Some(g) = self.groups.get_mut(&id) else {
            return false;
        };
        if g.state == ProgmanWin31GroupState::Normal {
            g.restore_rect = g.rect;
        }
        g.state = ProgmanWin31GroupState::Minimized;
        g.active = false;
        self.arrange_minimized_group_icons();

        // Focus topmost remaining open group if any.
        let next_active = self
            .open_groups_by_z_order()
            .last()
            .map(|top| top.id);
        if let Some(next_id) = next_active {
            self.focus_group(next_id);
        }
        true
    }

    /// Restores a minimized or maximized MDI child group to its normal rect
    /// and focuses it on top of the Z-order.
    pub fn restore_group(&mut self, id: ProgmanGroupId) -> Option<ProgmanWin31Rect> {
        let metrics = self.metrics;
        let rect = {
            let g = self.groups.get_mut(&id)?;
            g.state = ProgmanWin31GroupState::Normal;
            g.rect = g.restore_rect;
            if self.options.auto_arrange {
                layout_group_icons(g, &metrics);
            }
            g.rect
        };
        self.arrange_minimized_group_icons();
        self.focus_group(id);
        Some(rect)
    }

    /// Maximizes an MDI child group to fill the MDI client area.
    pub fn maximize_group(&mut self, id: ProgmanGroupId) -> Option<ProgmanWin31Rect> {
        let client = self.mdi_client;
        let metrics = self.metrics;
        let rect = {
            let g = self.groups.get_mut(&id)?;
            if g.state == ProgmanWin31GroupState::Normal {
                g.restore_rect = g.rect;
            }
            g.state = ProgmanWin31GroupState::Maximized;
            g.rect = client;
            if self.options.auto_arrange {
                layout_group_icons(g, &metrics);
            }
            g.rect
        };
        self.arrange_minimized_group_icons();
        self.focus_group(id);
        Some(rect)
    }

    /// Double-clicks at `(x, y)` in the MDI client: if a minimized group icon
    /// is hit, restores it into a draggable MDI child window and returns its ID.
    pub fn double_click_minimized_icon(&mut self, x: i32, y: i32) -> Option<ProgmanGroupId> {
        let hit_id = self
            .groups
            .values()
            .find(|g| {
                g.state == ProgmanWin31GroupState::Minimized
                    && g.minimized_icon_rect.contains(x, y)
            })
            .map(|g| g.id)?;
        self.restore_group(hit_id)?;
        Some(hit_id)
    }

    // -----------------------------------------------------------------------
    // Multi-group titlebar dragging & border resizing
    // -----------------------------------------------------------------------

    /// Hit-tests open MDI child group titlebars top-to-bottom by Z-order.
    pub fn hit_test_group_titlebar(&self, x: i32, y: i32) -> Option<ProgmanGroupId> {
        let open = self.open_groups_by_z_order();
        for g in open.into_iter().rev() {
            if g.state != ProgmanWin31GroupState::Normal {
                continue;
            }
            let layout = self.metrics.compute_group_caption_layout(g.rect);
            if layout.drag_strip.contains(x, y) || layout.titlebar_interior.contains(x, y) {
                return Some(g.id);
            }
        }
        None
    }

    /// Begins dragging an open MDI child group by its titlebar, raising it to top Z-order.
    pub fn begin_group_drag(&mut self, x: i32, y: i32) -> Option<ProgmanWin31GroupDrag> {
        let group_id = self.hit_test_group_titlebar(x, y)?;
        self.focus_group(group_id);
        let g = self.groups.get(&group_id)?;
        let drag = ProgmanWin31GroupDrag {
            group_id,
            grab_offset_x: x - g.rect.x,
            grab_offset_y: y - g.rect.y,
        };
        self.active_group_drag = Some(drag);
        Some(drag)
    }

    /// Updates the dragged MDI child group's position, clamped so its titlebar
    /// stays reachable inside `mdi_client`.
    pub fn update_group_drag(&mut self, x: i32, y: i32) -> Option<ProgmanWin31Rect> {
        let drag = self.active_group_drag?;
        let client = self.mdi_client;
        let g = self.groups.get_mut(&drag.group_id)?;
        let cand_x = x - drag.grab_offset_x;
        let cand_y = y - drag.grab_offset_y;
        let max_x = client.right() - 32;
        let max_y = client.bottom() - PROGMAN_WIN31_CAPTION_TOTAL_PX;
        let clamped_x = clamp_i32(cand_x, client.x - g.rect.width + 32, max_x);
        let clamped_y = clamp_i32(cand_y, client.y, max_y);

        g.rect.x = clamped_x;
        g.rect.y = clamped_y;
        g.restore_rect = g.rect;
        Some(g.rect)
    }

    /// Ends the active MDI group titlebar drag.
    pub fn end_group_drag(&mut self) -> Option<ProgmanGroupId> {
        self.active_group_drag.take().map(|d| d.group_id)
    }

    /// Resizes an open MDI child group, enforcing minimum Win 3.1 group size and
    /// re-arranging its icons automatically when `Options -> Auto Arrange` is on.
    pub fn resize_group(
        &mut self,
        id: ProgmanGroupId,
        new_width: i32,
        new_height: i32,
    ) -> Option<ProgmanWin31Rect> {
        let client = self.mdi_client;
        let metrics = self.metrics;
        let auto_arrange = self.options.auto_arrange;
        let g = self.groups.get_mut(&id)?;
        if g.state == ProgmanWin31GroupState::Minimized {
            return None;
        }
        g.state = ProgmanWin31GroupState::Normal;
        let max_w = (client.right() - g.rect.x).max(PROGMAN_WIN31_GROUP_MIN_WIDTH_PX);
        let max_h = (client.bottom() - g.rect.y).max(PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX);
        g.rect.width = clamp_i32(new_width, PROGMAN_WIN31_GROUP_MIN_WIDTH_PX, max_w);
        g.rect.height = clamp_i32(new_height, PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX, max_h);
        g.restore_rect = g.rect;
        if auto_arrange {
            layout_group_icons(g, &metrics);
        }
        Some(g.rect)
    }

    // -----------------------------------------------------------------------
    // Window -> Cascade / Tile / Arrange Icons
    // -----------------------------------------------------------------------

    /// `Window -> Cascade` for all open MDI child group windows.
    pub fn cascade_groups(&mut self) -> usize {
        let open_ids: Vec<ProgmanGroupId> = self
            .open_groups_by_z_order()
            .into_iter()
            .map(|g| g.id)
            .collect();
        if open_ids.is_empty() {
            return 0;
        }
        let client = self.mdi_client;
        let metrics = self.metrics;
        let base_w = ((client.width * 3) / 4).max(PROGMAN_WIN31_GROUP_MIN_WIDTH_PX);
        let base_h = ((client.height * 3) / 4).max(PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX);

        for (idx, id) in open_ids.iter().enumerate() {
            if let Some(g) = self.groups.get_mut(id) {
                let step = (idx as i32) * PROGMAN_WIN31_CASCADE_STEP_PX;
                g.state = ProgmanWin31GroupState::Normal;
                g.rect = ProgmanWin31Rect::new(client.x + step, client.y + step, base_w, base_h);
                g.restore_rect = g.rect;
                if self.options.auto_arrange {
                    layout_group_icons(g, &metrics);
                }
            }
        }
        open_ids.len()
    }

    /// `Window -> Tile` for all open MDI child group windows in a grid.
    pub fn tile_groups(&mut self) -> usize {
        let open_ids: Vec<ProgmanGroupId> = self
            .open_groups_by_z_order()
            .into_iter()
            .map(|g| g.id)
            .collect();
        let open_count = open_ids.len() as i32;
        if open_count == 0 {
            return 0;
        }

        let has_minimized = self
            .groups
            .values()
            .any(|g| g.state == ProgmanWin31GroupState::Minimized);
        let client = self.mdi_client;
        let metrics = self.metrics;
        let avail_h = if has_minimized {
            (client.height - PROGMAN_WIN31_MIN_ICON_H_PX - 8).max(PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX)
        } else {
            client.height
        };

        let mut cols = 1;
        while cols * cols < open_count {
            cols += 1;
        }
        let rows = (open_count + cols - 1) / cols;

        for (idx, id) in open_ids.iter().enumerate() {
            let idx_i32 = idx as i32;
            let r = idx_i32 / cols;
            let c = idx_i32 % cols;
            let x0 = client.x + (client.width * c) / cols;
            let x1 = client.x + (client.width * (c + 1)) / cols;
            let y0 = client.y + (avail_h * r) / rows;
            let y1 = client.y + (avail_h * (r + 1)) / rows;
            if let Some(g) = self.groups.get_mut(id) {
                g.state = ProgmanWin31GroupState::Normal;
                g.rect = ProgmanWin31Rect::new(x0, y0, x1 - x0, y1 - y0);
                g.restore_rect = g.rect;
                if self.options.auto_arrange {
                    layout_group_icons(g, &metrics);
                }
            }
        }
        open_ids.len()
    }

    /// `Window -> Arrange Icons`: arranges icons in the active group (and parks
    /// minimized group icons neatly along the bottom of the MDI client).
    pub fn arrange_icons(&mut self) -> usize {
        let metrics = self.metrics;
        let mut arranged = 0;
        if let Some(active_id) = self.active_group().map(|g| g.id) {
            if let Some(g) = self.groups.get_mut(&active_id) {
                arranged = layout_group_icons(g, &metrics);
            }
        }
        self.arrange_minimized_group_icons();
        arranged
    }

    pub fn arrange_minimized_group_icons(&mut self) -> usize {
        let usable_w = (self.mdi_client.width - 8).max(PROGMAN_WIN31_MIN_ICON_SPACING_X_PX);
        let cols = (usable_w / PROGMAN_WIN31_MIN_ICON_SPACING_X_PX).max(1);
        let mut idx = 0i32;
        for g in self.groups.values_mut() {
            if g.state != ProgmanWin31GroupState::Minimized {
                continue;
            }
            let col = idx % cols;
            let row = idx / cols;
            g.minimized_icon_rect = ProgmanWin31Rect::new(
                self.mdi_client.x + 8 + col * PROGMAN_WIN31_MIN_ICON_SPACING_X_PX,
                self.mdi_client.bottom() - (row + 1) * PROGMAN_WIN31_MIN_ICON_H_PX - 6,
                PROGMAN_WIN31_MIN_ICON_W_PX,
                PROGMAN_WIN31_MIN_ICON_H_PX,
            );
            idx += 1;
        }
        idx as usize
    }

    /// Updates the MDI client bounds and reflows minimized group icons cleanly.
    pub fn set_mdi_client(&mut self, mdi_client: ProgmanWin31Rect) {
        self.mdi_client = mdi_client;
        self.arrange_minimized_group_icons();
    }

    /// Returns uniform 32x32 minimized group icon layouts (with centered label
    /// rects and selection highlight metadata) for all minimized groups.
    pub fn minimized_icon_layouts(&self) -> Vec<ProgmanWin31MinimizedIconLayout> {
        self.groups
            .values()
            .filter(|g| g.state == ProgmanWin31GroupState::Minimized)
            .map(|g| {
                let cell = g.minimized_icon_rect;
                let tile_x = cell.x + (cell.width - PROGMAN_WIN31_MIN_ICON_TILE_PX) / 2;
                let tile_y = cell.y + 2;
                let icon_tile_rect = ProgmanWin31Rect::new(
                    tile_x,
                    tile_y,
                    PROGMAN_WIN31_MIN_ICON_TILE_PX,
                    PROGMAN_WIN31_MIN_ICON_TILE_PX,
                );
                let label_rect = ProgmanWin31Rect::new(
                    cell.x + 2,
                    tile_y + PROGMAN_WIN31_MIN_ICON_TILE_PX + 4,
                    (cell.width - 4).max(0),
                    PROGMAN_WIN31_MIN_ICON_LABEL_H_PX,
                );
                ProgmanWin31MinimizedIconLayout {
                    group_id: g.id,
                    label: g.title.clone(),
                    cell_rect: cell,
                    icon_tile_rect,
                    label_rect,
                    has_blue_titlebar: true,
                    mini_item_rows: PROGMAN_WIN31_MIN_ICON_MINI_ROWS,
                    mini_item_cols: PROGMAN_WIN31_MIN_ICON_MINI_COLS,
                    selected: g.active,
                    selection_bg_color: self.metrics.active_caption_color,
                }
            })
            .collect()
    }

    // -----------------------------------------------------------------------
    // Options -> Auto Arrange / Minimize on Use / Save Settings on Exit
    // -----------------------------------------------------------------------

    pub fn toggle_auto_arrange(&mut self) -> bool {
        self.options.auto_arrange = !self.options.auto_arrange;
        if self.options.auto_arrange {
            let metrics = self.metrics;
            for g in self.groups.values_mut() {
                layout_group_icons(g, &metrics);
            }
        }
        self.options.auto_arrange
    }

    pub fn toggle_minimize_on_use(&mut self) -> bool {
        self.options.minimize_on_use = !self.options.minimize_on_use;
        self.options.minimize_on_use
    }

    pub fn toggle_save_settings_on_exit(&mut self) -> bool {
        self.options.save_settings_on_exit = !self.options.save_settings_on_exit;
        self.options.save_settings_on_exit
    }

    // -----------------------------------------------------------------------
    // Inter-group program item drag-and-drop & double-click launch
    // -----------------------------------------------------------------------

    /// Starts dragging a program item out of `source_group_id`.
    pub fn begin_item_drag(
        &mut self,
        source_group_id: ProgmanGroupId,
        item_id: ProgmanItemId,
    ) -> Option<ProgmanWin31ItemDrag> {
        let g = self.groups.get(&source_group_id)?;
        if !g.items.iter().any(|it| it.id == item_id) {
            return None;
        }
        let drag = ProgmanWin31ItemDrag {
            source_group_id,
            item_id,
        };
        self.active_item_drag = Some(drag);
        Some(drag)
    }

    /// Drops the currently dragged program item at MDI client coordinates `(x, y)`,
    /// transferring it to the topmost open group window (or minimized group icon)
    /// under `(x, y)`.
    pub fn drop_item_at(&mut self, x: i32, y: i32) -> Option<ProgmanGroupId> {
        let drag = self.active_item_drag.take()?;

        // Check open groups top-to-bottom by Z-order first.
        let target_group = self
            .open_groups_by_z_order()
            .into_iter()
            .rev()
            .find(|g| g.rect.contains(x, y))
            .map(|g| g.id)
            .or_else(|| {
                // Also allow dropping onto a minimized group icon at the bottom.
                self.groups
                    .values()
                    .find(|g| {
                        g.state == ProgmanWin31GroupState::Minimized
                            && g.minimized_icon_rect.contains(x, y)
                    })
                    .map(|g| g.id)
            })?;

        if self.move_item_between_groups(drag.source_group_id, target_group, drag.item_id) {
            Some(target_group)
        } else {
            None
        }
    }

    /// Moves a program item from `source_group_id` to `target_group_id`.
    pub fn move_item_between_groups(
        &mut self,
        source_group_id: ProgmanGroupId,
        target_group_id: ProgmanGroupId,
        item_id: ProgmanItemId,
    ) -> bool {
        if source_group_id == target_group_id
            || !self.groups.contains_key(&source_group_id)
            || !self.groups.contains_key(&target_group_id)
        {
            return false;
        }
        let Some(pos) = self.groups[&source_group_id]
            .items
            .iter()
            .position(|it| it.id == item_id)
        else {
            return false;
        };
        let item = self.groups.get_mut(&source_group_id).unwrap().items.remove(pos);
        self.groups.get_mut(&target_group_id).unwrap().items.push(item);

        if self.options.auto_arrange {
            let metrics = self.metrics;
            if let Some(src) = self.groups.get_mut(&source_group_id) {
                layout_group_icons(src, &metrics);
            }
            if let Some(dst) = self.groups.get_mut(&target_group_id) {
                layout_group_icons(dst, &metrics);
            }
        }
        true
    }

    /// Double-clicks a program item inside `group_id`, returning the launch
    /// request and minimizing Program Manager if `Options -> Minimize on Use` is set.
    pub fn double_click_item(
        &mut self,
        group_id: ProgmanGroupId,
        item_id: ProgmanItemId,
    ) -> Option<ProgmanWin31LaunchRequest> {
        let item = self
            .groups
            .get(&group_id)?
            .items
            .iter()
            .find(|it| it.id == item_id)?
            .clone();
        if self.options.minimize_on_use {
            self.progman_minimized = true;
        }
        Some(ProgmanWin31LaunchRequest {
            group_id,
            item_id: item.id,
            title: item.title,
            command_line: item.command_line,
            working_dir: item.working_dir,
            minimized_progman: self.progman_minimized,
        })
    }
}

fn layout_group_icons(group: &mut ProgmanWin31Group, metrics: &ProgmanWin31Metrics) -> usize {
    let client = metrics.compute_group_caption_layout(group.rect).client_rect;
    let cols = (client.width / PROGMAN_WIN31_ICON_CELL_W_PX).max(1) as usize;
    for (idx, item) in group.items.iter_mut().enumerate() {
        let col = (idx % cols) as i32;
        let row = (idx / cols) as i32;
        item.icon_x = 12 + col * PROGMAN_WIN31_ICON_CELL_W_PX;
        item.icon_y = 8 + row * PROGMAN_WIN31_ICON_CELL_H_PX;
    }
    group.items.len()
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn client_640x420() -> ProgmanWin31Rect {
        ProgmanWin31Rect::new(0, 0, 640, 420)
    }

    #[test]
    fn caption_metrics_match_exact_18px_interior_19px_total_and_corner_notches() {
        let pm = ProgmanWin31State::new(client_640x420());
        assert_eq!(pm.menu_bar_labels(), &["File", "Options", "Window", "Help"]);
        assert_eq!(pm.metrics.caption_interior_height, 18);
        assert_eq!(pm.metrics.caption_total_height, 19);
        assert_eq!(pm.metrics.border_width, 3);
        assert_eq!(pm.metrics.corner_notch_offset, 18);
        assert_eq!(pm.metrics.active_caption_color, 0xFF00_0080);

        let layout = pm.group_caption_layout(1).unwrap();
        assert_eq!(layout.titlebar_interior.height, 18);
        assert_eq!(layout.titlebar_total.height, 19);
        assert_eq!(layout.system_menu_btn.width, 18);
        assert_eq!(layout.system_menu_btn.height, 18);
        assert_eq!(layout.minimize_btn.width, 18);
        assert_eq!(layout.maximize_btn.width, 18);

        let r = pm.group(1).unwrap().rect;
        assert_eq!(layout.corner_notches.top_left_x, r.x + 18);
        assert_eq!(layout.corner_notches.top_right_x, r.right() - 18);
        assert_eq!(layout.corner_notches.left_top_y, r.y + 18);
        assert_eq!(layout.corner_notches.left_bottom_y, r.bottom() - 18);
    }

    #[test]
    fn multi_group_open_minimized_icon_drag_and_z_order_focus() {
        let mut pm = ProgmanWin31State::new(client_640x420());

        // Main is open by default; Accessories, Games, StartUp, Applications are minimized.
        assert_eq!(pm.group(1).unwrap().state, ProgmanWin31GroupState::Normal);
        for id in [2, 3, 4, 5] {
            assert_eq!(pm.group(id).unwrap().state, ProgmanWin31GroupState::Minimized);
        }

        // Double-click the minimized Accessories icon along the bottom to open it.
        let acc_icon = pm.group(2).unwrap().minimized_icon_rect;
        let opened = pm.double_click_minimized_icon(acc_icon.x + 10, acc_icon.y + 10);
        assert_eq!(opened, Some(2));
        assert_eq!(pm.group(2).unwrap().state, ProgmanWin31GroupState::Normal);
        assert_eq!(pm.active_group().unwrap().id, 2);

        // Drag Accessories by its titlebar.
        let acc_tb = pm.group_caption_layout(2).unwrap().drag_strip;
        let drag = pm.begin_group_drag(acc_tb.x + 20, acc_tb.y + 5).unwrap();
        assert_eq!(drag.group_id, 2);
        let moved = pm.update_group_drag(acc_tb.x + 120, acc_tb.y + 65).unwrap();
        assert_eq!(moved.x, 130);
        assert_eq!(moved.y, 90);
        assert_eq!(pm.end_group_drag(), Some(2));

        // Resize Accessories and verify min-size clamping.
        let resized = pm.resize_group(2, 260, 170).unwrap();
        assert_eq!(resized.width, 260);
        assert_eq!(resized.height, 170);
        let min_clamped = pm.resize_group(2, 50, 40).unwrap();
        assert_eq!(min_clamped.width, PROGMAN_WIN31_GROUP_MIN_WIDTH_PX);
        assert_eq!(min_clamped.height, PROGMAN_WIN31_GROUP_MIN_HEIGHT_PX);

        // Now drag Main by its titlebar; Main rises above Accessories in Z-order.
        let main_tb = pm.group_caption_layout(1).unwrap().drag_strip;
        let drag_main = pm.begin_group_drag(main_tb.x + 20, main_tb.y + 5).unwrap();
        assert_eq!(drag_main.group_id, 1);
        assert_eq!(pm.active_group().unwrap().id, 1);
        assert!(pm.group(1).unwrap().z_order > pm.group(2).unwrap().z_order);
        let main_moved = pm.update_group_drag(main_tb.x + 40, main_tb.y + 25).unwrap();
        assert_eq!(main_moved.x, 28);
        assert_eq!(main_moved.y, 28);
        pm.end_group_drag();
        assert!(pm.arrange_icons() > 0);
    }

    #[test]
    fn minimize_restore_maximize_cascade_and_tile() {
        let mut pm = ProgmanWin31State::new(client_640x420());
        pm.restore_group(2);
        pm.restore_group(3);
        assert_eq!(pm.open_groups_by_z_order().len(), 3);

        // Cascade arranges all 3 open groups in 22px stair-step.
        assert_eq!(pm.cascade_groups(), 3);
        let open = pm.open_groups_by_z_order();
        assert_eq!(open[0].rect.x, 0);
        assert_eq!(open[1].rect.x, 22);
        assert_eq!(open[2].rect.x, 44);
        assert_eq!(open[2].rect.y, 44);

        // Tile arranges all 3 open groups in a 2x2 grid above the minimized icons row.
        assert_eq!(pm.tile_groups(), 3);
        assert_eq!(pm.group(1).unwrap().rect.width, 320);
        assert_eq!(pm.group(2).unwrap().rect.width, 320);

        // Maximize fills MDI client; restore returns to previous rect; minimize parks icon.
        let max_r = pm.maximize_group(1).unwrap();
        assert_eq!(max_r, client_640x420());
        assert_eq!(pm.group(1).unwrap().state, ProgmanWin31GroupState::Maximized);

        pm.restore_group(1);
        assert_eq!(pm.group(1).unwrap().state, ProgmanWin31GroupState::Normal);
        assert_eq!(pm.group(1).unwrap().rect.width, 320);

        assert!(pm.minimize_group(1));
        assert_eq!(pm.group(1).unwrap().state, ProgmanWin31GroupState::Minimized);
        assert!(pm.group(1).unwrap().minimized_icon_rect.width > 0);
        assert_ne!(pm.active_group().unwrap().id, 1);
    }

    #[test]
    fn inter_group_item_drag_options_and_double_click_launch() {
        let mut pm = ProgmanWin31State::new(client_640x420());
        pm.restore_group(2); // Open Accessories
        pm.tile_groups();

        // Drag "Notepad" (204) from Accessories (2) onto Main (1) via coordinates.
        let main_rect = pm.group(1).unwrap().rect;
        assert!(pm.begin_item_drag(2, 204).is_some());
        let dropped = pm.drop_item_at(main_rect.x + 20, main_rect.y + 40);
        assert_eq!(dropped, Some(1));
        assert!(!pm.group(2).unwrap().items.iter().any(|it| it.id == 204));
        assert!(pm.group(1).unwrap().items.iter().any(|it| it.id == 204));

        // Options toggles: enable Minimize on Use, then double-click Notepad in Main.
        assert!(pm.toggle_minimize_on_use());
        assert!(!pm.toggle_save_settings_on_exit());
        assert!(!pm.toggle_auto_arrange());
        assert!(pm.toggle_auto_arrange());

        let launch = pm.double_click_item(1, 204).unwrap();
        assert_eq!(launch.title, "Notepad");
        assert_eq!(launch.command_line, "NOTEPAD.EXE");
        assert!(launch.minimized_progman);
        assert!(pm.progman_minimized);
    }

    #[test]
    fn minimized_group_icons_are_uniform_32x32_75px_spaced_and_wrap_upward() {
        let mut pm = ProgmanWin31State::new(client_640x420());
        let layouts = pm.minimized_icon_layouts();
        assert_eq!(layouts.len(), 4);

        // Verify uniform 32x32 tile, 75px horizontal spacing, bottom alignment, centered label.
        for (i, l) in layouts.iter().enumerate() {
            assert_eq!(l.icon_tile_rect.width, 32);
            assert_eq!(l.icon_tile_rect.height, 32);
            assert!(l.has_blue_titlebar);
            assert_eq!(l.mini_item_rows, 2);
            assert_eq!(l.mini_item_cols, 3);
            assert_eq!(l.cell_rect.width, 75);
            assert_eq!(l.cell_rect.y, layouts[0].cell_rect.y);
            assert_eq!(l.cell_rect.x, 8 + (i as i32) * 75);
            assert!(l.label_rect.y >= l.icon_tile_rect.bottom());
        }

        // Narrow MDI client (180px wide -> 2 columns per row) wraps row 2 cleanly upward.
        pm.set_mdi_client(ProgmanWin31Rect::new(0, 0, 180, 300));
        let wrapped = pm.minimized_icon_layouts();
        assert_eq!(wrapped.len(), 4);
        assert_eq!(wrapped[0].cell_rect.y, wrapped[1].cell_rect.y);
        assert_eq!(wrapped[2].cell_rect.y, wrapped[3].cell_rect.y);
        assert!(wrapped[2].cell_rect.bottom() <= wrapped[0].cell_rect.y);
        assert_eq!(wrapped[1].cell_rect.x - wrapped[0].cell_rect.x, 75);
        assert_eq!(wrapped[3].cell_rect.x - wrapped[2].cell_rect.x, 75);
    }
}
