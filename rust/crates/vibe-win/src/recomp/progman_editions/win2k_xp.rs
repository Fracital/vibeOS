//! 1:1 Rust port of Windows 2000 / XP `PROGMAN.EXE` (`c_ref/progman_win2k_xp.c`).
//!
//! Authentic Windows 2000 / XP legacy 32-bit MDI Program Manager:
//! - 18px MDI child caption bars, 4px 3D sizing borders, 16x14 classic buttons
//! - Win2000 active gradient `#0A246A -> #A6CAF0` on `#D4D0C8` face and
//!   WinXP Luna Blue active gradient `#0054E3 -> #3D95FF` on `#ECE9D8` face
//! - Multiple MDI groups (`Main`, `Accessories`, `Administrative Tools`, `Games`, `StartUp`)
//! - Full multi-group MDI dragging, resizing (with min-size clamping), z-order focus,
//!   minimize-to-titlebar-icon / restore / maximize
//! - `Window -> Cascade`, `Tile`, `Arrange Icons`
//! - `File -> Run`, `File -> New` (Group / Program Item), `File -> Properties`, and item launch

#![forbid(unsafe_code)]

pub const PM_WIN2K_CAPTION_HEIGHT: i32 = 18;
pub const PM_WIN2K_BORDER_WIDTH: i32 = 4;
pub const PM_WIN2K_BUTTON_WIDTH: i32 = 16;
pub const PM_WIN2K_BUTTON_HEIGHT: i32 = 14;
pub const PM_WIN2K_MIN_GROUP_W: i32 = 180;
pub const PM_WIN2K_MIN_GROUP_H: i32 = 110;
pub const PM_WIN2K_MINIMIZED_W: i32 = 160;
pub const PM_WIN2K_MINIMIZED_H: i32 = 24;
pub const PM_WIN2K_CASCADE_STEP: i32 = 24;
pub const PM_WIN2K_ICON_CELL_W: i32 = 76;
pub const PM_WIN2K_ICON_CELL_H: i32 = 64;

/// Top-level `PROGMAN.EXE` menu bar labels.
pub const PM_WIN2K_MENU_BAR: &[&str] = &["File", "Options", "Window", "Help"];

/// Visual theme variant for Windows 2000 / XP Program Manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgmanWin2kXpTheme {
    Win2000Classic,
    WinXpLunaBlue,
}

/// Authentic MDI frame and caption metrics for Windows 2000 / XP `PROGMAN.EXE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProgmanWin2kXpMetrics {
    pub caption_height: i32,
    pub border_width: i32,
    pub button_width: i32,
    pub button_height: i32,
    pub active_caption_start: u32,
    pub active_caption_end: u32,
    pub inactive_caption_start: u32,
    pub inactive_caption_end: u32,
    pub face_color: u32,
    pub mdi_workspace_color: u32,
    pub gradient_caption: bool,
}

impl ProgmanWin2kXpTheme {
    pub const fn metrics(self) -> ProgmanWin2kXpMetrics {
        match self {
            Self::Win2000Classic => ProgmanWin2kXpMetrics {
                caption_height: PM_WIN2K_CAPTION_HEIGHT,
                border_width: PM_WIN2K_BORDER_WIDTH,
                button_width: PM_WIN2K_BUTTON_WIDTH,
                button_height: PM_WIN2K_BUTTON_HEIGHT,
                active_caption_start: 0x0A24_6A,
                active_caption_end: 0xA6CA_F0,
                inactive_caption_start: 0x8080_80,
                inactive_caption_end: 0xC0C0_C0,
                face_color: 0xD4D0_C8,
                mdi_workspace_color: 0x8080_80,
                gradient_caption: true,
            },
            Self::WinXpLunaBlue => ProgmanWin2kXpMetrics {
                caption_height: PM_WIN2K_CAPTION_HEIGHT,
                border_width: PM_WIN2K_BORDER_WIDTH,
                button_width: PM_WIN2K_BUTTON_WIDTH,
                button_height: PM_WIN2K_BUTTON_HEIGHT,
                active_caption_start: 0x0054_E3,
                active_caption_end: 0x3D95_FF,
                inactive_caption_start: 0x7A96_DF,
                inactive_caption_end: 0x9DB9_EB,
                face_color: 0xECE9_D8,
                mdi_workspace_color: 0x8080_80,
                gradient_caption: true,
            },
        }
    }
}

/// Axis-aligned MDI rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MdiRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl MdiRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }
}

/// Program icon item inside an MDI Program Manager group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanItem {
    pub id: u32,
    pub title: String,
    pub command: String,
    pub working_dir: String,
    pub icon_x: i32,
    pub icon_y: i32,
}

/// Single MDI child group window inside `PROGMAN.EXE`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanGroup {
    pub id: u32,
    pub title: String,
    pub is_common: bool,
    pub rect: MdiRect,
    pub restore_rect: MdiRect,
    pub z_order: u32,
    pub minimized: bool,
    pub maximized: bool,
    pub items: Vec<ProgmanItem>,
    pub selected_item: Option<usize>,
}

impl ProgmanGroup {
    pub fn arrange_icons(&mut self) {
        let cols = ((self.rect.w - 16) / PM_WIN2K_ICON_CELL_W).max(1) as usize;
        for (idx, item) in self.items.iter_mut().enumerate() {
            let col = (idx % cols) as i32;
            let row = (idx / cols) as i32;
            item.icon_x = 12 + col * PM_WIN2K_ICON_CELL_W;
            item.icon_y = 10 + row * PM_WIN2K_ICON_CELL_H;
        }
    }
}

/// Launch event produced by double-clicking a program item or `File -> Run`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanLaunchEvent {
    pub title: String,
    pub command: String,
    pub working_dir: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MdiDragOp {
    Move {
        group_id: u32,
        start_x: i32,
        start_y: i32,
        orig_rect: MdiRect,
    },
    ResizeBottomRight {
        group_id: u32,
        start_x: i32,
        start_y: i32,
        orig_rect: MdiRect,
    },
}

/// Windows 2000 / XP `PROGMAN.EXE` MDI Program Manager state machine.
#[derive(Debug, Clone)]
pub struct ProgmanWin2kXp {
    pub theme: ProgmanWin2kXpTheme,
    pub mdi_client: MdiRect,
    pub groups: Vec<ProgmanGroup>,
    pub active_group_id: Option<u32>,
    pub auto_arrange: bool,
    pub minimize_on_use: bool,
    pub save_settings_on_exit: bool,
    pub last_launched: Option<ProgmanLaunchEvent>,
    next_group_id: u32,
    next_item_id: u32,
    next_z: u32,
    drag: Option<MdiDragOp>,
}

impl Default for ProgmanWin2kXp {
    fn default() -> Self {
        Self::new(ProgmanWin2kXpTheme::Win2000Classic, MdiRect::new(0, 0, 800, 540))
    }
}

impl ProgmanWin2kXp {
    /// Creates a Windows 2000 / XP Program Manager preloaded with authentic MDI groups:
    /// `Main`, `Accessories`, `Administrative Tools`, `Games`, and `StartUp`.
    pub fn new(theme: ProgmanWin2kXpTheme, mdi_client: MdiRect) -> Self {
        let mut pm = Self {
            theme,
            mdi_client,
            groups: Vec::new(),
            active_group_id: None,
            auto_arrange: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
            last_launched: None,
            next_group_id: 1,
            next_item_id: 1,
            next_z: 1,
            drag: None,
        };

        let main_id = pm.new_group("Main", true, MdiRect::new(16, 16, 360, 220));
        pm.new_item(main_id, "File Manager", "winfile.exe", "C:\\WINNT");
        pm.new_item(main_id, "Control Panel", "control.exe", "C:\\WINNT\\system32");
        pm.new_item(main_id, "Command Prompt", "cmd.exe", "C:\\WINNT\\system32");
        pm.new_item(main_id, "Task Manager", "taskmgr.exe", "C:\\WINNT\\system32");

        let acc_id = pm.new_group("Accessories", true, MdiRect::new(40, 44, 360, 220));
        pm.new_item(acc_id, "Notepad", "notepad.exe", "C:\\WINNT");
        pm.new_item(acc_id, "Calculator", "calc.exe", "C:\\WINNT\\system32");
        pm.new_item(acc_id, "Paint", "mspaint.exe", "C:\\WINNT\\system32");
        pm.new_item(acc_id, "WordPad", "wordpad.exe", "C:\\Program Files\\Windows NT\\Accessories");

        let admin_id = pm.new_group("Administrative Tools", true, MdiRect::new(64, 72, 340, 200));
        pm.new_item(admin_id, "Event Viewer", "eventvwr.msc", "C:\\WINNT\\system32");
        pm.new_item(admin_id, "Services", "services.msc", "C:\\WINNT\\system32");
        pm.new_item(admin_id, "Registry Editor", "regedit.exe", "C:\\WINNT");

        let games_id = pm.new_group("Games", true, MdiRect::new(88, 100, 320, 190));
        pm.new_item(games_id, "Minesweeper", "winmine.exe", "C:\\WINNT\\system32");
        pm.new_item(games_id, "Solitaire", "sol.exe", "C:\\WINNT\\system32");
        pm.new_item(games_id, "FreeCell", "freecell.exe", "C:\\WINNT\\system32");

        let startup_id = pm.new_group("StartUp", false, MdiRect::new(112, 128, 300, 170));
        pm.minimize_group(startup_id);

        pm.focus_group(main_id);
        pm
    }

    pub const fn metrics(&self) -> ProgmanWin2kXpMetrics {
        self.theme.metrics()
    }

    pub fn group(&self, id: u32) -> Option<&ProgmanGroup> {
        self.groups.iter().find(|g| g.id == id)
    }

    pub fn group_mut(&mut self, id: u32) -> Option<&mut ProgmanGroup> {
        self.groups.iter_mut().find(|g| g.id == id)
    }

    /// `File -> New -> Program Group`: creates a new MDI group window and focuses it.
    pub fn new_group(&mut self, title: &str, is_common: bool, rect: MdiRect) -> u32 {
        let id = self.next_group_id;
        self.next_group_id += 1;
        let z = self.next_z;
        self.next_z += 1;
        self.groups.push(ProgmanGroup {
            id,
            title: title.to_string(),
            is_common,
            rect,
            restore_rect: rect,
            z_order: z,
            minimized: false,
            maximized: false,
            items: Vec::new(),
            selected_item: None,
        });
        self.active_group_id = Some(id);
        id
    }

    /// `File -> New -> Program Item`: adds a launchable program icon to `group_id`.
    pub fn new_item(
        &mut self,
        group_id: u32,
        title: &str,
        command: &str,
        working_dir: &str,
    ) -> Option<u32> {
        let id = self.next_item_id;
        self.next_item_id += 1;
        let auto = self.auto_arrange;
        let grp = self.group_mut(group_id)?;
        grp.items.push(ProgmanItem {
            id,
            title: title.to_string(),
            command: command.to_string(),
            working_dir: working_dir.to_string(),
            icon_x: 12,
            icon_y: 10,
        });
        if auto {
            grp.arrange_icons();
        }
        Some(id)
    }

    /// `File -> Properties`: updates a program item's title, command line, and working directory.
    pub fn edit_item_properties(
        &mut self,
        group_id: u32,
        item_idx: usize,
        new_title: &str,
        new_command: &str,
        new_working_dir: &str,
    ) -> bool {
        let Some(grp) = self.group_mut(group_id) else {
            return false;
        };
        let Some(item) = grp.items.get_mut(item_idx) else {
            return false;
        };
        item.title = new_title.to_string();
        item.command = new_command.to_string();
        item.working_dir = new_working_dir.to_string();
        true
    }

    /// `File -> Run`: executes a direct command line and records `last_launched`.
    pub fn file_run(&mut self, command: &str) -> Option<ProgmanLaunchEvent> {
        let trimmed = command.trim();
        if trimmed.is_empty() {
            return None;
        }
        let ev = ProgmanLaunchEvent {
            title: trimmed.to_string(),
            command: trimmed.to_string(),
            working_dir: "C:\\WINNT\\system32".to_string(),
        };
        self.last_launched = Some(ev.clone());
        Some(ev)
    }

    /// Brings an MDI child group to the top of the z-order and marks it active.
    pub fn focus_group(&mut self, group_id: u32) -> bool {
        let z = self.next_z;
        let Some(grp) = self.group_mut(group_id) else {
            return false;
        };
        grp.z_order = z;
        self.next_z += 1;
        self.active_group_id = Some(group_id);
        true
    }

    /// Minimizes an MDI child group to a compact titlebar icon along the bottom of `mdi_client`.
    pub fn minimize_group(&mut self, group_id: u32) -> bool {
        let minimized_count = self.groups.iter().filter(|g| g.minimized).count() as i32;
        let client = self.mdi_client;
        let Some(grp) = self.group_mut(group_id) else {
            return false;
        };
        if !grp.minimized {
            if !grp.maximized {
                grp.restore_rect = grp.rect;
            }
            grp.minimized = true;
            grp.maximized = false;
            let slot_x = client.x + 4 + minimized_count * (PM_WIN2K_MINIMIZED_W + 4);
            let slot_y = (client.bottom() - PM_WIN2K_MINIMIZED_H - 4).max(client.y);
            grp.rect = MdiRect::new(slot_x, slot_y, PM_WIN2K_MINIMIZED_W, PM_WIN2K_MINIMIZED_H);
        }
        true
    }

    /// Maximizes an MDI child group to fill `mdi_client`.
    pub fn maximize_group(&mut self, group_id: u32) -> bool {
        let client = self.mdi_client;
        let Some(grp) = self.group_mut(group_id) else {
            return false;
        };
        if !grp.maximized && !grp.minimized {
            grp.restore_rect = grp.rect;
        }
        grp.minimized = false;
        grp.maximized = true;
        grp.rect = client;
        grp.arrange_icons();
        self.focus_group(group_id);
        true
    }

    /// Restores a minimized or maximized MDI child group to its `restore_rect`.
    pub fn restore_group(&mut self, group_id: u32) -> bool {
        let Some(grp) = self.group_mut(group_id) else {
            return false;
        };
        grp.minimized = false;
        grp.maximized = false;
        grp.rect = grp.restore_rect;
        grp.arrange_icons();
        self.focus_group(group_id);
        true
    }

    /// Begins dragging any MDI child group by its titlebar.
    pub fn begin_group_drag(&mut self, group_id: u32, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(orig_rect) = self
            .group(group_id)
            .filter(|g| !g.maximized)
            .map(|g| g.rect)
        else {
            return false;
        };
        self.focus_group(group_id);
        self.drag = Some(MdiDragOp::Move {
            group_id,
            start_x: pointer_x,
            start_y: pointer_y,
            orig_rect,
        });
        true
    }

    /// Updates an active MDI group titlebar drag clamped inside `mdi_client`.
    pub fn update_group_drag(&mut self, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(MdiDragOp::Move {
            group_id,
            start_x,
            start_y,
            orig_rect,
        }) = self.drag
        else {
            return false;
        };
        let dx = pointer_x - start_x;
        let dy = pointer_y - start_y;
        let max_x = (self.mdi_client.right() - 32).max(self.mdi_client.x);
        let max_y = (self.mdi_client.bottom() - PM_WIN2K_CAPTION_HEIGHT).max(self.mdi_client.y);
        let nx = (orig_rect.x + dx).clamp(self.mdi_client.x, max_x);
        let ny = (orig_rect.y + dy).clamp(self.mdi_client.y, max_y);
        if let Some(grp) = self.group_mut(group_id) {
            grp.rect.x = nx;
            grp.rect.y = ny;
            if !grp.minimized {
                grp.restore_rect = grp.rect;
            }
            return true;
        }
        false
    }

    /// Begins resizing an MDI child group from its bottom-right border.
    pub fn begin_group_resize(&mut self, group_id: u32, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(orig_rect) = self
            .group(group_id)
            .filter(|g| !g.minimized && !g.maximized)
            .map(|g| g.rect)
        else {
            return false;
        };
        self.focus_group(group_id);
        self.drag = Some(MdiDragOp::ResizeBottomRight {
            group_id,
            start_x: pointer_x,
            start_y: pointer_y,
            orig_rect,
        });
        true
    }

    /// Updates an active MDI group resize, enforcing `PM_WIN2K_MIN_GROUP_W` / `PM_WIN2K_MIN_GROUP_H`.
    pub fn update_group_resize(&mut self, pointer_x: i32, pointer_y: i32) -> bool {
        let Some(MdiDragOp::ResizeBottomRight {
            group_id,
            start_x,
            start_y,
            orig_rect,
        }) = self.drag
        else {
            return false;
        };
        let dx = pointer_x - start_x;
        let dy = pointer_y - start_y;
        let max_w = (self.mdi_client.right() - orig_rect.x).max(PM_WIN2K_MIN_GROUP_W);
        let max_h = (self.mdi_client.bottom() - orig_rect.y).max(PM_WIN2K_MIN_GROUP_H);
        let nw = (orig_rect.w + dx).clamp(PM_WIN2K_MIN_GROUP_W, max_w);
        let nh = (orig_rect.h + dy).clamp(PM_WIN2K_MIN_GROUP_H, max_h);
        let auto = self.auto_arrange;
        if let Some(grp) = self.group_mut(group_id) {
            grp.rect.w = nw;
            grp.rect.h = nh;
            grp.restore_rect = grp.rect;
            if auto {
                grp.arrange_icons();
            }
            return true;
        }
        false
    }

    /// Finishes any active MDI group drag or resize.
    pub fn end_drag(&mut self) -> bool {
        self.drag.take().is_some()
    }

    /// `Window -> Cascade`: cascades all non-minimized MDI groups in 24px diagonal steps.
    pub fn window_cascade(&mut self) -> usize {
        let w = ((self.mdi_client.w * 2) / 3).max(PM_WIN2K_MIN_GROUP_W);
        let h = ((self.mdi_client.h * 2) / 3).max(PM_WIN2K_MIN_GROUP_H);
        let mut count = 0usize;
        for grp in &mut self.groups {
            if grp.minimized {
                continue;
            }
            grp.maximized = false;
            let off = ((count % 8) as i32) * PM_WIN2K_CASCADE_STEP;
            grp.rect = MdiRect::new(self.mdi_client.x + off, self.mdi_client.y + off, w, h);
            grp.restore_rect = grp.rect;
            grp.arrange_icons();
            count += 1;
        }
        count
    }

    /// `Window -> Tile`: tiles all non-minimized MDI groups evenly across `mdi_client`.
    pub fn window_tile(&mut self) -> usize {
        let open: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| !g.minimized)
            .map(|(i, _)| i)
            .collect();
        let n = open.len();
        if n == 0 {
            return 0;
        }
        let col_w = self.mdi_client.w / n as i32;
        for (k, &idx) in open.iter().enumerate() {
            let x0 = self.mdi_client.x + (k as i32) * col_w;
            let x1 = if k + 1 == n {
                self.mdi_client.right()
            } else {
                x0 + col_w
            };
            let grp = &mut self.groups[idx];
            grp.maximized = false;
            grp.rect = MdiRect::new(x0, self.mdi_client.y, (x1 - x0).max(1), self.mdi_client.h);
            grp.restore_rect = grp.rect;
            grp.arrange_icons();
        }
        n
    }

    /// `Window -> Arrange Icons`: rearranges icons inside the active MDI group.
    pub fn window_arrange_icons(&mut self) -> bool {
        let Some(active) = self.active_group_id else {
            return false;
        };
        if let Some(grp) = self.group_mut(active) {
            grp.arrange_icons();
            return true;
        }
        false
    }

    /// Double-clicks/launches item `item_idx` inside `group_id`.
    pub fn launch_item(&mut self, group_id: u32, item_idx: usize) -> Option<ProgmanLaunchEvent> {
        let ev = {
            let grp = self.group_mut(group_id)?;
            let item = grp.items.get(item_idx)?;
            grp.selected_item = Some(item_idx);
            ProgmanLaunchEvent {
                title: item.title.clone(),
                command: item.command.clone(),
                working_dir: item.working_dir.clone(),
            }
        };
        self.last_launched = Some(ev.clone());
        Some(ev)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_win2k_gradient_and_xp_luna_metrics() {
        let m2k = ProgmanWin2kXpTheme::Win2000Classic.metrics();
        assert_eq!(m2k.caption_height, 18);
        assert_eq!(m2k.border_width, 4);
        assert_eq!(m2k.button_width, 16);
        assert_eq!(m2k.button_height, 14);
        assert_eq!(m2k.active_caption_start, 0x0A24_6A);
        assert_eq!(m2k.active_caption_end, 0xA6CA_F0);
        assert_eq!(m2k.face_color, 0xD4D0_C8);
        assert!(m2k.gradient_caption);

        let mxp = ProgmanWin2kXpTheme::WinXpLunaBlue.metrics();
        assert_eq!(mxp.caption_height, 18);
        assert_eq!(mxp.active_caption_start, 0x0054_E3);
        assert_eq!(mxp.active_caption_end, 0x3D95_FF);
        assert_eq!(mxp.face_color, 0xECE9_D8);
        assert!(mxp.gradient_caption);
    }

    #[test]
    fn multi_group_mdi_dragging_resizing_and_z_order_focus() {
        let mut pm = ProgmanWin2kXp::default();
        assert_eq!(pm.groups.len(), 5);
        let main_id = pm.groups[0].id;
        let acc_id = pm.groups[1].id;
        assert_eq!(pm.active_group_id, Some(main_id));

        // Drag Accessories group independently -> focuses it on top of z-order and moves it.
        let orig_acc = pm.group(acc_id).unwrap().rect;
        assert!(pm.begin_group_drag(acc_id, 60, 50));
        assert_eq!(pm.active_group_id, Some(acc_id));
        assert!(pm.group(acc_id).unwrap().z_order > pm.group(main_id).unwrap().z_order);
        assert!(pm.update_group_drag(160, 120));
        assert_eq!(pm.group(acc_id).unwrap().rect.x, orig_acc.x + 100);
        assert_eq!(pm.group(acc_id).unwrap().rect.y, orig_acc.y + 70);
        assert!(pm.end_drag());

        // Drag Main group independently -> focuses Main back on top without moving Accessories.
        let acc_after = pm.group(acc_id).unwrap().rect;
        assert!(pm.begin_group_drag(main_id, 30, 20));
        assert!(pm.update_group_drag(90, 80));
        assert!(pm.end_drag());
        assert_eq!(pm.active_group_id, Some(main_id));
        assert!(pm.group(main_id).unwrap().z_order > pm.group(acc_id).unwrap().z_order);
        assert_eq!(pm.group(acc_id).unwrap().rect, acc_after);

        // Resize Main group down past min size -> clamps cleanly to PM_WIN2K_MIN_GROUP_W/H.
        assert!(pm.begin_group_resize(main_id, 400, 300));
        assert!(pm.update_group_resize(100, 100));
        assert_eq!(pm.group(main_id).unwrap().rect.w, PM_WIN2K_MIN_GROUP_W);
        assert_eq!(pm.group(main_id).unwrap().rect.h, PM_WIN2K_MIN_GROUP_H);
        assert!(pm.end_drag());
    }

    #[test]
    fn cascade_tile_minimize_restore_maximize_and_file_commands() {
        let mut pm = ProgmanWin2kXp::new(
            ProgmanWin2kXpTheme::WinXpLunaBlue,
            MdiRect::new(0, 0, 800, 520),
        );
        let main_id = pm.groups[0].id;
        let acc_id = pm.groups[1].id;

        // Window -> Tile arranges all 4 non-minimized groups side by side across 800px.
        assert_eq!(pm.window_tile(), 4);
        assert_eq!(pm.group(main_id).unwrap().rect, MdiRect::new(0, 0, 200, 520));
        assert_eq!(pm.group(acc_id).unwrap().rect, MdiRect::new(200, 0, 200, 520));

        // Window -> Cascade offsets groups by 24px diagonally.
        assert_eq!(pm.window_cascade(), 4);
        assert_eq!(pm.group(main_id).unwrap().rect.x, 0);
        assert_eq!(pm.group(acc_id).unwrap().rect.x, PM_WIN2K_CASCADE_STEP);
        assert_eq!(pm.group(acc_id).unwrap().rect.y, PM_WIN2K_CASCADE_STEP);

        // Minimize -> Maximize -> Restore preserves restore_rect.
        let before = pm.group(acc_id).unwrap().rect;
        assert!(pm.minimize_group(acc_id));
        assert!(pm.group(acc_id).unwrap().minimized);
        assert_eq!(pm.group(acc_id).unwrap().rect.h, PM_WIN2K_MINIMIZED_H);
        assert!(pm.maximize_group(acc_id));
        assert!(pm.group(acc_id).unwrap().maximized);
        assert_eq!(pm.group(acc_id).unwrap().rect, pm.mdi_client);
        assert!(pm.restore_group(acc_id));
        assert!(!pm.group(acc_id).unwrap().minimized);
        assert!(!pm.group(acc_id).unwrap().maximized);
        assert_eq!(pm.group(acc_id).unwrap().rect, before);

        // File -> Properties, File -> Run, and item launch.
        assert!(pm.edit_item_properties(acc_id, 0, "Notepad Classic", "notepad.exe", "C:\\WINNT"));
        let launched = pm.launch_item(acc_id, 0).expect("launch Notepad");
        assert_eq!(launched.title, "Notepad Classic");
        assert_eq!(launched.command, "notepad.exe");
        let run_ev = pm.file_run("regedit.exe").expect("File -> Run");
        assert_eq!(run_ev.command, "regedit.exe");
        assert!(pm.window_arrange_icons());
    }
}
